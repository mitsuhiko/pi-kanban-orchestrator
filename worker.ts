// The plugin in a session: the agents' tools for boards, the prompt section that says which card a session belongs to,
// and `CardAgent`, through which the server puts words and pictures in front of the card's agent.

import {
	agentKind,
	agentTool,
	allow,
	arr,
	bool,
	type Context,
	type Ctx,
	constant,
	contribute,
	defineFacet,
	deny,
	type FacetHost,
	int,
	lastName,
	obj,
	opt,
	type PiRoamPrincipal,
	Question,
	type Reference,
	type SessionId,
	SessionRequests,
	SessionRequestWrites,
	str,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
	WorkspaceId as WorkspaceIdSchema,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId } from "@earendil-works/pi-roam/v1/harness";
import type { MentionTypeName } from "@earendil-works/pi-roam/v1/mentions";
import { chord, type ExecutionEnv, raiseAsAgents, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	MAKER_NOTE,
	makeAsAgents,
	type OpenHarness,
	SessionHarness,
	type SessionObjects,
	SessionSettings,
	thingHarness,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	BoardId,
	BoardKind,
	Card,
	CardChange,
	CardDetail,
	CardId,
	CHUNK,
	FILE_MAX,
	type FileId,
	IMAGE_TYPES,
	NewCard,
	Review,
} from "./contract.ts";
import { orchestratorSection } from "./orchestrator.ts";
import { CardAgent } from "./own.ts";
import { boardPlugin } from "./plugin.ts";
import { cardSection } from "./prompt.ts";

/** Pictures put into one message, and the largest one: the rest are named, and `attachment` opens them. */
const PICTURES = 6;
const PICTURE_MAX = 15 * 1024 * 1024;

type Root = Ctx<PiRoamPrincipal>;
type SettingsNow =
	| { readonly known: true; readonly main: ConversationKey; readonly model: unknown }
	| { readonly known: false }
	| undefined
	| null;
type Board = Reference<typeof BoardKind.contract>;

export default defineFacet((host, self) => {
	serveCardAgent(host);
	contribute(host, boardPlugin.id("section"), (part) => {
		const session = part.registry(WorkerRuntime).value.session;
		thingHarness(part, BoardKind, (things) => {
			const boards = things.flatMap((held) => {
				const cards = held.ref.cards;
				return cards === undefined ? [] : [cards];
			});
			const mine = (): string | undefined => {
				for (const { value } of boards) {
					const card = value.find((each) => each.session === session);
					if (card !== undefined)
						return cardSection(
							card,
							value.filter((each) => card.blockedBy.includes(each.id) && each.stage !== "done"),
						);
				}
				return undefined;
			};
			/** What the orchestrator goes by, in every request: its memory is the board, not the conversation. */
			const leading = (): string | undefined => {
				for (const { ref, thing } of things) {
					const { orchestrator, cards, runs, info } = ref;
					if (orchestrator?.value.session !== session || cards === undefined) continue;
					return orchestratorSection({
						board: thing,
						guide: orchestrator.value.guide,
						runs: runs?.value ?? [],
						cards: cards.value,
						mayLand: info?.value.config.agentsLand === true,
					});
				}
				return undefined;
			};
			return {
				prompt: [
					{ key: "kanban_card", render: () => mine() },
					{ key: "kanban_orchestrator", render: () => leading() },
				],
			};
		});
	});
	thingTools(self, BoardKind, {
		description:
			"Kanban boards: plan work as cards people and agents share, start cards (each gets an agent in a git worktree " +
			"of its own), and report on your own card.",
		instructions: INSTRUCTIONS,
		tools: ({ here }) => [
			make(here),
			cards(),
			card(),
			create(),
			edit(),
			start(),
			comment(),
			attach(),
			attachment(),
			progress(),
			ready(),
			block(),
			finish(),
			land(),
			run(),
			sendBack(),
			answer(),
			landFor(),
			note(),
		],
	});
});

