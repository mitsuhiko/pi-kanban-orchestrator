// Everything the boards keep: a row per board, card, thread entry and file. It checks no caller: the kind and the engine
// do. Changing a card goes through `changeCard`: it reads the row, applies a pure change and writes it only if nobody
// wrote meanwhile (`rev`), so a person's edit, an agent's report and the engine's steps never undo each other.

import {
	and,
	arr,
	bool,
	type Context,
	EpochMs,
	epochNow,
	eq,
	evolveTable,
	type FacetHost,
	int,
	invalid,
	json,
	method,
	nullable,
	obj,
	PersonId,
	type PiRoamPrincipal,
	queries,
	query,
	type Reference,
	SessionId,
	type Static,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Location } from "@earendil-works/pi-roam/v1/harness";
import {
	AT_ONCE,
	BoardId,
	Card,
	CardFile,
	CardId,
	Config,
	Entry,
	FIRST_CONFIG,
	FIRST_STATUSES,
	Status,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { boardPlugin } from "./plugin.ts";

/** What a card keeps that the board's list doesn't show. */
const Inner = obj({
	description: str(),
	/** The commit its branch was at when it landed. */
	landedTip: str(),
	/** The repository's shared folder: what landings queue by. */
	repo: str(),
	/** The base decided at its start. */
	base: str(),
	/** The open review request (`""`: none). */
	request: str(),
	/** Who said to land it last: pull requests and merges name them. */
	landedBy: str(),
	/** The newest answer of its session the engine has judged. */
	judged: int({ min: 0 }),
	/** Whether the agent was reminded since it last reported. */
	reminded: bool(),
	/** Its agent stopped to wait for `blockedBy`. */
	waiting: bool(),
});
type Inner = Static<typeof Inner>;
const FIRST_INNER: Inner = {
	description: "",
	landedTip: "",
	repo: "",
	base: "",
	request: "",
	landedBy: "",
	judged: 0,
	reminded: false,
	waiting: false,
};

export const StoredCard = obj({ board: BoardId, card: CardId, rev: int(), body: Card, inner: Inner });
export type StoredCard = Static<typeof StoredCard>;

export const StoredBoard = obj({
	board: BoardId,
	workspace: WorkspaceId,
	owner: PersonId,
	location: nullable(Location),
	config: Config,
	statuses: arr(Status),
	numbered: int(),
	/** How many of its agents work at once. */
	atOnce: int(),
});
export type StoredBoard = Static<typeof StoredBoard>;

const StoredEntry = obj({ board: BoardId, card: CardId, id: str(), pending: bool(), entry: Entry });
export type StoredEntry = Static<typeof StoredEntry>;

/** `card` `""`: uploaded, not on a card yet. */
const StoredFile = obj({ id: str(), board: BoardId, card: str(), complete: bool(), at: EpochMs, file: CardFile });
export type StoredFile = Static<typeof StoredFile>;

const oneCard = { board: BoardId, card: CardId };

export const BoardStore = boardPlugin.local("store", {
	version: 2,
	params: {},
	members: {
		boards: queries(StoredBoard, { all: obj({}), one: obj({ board: BoardId }) }),
		cards: queries(StoredCard, { ofBoard: obj({ board: BoardId }), all: obj({}) }),
		/** Entries on their way to an agent, oldest first. */
		outbox: queries(StoredEntry, { pending: obj({}) }),

		addBoard: method(
			obj({ board: BoardId, workspace: WorkspaceId, owner: PersonId, location: nullable(Location) }),
			bool(),
		),
		board: method(obj({ board: BoardId }), nullable(StoredBoard)),
		putBoard: method(StoredBoard),
		setAtOnce: method(obj({ board: BoardId, atOnce: int() })),
		removeBoard: method(obj({ board: BoardId }), arr(str())),

		card: method(obj(oneCard), nullable(StoredCard)),
		/** Every card of one board now. */
		cardsNow: method(obj({ board: BoardId }), arr(StoredCard)),
		cardOfSession: method(obj({ session: SessionId }), nullable(StoredCard)),
		/** New cards, numbered in order, with their first files. */
		addCards: method(obj({ board: BoardId, cards: arr(obj({ body: Card, inner: Inner, files: arr(str()) })) })),
		/** Writes a card if it is still at `rev`, with entries and files in the same commit; whether it did. */
		putCard: method(obj({ card: StoredCard, entries: arr(Entry), files: arr(str()), entryOf: str() }), bool()),
		entries: method(obj(oneCard), arr(Entry)),
		delivered: method(obj({ ...oneCard, id: str() })),

		addFile: method(StoredFile),
		file: method(obj({ id: str() }), nullable(StoredFile)),
		files: method(obj(oneCard), arr(CardFile)),
		/** Counts `bytes` more of a file under way; `complete` ends it. */
		grewFile: method(obj({ id: str(), size: int(), complete: bool() })),
		/** Forgets files no card took since `before`; answers their ids. */
		dropLoose: method(obj({ before: EpochMs }), arr(str())),
	},
});
export type Store = Reference<typeof BoardStore>;

/** Version 1, as 0.1.0 stored it: never changed. */
const BoardsV1 = boardPlugin.table("boards", {
	version: 1,
	columns: {
		board: BoardId,
		workspace: WorkspaceId,
		owner: PersonId,
		location: json(nullable(Location), { version: 1 }),
		config: json(Config, { version: 1 }),
		statuses: json(arr(Status), { version: 1 }),
		numbered: int(),
	},
	key: ["board"],
});

const Boards = evolveTable(BoardsV1, (t) => t.add("atOnce", int({ default: AT_ONCE })));

const Cards = boardPlugin.table("cards", {
	version: 1,
	columns: {
		board: BoardId,
		card: str(),
		session: str(),
		rev: int(),
		body: json(Card, { version: 1 }),
		inner: json(Inner, { version: 1 }),
	},
	key: ["board", "card"],
	indexes: { by_session: ["session", "board", "card"] },
});

const Entries = boardPlugin.table("entries", {
	version: 1,
	columns: { board: BoardId, card: str(), id: str(), pending: bool(), entry: json(Entry, { version: 1 }) },
	key: ["board", "card", "id"],
	indexes: { by_pending: ["pending", "id", "board", "card"] },
});

const Files = boardPlugin.table("files", {
	version: 1,
	columns: {
		id: str(),
		board: BoardId,
		card: str(),
		complete: bool(),
		at: EpochMs,
		file: json(CardFile, { version: 1 }),
	},
	key: ["id"],
	indexes: { by_card: ["board", "card", "at", "id"], by_loose: ["card", "at", "id"] },
});

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(BoardStore, (_params, self) => {
		const boards = self.table(Boards);
		const cards = self.table(Cards);
		const entries = self.table(Entries);
		const files = self.table(Files);
		const cardRow = ({ session: _session, ...row }: { session: string } & StoredCard): StoredCard => row;
		return {
			boards: self.queries(
				boards,
				{
					map: (row) => row,
					reads: ["board", "workspace", "owner", "location", "config", "statuses", "numbered", "atOnce"],
				},
				{
					all: (_args: Record<string, never>) => query(Boards),
					one: ({ board }: { board: BoardId }) => query(Boards).where((row) => eq(row.board, board)),
				},
			),
			cards: self.queries(
				cards,
				{
					map: ({ board, card, rev, body, inner }) => ({ board, card, rev, body, inner }),
					reads: ["board", "card", "rev", "body", "inner"],
				},
				{
					ofBoard: ({ board }: { board: BoardId }) => query(Cards).where((row) => eq(row.board, board)),
					all: (_args: Record<string, never>) => query(Cards),
				},
			),
			outbox: self.queries(
				entries,
				{ map: (row) => row, reads: ["board", "card", "id", "pending", "entry"] },
				{
					// Index by_pending.
					pending: (_args: Record<string, never>) =>
						query(Entries)
							.where((row) => eq(row.pending, true))
							.orderBy((row) => row.id, "asc"),
				},
			),

			addBoard: ({ board, workspace, owner, location }, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(boards, { board })) !== undefined) return true;
					for await (const row of tx.rows(boards, query(Boards))) if (row.workspace === workspace) return false;
					tx.put(boards, {
						board,
						workspace,
						owner,
						location,
						config: FIRST_CONFIG,
						statuses: [...FIRST_STATUSES],
						numbered: 0,
						atOnce: AT_ONCE,
					});
					return true;
				}, ctx),
			board: ({ board }, ctx) => self.tx(async (tx) => (await tx.get(boards, { board })) ?? null, ctx),
			putBoard: (row, ctx) =>
				self.tx(async (tx) => {
					// Only a board that is still there, and never its numbering (`addCards` owns it) or its limit (`setAtOnce`).
					const { numbered: _numbered, atOnce: _atOnce, board, ...rest } = row;
					if ((await tx.get(boards, { board })) !== undefined) tx.update(boards, { board }, rest);
					return null;
				}, ctx),
			setAtOnce: ({ board, atOnce }, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(boards, { board })) !== undefined) tx.update(boards, { board }, { atOnce });
					return null;
				}, ctx),
			removeBoard: ({ board }, ctx) =>
				self.tx(async (tx) => {
					const gone: string[] = [];
					for await (const row of tx.rows(
						files,
						query(Files).where((one) => eq(one.board, board)),
					))
						gone.push(row.id);
					tx.delete(boards, { board });
					tx.deleteWhere(cards, (row) => eq(row.board, board));
					tx.deleteWhere(entries, (row) => eq(row.board, board));
					tx.deleteWhere(files, (row) => eq(row.board, board));
					return gone;
				}, ctx),

			card: ({ board, card }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(cards, { board, card });
					return row === undefined ? null : cardRow(row);
				}, ctx),
			cardsNow: ({ board }, ctx) =>
				self.tx(async (tx) => {
					const all: StoredCard[] = [];
					for await (const row of tx.rows(
						cards,
						query(Cards).where((one) => eq(one.board, board)),
					))
						all.push(cardRow(row));
					return all;
				}, ctx),
			cardOfSession: ({ session }, ctx) =>
				self.tx(async (tx) => {
					// Index by_session.
					const found = await tx.page(
						cards,
						query(Cards).where((row) => eq(row.session, session)),
						1,
					);
					return found.items[0] === undefined ? null : cardRow(found.items[0]);
				}, ctx),
			addCards: ({ board, cards: made }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(boards, { board });
					if (row === undefined) throw invalid("args", "kanbanestrator: no such board");
					let numbered = row.numbered;
					for (const { body, inner, files: taken } of made) {
						numbered += 1;
						const mine: CardFile[] = [];
						for (const id of taken) {
							const file = await tx.get(files, { id });
							if (file === undefined || file.board !== board || file.card !== "" || !file.complete) continue;
							tx.update(files, { id }, { card: body.id });
							mine.push(file.file);
						}
						const card = withFiles({ ...body, number: numbered }, mine);
						tx.put(cards, { board, card: body.id, session: "", rev: 1, body: card, inner });
					}
					tx.update(boards, { board }, { numbered });
					return null;
				}, ctx),
			putCard: ({ card: next, entries: added, files: taken, entryOf }, ctx) =>
				self.tx(async (tx) => {
					const { board, card, rev } = next;
					const row = await tx.get(cards, { board, card });
					if (row === undefined || row.rev !== rev) return false;
					const mine: CardFile[] = [];
					for (const id of taken) {
						const file = await tx.get(files, { id });
						if (file === undefined || file.board !== board || file.card !== "" || !file.complete) continue;
						const kept = { ...file.file, entry: entryOf };
						tx.update(files, { id }, { card, file: kept });
						mine.push(kept);
					}
					tx.put(cards, {
						board,
						card,
						session: next.body.session ?? "",
						rev: rev + 1,
						body: withFiles(next.body, mine),
						inner: next.inner,
					});
					for (const entry of added)
						tx.put(entries, { board, card, id: entry.id, pending: entry.delivery === "pending", entry });
					return true;
				}, ctx),
			entries: ({ board, card }, ctx) =>
				self.tx(async (tx) => {
					const all: Entry[] = [];
					for await (const row of tx.rows(
						entries,
						query(Entries)
							.where((one) => and(eq(one.board, board), eq(one.card, card)))
							.orderBy((one) => one.id, "asc"),
					))
						all.push(row.entry);
					return all;
				}, ctx),
			delivered: ({ board, card, id }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(entries, { board, card, id });
					if (row !== undefined)
						tx.update(
							entries,
							{ board, card, id },
							{ pending: false, entry: { ...row.entry, delivery: "sent" } },
						);
					return null;
				}, ctx),

			addFile: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(files, row);
					return null;
				}, ctx),
			file: ({ id }, ctx) => self.tx(async (tx) => (await tx.get(files, { id })) ?? null, ctx),
			files: ({ board, card }, ctx) =>
				self.tx(async (tx) => {
					const all: CardFile[] = [];
					// Index by_card.
					for await (const row of tx.rows(
						files,
						query(Files)
							.where((one) => and(eq(one.board, board), eq(one.card, card)))
							.orderBy((one) => one.at, "asc"),
					))
						all.push(row.file);
					return all;
				}, ctx),
			grewFile: ({ id, size, complete }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(files, { id });
					if (row !== undefined) tx.update(files, { id }, { complete, file: { ...row.file, size } });
					return null;
				}, ctx),
			dropLoose: ({ before }, ctx) =>
				self.tx(async (tx) => {
					const gone: string[] = [];
					// Index by_loose.
					for await (const row of tx.rows(
						files,
						query(Files)
							.where((one) => eq(one.card, ""))
							.orderBy((one) => one.at, "asc"),
					))
						if (row.at < before) gone.push(row.id);
					for (const id of gone) tx.delete(files, { id });
					return gone;
				}, ctx),
		};
	});
}

