// What happens by itself, on the server for the plugin's life: the cards' jobs (start, land, watch a pull request, clean
// up, archive), delivering words to agents, following their sessions and reviews, and starting cards nothing blocks.
//
// Everything it does is written on the card first (`job`, a pending entry, a request's id), so after a restart it goes
// on from there; each job looks at what exists before it makes or removes anything. One job runs per card at a time,
// and one landing per repository.

import type { FolderPath } from "@earendil-works/pi-roam/v1";
import {
	type Context,
	type Ctx,
	contribute,
	epochNow,
	type FacetHost,
	idOf,
	isChordError,
	type PiRoamPrincipal,
	type RequestId,
	reportError,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { InputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, RequestOutcomeOf, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, type MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import { AgentKind, SessionControl, type SessionSummary, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { BoardId, Card, CardFile, CardId, Entry, Job, Problem } from "../contract.ts";
import { IMAGE_TYPES } from "../contract.ts";
import { CardAgent } from "../own.ts";
import { boardPlugin } from "../plugin.ts";
import {
	BOARD,
	entry,
	event,
	isAbandoned,
	moved,
	problem,
	queueOf,
	STILL_APPROVED,
	takesPlace,
	unblocked,
} from "../shared/cards.ts";
import { withNotes } from "../shared/notes.ts";
import { newsOf, runNews } from "../shared/orchestrator.ts";
import { assignment, handedBack, REMINDER } from "../shared/prompt.ts";
import { countOf, readChanges } from "./changes.ts";
import { filesBetween } from "./diff.ts";
import { FileBox } from "./files.ts";
import {
	baseBranch,
	GitProblem,
	land,
	makeWorktree,
	type Place,
	preciousIgnored,
	pullRequestState,
	type Repo,
	type Run,
	removeWorktree,
	repoOf,
	runCommands,
	saveWork,
	slug,
	workState,
	worktreePath,
} from "./git.ts";
import { runOn } from "./machine.ts";
import {
	BoardStore,
	type Changed,
	changeCard,
	type Store,
	type StoredBoard,
	type StoredCard,
	type StoredRun,
} from "./store.ts";

/** More cards and boards than a Pi holds. */
const MANY = 100_000;
/** How often sessions' states are looked at (a read from memory), and an open pull request. */
const LOOK_MS = 1_500;
const PR_MS = 60_000;
/** How long a run's news is gathered into one message. */
const GATHER_MS = 8_000;
/** Uploads nobody used are forgotten after a day. */
const LOOSE_MS = 24 * 60 * 60 * 1000;

/** What an agent that waited is told. */
const UNBLOCKED =
	"Every card you waited for is done. Bring the base branch into yours if you need their work, then go on.";

type Root = Ctx<PiRoamPrincipal>;
type At = { readonly board: BoardId; readonly card: CardId };

export function serveEngine(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, boardPlugin.id("engine"), (self) => {
		const store = self.get(BoardStore, {});
		const runtime = self.registry(ServerRuntime);
		const keep = self.registry(MachineConnections);
		const cards = self.liveQuery(store.cards.all, {}, { first: MANY });
		const boards = self.liveQuery(store.boards.all, {}, { first: MANY });
		const runs = self.liveQuery(store.runs.all, {}, { first: MANY });
		const changes = self.liveQuery(store.changes.all, {}, { first: MANY });
		const outbox = self.liveQuery(store.outbox.pending, {}, { first: 200 });
		self.onLive(async (life) => {
			const engine = new Engine(
				(fn, ctx) => runtime.value.host.root(fn, ctx),
				() => keep.value,
				new FileBox(runtime.value.dataDir),
				(card) => changes.value.rows.some((row) => row.card === card),
				life,
			);
			const follow = async <T>(
				source: { readonly value: T },
				seen: (now: T) => void,
				next: (now: T) => Promise<unknown>,
			) => {
				for (;;) {
					const now = source.value;
					seen(now);
					await next(now);
				}
			};
			try {
				await Promise.all([
					follow(
						cards,
						({ rows }) => engine.seeCards(rows),
						(seen) => until(cards, (now) => now !== seen, life),
					),
					follow(
						runs,
						({ rows }) => engine.seeRuns(rows),
						(seen) => until(runs, (now) => now !== seen, life),
					),
					follow(
						boards,
						({ rows }) => engine.seeBoards(rows),
						(seen) => until(boards, (now) => now !== seen, life),
					),
					follow(
						outbox,
						({ rows }) => engine.deliver(rows),
						(seen) => until(outbox, (now) => now !== seen, life),
					),
					engine.look(),
				]);
			} catch (error) {
				if (life.abortSignal?.aborted !== true) throw error;
			}
		});
	});
}

type AsServer = <T>(fn: (root: Root) => Promise<T>, ctx: Context) => Promise<T>;

/** A board's repository and a card's place in it, ready to use. */
type Ground = { readonly run: Run; readonly repo: Repo; readonly place: Place };

class Engine {
	readonly #asServer: AsServer;
	readonly #keep: () => MachineKeep;
	readonly #box: FileBox;
	/** Whether a card's changes were ever counted. */
	readonly #known: (card: CardId) => boolean;
	readonly #life: Context;
	/** What each card's changes were last counted for, and the counting under way, one after the other. */
	readonly #counted = new Map<CardId, string>();
	#counting: Promise<void> = Promise.resolve();
	#cards: readonly StoredCard[] = [];
	#boards = new Map<BoardId, StoredBoard>();
	#runs: readonly StoredRun[] = [];
	/** When something new to tell was first seen, by run. */
	readonly #news = new Map<string, number>();
	/** The jobs under way, by card, each with what stops it. */
	readonly #jobs = new Map<string, AbortController>();
	/** The last landing asked per repository: the next waits for it. */
	readonly #landings = new Map<string, Promise<unknown>>();
	readonly #deliveries = new Map<string, Promise<void>>();
	readonly #reviews = new Map<string, AbortController>();
	/** Cards being written by a reaction to a change, so one change reacts once. */
	readonly #reacting = new Set<string>();
	/** Queued cards told to start whose rows don't show it yet: they count, so no place is given twice. */
	readonly #starting = new Set<string>();

	constructor(
		asServer: AsServer,
		keep: () => MachineKeep,
		box: FileBox,
		known: (card: CardId) => boolean,
		life: Context,
	) {
		this.#asServer = asServer;
		this.#keep = keep;
		this.#box = box;
		this.#known = known;
		this.#life = life;
	}

	// ------------------------------------------------------------ what changed

	seeBoards(rows: readonly StoredBoard[]): void {
		this.#boards = new Map(rows.map((row) => [row.board, row]));
		this.#react();
	}

	seeCards(rows: readonly StoredCard[]): void {
		this.#cards = rows;
		const wanted = new Set<string>();
		for (const row of rows) {
			const { job } = row.body;
			if (job !== null) {
				wanted.add(row.card);
				if (!this.#jobs.has(row.card)) this.#begin(row, job);
			}
			if (row.inner.request !== "" && !this.#reviews.has(row.inner.request))
				this.#followReview(row, row.inner.request);
		}
		// A job a person stopped is gone from its card: what it runs ends.
		for (const [card, stop] of this.#jobs) if (!wanted.has(card)) stop.abort();
		const open = new Set(rows.map((row) => row.inner.request));
		for (const [request, stop] of this.#reviews)
			if (!open.has(request)) {
				stop.abort();
				this.#reviews.delete(request);
			}
		this.#react();
	}

	seeRuns(rows: readonly StoredRun[]): void {
		this.#runs = rows.filter((row) => row.body.state === "active");
	}

	/**
	 * Tells orchestrators what happened to their runs' cards: news is gathered for a moment, so ten cards ending
	 * together are one message, and what runs along quietly is none.
	 */
	async #tellRuns(root: Root): Promise<void> {
		const cards = new Map(this.#cards.map((row) => [row.card, row.body]));
		for (const row of this.#runs) {
			const board = this.#boards.get(row.board);
			if (board === undefined || board.config.paused) continue;
			const { news, now, over } = newsOf(row.body, row.told, cards);
			if (news.length === 0 && !over) {
				this.#news.delete(row.run);
				continue;
			}
			const since = this.#news.get(row.run) ?? Date.now();
			this.#news.set(row.run, since);
			if (!over && Date.now() - since < GATHER_MS) continue;
			const store = await root.get(BoardStore, {});
			const { session } = await store.orchestrator({ board: row.board }, root);
			const [state] =
				session === null ? [] : await (await root.get(Things, {})).archivedOf({ workspaces: [session] }, root);
			// Without its orchestrator a run still goes on; the news waits for the next one.
			if (session === null || state === undefined || state.archived) continue;
			const seq = row.seq + 1;
			await (await root.get(CardAgent, { session })).say(
				{
					board: row.board,
					author: THE_BOARD,
					text: runNews(row.body, news, cards, over),
					pictures: [],
					requestId: `run:${row.run}:${seq}`,
				},
				root,
			);
			await store.toldRun({ board: row.board, run: row.run, told: now, seq }, root);
			if (over) await store.endRun({ board: row.board, run: row.run, state: "done" }, root);
			this.#news.delete(row.run);
		}
	}

	/** Wakes agents that waited, and starts queued cards while their boards have room. */
	#react(): void {
		const byId = new Map(this.#cards.map((row) => [row.card, row.body]));
		const rows = new Map(this.#cards.map((row) => [row.card, row]));
		const byBoard = new Map<BoardId, Card[]>();
		for (const row of this.#cards) {
			const { body, inner } = row;
			if (body.stage !== "backlog" || !body.autoStart) this.#starting.delete(row.card);
			byBoard.set(row.board, [...(byBoard.get(row.board) ?? []), body]);
			if (inner.request !== "" && (body.stage !== "review" || body.job !== null)) this.#dropReview(row);
			if (!inner.waiting || body.archived || body.job !== null || body.stage !== "working") continue;
			if (!unblocked(body, byId) || this.#boards.get(row.board)?.config.paused !== false) continue;
			this.#once(row, ({ inner: now }) =>
				now.waiting
					? { inner: { waiting: false }, entries: [entry(BOARD, "comment", UNBLOCKED, "pending")] }
					: undefined,
			);
		}
		for (const [board, cards] of byBoard) {
			const row = this.#boards.get(board);
			if (row === undefined || row.config.paused) continue;
			const queue = queueOf(cards, row.statuses).filter((card) => unblocked(card, byId));
			// One started a moment ago may still show as queued here, and takes its place all the same.
			const starting = queue.filter((card) => this.#starting.has(card.id)).length;
			let room = row.atOnce - cards.filter((card) => takesPlace(card, byId)).length - starting;
			for (const card of queue) {
				if (room <= 0) break;
				const at = rows.get(card.id);
				if (at === undefined || this.#starting.has(card.id) || this.#reacting.has(card.id)) continue;
				room -= 1;
				this.#starting.add(card.id);
				this.#once(at, ({ body: now }) =>
					now.stage === "backlog" && now.autoStart && now.job === null && !now.archived
						? { body: { ...moved(now, row.statuses, "working"), autoStart: false, job: newJob("start") } }
						: undefined,
				);
			}
		}
	}

	/** Closes the review of a card that moved on without its answer, so nobody is asked any more. */
	#dropReview(row: StoredCard): void {
		if (this.#reacting.has(row.card)) return;
		this.#reacting.add(row.card);
		const { request } = row.inner;
		const { session } = row.body;
		void this.#asServer(async (root) => {
			if (session !== null)
				await (await root.get(CardAgent, { session }))
					.withdraw({ request: request as RequestId }, root)
					.catch(() => null);
			await changeCard(
				await root.get(BoardStore, {}),
				keyOf(row),
				(now) => (now.inner.request === request ? { inner: { request: "" } } : undefined),
				root,
			);
		}, this.#life)
			.catch((error: unknown) => this.#report("closing a review", error))
			.finally(() => this.#reacting.delete(row.card));
	}

	#once(at: At, change: (now: StoredCard) => Changed | undefined): void {
		if (this.#reacting.has(at.card)) return;
		this.#reacting.add(at.card);
		void this.#change(at, change)
			.catch((error: unknown) => {
				this.#starting.delete(at.card);
				this.#report("a card's change", error);
			})
			.finally(() => this.#reacting.delete(at.card));
	}

	#report(what: string, error: unknown): void {
		if (this.#life.abortSignal?.aborted !== true) reportError(`kanbanestrator: ${what}`, error, this.#life);
	}

	#change(at: At, change: (now: StoredCard) => Changed | undefined, ctx = this.#life): Promise<StoredCard> {
		return this.#asServer(async (root) => changeCard(await root.get(BoardStore, {}), keyOf(at), change, root), ctx);
	}

	// ------------------------------------------------------------ jobs

	#begin(row: StoredCard, job: Job): void {
		const stop = new AbortController();
		this.#jobs.set(row.card, stop);
		const ctx = withAbortSignal(stop.signal, this.#life);
		const at = keyOf(row);
		void this.#asServer((root) => this.#run(at, job.kind, root), ctx)
			.catch(async (error: unknown) => {
				// The server stops: the job stays on its card. Stopped by a person: their change said so already.
				if (ctx.abortSignal?.aborted === true) return;
				if (!(error instanceof GitProblem) && !isChordError(error))
					this.#report(`${job.kind} of card ${row.card}`, error);
				await this.#change(at, (now) =>
					now.body.job?.kind === job.kind
						? {
								body: { job: null, problem: problem(job.kind, wordsOf(error)) },
								// Something else than a conflict: a person looks at it again.
								inner: { approved: "" },
							}
						: undefined,
				);
			})
			.catch((error: unknown) => this.#report("a job's end", error))
			.finally(() => {
				this.#jobs.delete(row.card);
				// Another job may have been written while this one ended.
				const now = this.#cards.find((each) => each.card === row.card);
				if (now !== undefined && now.body.job !== null && this.#life.abortSignal?.aborted !== true) {
					const next = now.body.job;
					if (next.since !== job.since) this.#begin(now, next);
				}
			});
	}

	async #run(at: At, kind: Job["kind"], root: Root): Promise<void> {
		const store = await root.get(BoardStore, {});
		const [row, board] = await Promise.all([store.card(at, root), store.board({ board: at.board }, root)]);
		if (row === null || board === null || row.body.job?.kind !== kind) return;
		switch (kind) {
			case "start":
				return this.#start(row, board, store, root);
			case "land":
				return this.#land(row, board, store, root);
			case "pr":
				return this.#watchPullRequest(row, board, store, root);
			case "cleanup":
				return this.#cleanUp(row, board, store, root);
			case "archive":
				return this.#archive(row, board, store, root);
		}
	}

	#step(store: Store, at: At, step: Job["step"], root: Root): Promise<StoredCard> {
		return changeCard(
			store,
			keyOf(at),
			(now) =>
				now.body.job === null || now.body.job.step === step
					? undefined
					: { body: { job: { ...now.body.job, step } } },
			root,
		);
	}

	/** Programs on the board's machine, in the board's repository; `undefined`: the board has no repository. */
	async #repo(board: StoredBoard, root: Root): Promise<{ run: Run; repo: Repo } | undefined> {
		if (board.location === null) return undefined;
		const things = await root.get(Things, {});
		const run = await runOn(things, this.#keep(), board.workspace, board.location.machine, root);
		const repo = await repoOf(run, board.location.folder);
		return repo === undefined ? undefined : { run, repo };
	}

	/** Where a started card works in its repository; `undefined`: it has no worktree. */
	async #ground(row: StoredCard, board: StoredBoard, root: Root): Promise<Ground | undefined> {
		if (row.body.branch === "") return undefined;
		const at = await this.#repo(board, root);
		if (at === undefined) throw new GitProblem("The board's folder is no git repository any more.");
		return { ...at, place: { path: row.body.worktree, branch: row.body.branch, base: row.inner.base } };
	}

	async #start(row: StoredCard, board: StoredBoard, store: Store, root: Root): Promise<void> {
		const at = keyOf(row);
		let card = row;
		const ground = await this.#repo(board, root);
		let folder = board.location;
		if (ground !== undefined && board.location !== null) {
			const { run, repo } = ground;
			const base = card.inner.base || (await baseBranch(run, repo, board.config.base));
			if (card.body.branch === "") {
				const name = `${card.body.number}-${slug(card.body.title)}`;
				// Written before it is made: a restart finds what this one left.
				card = await changeCard(
					store,
					at,
					() => ({
						body: { branch: `card/${name}`, worktree: worktreePath(repo, board.config.worktrees, name) },
						inner: { base, repo: repo.common },
					}),
					root,
				);
			}
			await this.#step(store, at, "worktree", root);
			const place = { path: card.body.worktree, branch: card.body.branch, base };
			await makeWorktree(run, repo, place, board.config.publish !== "local");
			// The same folder below the worktree as the board's below the repository.
			const inside = `${place.path}/${repo.prefix}`.replace(/\/$/, "");
			folder = { machine: board.location.machine, folder: inside as FolderPath };
			if (card.body.session === null && board.config.setup.length > 0) {
				await this.#step(store, at, "setup", root);
				const failed = await runCommands(run, inside, board.config.setup);
				if (failed !== undefined) throw new GitProblem(`Setting up the worktree failed. ${failed}`);
			}
		}

		await this.#step(store, at, "session", root);
		const things = await root.get(Things, {});
		if (card.body.session === null) {
			const person = card.body.responsible?.person ?? board.owner;
			const { workspace } = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: board.workspace,
					name: `#${card.body.number} ${card.body.title}`.slice(0, 200),
					input: {
						nameFromFirstMessage: false,
						...(folder === null ? {} : { location: { kind: "folder" as const, location: folder } }),
					},
					by: { kind: "person", person },
				},
				root,
			);
			card = await changeCard(store, at, () => ({ body: { session: sessionOf(workspace), run: "idle" } }), root);
		}
		const session = card.body.session;
		if (session === null) return;
		const [entries, files, all] = await Promise.all([
			store.entries(at, root),
			store.files(at, root),
			store.cardsNow({ board: at.board }, root),
		]);
		const text = assignment({
			board: at.board,
			card: card.body,
			description: card.inner.description,
			entries,
			files,
			before: all.filter((each) => card.body.blockedBy.includes(each.card)).map((each) => each.body),
			project: card.body.branch === "" ? undefined : ground?.repo.top,
		});
		const agent = await root.get(CardAgent, { session });
		await agent.say(
			{
				board: at.board,
				author: THE_BOARD,
				text,
				pictures: picturesOf(files),
				requestId: `assignment:${at.card}`,
			},
			root,
		);
		await changeCard(
			store,
			at,
			() => ({ body: { job: null, problem: null, run: "busy" }, entries: [event("Work started.")] }),
			root,
		);
	}

	async #land(row: StoredCard, board: StoredBoard, store: Store, root: Root): Promise<void> {
		const at = keyOf(row);
		await this.#idle(row.body.session, store, at, root);
		const ground = await this.#ground(row, board, root);
		if (ground === undefined) return this.#landed(row, store, "", "", "", root);
		// One landing per repository: each lands on what the one before left.
		const before = this.#landings.get(ground.repo.common) ?? Promise.resolve();
		let release = () => {};
		const mine = new Promise<void>((resolve) => {
			release = resolve;
		});
		this.#landings.set(
			ground.repo.common,
			before.then(() => mine),
		);
		try {
			await Promise.race([before, aborted(root)]);
			root.abortSignal?.throwIfAborted();
			const answer = await land(ground.run, ground.repo, ground.place, {
				shape: board.config.shape,
				publish: board.config.publish,
				checks: board.config.checks,
				title: row.body.title,
				body: row.body.summary,
				step: async (step) => void (await this.#step(store, at, step, root)),
			});
			switch (answer.kind) {
				case "landed": {
					const files = await filesBetween(ground.run, ground.repo.top, answer.from, answer.commit).catch(
						() => undefined,
					);
					if (files !== undefined)
						await store.setChanges({ board: at.board, card: at.card, body: countOf(at.card, files) }, root);
					return await this.#landed(row, store, answer.commit, answer.tip, answer.note ?? "", root);
				}
				case "nothing":
					return await this.#landed(row, store, "", answer.tip, "", root);
				case "pr":
					await changeCard(
						store,
						at,
						(now) => ({
							body: { pr: answer.url, job: { ...newJob("pr"), step: "waiting" } },
							inner: { landedTip: answer.tip },
							entries: now.body.pr === answer.url ? [] : [event(`Opened ${answer.url}`)],
						}),
						root,
					);
					return;
				case "agent":
					await changeCard(
						store,
						at,
						({ body, inner }) => {
							// A person's approval lasts through a conflict, not through the same one again: nothing was merged.
							const from = answer.why === "conflict" ? answer.from : "";
							const holds = from !== "" && inner.landedBy !== "" && inner.approved !== from;
							const said = handedBack(answer.why, ground.place.base, answer.text, holds ? inner.landedBy : "");
							return {
								body: {
									...moved(body, board.statuses, "working"),
									job: null,
									problem: null,
									progress: holds ? STILL_APPROVED : "",
								},
								inner: { reminded: false, approved: holds ? from : "" },
								entries: [entry(BOARD, "comment", said, "pending")],
							};
						},
						root,
					);
					return;
				case "person":
					throw new GitProblem(answer.text);
			}
		} finally {
			release();
		}
	}

	/** Writes that a card is done (`commit` `""`: it had nothing to land), then cleans up. */
	async #landed(row: StoredCard, store: Store, commit: string, tip: string, note: string, root: Root): Promise<void> {
		const board = await store.board({ board: row.board }, root);
		if (board === null) return;
		await changeCard(
			store,
			keyOf(row),
			(now) => ({
				body: {
					...moved(now.body, board.statuses, "done"),
					landed: commit === "" ? null : { commit, base: now.inner.base, at: epochNow(), note },
					job: newJob("cleanup"),
					problem: null,
					progress: "",
					asking: false,
				},
				inner: { landedTip: tip, waiting: false, approved: "" },
				entries: [
					event(
						commit === ""
							? "Done."
							: `Landed in ${now.inner.base} as ${commit.slice(0, 10)}.${now.inner.landedBy === "" ? "" : ` Approved by ${now.inner.landedBy}.`}`,
					),
				],
			}),
			root,
		);
	}

	async #watchPullRequest(row: StoredCard, board: StoredBoard, store: Store, root: Root): Promise<void> {
		const ground = await this.#ground(row, board, root);
		if (ground === undefined) return;
		for (;;) {
			const { state, commit } = await pullRequestState(ground.run, ground.repo, row.body.pr);
			if (state === "MERGED") return this.#landed(row, store, commit, row.inner.landedTip, "", root);
			if (state === "CLOSED")
				throw new GitProblem(
					"The pull request was closed without merging. Land the card again to open a new one, or archive it.",
				);
			await sleep(PR_MS, root);
		}
	}

	async #cleanUp(row: StoredCard, board: StoredBoard, store: Store, root: Root): Promise<void> {
		const at = keyOf(row);
		const abandoned = isAbandoned(row.body);
		if (abandoned && row.body.session !== null) {
			const { session } = row.body;
			await (await root.get(SessionControl, { session })).stop({}, root).catch(() => undefined);
			// Nobody needs to answer it any more.
			await (await root.get(CardAgent, { session })).dropQuestions({}, root).catch(() => null);
		}
		// Closed without landing, its work is kept as well, and the card goes on naming the branch.
		const closed = !abandoned && row.body.landed === null && row.inner.landedTip === "";
		const keeps = abandoned || closed;
		let left = "";
		await this.#idle(row.body.session, store, at, root);
		const ground = await this.#ground(row, board, root);
		if (ground !== undefined) {
			const { run, repo, place } = ground;
			const state = await workState(run, repo, place, row.inner.landedTip);
			if (state.dirty.length > 0 && !keeps)
				throw new GitProblem(`The worktree still has changes that didn't land:\n${state.dirty.join("\n")}`);
			if (state.exists && row.body.job?.work !== "discard") {
				const precious = await preciousIgnored(run, repo, place);
				if (precious.length > 0)
					throw new GitProblem(
						`Removing the worktree would delete files git ignores, which differ from the project's:\n${precious.join("\n")}\nCopy what you need from ${place.path}.`,
					);
			}
			await this.#step(store, at, "removing", root);
			if (row.body.session !== null && board.location !== null)
				await this.#moveSession(row.body.session, place.path, board.location, root);
			if (keeps) {
				// Work given up isn't work thrown away: it stays on its branch, and going on with the card finds it there.
				const work = state.dirty.length > 0 || state.ahead > 0;
				if (state.dirty.length > 0) await saveWork(run, place);
				await removeWorktree(run, repo, place, { tip: state.tip, keepBranch: work });
				if (work) left = `Its work is on the branch ${place.branch}.`;
			} else await removeWorktree(run, repo, place, { tip: row.inner.landedTip });
		}
		if (board.config.archiveSessions && row.body.session !== null)
			await this.#archiveSession(row.body.session, board.workspace, root);
		await changeCard(
			store,
			at,
			() => ({
				body: {
					job: null,
					problem: null,
					worktree: "",
					...(closed && left !== "" ? {} : { branch: "" }),
				},
				entries: left === "" ? [] : [event(left)],
			}),
			root,
		);
	}

	async #archive(row: StoredCard, board: StoredBoard, store: Store, root: Root): Promise<void> {
		const at = keyOf(row);
		const { session } = row.body;
		if (session !== null) {
			await (await root.get(SessionControl, { session })).stop({}, root).catch(() => undefined);
			await this.#idle(session, store, at, root);
		}
		const ground = await this.#ground(row, board, root);
		let left = "";
		if (ground !== undefined) {
			const { run, repo, place } = ground;
			const work = row.body.job?.work;
			const state = await workState(run, repo, place, row.inner.landedTip);
			if ((state.dirty.length > 0 || state.ahead > 0) && work === undefined) {
				const what = [
					...(state.ahead > 0 ? [`${state.ahead} commit${state.ahead === 1 ? "" : "s"}`] : []),
					...(state.dirty.length > 0
						? [`${state.dirty.length} uncommitted file${state.dirty.length === 1 ? "" : "s"}`]
						: []),
				].join(" and ");
				throw new GitProblem(`This card has work that never landed: ${what} on ${place.branch}.`);
			}
			await this.#step(store, at, "removing", root);
			if (work === "keep" && state.dirty.length > 0) await saveWork(run, place);
			// A closed card's session left the worktree when that went.
			if (session !== null && place.path !== "" && board.location !== null)
				await this.#moveSession(session, place.path, board.location, root);
			const keepBranch = work === "keep";
			await removeWorktree(run, repo, place, { tip: state.tip, force: work === "discard", keepBranch });
			if (keepBranch) left = ` Its work is on the branch ${place.branch}.`;
			else if (work === "discard" && state.tip !== "") left = ` Its last commit was ${state.tip}.`;
		}
		if (session !== null) await this.#archiveSession(session, board.workspace, root);
		await changeCard(
			store,
			at,
			() => ({
				body: { archived: true, job: null, problem: null, worktree: "", branch: "", asking: false, progress: "" },
				inner: { waiting: false, request: "", approved: "" },
				entries: [event(`Archived.${left}`)],
			}),
			root,
		);
	}

	// ------------------------------------------------------------ sessions

	/** Waits until the session's agents work no more. */
	async #idle(session: SessionId | null, store: Store, at: At, root: Root): Promise<void> {
		if (session === null) return;
		for (;;) {
			const facts = await this.#facts([session], root);
			if ((facts.get(session)?.busy ?? 0) === 0) return;
			await this.#step(store, at, "waiting", root);
			await sleep(LOOK_MS, root);
		}
	}

	async #facts(sessions: readonly SessionId[], root: Root): Promise<Map<SessionId, SessionSummary>> {
		const things = await root.get(Things, {});
		const rows = await things.factsOf({ rows: [...sessions] }, root);
		// The sessions plugin publishes its rows' summaries in this shape.
		return new Map(
			rows.flatMap(({ row, summary }) => (summary === null ? [] : [[row as SessionId, summary as SessionSummary]])),
		);
	}

	/** Moves whoever of `session` works in `from` to the board's folder. */
	async #moveSession(
		session: SessionId,
		from: string,
		to: NonNullable<StoredBoard["location"]>,
		root: Root,
	): Promise<void> {
		const things = await root.get(Things, {});
		const [state] = await things.archivedOf({ workspaces: [session] }, root);
		if (state === undefined || state.archived) return;
		const list = await root.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const [row] = (await until(list.list, (now) => now.rows.length > 0, root)).rows;
		const thing = row === undefined ? undefined : idOf(AgentKind, row);
		if (thing === undefined) return;
		const agent = await root.get(AgentKind.contract, { workspace: session, thing });
		const configure = withTicks(agent, "configure");
		if (configure === undefined) return;
		const main = await until(agent.main, (key) => key !== null, root);
		if (main === null) return;
		const inside = (folder: string) => folder === from || folder.startsWith(`${from}/`);
		const settings = await until(agent.settings, () => true, root);
		for (const setting of settings.rows)
			if (setting.conversation !== main && setting.location && inside(setting.location.folder))
				await configure.moveLocation({ conversation: setting.conversation, location: null }, root);
		await configure.moveLocation({ conversation: main, location: to }, root);
	}

	async #archiveSession(session: SessionId, parent: WorkspaceId, root: Root): Promise<void> {
		const move = withTicks(await root.get(Workspace, { workspace: parent }), "move");
		await move?.archiveWorkspace({ workspace: session, archived: true }, root);
	}

	/** Follows the cards' sessions: running or not, asking or not, and agents that stop without a word. */
	async look(): Promise<never> {
		let swept = 0;
		for (;;) {
			try {
				await this.#asServer((root) => this.#look(root), this.#life);
				await this.#asServer((root) => this.#tellRuns(root), this.#life);
				if (Date.now() - swept > 60 * 60 * 1000) {
					swept = Date.now();
					await this.#asServer(async (root) => {
						const store = await root.get(BoardStore, {});
						const before = (Date.now() - LOOSE_MS) as ReturnType<typeof epochNow>;
						await this.#box.remove(await store.dropLoose({ before }, root));
					}, this.#life);
				}
			} catch (error) {
				this.#report("following sessions", error);
			}
			await sleep(LOOK_MS, this.#life);
		}
	}

	/**
	 * Counts what cards changed: each time their agent stops, and once for landed ones counted never. Reading a
	 * worktree takes git a moment, so it is one card after the other and nothing waits for it.
	 */
	#count(): void {
		for (const { board, card, body, inner } of this.#cards) {
			if (body.archived || body.job !== null) continue;
			const landed = body.stage === "done" ? body.landed : null;
			if (landed !== null ? this.#known(card) : body.branch === "" || body.stage === "done") continue;
			if (body.run === "busy" && this.#counted.has(card)) continue;
			const now = `${body.run}:${inner.judged}:${body.stage}`;
			if (this.#counted.get(card) === now) continue;
			this.#counted.set(card, now);
			this.#counting = this.#counting
				.then(() =>
					this.#asServer(async (root) => {
						const store = await root.get(BoardStore, {});
						const [row, at] = await Promise.all([
							store.card({ board, card }, root),
							store.board({ board }, root),
						]);
						if (row !== null && at !== null)
							await readChanges(store, await root.get(Things, {}), this.#keep(), row, at, root);
					}, this.#life),
				)
				// Shown when someone opens the changes: a count that fails is no news by itself.
				.catch(() => undefined);
		}
	}

	async #look(root: Root): Promise<void> {
		this.#count();
		const rows = this.#cards.filter((row) => row.body.session !== null && !row.body.archived);
		if (rows.length === 0) return;
		const facts = await this.#facts(
			rows.map((row) => row.body.session!),
			root,
		);
		for (const row of rows) {
			const now = facts.get(row.body.session!);
			if (now === undefined) continue;
			const run = now.busy > 0 ? "busy" : now.run;
			const answered = now.answeredAt > row.inner.judged;
			const { body } = row;
			if (run === "busy") {
				// At work again, whatever was wrong before.
				const cleared = body.problem !== null && ["stalled", "stopped", "agent"].includes(body.problem.kind);
				if (body.run !== run || body.asking || cleared)
					this.#once(row, () => ({ body: { run, asking: false, ...(cleared ? { problem: null } : {}) } }));
				continue;
			}
			// While a job runs, its end decides what comes next: judged right after it, never on what was before.
			if (body.job !== null) continue;
			// An open question stays until its answer starts a run: no need to wake the session to ask again.
			if (body.run === run && !answered) continue;
			if (this.#reacting.has(row.card)) continue;
			await this.#judge(row, run, now, root).catch((error: unknown) =>
				this.#report(`card ${row.card}'s session`, error),
			);
		}
	}

	/** A session stopped working: what that means for its card. */
	async #judge(row: StoredCard, run: Card["run"], facts: SessionSummary, root: Root): Promise<void> {
		const working = row.body.stage === "working";
		const asking =
			run === "idle" && working
				? await (await root.get(CardAgent, { session: row.body.session! })).asking({}, root)
				: false;
		await changeCard(
			await root.get(BoardStore, {}),
			keyOf(row),
			({ body, inner }) => {
				// Something happened since the session was asked: the next look judges the card as it is then.
				if (body.job !== null || (body.stage === "working") !== working) return undefined;
				const base = { run, asking };
				const judged = Math.max(inner.judged, facts.answeredAt);
				if (!working || body.archived) {
					if (body.run === run && body.asking === asking && inner.judged === judged) return undefined;
					return { body: base, inner: { judged } };
				}
				if (run === "failed")
					return {
						body: { ...base, problem: problem("agent", failure(facts.reason)) },
						inner: { judged },
					};
				if (run === "stopped")
					return {
						body: { ...base, problem: problem("stopped", "Someone stopped the agent.") },
						inner: { judged },
					};
				const quiet = asking || inner.waiting || facts.answeredAt <= inner.judged;
				if (quiet) {
					if (body.run === run && body.asking === asking && inner.judged === judged) return undefined;
					return { body: base, inner: { judged } };
				}
				if (!inner.reminded)
					return {
						body: base,
						inner: { judged, reminded: true },
						entries: [entry(BOARD, "event", REMINDER, "pending")],
					};
				return {
					body: {
						...base,
						problem: problem("stalled", "The agent stopped without offering the card or asking for anything."),
					},
					inner: { judged },
				};
			},
			root,
		);
	}

	// ------------------------------------------------------------ words and reviews

	/** Delivers pending entries to their cards' agents, in order per card. */
	deliver(rows: readonly { readonly board: BoardId; readonly card: CardId; readonly id: string }[]): void {
		for (const { board, card } of rows) {
			if (this.#deliveries.has(card)) continue;
			const done = this.#asServer((root) => this.#deliver({ board, card }, root), this.#life)
				.catch((error: unknown) => this.#report(`delivering to card ${card}`, error))
				.finally(() => {
					this.#deliveries.delete(card);
				});
			this.#deliveries.set(card, done);
		}
	}

	async #deliver(at: At, root: Root): Promise<void> {
		const store = await root.get(BoardStore, {});
		for (;;) {
			const pending = (await store.entries(at, root)).filter((each) => each.delivery === "pending");
			const [next] = pending;
			if (next === undefined) return;
			const row = await store.card(at, root);
			const session = row?.body.session ?? null;
			if (row === null || session === null) {
				// Before the start: part of the assignment.
				await store.delivered({ ...at, id: next.id }, root);
				continue;
			}
			const files = (await store.files(at, root)).filter((file) => file.entry === next.id);
			const leads = (await store.orchestrator({ board: at.board }, root)).session;
			const listed = files.map((file) => `- ${file.name} (attachment ${file.id}, ${file.mime})`).join("\n");
			const agent = await root.get(CardAgent, { session });
			await agent.say(
				{
					board: at.board,
					author: authorOf(next.author, leads),
					text: listed === "" ? next.text : `${next.text}\n\nAttached to card ${at.card}:\n${listed}`,
					pictures: picturesOf(files),
					requestId: `entry:${next.id}`,
				},
				root,
			);
			await store.delivered({ ...at, id: next.id }, root);
		}
	}

	/** Follows a review request until it settles; withdraws it once its card moved on without it. */
	#followReview(row: StoredCard, request: string): void {
		const stop = new AbortController();
		this.#reviews.set(request, stop);
		const ctx = withAbortSignal(stop.signal, this.#life);
		const at = keyOf(row);
		void this.#asServer(async (root) => {
			const ref = await root.get(RequestOutcomeOf, { request: request as RequestId });
			const outcome = await until(ref.outcome, (now) => now.kind !== "open", root);
			const board = await (await root.get(BoardStore, {})).board({ board: at.board }, root);
			if (board === null) return;
			const store = await root.get(BoardStore, {});
			// Comments the person wrote on lines go along with their answer.
			const answered = outcome.kind === "resolved" ? outcome.answers[0]?.person : undefined;
			const mine = (await store.notesNow(at, root)).filter(
				(note) => !note.sent && note.author.kind === "person" && note.author.person === answered,
			);
			const after = await changeCard(
				store,
				at,
				(now) => {
					if (now.inner.request !== request) return undefined;
					if (now.body.stage !== "review" || now.body.job !== null) return { inner: { request: "" } };
					if (outcome.kind === "resolved") {
						const answer = outcome.result as { land: true } | { land: false; text: string };
						const who = outcome.answers[0];
						const by = { kind: "person" as const, person: who!.person, name: who?.name ?? "Someone" };
						if (answer.land)
							return {
								body: { job: newJob("land"), problem: null },
								inner: { request: "", landedBy: by.name, approved: "" },
							};
						return {
							body: { ...moved(now.body, board.statuses, "working"), problem: null },
							inner: { request: "", reminded: false },
							entries: [entry(by, "comment", withNotes(answer.text, mine), "pending")],
						};
					}
					if (outcome.kind === "declined")
						return {
							body: { ...moved(now.body, board.statuses, "working"), problem: null },
							inner: { request: "", reminded: false },
							entries: [
								entry(
									{ kind: "person", person: outcome.by, name: outcome.name ?? "Someone" },
									"comment",
									outcome.why ?? "Not like this. Ask what should change.",
									"pending",
								),
							],
						};
					// Expired or closed: the card stays in review, and in To do.
					return { inner: { request: "" } };
				},
				root,
			);
			if (after.body.stage === "working" && mine.length > 0)
				await store.sentNotes({ ...at, ids: mine.map((note) => note.id) }, root);
		}, ctx).catch((error: unknown) => {
			if (ctx.abortSignal?.aborted !== true) this.#report("a review", error);
		});
	}
}