const THINGS = agentTool(Workspace.name, "things");
const FROM = `\`board\` from ${THINGS}({ kind: "${agentKind(BoardKind.name)}" }), your assignment or a make's answer`;
const CARD_FROM = "`card` is a card's id, from cards or create";
const OWN = "Only for the card your session belongs to.";

const INSTRUCTIONS = `A board has four stages: backlog, working, review, done. A started card gets a session of its own whose agent works in a git worktree on a branch; people look at what it offers and land it.

To split up work, make several cards in one create call. Say in each description everything its agent needs: it reads the card, not your conversation. Use blockedBy for real dependencies only (\`#1\` is the first card of the same call); a card starts from what its blockers landed. begin is \`now\`, \`when-unblocked\` or \`backlog\` (a person decides): choose \`now\` only for work you were asked to get done. The board lets only a few agents work at once and queues the rest by itself, so never wait for a place or start cards in portions.

On your own card: progress while you work, attach and ready when it can be landed, block when other cards must be done first, finish when there is nothing to land. Always end by one of ready, block, finish or by asking a person.`;

const board = { board: BoardId };
const oneCard = { board: BoardId, card: CardId };

const read = (id: BoardId, ctx: Root) => getThingWith(BoardKind, id, "read", ctx);
const write = (id: BoardId, ctx: Root) => getThingWith(BoardKind, id, "write", ctx);
const work = (id: BoardId, ctx: Root) => getThingWith(BoardKind, id, "work", ctx);

function make(here: SessionObjects["here"]) {
	return defineTool({
		name: "make",
		description: `Makes the board of a place (${WORKSPACE_FROM}; one per place), for the repository in \`folder\` (a full path; left out: cards get sessions but no worktrees). Answers \`{ board }\`. ${MAKER_NOTE}`,
		parameters: obj({
			workspace: opt(WorkspaceIdSchema),
			name: str({ min: 1, max: 200 }),
			location: opt(obj({ machine: str({ min: 1 }), folder: str({ min: 1 }) })),
		}),
		structuredOutputSchema: obj({ board: BoardId }),
		execute: async ({ workspace, name, location }, _api, context) =>
			answered({
				board: await chord(
					(ctx) =>
						makeAsAgents(
							here,
							workspace as WorkspaceId | undefined,
							BoardKind,
							{ name, input: location === undefined ? {} : { location: location as never } },
							ctx,
						),
					context,
				),
			}),
	});
}

function cards() {
	return defineTool({
		name: "cards",
		description: `Lists a board's cards (${FROM}), archived ones left out. Answers \`{ cards }\`.`,
		parameters: obj(board),
		structuredOutputSchema: obj({ cards: arr(Card) }),
		replay: "safe",
		execute: async ({ board: id }, _api, context) =>
			answered({
				cards: await chord(async (ctx) => {
					const all = await until((await read(id, ctx)).cards, () => true, ctx);
					return all.filter((each) => !each.archived);
				}, context),
			}),
	});
}

function card() {
	return defineTool({
		name: "card",
		description: `Reads a card's description, thread and attachments (${FROM}; ${CARD_FROM}).`,
		parameters: obj(oneCard),
		structuredOutputSchema: CardDetail,
		replay: "safe",
		execute: async ({ board: id, card: which }, _api, context) =>
			answered(await chord(async (ctx) => (await read(id, ctx)).card({ card: which }, ctx), context)),
	});
}

function create() {
	return defineTool({
		name: "create",
		description: `Makes cards, all or none (${FROM}). Each says when it begins (\`begin\`). Answers their ids in order.`,
		parameters: obj({ ...board, cards: arr(NewCard, { min: 1, max: 50 }) }),
		structuredOutputSchema: obj({ cards: arr(CardId) }),
		execute: async ({ board: id, cards: made }, _api, context) =>
			answered({ cards: await chord(async (ctx) => (await write(id, ctx)).create({ cards: made }, ctx), context) }),
	});
}

function edit() {
	return defineTool({
		name: "edit",
		description: `Changes a card's title, description, labels or blockers (${FROM}; ${CARD_FROM}); what you leave out stays.`,
		parameters: obj({ ...oneCard, change: CardChange }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, change }, _api, context) => {
			await chord(async (ctx) => (await write(id, ctx)).change({ card: which, change }, ctx), context);
			return answered({});
		},
	});
}

