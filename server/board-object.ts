// The board kind's methods: checks what a caller asks against the card as it is now, and writes it. Anything that takes
// time (worktrees, sessions, landing) is only written down here as the card's job; the engine does it.

import {
	type Ctx,
	callerKeyOf,
	epochNow,
	type FacetHost,
	forbidden,
	idOf,
	invalid,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, ServerRuntime, SessionAccess, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, placedLocation } from "@earendil-works/pi-roam/v1/server/environments";
import { SessionControl, SessionDefaultsKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ABANDONED,
	AT_ONCE,
	type Author,
	type BoardId,
	BoardKind,
	type Card,
	type CardChange,
	type CardFile,
	type CardId,
	CHUNK,
	FILE_MAX,
	FIRST_CONFIG,
	IMAGE_TYPES,
	type NewCard,
	type Note,
	type Someone,
	type Status,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { CardAgent } from "../own.ts";
import {
	entry,
	event,
	excerptOf,
	hasCycle,
	isAbandoned,
	isDone,
	moved,
	newCard,
	orderFor,
	STILL_APPROVED,
	takesPlace,
	unblocked,
} from "../shared/cards.ts";
import { withNotes } from "../shared/notes.ts";
import { DEFAULT_GUIDE } from "../shared/orchestrator.ts";
import { readChanges, readTexts } from "./changes.ts";
import { linesOf } from "./diff.ts";
import { newJob } from "./engine.ts";
import { BoardFiles, FileBox } from "./files.ts";
import { type Place, repoOf, workState } from "./git.ts";
import { runOn } from "./machine.ts";
import { BoardStore, changeCard, firstInner, NO_ORCHESTRATOR, type StoredBoard, type StoredCard } from "./store.ts";

type Root = Ctx<PiRoamPrincipal>;
/** How often the orchestrator sends one card back before a person has to look. */
const SENDS_BACK = 3;

type ErrorKey = Extract<Parameters<typeof messages.message>[0], `error${string}`>;

/** Ends an approval kept through a merge conflict, and says so; nothing where there is none. */
function approvalEnded({ body, inner }: Pick<StoredCard, "body" | "inner">) {
	if (inner.approved === "") return { body: {}, inner: {}, entries: [] };
	return {
		body: body.progress === STILL_APPROVED ? { progress: "" } : {},
		inner: { approved: "" },
		entries: [event("The approval no longer holds. The card will be offered for review again.")],
	};
}

function no(key: Exclude<ErrorKey, "errorDirty">): never {
	throw invalid("args", `kanbanestrator: ${key}`, { message: messages.message(key) });
}

/** The folder `workspace`'s own session defaults name (a project's); none where they name none. */
async function projectFolder(workspace: WorkspaceId, ctx: Root): Promise<Location | null> {
	const list = await ctx.get(ThingsList, { workspace, kind: SessionDefaultsKind.name, from: "here" });
	const [row] = (await until(list.list, () => true, ctx)).rows;
	const thing = row === undefined ? undefined : idOf(SessionDefaultsKind, row);
	if (thing === undefined) return null;
	const read = withTicks(await ctx.get(SessionDefaultsKind.contract, { workspace, thing }), "read");
	const location = read === undefined ? null : (await until(read.defaults, () => true, ctx)).location;
	return location?.kind === "folder" ? location.location : null;
}

export function serveBoards(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, BoardKind, {
		implement: ({ thing, workspace, caller, granted, self }) => {
			const board = thing as BoardId;
			const store = self.get(BoardStore, {});
			const things = self.get(Things, {});
			const runtime = self.registry(ServerRuntime);
			const keep = self.registry(MachineConnections);
			const boardRows = self.liveQuery(store.boards.one, { board }, { first: 1 });
			const box = () => new FileBox(runtime.value.dataDir);
			const manages = granted.has("manage");

			const boardNow = async (ctx: Root): Promise<StoredBoard> =>
				(await store.board({ board }, ctx)) ?? no("errorCard");
			const cardNow = async (card: CardId, ctx: Root): Promise<StoredCard> =>
				(await store.card({ board, card }, ctx)) ?? no("errorCard");
			const change = (card: CardId, fn: Parameters<typeof changeCard>[2], ctx: Root) =>
				changeCard(
					store,
					{ board, card },
					(now) => {
						if (now.body.archived) no("errorArchived");
						return fn(now);
					},
					ctx,
				);

			/** The caller as the thread names them. */
			const author = async (ctx: Root): Promise<Author> => {
				const who = ctx.principal;
				if (caller.kind === "person")
					return { kind: "person", person: caller.person, name: who?.kind === "person" ? who.name : "Someone" };
				if (caller.kind === "agent") {
					const own = await store.cardOfSession({ session: caller.session }, ctx);
					return { kind: "agent", session: caller.session, ...(own === null ? {} : { card: own.card }) };
				}
				return { kind: "board" };
			};
			const someone = (by: Author): Someone | null =>
				by.kind === "person" ? { person: by.person, name: by.name } : null;

			/** Refuses unless the calling agent's session is the card's. */
			const own = ({ body }: StoredCard): void => {
				if (caller.kind !== "agent" || body.session !== caller.session)
					throw forbidden("kanbanestrator: only the card's own agent does that", {
						message: messages.message("errorNotYours"),
					});
			};
			/** Refuses unless the calling agent is the board's orchestrator. */
			const leads = async (ctx: Root): Promise<void> => {
				const { session } = await store.orchestrator({ board }, ctx);
				if (caller.kind !== "agent" || caller.session !== session)
					throw forbidden("kanbanestrator: only the board's orchestrator does that", {
						message: messages.message("errorLeads"),
					});
			};
			const isBy = (by: Author, note: Note): boolean =>
				(by.kind === "person" && note.author.kind === "person" && note.author.person === by.person) ||
				(by.kind === "agent" && note.author.kind === "agent" && note.author.session === by.session);
			/** The caller's comments on lines the card's agent hasn't got yet: they go with their next words to it. */
			const unsent = async (card: CardId, by: Author, ctx: Root): Promise<Note[]> =>
				(await store.notesNow({ board, card }, ctx)).filter((note) => !note.sent && isBy(by, note));
			const sentNotes = async (card: CardId, notes: readonly Note[], ctx: Root): Promise<void> => {
				if (notes.length > 0) await store.sentNotes({ board, card, ids: notes.map((note) => note.id) }, ctx);
			};
			const maySend = async (session: SessionId, ctx: Root): Promise<void> => {
				// An agent on this board may put work back in front of another card's agent only as a person's helper would:
				// through the card, which says who wrote it.
				if (caller.kind !== "person") return;
				const access = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf(caller) });
				const answer = await until(access.answer, () => true, ctx);
				if (answer?.ticks.includes("send") !== true) no("errorSend");
			};

			const blockers = async (
				waits: readonly { readonly card: CardId; readonly on: readonly CardId[] }[],
				known: readonly CardId[],
				ctx: Root,
			): Promise<void> => {
				const all = await store.cardsNow({ board }, ctx);
				const graph = new Map<CardId, readonly CardId[]>(all.map((row) => [row.card, row.body.blockedBy]));
				for (const id of known) graph.set(id, []);
				for (const { on } of waits) for (const id of on) if (!graph.has(id)) no("errorCard");
				for (const { card, on } of waits) graph.set(card, on);
				if (hasCycle(graph)) no("errorCycle");
			};

			const create = async (inputs: readonly NewCard[], ctx: Root): Promise<CardId[]> => {
				const by = await author(ctx);
				const [row, all] = await Promise.all([boardNow(ctx), store.cardsNow({ board }, ctx)]);
				const status = row.statuses.find((each) => each.stage === "backlog")?.id ?? no("errorColumn");
				// An agent's cards belong to whoever its own card belongs to.
				let responsible = someone(by);
				let from: CardId | null = null;
				if (by.kind === "agent" && by.card !== undefined) {
					from = by.card;
					responsible = all.find((each) => each.card === by.card)?.body.responsible ?? null;
				} else if (by.kind === "agent") {
					const lead = await store.orchestrator({ board }, ctx);
					if (lead.session === by.session) responsible = lead.by;
				}
				const bodies = all.map((each) => each.body);
				let order = orderFor(bodies, status, "", "");
				const made: Card[] = [];
				for (const input of inputs) {
					const card = newCard(input, { status, order, by: responsible, createdFrom: from, blockedBy: [] });
					if (card.title === "") no("errorCard");
					made.push(card);
					order += 1024;
				}
				// `#2` names the second card of this call.
				const named = (id: string): CardId => {
					const match = /^#(\d+)$/.exec(id);
					return match === null ? id : (made[Number(match[1]) - 1]?.id ?? no("errorCard"));
				};
				made.forEach((card, index) => {
					card.blockedBy = [...new Set((inputs[index]?.blockedBy ?? []).map(named))];
				});
				await blockers(
					made.map((card) => ({ card: card.id, on: card.blockedBy })),
					made.map((card) => card.id),
					ctx,
				);
				await store.addCards(
					{
						board,
						cards: made.map((body, index) => ({
							body: { ...body, autoStart: body.autoStart && body.worker === "agent" },
							inner: firstInner(inputs[index]?.description ?? ""),
							files: [...(inputs[index]?.files ?? [])],
						})),
					},
					ctx,
				);
				return made.map((card) => card.id);
			};

			const edit = async (card: CardId, asked: CardChange, ctx: Root): Promise<void> => {
				if (asked.blockedBy !== undefined) await blockers([{ card, on: asked.blockedBy }], [], ctx);
				const by = await author(ctx);
				await change(
					card,
					({ body, inner }) => {
						const ended = approvalEnded({ body, inner });
						const title = asked.title?.trim();
						if (title === "") no("errorCard");
						// The agent has read the old one: it hears of the new.
						const said =
							asked.description !== undefined &&
							asked.description !== inner.description &&
							body.session !== null &&
							body.stage !== "done" &&
							!(caller.kind === "agent" && caller.session === body.session);
						return {
							body: {
								...(said ? ended.body : {}),
								...(title === undefined ? {} : { title }),
								...(asked.description === undefined ? {} : { excerpt: excerptOf(asked.description) }),
								...(asked.labels === undefined ? {} : { labels: [...new Set(asked.labels)] }),
								...(asked.blockedBy === undefined ? {} : { blockedBy: [...new Set(asked.blockedBy)] }),
								...(asked.autoStart === undefined
									? {}
									: { autoStart: asked.autoStart && body.stage === "backlog" }),
							},
							inner: {
								...(asked.description === undefined ? {} : { description: asked.description }),
								...(said ? ended.inner : {}),
							},
							entries: said
								? [
										...ended.entries,
										entry(
											by,
											"event",
											`Changed the card's description. It says now:\n\n${asked.description}`,
											"pending",
										),
									]
								: [],
							files: asked.files ?? [],
						};
					},
					ctx,
				);
			};

			/** Starts a card, or queues it where the board has no room; whether it started. */
			const start = async (card: CardId, ctx: Root): Promise<boolean> => {
				const [row, all] = await Promise.all([boardNow(ctx), store.cardsNow({ board }, ctx)]);
				const byId = new Map(all.map((each) => [each.card, each.body]));
				const room = all.filter((each) => takesPlace(each.body, byId)).length < row.atOnce;
				const after = await change(
					card,
					({ body }) => {
						// Started already, or on its way: nothing more to do.
						if (body.job?.kind === "start" || body.stage === "working") return undefined;
						if (body.job !== null) no("errorBusy");
						if (body.stage !== "backlog") no("errorStage");
						if (row.config.paused && body.worker === "agent") no("errorPaused");
						if (!unblocked(body, byId)) no("errorBlocked");
						if (body.worker === "agent" && !room) return { body: { autoStart: true, problem: null } };
						return {
							body: {
								...moved(body, row.statuses, "working"),
								autoStart: false,
								problem: null,
								...(body.worker === "agent" ? { job: newJob("start") } : {}),
							},
						};
					},
					ctx,
				);
				return after.body.stage === "working";
			};

			const landCard = async (card: CardId, by: Author, ctx: Root): Promise<void> => {
				await change(
					card,
					({ body }) => {
						if (body.job?.kind === "land") return undefined;
						if (body.job !== null && body.job.kind !== "pr") no("errorBusy");
						if (body.stage === "done") no("errorStage");
						// The request goes with it (`request: ""`): the engine stops following and withdraws it.
						return {
							body: { job: newJob("land"), problem: null },
							inner: { landedBy: by.kind === "person" ? by.name : "", approved: "" },
						};
					},
					ctx,
				);
			};

			const toReview = (body: Card, statuses: readonly Status[]): Partial<Card> => {
				if (body.job !== null) no("errorBusy");
				return { ...moved(body, statuses, "review"), problem: null, asking: false };
			};

			/** What the card's worktree holds; `undefined`: it has none. */
			const work = async (row: StoredCard, ctx: Root) => {
				if (row.body.branch === "") return undefined;
				const { location } = await boardNow(ctx);
				if (location === null) return undefined;
				const run = await runOn(things, keep.value, workspace, location.machine, ctx);
				const repo = await repoOf(run, location.folder);
				if (repo === undefined) return undefined;
				const place: Place = { path: row.body.worktree, branch: row.body.branch, base: row.inner.base };
				return workState(run, repo, place);
			};
			const committed = async (row: StoredCard, ctx: Root) => {
				const state = await work(row, ctx);
				if (state !== undefined && state.dirty.length > 0) {
					const files = state.dirty.slice(0, 30).join("\n");
					throw invalid("args", `kanbanestrator: uncommitted changes:\n${files}`, {
						message: messages.message("errorDirty", files),
					});
				}
				return state;
			};

			return {
				info: () =>
					self.derive([boardRows], ([{ rows }]) => ({
						location: rows[0]?.location ?? null,
						config: rows[0]?.config ?? FIRST_CONFIG,
						statuses: rows[0]?.statuses ?? [],
					})),
				orchestrator: () =>
					self.derive([self.liveQuery(store.orchestrators.ofBoard, { board }, { first: 1 })], ([{ rows }]) => ({
						...(rows[0]?.body ?? NO_ORCHESTRATOR),
						guide: rows[0]?.body.guide || DEFAULT_GUIDE,
					})),
				runs: () =>
					self.derive([self.liveQuery(store.runs.ofBoard, { board }, { first: 10_000 })], ([{ rows }]) => {
						const all = rows.map((row) => row.body).sort((a, b) => b.startedAt - a.startedAt);
						return [
							...all.filter((run) => run.state === "active"),
							...all.filter((run) => run.state !== "active").slice(0, 5),
						];
					}),
				changes: () =>
					self.derive([self.liveQuery(store.changes.ofBoard, { board }, { first: 100_000 })], ([{ rows }]) =>
						rows.map((row) => row.body),
					),
				notes: () =>
					self.derive([self.liveQuery(store.notes.ofBoard, { board }, { first: 100_000 })], ([{ rows }]) =>
						rows
							.map((row) => row.body)
							.filter(
								(note) =>
									note.sent ||
									note.author.kind !== "person" ||
									(caller.kind === "person" && note.author.person === caller.person),
							),
					),
				diff: async ({ card }, ctx) => {
					const [at, row] = await Promise.all([boardNow(ctx), cardNow(card, ctx)]);
					return (await readChanges(store, things, keep.value, row, at, ctx)) ?? no("errorNoChanges");
				},
				diffFiles: async ({ card, from, to, paths }, ctx) => {
					const at = await boardNow(ctx);
					await cardNow(card, ctx);
					return (
						(await readTexts(things, keep.value, at, { card, from, to, paths }, ctx)) ?? no("errorOldChanges")
					);
				},
				note: async ({ card, id, path, side, line, endLine, quote, text }, ctx) => {
					const by = await author(ctx);
					const row = await cardNow(card, ctx);
					if (row.body.archived) no("errorArchived");
					if (row.body.stage === "done" || row.body.branch === "") no("errorStage");
					const before = (await store.notesNow({ board, card }, ctx)).find((note) => note.id === id);
					if (before !== undefined && (before.sent || !isBy(by, before))) no("errorNote");
					const end = Math.max(line, endLine);
					let lines = quote;
					if (lines === undefined) {
						// An agent names lines; what they say is read here, so the comment finds them again.
						const at = await boardNow(ctx);
						if (side !== "new" || at.location === null || path.split("/").includes("..")) no("errorNote");
						const run = await runOn(things, keep.value, workspace, at.location.machine, ctx);
						lines = (await linesOf(run, row.body.worktree, path, line, end)) ?? no("errorNoLines");
					}
					const body: Note = {
						id,
						card,
						path,
						side,
						line,
						endLine: end,
						quote: lines.slice(0, 20_000),
						text,
						author: by,
						at: before?.at ?? epochNow(),
						sent: false,
					};
					await store.putNote({ board, card, id, body }, ctx);
					return null;
				},
				removeNote: async ({ card, id }, ctx) => {
					const by = await author(ctx);
					const note = (await store.notesNow({ board, card }, ctx)).find((each) => each.id === id);
					if (note === undefined) return null;
					// A sent one, or an agent's, is anybody's to clear away; a person's draft theirs alone.
					if (!isBy(by, note) && !note.sent && note.author.kind === "person") no("errorNote");
					await store.removeNote({ board, card, id }, ctx);
					return null;
				},
				atOnce: () => self.derive([boardRows], ([{ rows }]) => rows[0]?.atOnce ?? AT_ONCE),
				cards: () =>
					self.derive([self.liveQuery(store.cards.ofBoard, { board }, { first: 100_000 })], ([{ rows }]) =>
						rows.map((row) => row.body),
					),
				card: async ({ card }, ctx) => {
					const row = await cardNow(card, ctx);
					const [entries, files] = await Promise.all([
						store.entries({ board, card }, ctx),
						store.files({ board, card }, ctx),
					]);
					return { description: row.inner.description, entries, files };
				},
				readFile: async ({ file, offset }, ctx) => {
					const row = await store.file({ id: file }, ctx);
					if (row === null || row.board !== board || !row.complete) return no("errorFile");
					const data = await box().read(file, offset, CHUNK);
					return { info: row.file, data: data ?? no("errorFile") };
				},

				create: ({ cards }, ctx) => create(cards, ctx),
				change: async ({ card, change: asked }, ctx) => {
					await edit(card, asked, ctx);
					return null;
				},
				move: async ({ card, status, before }, ctx) => {
					const [row, all, now] = await Promise.all([
						boardNow(ctx),
						store.cardsNow({ board }, ctx),
						cardNow(card, ctx),
					]);
					const to = row.statuses.find((each) => each.id === status) ?? no("errorColumn");
					const abandoned = isAbandoned(now.body);
					if (abandoned && to.id !== ABANDONED) {
						if (to.stage !== "backlog") no("errorStage");
						if (caller.kind === "agent") no("errorPeopleOnly");
						const said = event("Taken up again.", await author(ctx));
						const order = orderFor(
							all.map((each) => each.body),
							status,
							card,
							before,
						);
						await change(
							card,
							({ body }) => {
								if (body.job !== null) no("errorBusy");
								if (!isAbandoned(body)) return undefined;
								// It starts anew, on the branch its work was left on if there was any.
								return {
									body: {
										status,
										stage: to.stage,
										order,
										session: null,
										run: "none",
										problem: null,
										autoStart: false,
									},
									inner: { judged: 0, reminded: false, request: "", base: "", approved: "" },
									entries: [said],
								};
							},
							ctx,
						);
						return null;
					}
					if (to.id === ABANDONED && !abandoned) {
						if (caller.kind !== "person" || !manages) no("errorPeopleOnly");
						if (now.body.stage === "done") no("errorStage");
						const said = event("Abandoned.", await author(ctx));
						const order = orderFor(
							all.map((each) => each.body),
							status,
							card,
							before,
						);
						await change(
							card,
							({ body }) => {
								if (body.job !== null && body.job.kind !== "pr") no("errorBusy");
								if (body.stage === "done") return undefined;
								return {
									body: {
										status,
										stage: to.stage,
										order,
										job: newJob("cleanup"),
										problem: null,
										autoStart: false,
										asking: false,
										progress: "",
									},
									inner: { waiting: false, landedTip: "", approved: "" },
									entries: [said],
								};
							},
							ctx,
						);
						return null;
					}
					if (to.stage === "done" && now.body.stage !== "done") {
						if (caller.kind !== "person" || !manages)
							throw forbidden("kanbanestrator: landing needs the manage tick", {
								message: messages.message("errorPeopleOnly"),
							});
						await landCard(card, await author(ctx), ctx);
						return null;
					}
					if (to.stage === "working" && now.body.stage === "backlog") {
						// Queued: it stays where it is until its turn comes.
						if (!(await start(card, ctx))) return null;
					} else if (to.stage !== now.body.stage) {
						// Back to the backlog only while nothing was started; done is final.
						if (now.body.stage === "done" || (to.stage === "backlog" && now.body.session !== null))
							no("errorStage");
						if (to.stage === "review" && now.body.stage === "backlog") no("errorStage");
						if (caller.kind === "agent") no("errorPeopleOnly");
					}
					const order = orderFor(
						all.map((each) => each.body),
						status,
						card,
						before,
					);
					await change(
						card,
						({ body, inner }) => {
							if (body.stage !== to.stage && body.job !== null) no("errorBusy");
							// Moved to another stage by hand: what happens to it is no longer the landing's.
							const ended = body.stage === to.stage ? undefined : approvalEnded({ body, inner });
							return {
								...ended,
								body: {
									...ended?.body,
									status,
									stage: to.stage,
									order,
									...(to.stage === "backlog" ? { autoStart: false } : {}),
								},
							};
						},
						ctx,
					);
					return null;
				},
				start: async ({ card }, ctx) => {
					await start(card, ctx);
					return null;
				},
				comment: async ({ card, text, files, toAgent }, ctx) => {
					const by = await author(ctx);
					const { body } = await cardNow(card, ctx);
					// Never back to who wrote it.
					const mine = caller.kind === "agent" && caller.session === body.session;
					const send = toAgent && !mine && body.session !== null;
					if (send && body.session !== null) await maySend(body.session, ctx);
					const notes = send ? await unsent(card, by, ctx) : [];
					if (text.trim() === "" && (files ?? []).length === 0 && notes.length === 0) return null;
					const said = entry(by, "comment", withNotes(text, notes), send ? "pending" : "none");
					await change(
						card,
						(now) => {
							// Asked for something new: that is looked at before it lands.
							const ended = send ? approvalEnded(now) : { entries: [] };
							return { ...ended, entries: [said, ...ended.entries], files: files ?? [], entryOf: said.id };
						},
						ctx,
					);
					await sentNotes(card, notes, ctx);
					return null;
				},
				requestChanges: async ({ card, text, files }, ctx) => {
					const by = await author(ctx);
					if (caller.kind !== "person") {
						await leads(ctx);
						// Two agents could go on like this for ever: a person's word starts the count anew.
						const said = await store.entries({ board, card }, ctx);
						const last = said.findLastIndex((each) => each.author.kind === "person");
						const mine = said
							.slice(last + 1)
							.filter(
								(each) =>
									each.author.kind === "agent" && by.kind === "agent" && each.author.session === by.session,
							);
						if (mine.filter((each) => each.delivery !== "none").length >= SENDS_BACK) no("errorSentBack");
					}
					const row = await boardNow(ctx);
					const { body } = await cardNow(card, ctx);
					if (body.session !== null) await maySend(body.session, ctx);
					const notes = await unsent(card, by, ctx);
					const said = entry(by, "comment", withNotes(text, notes), body.session === null ? "none" : "pending");
					await change(
						card,
						(now) => {
							if (now.body.stage !== "review") no("errorStage");
							if (now.body.job !== null && now.body.job.kind !== "pr") no("errorBusy");
							return {
								body: { ...moved(now.body, row.statuses, "working"), job: null, problem: null },
								inner: { reminded: false, approved: "" },
								entries: [said],
								files: files ?? [],
								entryOf: said.id,
							};
						},
						ctx,
					);
					await sentNotes(card, notes, ctx);
					return null;
				},
				tell: async ({ id, text, files }, ctx) => {
					const who = ctx.principal;
					if (who?.kind !== "person") return no("errorPeopleOnly");
					if (text.trim() === "" && (files ?? []).length === 0) return null;
					const { session: known } = await store.orchestrator({ board }, ctx);
					const [state] = known === null ? [] : await things.archivedOf({ workspaces: [known] }, ctx);
					let session = state === undefined || state.archived ? null : known;
					const row = await boardNow(ctx);
					if (session === null) {
						const made = await makeWorkspace(
							things,
							SessionWorkspace,
							{
								workspace: row.workspace,
								name: "Orchestrator",
								input: {
									nameFromFirstMessage: false,
									...(row.location === null
										? {}
										: { location: { kind: "folder" as const, location: row.location } }),
								},
								by: { kind: "person", person: who.person },
							},
							ctx,
						);
						session = sessionOf(made.workspace);
						await store.setOrchestrator({ board, session, by: { person: who.person, name: who.name } }, ctx);
					} else await maySend(session, ctx);
					const attached: CardFile[] = [];
					for (const file of files ?? []) {
						const found = await store.file({ id: file }, ctx);
						if (found?.board === board && found.complete) attached.push(found.file);
					}
					const listed = attached.map((file) => `- ${file.name} (attachment ${file.id}, ${file.mime})`).join("\n");
					const to = session;
					await runtime.value.host.root(async (root) => {
						await (await root.get(CardAgent, { session: to })).say(
							{
								board,
								author: { kind: "person", person: who.person, name: who.name },
								text: listed === "" ? text : `${text}\n\nAttached:\n${listed}`,
								pictures: attached
									.filter((file) => IMAGE_TYPES.includes(file.mime))
									.map(({ id, name, mime }) => ({ id, name, mime })),
								requestId: `tell:${id}`,
							},
							root,
						);
					}, ctx);
					return null;
				},
				setGuide: async ({ guide }, ctx) => {
					// The default is kept as none, so a better one reaches boards that never changed it.
					const own = guide.trim() === DEFAULT_GUIDE.trim() ? "" : guide;
					await store.setOrchestrator({ board, guide: own }, ctx);
					return null;
				},
				startRun: async ({ title, goal, cards }, ctx) => {
					await leads(ctx);
					const all = new Map((await store.cardsNow({ board }, ctx)).map((each) => [each.card, each.body]));
					const wanted = [...new Set(cards)];
					for (const id of wanted) {
						const card = all.get(id);
						if (card === undefined) no("errorCard");
						if (card.archived) no("errorArchived");
						if (card.worker !== "agent") no("errorPersonsCard");
					}
					const id = uuidv7();
					const body = { id, title, goal, cards: wanted, state: "active" as const, startedAt: epochNow() };
					// Written before its cards start, so nothing they do is missed; done ones are no news.
					const told = Object.fromEntries(
						wanted.flatMap((card) =>
							all.get(card)?.stage === "done" ? [[card, isDone(all.get(card)) ? "done" : "abandoned"]] : [],
						),
					);
					await store.addRun({ board, run: id, body, told, seq: 0 }, ctx);
					for (const card of wanted)
						await change(
							card,
							(now) => (now.body.stage === "backlog" ? { body: { autoStart: true, problem: null } } : undefined),
							ctx,
						);
					return id;
				},
				stopRun: async ({ run }, ctx) => {
					const mine = (await store.runsNow({ board }, ctx)).find((each) => each.run === run);
					if (mine === undefined) return null;
					if (caller.kind !== "person") await leads(ctx);
					if (!(await store.endRun({ board, run, state: "stopped" }, ctx))) return null;
					// Agents at work finish their cards; nothing more starts.
					for (const card of mine.body.cards)
						await change(
							card,
							(now) => (now.body.autoStart ? { body: { autoStart: false } } : undefined),
							ctx,
						).catch(() => undefined);
					return null;
				},
				answer: async ({ card, text }, ctx) => {
					await leads(ctx);
					const by = await author(ctx);
					const { session } = (await cardNow(card, ctx)).body;
					if (session === null) return no("errorNoAgent");
					await change(card, () => ({ entries: [entry(by, "comment", text, "pending")] }), ctx);
					await runtime.value.host.root(async (root) => {
						await (await root.get(CardAgent, { session })).dropQuestions({}, root);
					}, ctx);
					return null;
				},
				landFor: async ({ card }, ctx) => {
					await leads(ctx);
					if (!(await boardNow(ctx)).config.agentsLand) no("errorAgentsLand");
					if ((await cardNow(card, ctx)).body.stage !== "review") no("errorStage");
					await landCard(card, await author(ctx), ctx);
					return null;
				},
				again: async ({ card }, ctx) => {
					await change(
						card,
						({ body }) => {
							if (body.job !== null || body.problem === null) return undefined;
							switch (body.problem.kind) {
								case "start":
								case "pr":
									return { body: { job: newJob(body.problem.kind), problem: null } };
								case "land":
									if (!manages) no("errorPeopleOnly");
									return { body: { job: newJob("land"), problem: null } };
								case "cleanup":
									if (!manages) no("errorPeopleOnly");
									return { body: { job: newJob("cleanup", "discard"), problem: null } };
								case "archive":
									if (!manages) no("errorPeopleOnly");
									return { body: { job: newJob("archive"), problem: null } };
								case "agent":
								case "stalled":
								case "stopped":
									return {
										body: { problem: null },
										inner: { reminded: false },
										entries: [entry({ kind: "board" }, "event", "Go on with the card.", "pending")],
									};
							}
						},
						ctx,
					);
					return null;
				},
				stop: async ({ card }, ctx) => {
					const by = await author(ctx);
					const { body } = await cardNow(card, ctx);
					if (body.job !== null) {
						// Publishing and removing are past the point of no return.
						if (body.job.step === "publishing" || body.job.step === "removing") no("errorBusy");
						await change(
							card,
							(now) =>
								now.body.job === null
									? undefined
									: {
											body: {
												job: null,
												problem:
													now.body.job.kind === "land"
														? null
														: { kind: now.body.job.kind, text: "Stopped." },
											},
											inner: { approved: "" },
											entries: [event("Stopped what was under way.", by)],
										},
							ctx,
						);
						return null;
					}
					if (body.session === null) return no("errorNoAgent");
					await maySend(body.session, ctx);
					const session = body.session;
					await change(card, (now) => (now.inner.approved === "" ? undefined : approvalEnded(now)), ctx);
					await runtime.value.host.root(async (root) => {
						await (await root.get(SessionControl, { session })).stop({}, root);
					}, ctx);
					return null;
				},
				upload: async ({ file, name, mime, offset, data, done }, ctx) => {
					if (offset + data.length > FILE_MAX) no("errorFileSize");
					let id = file;
					if (id === undefined) {
						if (offset !== 0) return no("errorUpload");
						id = uuidv7();
						const at = epochNow();
						await store.addFile(
							{ id, board, card: "", complete: false, at, file: { id, name, mime, size: 0, entry: "", at } },
							ctx,
						);
					}
					const row = await store.file({ id }, ctx);
					if (row === null || row.board !== board || row.complete || row.file.size !== offset)
						return no("errorUpload");
					await box().append(id, data);
					await store.grewFile({ id, size: offset + data.length, complete: done }, ctx);
					return id;
				},

				land: async ({ card }, ctx) => {
					await landCard(card, await author(ctx), ctx);
					return null;
				},
				archive: async ({ card, archived, work: choice }, ctx) => {
					if (!archived) {
						const row = await boardNow(ctx);
						await changeCard(
							store,
							{ board, card },
							({ body }) => {
								// Not after all: the card asked what to do with its work, and stays.
								if (!body.archived)
									return body.problem?.kind === "archive" ? { body: { problem: null } } : undefined;
								// Its session and worktree are gone: an unfinished card starts anew.
								return {
									body: {
										archived: false,
										...(body.stage === "done"
											? {}
											: { ...moved(body, row.statuses, "backlog"), session: null, run: "none" as const }),
									},
									inner: body.stage === "done" ? {} : { judged: 0, reminded: false, request: "", base: "" },
									entries: [event("Restored.", { kind: "board" })],
								};
							},
							ctx,
						);
						return null;
					}
					await change(
						card,
						({ body }) => {
							if (body.job !== null && body.job.kind !== "pr") no("errorBusy");
							return { body: { job: newJob("archive", choice), problem: null, autoStart: false } };
						},
						ctx,
					);
					return null;
				},
				setResponsible: async ({ card, mine }, ctx) => {
					const by = someone(await author(ctx));
					await change(card, () => ({ body: { responsible: mine ? by : null } }), ctx);
					return null;
				},
				setAtOnce: async ({ atOnce }, ctx) => {
					await store.setAtOnce({ board, atOnce }, ctx);
					return null;
				},
				configure: async ({ config, location, statuses }, ctx) => {
					const row = await boardNow(ctx);
					if (statuses !== undefined) {
						const used = new Set((await store.cardsNow({ board }, ctx)).map((each) => each.body.status));
						const kept = new Map(statuses.map((status) => [status.id, status]));
						const whole =
							["backlog", "working", "review", "done"].every((stage) =>
								statuses.some((status) => status.stage === stage && status.id !== ABANDONED),
							) && kept.get(ABANDONED)?.stage === "done";
						const lost = row.statuses.some(
							(status) => used.has(status.id) && kept.get(status.id)?.stage !== status.stage,
						);
						if (!whole || lost || kept.size !== statuses.length) no("errorStages");
					}
					const placed =
						location === undefined ? row.location : await placedLocation(row.workspace, location, ctx);
					await store.putBoard(
						{ ...row, config: config ?? row.config, location: placed, statuses: statuses ?? row.statuses },
						ctx,
					);
					// A pause stops the agents too.
					if (config?.paused === true && !row.config.paused) {
						const busy = (await store.cardsNow({ board }, ctx)).filter((each) => each.body.run === "busy");
						await runtime.value.host.root(async (root) => {
							for (const { body } of busy)
								if (body.session !== null)
									await (await root.get(SessionControl, { session: body.session }))
										.stop({}, root)
										.catch(() => undefined);
						}, ctx);
					}
					return null;
				},

				progress: async ({ card, text }, ctx) => {
					await change(
						card,
						(now) => {
							own(now);
							return { body: { progress: text.replace(/\s+/g, " ").trim() }, inner: { reminded: false } };
						},
						ctx,
					);
					return null;
				},
				checkReady: async ({ card }, ctx) => {
					const row = await cardNow(card, ctx);
					own(row);
					if (row.body.stage === "done" || row.body.archived) no("errorStage");
					await committed(row, ctx);
					return null;
				},
				approved: async ({ card }, ctx) => {
					const row = await cardNow(card, ctx);
					own(row);
					return row.inner.approved !== "";
				},
				ready: async ({ card, summary, files, request }, ctx) => {
					const row = await cardNow(card, ctx);
					own(row);
					await committed(row, ctx);
					const { statuses } = await boardNow(ctx);
					const said = entry(await author(ctx), "review", summary);
					await change(
						card,
						(now) => {
							if (now.body.stage !== "working" && now.body.stage !== "review") no("errorStage");
							// Approved before a merge conflict: it lands now, or what else stops it goes to a person. `approved` stays
							// until then, so the same conflict again is known.
							const lands = now.inner.approved !== "";
							return {
								body: {
									...toReview(now.body, statuses),
									summary,
									progress: "",
									...(lands ? { job: newJob("land") } : {}),
								},
								inner: { request: request ?? "", reminded: false, waiting: false },
								entries: lands
									? [
											said,
											event(`Landing again: ${now.inner.landedBy} approved it before the merge conflict.`),
										]
									: [said],
								files: files ?? [],
								entryOf: said.id,
							};
						},
						ctx,
					);
					return null;
				},
				block: async ({ card, on }, ctx) => {
					const row = await cardNow(card, ctx);
					own(row);
					const all = [...new Set([...row.body.blockedBy, ...on])];
					await blockers([{ card, on: all }], [], ctx);
					await change(
						card,
						({ body }) => {
							if (body.stage !== "working") no("errorStage");
							return { body: { blockedBy: all }, inner: { waiting: true, reminded: false } };
						},
						ctx,
					);
					return null;
				},
				finish: async ({ card, summary }, ctx) => {
					const row = await cardNow(card, ctx);
					own(row);
					const state = await committed(row, ctx);
					// An agent reads only the error's own words.
					if (state !== undefined && state.ahead > 0)
						throw invalid(
							"args",
							"kanbanestrator: errorUnlanded: the branch has commits that haven't landed. Offer them with ready, or use finish with keepBranch: true if they shouldn't be merged.",
							{ message: messages.message("errorUnlanded") },
						);
					const said = entry(await author(ctx), "comment", summary);
					await change(
						card,
						({ body }) => {
							if (body.job !== null) no("errorBusy");
							return {
								body: { summary, job: newJob("land"), problem: null },
								inner: { landedBy: "", approved: "" },
								entries: [said],
							};
						},
						ctx,
					);
					return null;
				},
				close: async ({ card, summary }, ctx) => {
					const row = await cardNow(card, ctx);
					const { session } = row.body;
					const mine = caller.kind === "agent" && caller.session === session;
					if (caller.kind === "person" ? !manages : !mine) await leads(ctx);
					// Its own agent knows what belongs on the branch; for anyone else what lies around is saved there.
					if (mine) await committed(row, ctx);
					const by = await author(ctx);
					const { statuses } = await boardNow(ctx);
					const check = (body: Card) => {
						if (body.stage !== "working" && body.stage !== "review") no("errorStage");
						if (body.job !== null && body.job.kind !== "pr") no("errorBusy");
						if (caller.kind === "agent" && !mine && body.run === "busy") no("errorBusy");
					};
					check(row.body);
					await change(
						card,
						({ body }) => {
							check(body);
							return {
								body: {
									...moved(body, statuses, "done"),
									...(summary === undefined ? {} : { summary }),
									landed: null,
									job: newJob("cleanup"),
									problem: null,
									asking: false,
									progress: "",
								},
								inner: { waiting: false, landedTip: "", approved: "" },
								entries: [
									...(summary === undefined ? [] : [entry(by, "comment", summary)]),
									event("Closed without landing.", by),
								],
							};
						},
						ctx,
					);
					if (session === null || mine) return null;
					await runtime.value.host.root(async (root) => {
						if (row.body.run === "busy")
							await (await root.get(SessionControl, { session })).stop({}, root).catch(() => undefined);
						// Nobody needs to answer it any more.
						await (await root.get(CardAgent, { session })).dropQuestions({}, root).catch(() => null);
					}, ctx);
					return null;
				},
				agentLand: async ({ card, summary }, ctx) => {
					const row = await cardNow(card, ctx);
					own(row);
					const { config, statuses } = await boardNow(ctx);
					if (!config.agentsLand) no("errorAgentsLand");
					await committed(row, ctx);
					const said = entry(await author(ctx), "review", summary);
					await change(
						card,
						({ body }) => ({
							body: { ...toReview(body, statuses), summary, progress: "", job: newJob("land") },
							inner: { landedBy: "", reminded: false, approved: "" },
							entries: [said],
						}),
						ctx,
					);
					return null;
				},
			};
		},
		making: async ({ thing, workspace, input, by }, ctx) => {
			const store = await ctx.get(BoardStore, {});
			const location =
				input.location === undefined
					? await projectFolder(workspace, ctx)
					: await placedLocation(workspace, input.location, ctx);
			const things = await ctx.get(Things, {});
			const owner = by.kind === "person" ? by.person : await things.owner({}, ctx);
			const alone = await store.addBoard({ board: thing as BoardId, workspace, owner, location }, ctx);
			if (!alone) no("errorOneBoard");
		},
		/** The rows go; worktrees and branches stay, as they may hold work. */
		deleted: async (thing, ctx) => {
			const store = await ctx.get(BoardStore, {});
			const files = await store.removeBoard({ board: thing as BoardId }, ctx);
			await (await ctx.get(BoardFiles, {})).remove({ files }, ctx);
		},
	});
}
