// The tools of every agent near a board: cards, their files, and reporting on the agent's own card.

import {
	arr,
	bool,
	lastName,
	obj,
	opt,
	type SessionId,
	SessionRequests,
	SessionRequestWrites,
	str,
	until,
	type WorkspaceId,
	WorkspaceId as WorkspaceIdSchema,
} from "@earendil-works/pi-roam/v1";
import { chord, type ExecutionEnv, raiseAsAgents } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	MAKER_NOTE,
	makeAsAgents,
	type SessionObjects,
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
} from "../contract.ts";
import {
	type Board,
	board,
	CARD_FROM,
	downloaded,
	FROM,
	OWN,
	oneCard,
	PICTURE_MAX,
	type Root,
	read,
	work,
	write,
} from "./access.ts";

export function make(here: SessionObjects["here"]) {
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

export function cards() {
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

export function card() {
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

export function create() {
	return defineTool({
		name: "create",
		description: `Makes cards, all or none (${FROM}). Each says when it begins (\`begin\`). Answers their ids in order.`,
		parameters: obj({ ...board, cards: arr(NewCard, { min: 1, max: 50 }) }),
		structuredOutputSchema: obj({ cards: arr(CardId) }),
		execute: async ({ board: id, cards: made }, _api, context) =>
			answered({ cards: await chord(async (ctx) => (await write(id, ctx)).create({ cards: made }, ctx), context) }),
	});
}

export function edit() {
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

export function start() {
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

export function comment() {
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

export function attach() {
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

export function attachment() {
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

export function progress() {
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

export function ready() {
	return defineTool({
		name: "ready",
		description:
			`Offers your card for review once your work is committed (${FROM}): \`summary\` says what changed and how you tested ` +
			`it, \`screenshots\` are files that show it. A person lands it or tells you what to change; you hear only the latter. ` +
			`A card a person approved before a merge conflict lands without asking again. ${OWN}`,
		parameters: obj({ ...oneCard, summary: Summary, screenshots: opt(Paths) }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, summary, screenshots }, api, context) => {
			const { files, now, session, approved } = await chord(async (ctx) => {
				const target = await work(id, ctx);
				await target.checkReady({ card: which }, ctx);
				const files: FileId[] = [];
				const upload = (screenshots ?? []).length === 0 ? undefined : (await write(id, ctx)).upload;
				for (const path of screenshots ?? []) files.push(await uploaded(upload, api.env, path, ctx));
				const now = (await until(target.cards, () => true, ctx)).find((each) => each.id === which);
				const worker = ctx.principal;
				if (now === undefined || worker?.kind !== "worker") throw new Error("That card no longer exists.");
				await withdrawReviews(worker.session, ctx);
				const approved = await target.approved({ card: which }, ctx);
				return { files, now, session: worker.session, approved };
			}, context);
			if (approved) {
				// Nobody is asked: should the approval have ended just now, the card still waits in review and To do.
				await chord(
					async (ctx) => (await work(id, ctx)).ready({ card: which, summary, files, request: null }, ctx),
					context,
				);
				return answered({});
			}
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

export function block() {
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

export function finish() {
	return defineTool({
		name: "finish",
		description: `Your card is done and there is nothing to land: research, a question answered (${FROM}). \`summary\` is the result. \`keepBranch\`: you committed something that shouldn't be merged (notes, a prototype); it stays on your branch, which the card names. A change the card asked for goes through ready instead. ${OWN}`,
		parameters: obj({ ...oneCard, summary: Summary, keepBranch: opt(bool()) }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, summary, keepBranch }, _api, context) => {
			await chord(async (ctx) => {
				const target = await work(id, ctx);
				await (keepBranch === true ? target.close : target.finish)({ card: which, summary }, ctx);
			}, context);
			return answered({});
		},
	});
}

export function land() {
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