function start() {
	return defineTool({
		name: "start",
		description: `Starts a card: an agent of its own begins to work on it, or the card is queued until the board has room (it limits how many work at once) (${FROM}; ${CARD_FROM}).`,
		parameters: obj(oneCard),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which }, _api, context) => {
			await chord(async (ctx) => (await write(id, ctx)).start({ card: which }, ctx), context);
			return answered({});
		},
	});
}

function comment() {
	return defineTool({
		name: "comment",
		description:
			`Writes a comment on a card (${FROM}; ${CARD_FROM}): decisions and findings worth keeping, not progress. ` +
			"`toAgent`: also put it in front of that card's agent; use it only when the agent must act on it.",
		parameters: obj({ ...oneCard, text: str({ min: 1, max: 50_000 }), toAgent: opt(bool()) }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, text, toAgent }, _api, context) => {
			await chord(
				async (ctx) => (await write(id, ctx)).comment({ card: which, text, toAgent: toAgent === true }, ctx),
				context,
			);
			return answered({});
		},
	});
}

/** Reads `path` where the agent works and puts it on the board; its id. */
async function uploaded(
	target: Board["upload"],
	env: ExecutionEnv | undefined,
	path: string,
	ctx: Root,
): Promise<FileId> {
	if (env === undefined) throw new Error("You work on no machine here, so there is no file to attach.");
	const info = await env.fileInfo(path, ctx);
	if (!info.ok) throw new Error(`${path}: ${info.error.message}`);
	if (info.value.size > FILE_MAX) throw new Error(`${path} is larger than 100 MB.`);
	const data = await env.readBinaryFile(path, ctx);
	if (!data.ok) throw new Error(`${path}: ${data.error.message}`);
	if (target === undefined) throw new Error("You may not write to this board.");
	const name = lastName(path);
	const mime = typeOf(name);
	let file: FileId | undefined;
	let offset = 0;
	do {
		const piece = data.value.subarray(offset, offset + CHUNK);
		const done = offset + piece.length >= data.value.length;
		file = await target({ ...(file === undefined ? {} : { file }), name, mime, offset, data: piece, done }, ctx);
		offset += piece.length;
	} while (offset < data.value.length);
	return file;
}

const TYPES: Readonly<Record<string, string>> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	mp4: "video/mp4",
	webm: "video/webm",
	mov: "video/quicktime",
	pdf: "application/pdf",
	txt: "text/plain",
	log: "text/plain",
	md: "text/markdown",
	json: "application/json",
};