/** The files an agent gets as pictures. */
function picturesOf(files: readonly CardFile[]) {
	return files.filter((file) => IMAGE_TYPES.includes(file.mime)).map(({ id, name, mime }) => ({ id, name, mime }));
}

const THE_BOARD: InputAuthor = { kind: "plugin", plugin: boardPlugin.name, name: "Kanban board" };

/** Who a card's agent reads an entry as: people under the board's name, as they wrote on the card. */
function authorOf(author: Entry["author"], leads: SessionId | null): InputAuthor {
	const named = (name: string): InputAuthor => ({ ...THE_BOARD, name }) as InputAuthor;
	if (author.kind === "person") return named(`${author.name} on the card`);
	if (author.kind === "board") return THE_BOARD;
	return named(author.session === leads ? "The board's orchestrator" : "Another agent on the card");
}

function keyOf({ board, card }: At): At {
	return { board, card };
}

export function newJob(kind: Job["kind"], work?: Job["work"]): Job {
	return { kind, step: "queued", since: epochNow(), ...(work === undefined ? {} : { work }) };
}

/** Why an agent's run failed, for people. */
function failure(reason: string | undefined): string {
	if (reason === "no_model")
		return "The agent has no model. Choose one in the project's session defaults for new cards, or in this card's session, then retry.";
	return `The agent's run failed${reason === undefined ? "" : ` (${reason})`}. Its session says more.`;
}

function wordsOf(error: unknown): Problem["text"] {
	return error instanceof Error ? error.message : String(error);
}

/** Rejects once `ctx` ends. */
function aborted(ctx: Context): Promise<never> {
	return new Promise((_resolve, reject) => {
		const signal = ctx.abortSignal;
		if (signal?.aborted) reject(signal.reason);
		signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
	});
}

function sleep(ms: number, ctx: Context): Promise<void> {
	return new Promise((resolve, reject) => {
		const signal = ctx.abortSignal;
		if (signal?.aborted) return reject(signal.reason);
		const end = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", end);
			resolve();
		}, ms);
		signal?.addEventListener("abort", end, { once: true });
	});
}