/** `card` with `added` counted, the newest picture among them its cover. */
function withFiles(card: Card, added: readonly CardFile[]): Card {
	if (added.length === 0) return card;
	const picture = added.findLast((file) => file.mime.startsWith("image/"));
	return { ...card, files: card.files + added.length, cover: picture?.id ?? card.cover };
}

/** A new card's inner part. */
export function firstInner(description: string): Inner {
	return { ...FIRST_INNER, description };
}

/** What a change of a card may say: its new parts, words for its thread, files it takes. */
export type Changed = {
	readonly body?: Partial<Card>;
	readonly inner?: Partial<Inner>;
	readonly entries?: readonly Entry[];
	readonly files?: readonly string[];
	/** The entry the files came with. */
	readonly entryOf?: string;
};

/**
 * Applies `change` to the card as stored now, again if someone wrote meanwhile; `undefined` from it changes nothing.
 * Answers the card as it is afterwards. `change` may throw to refuse.
 */
export async function changeCard(
	store: Pick<Store, "card" | "putCard">,
	at: { readonly board: BoardId; readonly card: CardId },
	change: (now: StoredCard) => Changed | undefined,
	ctx: Context,
): Promise<StoredCard> {
	for (;;) {
		const now = await store.card(at, ctx);
		if (now === null)
			throw invalid("args", `kanbanestrator: no card ${at.card}`, { message: messages.message("errorCard") });
		const changed = change(now);
		if (changed === undefined) return now;
		const next: StoredCard = {
			...now,
			body: { ...now.body, ...changed.body, changedAt: epochNow() },
			inner: { ...now.inner, ...changed.inner },
		};
		const added = changed.entries ?? [];
		next.body.comments += added.filter((entry) => entry.kind !== "event").length;
		const written = await store.putCard(
			{ card: next, entries: [...added], files: [...(changed.files ?? [])], entryOf: changed.entryOf ?? "" },
			ctx,
		);
		if (written) return { ...next, rev: now.rev + 1 };
	}
}