function typeOf(name: string): string {
	return TYPES[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

const Paths = arr(str({ min: 1 }), { max: 20 });

function attach() {
	return defineTool({
		name: "attach",
		description: `Attaches files from where you work (\`paths\`) to a card, with a comment (${FROM}; ${CARD_FROM}). Screenshots show on the card.`,
		parameters: obj({ ...oneCard, paths: Paths, text: opt(str({ max: 50_000 })) }),
		structuredOutputSchema: obj({ files: arr(str()) }),
		execute: async ({ board: id, card: which, paths, text }, api, context) =>
			answered({
				files: await chord(async (ctx) => {
					const target = await write(id, ctx);
					const files: FileId[] = [];
					for (const path of paths) files.push(await uploaded(target.upload, api.env, path, ctx));
					await target.comment({ card: which, text: text ?? "", files, toAgent: false }, ctx);
					return files;
				}, context),
			}),
	});
}

/** File `file` of a board, whole. */
async function downloaded(target: Pick<Board, "readFile">, file: string, max: number, ctx: Root) {
	const parts: Uint8Array[] = [];
	let offset = 0;
	for (;;) {
		if (target.readFile === undefined) throw new Error("You may not read this board.");
		const { info, data } = await target.readFile({ file, offset }, ctx);
		if (info.size > max) return { info, data: undefined };
		parts.push(data);
		offset += data.length;
		if (offset >= info.size || data.length === 0) return { info, data: Buffer.concat(parts) };
	}
}

function attachment() {
	return defineTool({
		name: "attachment",
		description:
			`Opens an attachment of a card (${FROM}; \`file\` from card or a message): shows you a picture; anything else is ` +
			"copied to a temporary folder where you work and its path answered.",
		parameters: obj({ ...board, file: str({ min: 1 }) }),
		structuredOutputSchema: obj({ name: str(), path: opt(str()) }),
		execute: async ({ board: id, file }, api, context) => {
			const { info, data } = await chord(
				async (ctx) => downloaded(await read(id, ctx), file, FILE_MAX, ctx),
				context,
			);
			if (data === undefined) throw new Error("The file is too large.");
			if (IMAGE_TYPES.includes(info.mime) && data.length <= PICTURE_MAX)
				return {
					output: [
						{ type: "image" as const, data: data.toString("base64"), mimeType: info.mime },
						{ type: "text" as const, text: info.name },
					],
					structuredOutput: { name: info.name },
				};
			if (api.env === undefined) throw new Error("You work on no machine here, so the file can't be copied.");
			const folder = await api.env.createTempDir("kanban-", context);
			if (!folder.ok) throw folder.error;
			// The name is someone's words: only its last part, and never a hidden or parent folder.
			const path = await api.env.joinPath(
				[folder.value, lastName(info.name).replace(/^\.+/, "") || "file"],
				context,
			);
			if (!path.ok) throw path.error;
			const written = await api.env.writeFile(path.value, data, context);
			if (!written.ok) throw written.error;
			return answered({ name: info.name, path: path.value });
		},
	});
}

function progress() {
	return defineTool({
		name: "progress",
		description: `Says in one short line what you are doing now; people see it on the card (${FROM}). ${OWN}`,
		parameters: obj({ ...oneCard, text: str({ min: 1, max: 200 }) }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, text }, _api, context) => {
			await chord(async (ctx) => (await work(id, ctx)).progress({ card: which, text }, ctx), context);
			return answered({});
		},
	});
}

const Summary = str({ min: 1, max: 20_000 });

/** Closes review requests this session raised before: the new one takes their place. */
async function withdrawReviews(session: SessionId, ctx: Root): Promise<void> {
	const { rows } = await (await ctx.get(SessionRequests, { session })).page({ closed: false, limit: 100 }, ctx);
	const writes = await ctx.get(SessionRequestWrites, { session });
	for (const row of rows) if (row.type === Review.name) await writes.withdraw({ request: row.request }, ctx);
}

function ready() {
	return defineTool({
		name: "ready",
		description:
			`Offers your card for review once your work is committed (${FROM}): \`summary\` says what changed and how you tested ` +
			`it, \`screenshots\` are files that show it. A person lands it or tells you what to change; you hear only the latter. ${OWN}`,
		parameters: obj({ ...oneCard, summary: Summary, screenshots: opt(Paths) }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, summary, screenshots }, api, context) => {
			const { files, now, session } = await chord(async (ctx) => {
				const target = await work(id, ctx);
				await target.checkReady({ card: which }, ctx);
				const files: FileId[] = [];
				const upload = (screenshots ?? []).length === 0 ? undefined : (await write(id, ctx)).upload;
				for (const path of screenshots ?? []) files.push(await uploaded(upload, api.env, path, ctx));
				const now = (await until(target.cards, () => true, ctx)).find((each) => each.id === which);
				const worker = ctx.principal;
				if (now === undefined || worker?.kind !== "worker") throw new Error("That card no longer exists.");
				await withdrawReviews(worker.session, ctx);
				return { files, now, session: worker.session };
			}, context);
			const raised = await raiseAsAgents(
				Review,
				{
					input: { board: id, card: which, number: now.number, title: now.title, summary },
					why: "The agent offers its work for review.",
				},
				context,
			);
			try {
				await chord(
					async (ctx) =>
						(await work(id, ctx)).ready({ card: which, summary, files, request: raised.request }, ctx),
					context,
				);
			} catch (error) {
				// Nobody is asked about a card that wasn't offered.
				await chord(async (ctx) => withdrawReviews(session, ctx), context);
				throw error;
			}
			return answered({});
		},
	});
}

function block() {
	return defineTool({
		name: "block",
		description: `Your card has to wait for other cards (\`on\`, their ids; ${FROM}). Then end your turn: you are woken once they are done. ${OWN}`,
		parameters: obj({ ...oneCard, on: arr(CardId, { min: 1, max: 50 }) }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, on }, _api, context) => {
			await chord(async (ctx) => (await work(id, ctx)).block({ card: which, on }, ctx), context);
			return answered({});
		},
	});
}

function finish() {
	return defineTool({
		name: "finish",
		description: `Your card is done and there is nothing to land: research, a question answered (${FROM}). \`summary\` is the result. ${OWN}`,
		parameters: obj({ ...oneCard, summary: Summary }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, summary }, _api, context) => {
			await chord(async (ctx) => (await work(id, ctx)).finish({ card: which, summary }, ctx), context);
			return answered({});
		},
	});
}

function land() {
	return defineTool({
		name: "land",
		description: `Lands your card without a review, on boards that allow it (${FROM}); elsewhere use ready. It happens once your turn ends. ${OWN}`,
		parameters: obj({ ...oneCard, summary: Summary }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, summary }, _api, context) => {
			await chord(async (ctx) => (await work(id, ctx)).agentLand({ card: which, summary }, ctx), context);
			return answered({});
		},
	});
}

/** How long a new session may take to get its model, and how often to look. */
const MODEL_MS = 15_000;
const MODEL_LOOK_MS = 100;

/**
 * Waits until the session's agent has its model: a session made a moment ago may be ready before its providers' models
 * arrived, and a message placed then fails with `no_model`. One that gets none goes on, so the failure is said.
 */
async function modelled(open: OpenHarness, settings: SettingsNow, ctx: Context): Promise<void> {
	if (settings?.known !== true || settings.model === null) return;
	const conversation = await open.durable.conversation(conversationId(settings.main), ctx);
	const end = Date.now() + MODEL_MS;
	while (conversation !== undefined && (await conversation.agent(ctx)).model === undefined && Date.now() < end)
		await new Promise((resolve) => setTimeout(resolve, MODEL_LOOK_MS));
}

const LEADS = "Only for the board's orchestrator.";

function run() {
	return defineTool({
		name: "run",
		description:
			`Works through cards towards a goal (${FROM}): queues those not started; the board starts them, a few at once, in ` +
			"the order of their column. End your turn after it: you are told when cards are offered, ask, fail or are done, " +
			`and once all are. \`goal\` is what you check the results against. Answers \`{ run }\`. ${LEADS}`,
		parameters: obj({
			...board,
			title: str({ min: 1, max: 200 }),
			goal: str({ max: 10_000 }),
			cards: arr(CardId, { min: 1, max: 500 }),
		}),
		structuredOutputSchema: obj({ run: str() }),
		execute: async ({ board: id, ...args }, _api, context) =>
			answered({ run: await chord(async (ctx) => (await work(id, ctx)).startRun(args, ctx), context) }),
	});
}

function sendBack() {
	return defineTool({
		name: "send-back",
		description: `Sends a card in review back to its agent with what to change (${FROM}; ${CARD_FROM}). ${LEADS}`,
		parameters: obj({ ...oneCard, text: str({ min: 1, max: 50_000 }) }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, text }, _api, context) => {
			await chord(async (ctx) => (await write(id, ctx)).requestChanges({ card: which, text }, ctx), context);
			return answered({});
		},
	});
}

function note() {
	return defineTool({
		name: "note",
		description:
			`Leaves a comment on lines \`line\` to \`endLine\` of a card's file as it is in its worktree now (${FROM}; ${CARD_FROM}; ` +
			"`path` from the repository's top). People see it beside the change. It goes to the card's agent with your next " +
			"`send-back` or `comment` to it.",
		parameters: obj({
			...oneCard,
			path: str({ min: 1, max: 4_000 }),
			line: int({ min: 1 }),
			endLine: opt(int({ min: 1 })),
			text: str({ min: 1, max: 8_000 }),
		}),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, path, line, endLine, text }, _api, context) => {
			await chord(
				async (ctx) =>
					(await write(id, ctx)).note(
						{ card: which, id: uuidv7(), path, side: "new", line, endLine: endLine ?? line, text },
						ctx,
					),
				context,
			);
			return answered({});
		},
	});
}

function answer() {
	return defineTool({
		name: "answer",
		description:
			`Answers what a card's agent asked, in a person's stead (${FROM}; ${CARD_FROM}): the open question is taken back ` +
			`from them. Leave it to them when your instructions say so or you aren't sure. ${LEADS}`,
		parameters: obj({ ...oneCard, text: str({ min: 1, max: 50_000 }) }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, text }, _api, context) => {
			await chord(async (ctx) => (await work(id, ctx)).answer({ card: which, text }, ctx), context);
			return answered({});
		},
	});
}

function landFor() {
	return defineTool({
		name: "land-card",
		description: `Lands a card in review, on boards that let agents land (${FROM}; ${CARD_FROM}); elsewhere a person does. ${LEADS}`,
		parameters: obj(oneCard),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which }, _api, context) => {
			await chord(async (ctx) => (await work(id, ctx)).landFor({ card: which }, ctx), context);
			return answered({});
		},
	});
}

/** The mention a picture in a message is placed as. */
const PICTURE = boardPlugin.id("picture") as unknown as MentionTypeName;

function serveCardAgent(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		CardAgent,
		({ session }, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const runtime = self.registry(WorkerRuntime);
			const settings = self.registry(SessionSettings);
			return {
				say: async ({ board: id, author, text, pictures, requestId }, ctx) => {
					const open = (await until(harness, (value) => value !== undefined, ctx))!;
					await open.ready(ctx);
					await modelled(open, settings.value, ctx);
					await open.submit(
						undefined,
						{
							text,
							requestId,
							author,
							whenBusy: "steer",
							mentions: async (_deadline, context) => ({
								text,
								mentions: await runtime.value.host.root(async (root) => {
									const shown = [];
									if (pictures.length > 0) {
										const target = await root.get(BoardKind.contract, { workspace: session, thing: id });
										for (const picture of pictures.slice(0, PICTURES)) {
											// One that can't be read is still named in the text.
											const got = await downloaded(target, picture.id, PICTURE_MAX, root).catch(
												() => undefined,
											);
											if (got?.data === undefined) continue;
											shown.push({
												mention: {
													type: PICTURE,
													subject: { file: picture.id },
													label: picture.name,
													at: 0,
													end: 0,
													outcome: "expanded" as const,
												},
												content: [
													{ type: "text" as const, text: `Attachment ${picture.name}:` },
													{
														type: "image" as const,
														data: got.data.toString("base64"),
														mimeType: picture.mime,
													},
												],
											});
										}
									}
									return shown;
								}, context),
							}),
						},
						ctx,
					);
					return null;
				},
				asking: (_args, ctx) =>
					runtime.value.host.root(async (root) => {
						const requests = await root.get(SessionRequests, { session });
						return (await requests.page({ closed: false, limit: 1 }, root)).rows.length > 0;
					}, ctx),
				dropQuestions: (_args, ctx) =>
					runtime.value.host.root(async (root) => {
						const { rows } = await (await root.get(SessionRequests, { session })).page(
							{ closed: false, limit: 100 },
							root,
						);
						const writes = await root.get(SessionRequestWrites, { session });
						for (const row of rows)
							if (row.type === Question.name) await writes.withdraw({ request: row.request }, root);
						return null;
					}, ctx),
				withdraw: ({ request }, ctx) =>
					runtime.value.host.root(async (root) => {
						await (await root.get(SessionRequestWrites, { session })).withdraw({ request }, root);
						return null;
					}, ctx),
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "server" ? allow({}) : deny("kanbanestrator: the server only")),
		},
	);
}
