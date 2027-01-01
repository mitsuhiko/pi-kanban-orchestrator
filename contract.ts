// The board kind and everything that travels: cards, their thread and files, what people and agents may do. Data only:
// every facet imports this file.
//
// A card's `stage` drives all automation (worktrees, landing, To do, dependencies). A `status` is a column people see;
// each belongs to one stage, so columns can be added or renamed without touching what happens.

import {
	arr,
	bool,
	bytes,
	EpochMs,
	editor,
	type IdOf,
	int,
	lit,
	method,
	nul,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	PersonId,
	participant,
	type RequestId,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { Location, LocationInput } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { messages } from "./messages.ts";
import { boardPlugin } from "./plugin.ts";

// ---------------------------------------------------------------- columns

export const STAGES = ["backlog", "working", "review", "done"] as const;
export const Stage = oneOf(...STAGES);
export type Stage = Static<typeof Stage>;

/** A column. Its id never changes, its name may. */
export const Status = obj({ id: str({ min: 1, max: 60 }), name: str({ min: 1, max: 60 }), stage: Stage });
export type Status = Static<typeof Status>;

/** A new board's columns: one per stage, and the one for cards given up. */
export const FIRST_STATUSES: readonly Status[] = [
	{ id: "backlog", name: "Backlog", stage: "backlog" },
	{ id: "working", name: "Working", stage: "working" },
	{ id: "review", name: "Review", stage: "review" },
	{ id: "done", name: "Done", stage: "done" },
	{ id: "abandoned", name: "Abandoned", stage: "done" },
];

/**
 * The column of cards given up, by its id: every board has it, last, whatever it is called. Its cards are over, so their
 * stage is `done`, but nothing of them landed: a card that waits for one waits on.
 */
export const ABANDONED = "abandoned";

// ---------------------------------------------------------------- settings

const Commands = arr(str({ min: 1, max: 2_000 }), { max: 20 });

/** How a board works. Changed by people only. */
export const Config = obj({
	/** The branch work lands in; `""`: the repository's default. */
	base: str({ max: 200 }),
	/** Where worktrees go: relative to the repository, or a full path. */
	worktrees: str({ min: 1, max: 1_000 }),
	/** Run in a new worktree before its agent starts. */
	setup: Commands,
	/** Run on the merged result before it lands. */
	checks: Commands,
	shape: oneOf("squash", "merge", "rebase"),
	publish: oneOf("local", "push", "pr"),
	/** Whether agents may land without a person's yes. */
	agentsLand: bool(),
	archiveSessions: bool(),
	/** Nothing starts while paused. */
	paused: bool(),
});
export type Config = Static<typeof Config>;

export const FIRST_CONFIG: Config = {
	base: "",
	worktrees: ".worktrees",
	setup: [],
	checks: [],
	shape: "squash",
	publish: "local",
	agentsLand: false,
	archiveSessions: false,
	paused: false,
};

// ---------------------------------------------------------------- cards

export const CardId = str({ min: 1, max: 60 });
export type CardId = Static<typeof CardId>;
export const FileId = str({ min: 1, max: 60 });
export type FileId = Static<typeof FileId>;

const Title = str({ min: 1, max: 200 });
const Text = str({ max: 50_000 });
const Label = str({ min: 1, max: 40 });

export const Someone = obj({ person: PersonId, name: str() });
export type Someone = Static<typeof Someone>;

/** Who did something, as the thread shows it. */
export const Author = union([
	obj({ kind: lit("person"), person: PersonId, name: str() }),
	obj({ kind: lit("agent"), session: SessionId, card: opt(CardId) }),
	obj({ kind: lit("board") }),
]);
export type Author = Static<typeof Author>;

/** Work the server does for a card, one at a time, picked up again after a restart. */
export const JOBS = ["start", "land", "pr", "cleanup", "archive"] as const;
export const Job = obj({
	kind: oneOf(...JOBS),
	step: oneOf("queued", "worktree", "setup", "session", "updating", "checking", "publishing", "waiting", "removing"),
	/** What happens to unlanded work when a card is archived. */
	work: opt(oneOf("keep", "discard")),
	since: EpochMs,
});
export type Job = Static<typeof Job>;

/** What stopped, and what a person can do about it. */
export const Problem = obj({
	/** Which job Retry runs again, or what else went wrong. */
	kind: oneOf(...JOBS, "agent", "stalled", "stopped"),
	text: str(),
});
export type Problem = Static<typeof Problem>;

/** A card as the board shows it. The description and the thread come with `card`. */
export const Card = obj({
	id: CardId,
	/** Its number on the board: how people name it. */
	number: int({ min: 1 }),
	title: Title,
	/** The description's first words. */
	excerpt: str(),
	status: str(),
	stage: Stage,
	/** Its place in the column, ascending. */
	order: num(),
	labels: arr(Label),
	archived: bool(),
	createdAt: EpochMs,
	changedAt: EpochMs,
	responsible: nullable(Someone),
	/** Who works on it: an agent, or this person. */
	worker: union([lit("agent"), Someone]),
	blockedBy: arr(CardId),
	/** In the queue: starts by itself once nothing blocks it and the board has room for another agent. */
	autoStart: bool(),
	/** The card whose agent made this one. */
	createdFrom: nullable(CardId),

	session: nullable(SessionId),
	/** The session's state as last seen. */
	run: oneOf("none", "idle", "busy", "failed", "stopped"),
	/** Its agent asked something nobody answered. */
	asking: bool(),
	/** One line from the agent on what it is doing. */
	progress: str(),
	/** What the agent offered for review. */
	summary: str(),
	job: nullable(Job),
	problem: nullable(Problem),
	branch: str(),
	worktree: str(),
	landed: nullable(obj({ commit: str(), base: str(), at: EpochMs, note: str() })),
	pr: str(),

	/** The newest image, for the board. */
	cover: nullable(FileId),
	files: int({ min: 0 }),
	comments: int({ min: 0 }),
});
export type Card = Static<typeof Card>;

/** A file on a card. `entry`: the thread entry it came with (`""`: the description's). */
export const CardFile = obj({
	id: FileId,
	name: str({ min: 1, max: 255 }),
	mime: str({ max: 200 }),
	size: int({ min: 0 }),
	entry: str(),
	at: EpochMs,
});
export type CardFile = Static<typeof CardFile>;

/** One thing said or done, oldest first in a card's thread. */
export const Entry = obj({
	id: str(),
	at: EpochMs,
	author: Author,
	/** `event`: what happened, small; `comment`: words of someone; `review`: an agent's offer. */
	kind: oneOf("comment", "event", "review"),
	text: str(),
	/** Whether it goes to the card's agent, and whether it got there. */
	delivery: oneOf("none", "pending", "sent"),
});
export type Entry = Static<typeof Entry>;

export const CardDetail = obj({ description: str(), entries: arr(Entry), files: arr(CardFile) });
export type CardDetail = Static<typeof CardDetail>;

// ---------------------------------------------------------------- files

/** The largest file, and the most bytes one call carries (the link takes 1 MiB a message). */
export const FILE_MAX = 100 * 1024 * 1024;
export const CHUNK = 768 * 1024;

/** Image types shown in place and given to agents as pictures. SVG isn't one: it can hold scripts. */
export const IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

// ---------------------------------------------------------------- what callers send

const Files = arr(FileId, { max: 50 });
const Blockers = arr(CardId, { max: 50 });

/** When a new card's work begins. Agents always say. */
export const Begin = oneOf("now", "when-unblocked", "backlog");
export type Begin = Static<typeof Begin>;

export const NewCard = obj({
	title: Title,
	description: opt(Text),
	labels: opt(arr(Label, { max: 20 })),
	/** Cards that must be done first: ids, or `#1` for the first card of the same call. */
	blockedBy: opt(Blockers),
	files: opt(Files),
	begin: Begin,
	/** The caller works on it themselves (people only). */
	mine: opt(bool()),
});
export type NewCard = Static<typeof NewCard>;

export const CardChange = obj({
	title: opt(Title),
	description: opt(Text),
	labels: opt(arr(Label, { max: 20 })),
	blockedBy: opt(Blockers),
	autoStart: opt(bool()),
	files: opt(Files),
});
export type CardChange = Static<typeof CardChange>;

export const BoardInput = obj({ location: opt(LocationInput) });
export type BoardInput = Static<typeof BoardInput>;

export const BoardInfo = obj({ location: nullable(Location), config: Config, statuses: arr(Status) });
export type BoardInfo = Static<typeof BoardInfo>;

const one = { card: CardId };

export const BoardView = boardPlugin.view("board");
export const BoardApp = boardPlugin.app("app");

/** Every session below a place, the last active first: the sidebar's folded list. */
export const CardSessions = boardPlugin.selection("sessions", {
	kinds: [SessionWorkspace],
	depth: "below",
	sort: [{ by: "touchedAt", dir: "desc" }],
});

// ---------------------------------------------------------------- the orchestrator

/** The board's one long session that plans, starts and judges its cards, and what people told it to go by. */
export const Orchestrator = obj({
	/** None until someone first writes to it. */
	session: nullable(SessionId),
	/** Who first wrote to it: the cards it makes are theirs to answer for. */
	by: nullable(Someone),
	/** People's instructions for it, as an AGENTS.md is for a repository. */
	guide: str({ max: 50_000 }),
});
export type Orchestrator = Static<typeof Orchestrator>;

/** A batch of cards worked through towards one goal. The board starts them; the orchestrator hears how each ends. */
export const Run = obj({
	id: str(),
	title: str({ min: 1, max: 200 }),
	goal: str({ max: 10_000 }),
	cards: arr(CardId),
	state: oneOf("active", "done", "stopped"),
	startedAt: EpochMs,
});
export type Run = Static<typeof Run>;

// ---------------------------------------------------------------- changes

/** How much a card changed, as last read. */
export const ChangeCount = obj({
	card: CardId,
	/** The commit its work left the base at (for landed work, the base before it). */
	from: str(),
	/** A snapshot of its worktree, or the commit it landed as. */
	to: str(),
	files: int({ min: 0 }),
	added: int({ min: 0 }),
	removed: int({ min: 0 }),
});
export type ChangeCount = Static<typeof ChangeCount>;

const RepoPath = str({ min: 1, max: 4_000 });

export const ChangedFile = obj({
	path: RepoPath,
	/** Its name before, when it moved. */
	previous: str(),
	status: oneOf("added", "changed", "deleted", "renamed"),
	added: int({ min: 0 }),
	removed: int({ min: 0 }),
	binary: bool(),
	/** Its content on each side, as git names it; `""`: it isn't there. */
	oldId: str(),
	newId: str(),
});
export type ChangedFile = Static<typeof ChangedFile>;

export const Diff = obj({
	from: str(),
	to: str(),
	landed: bool(),
	files: arr(ChangedFile),
	/** Files beyond those listed. */
	more: int({ min: 0 }),
});
export type Diff = Static<typeof Diff>;

export const FileTexts = obj({
	path: RepoPath,
	oldText: str(),
	newText: str(),
	hidden: oneOf("no", "binary", "large"),
});
export type FileTexts = Static<typeof FileTexts>;

const NoteId = str({ min: 1, max: 60 });
const noteAt = {
	path: RepoPath,
	side: oneOf("old", "new"),
	line: int({ min: 1 }),
	endLine: int({ min: 1 }),
};
const NoteText = str({ min: 1, max: 8_000 });

/** A comment on lines of a card's changes. */
export const Note = obj({
	id: NoteId,
	card: CardId,
	...noteAt,
	/** The lines' text: finds them again when they moved. */
	quote: str({ max: 20_000 }),
	text: NoteText,
	author: Author,
	at: EpochMs,
	/** Whether it went to the card's agent; until then only its author sees a person's. */
	sent: bool(),
});
export type Note = Static<typeof Note>;

/** How many agents of a board work at once, unless people set another number. */
export const AT_ONCE = 3;
export const AT_ONCE_MAX = 50;

/** Version 1 of `BoardKind`, as 0.1.0 shipped it: never changed, stores and holders of it exist. */
const BoardKindV1 = boardPlugin.thing("board", {
	version: 1,
	make: { atLeast: editor },
	state: { info: BoardInfo, cards: arr(Card) },
	methods: {
		card: method(obj(one), CardDetail),
		readFile: method(obj({ file: FileId, offset: int({ min: 0 }) }), obj({ info: CardFile, data: bytes() })),

		create: method(obj({ cards: arr(NewCard, { min: 1, max: 50 }) }), arr(CardId)),
		change: method(obj({ ...one, change: CardChange })),
		/** Puts a card in a column between two others (`""`: at the end). Another stage does what that stage means. */
		move: method(obj({ ...one, status: str(), before: str() })),
		start: method(obj(one)),
		comment: method(obj({ ...one, text: Text, files: opt(Files), toAgent: bool() })),
		/** Back to the agent with what to change. */
		requestChanges: method(obj({ ...one, text: Text, files: opt(Files) })),
		again: method(obj(one)),
		stop: method(obj(one)),
		/** A file in pieces: `file` left out starts one, `done` ends it. Answers its id. */
		upload: method(
			obj({
				file: opt(FileId),
				name: str({ min: 1, max: 255 }),
				mime: str({ max: 200 }),
				offset: int({ min: 0 }),
				data: bytes({ max: CHUNK }),
				done: bool(),
			}),
			FileId,
		),

		land: method(obj(one)),
		archive: method(obj({ ...one, archived: bool(), work: opt(oneOf("keep", "discard")) })),
		setResponsible: method(obj({ ...one, mine: bool() })),
		configure: method(
			obj({ config: opt(Config), location: opt(LocationInput), statuses: opt(arr(Status, { min: 4, max: 30 })) }),
		),

		progress: method(obj({ ...one, text: str({ max: 200 }) })),
		/** Whether the card may be offered now; throws why not. */
		checkReady: method(obj(one)),
		ready: method(
			obj({ ...one, summary: Text, files: opt(Files), request: nullable(str<RequestId>({ min: 1, max: 200 })) }),
		),
		block: method(obj({ ...one, on: Blockers })),
		finish: method(obj({ ...one, summary: Text })),
		agentLand: method(obj({ ...one, summary: Text })),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["info", "cards", "card", "readFile"], atLeast: viewer },
		write: {
			label: messages.message("tickWrite"),
			gives: ["read", "create", "change", "move", "start", "comment", "requestChanges", "again", "stop", "upload"],
			atLeast: participant,
		},
		manage: {
			label: messages.message("tickLand"),
			for: "people",
			gives: ["read", "land", "archive", "setResponsible"],
			atLeast: editor,
		},
		settings: {
			label: messages.message("tickConfigure"),
			for: "people",
			gives: ["read", "configure"],
			atLeast: editor,
		},
		work: {
			label: messages.message("tickWork"),
			for: "agents",
			gives: ["read", "progress", "checkReady", "ready", "block", "finish", "agentLand"],
			atLeast: participant,
		},
	},
	input: BoardInput,
});

/** Version 2, as 0.2.0 shipped it: limits how many of a board's agents work at once. Never changed. */
const BoardKindV2 = BoardKindV1.evolve((e) =>
	e
		.addState("atOnce", int({ min: 1, max: AT_ONCE_MAX }))
		.addMethod("setAtOnce", obj({ atOnce: int({ min: 1, max: AT_ONCE_MAX }) }), nul())
		.changeTick("read", { gives: ["info", "cards", "card", "readFile", "atOnce"] })
		.changeTick("settings", { gives: ["read", "configure", "setAtOnce"] }),
);

/** Version 3, as 0.3.0 shipped it: an orchestrator and its runs. Never changed. */
const BoardKindV3 = BoardKindV2.evolve((e) =>
	e
		.addState("orchestrator", Orchestrator)
		/** Active runs, and the last few that ended. */
		.addState("runs", arr(Run))
		/** A person's words for the orchestrator; its session is made with the first. `id`: a retry says it once. */
		.addMethod("tell", obj({ id: str({ min: 1, max: 60 }), text: Text, files: opt(Files) }), nul())
		.addMethod("setGuide", obj({ guide: str({ max: 50_000 }) }), nul())
		.addMethod("stopRun", obj({ run: str() }), nul())
		// The orchestrator's own.
		.addMethod(
			"startRun",
			obj({
				title: str({ min: 1, max: 200 }),
				goal: str({ max: 10_000 }),
				cards: arr(CardId, { min: 1, max: 500 }),
			}),
			str(),
		)
		.addMethod("answer", obj({ card: CardId, text: Text }), nul())
		.addMethod("landFor", obj({ card: CardId }), nul())
		.changeTick("read", { gives: ["info", "cards", "card", "readFile", "atOnce", "orchestrator", "runs"] })
		.changeTick("write", {
			gives: [
				"read",
				"create",
				"change",
				"move",
				"start",
				"comment",
				"requestChanges",
				"again",
				"stop",
				"upload",
				"tell",
				"stopRun",
			],
		})
		.changeTick("settings", { gives: ["read", "configure", "setAtOnce", "setGuide"] })
		.changeTick("work", {
			gives: [
				"read",
				"progress",
				"checkReady",
				"ready",
				"block",
				"finish",
				"agentLand",
				"startRun",
				"answer",
				"landFor",
			],
		}),
);

/** Version 4, as 0.4.0 shipped it: shows what cards changed. Never changed. */
const BoardKindV4 = BoardKindV3.evolve((e) =>
	e
		.addState("changes", arr(ChangeCount))
		/** Comments on lines the caller may see: sent ones, agents', and their own. */
		.addState("notes", arr(Note))
		/** What a card changed: its worktree as it is now, or what landed. */
		.addMethod("diff", obj(one), Diff)
		/** The texts of `paths` of a diff read before; as many as fit, `rest` to ask for next. */
		.addMethod(
			"diffFiles",
			obj({ ...one, from: str(), to: str(), paths: arr(RepoPath, { min: 1, max: 500 }) }),
			obj({ files: arr(FileTexts), rest: arr(RepoPath) }),
		)
		/** Writes a comment, or changes the caller's own unsent one. An agent leaves out `quote`. */
		.addMethod(
			"note",
			obj({ ...one, id: NoteId, ...noteAt, quote: opt(str({ max: 20_000 })), text: NoteText }),
			nul(),
		)
		.addMethod("removeNote", obj({ ...one, id: NoteId }), nul())
		.changeTick("read", {
			gives: [
				"info",
				"cards",
				"card",
				"readFile",
				"atOnce",
				"orchestrator",
				"runs",
				"changes",
				"notes",
				"diff",
				"diffFiles",
			],
		})
		.changeTick("write", {
			gives: [
				"read",
				"create",
				"change",
				"move",
				"start",
				"comment",
				"requestChanges",
				"again",
				"stop",
				"upload",
				"tell",
				"stopRun",
				"note",
				"removeNote",
			],
		}),
);

/** Version 5, as 0.7.0 shipped it: closes cards whose work isn't to land. Never changed. */
const BoardKindV5 = BoardKindV4.evolve((e) =>
	e
		/**
		 * Done without landing: research, a prototype. What was committed stays on the card's branch. For people who may
		 * land, the card's own agent and the orchestrator.
		 */
		.addMethod("close", obj({ ...one, summary: opt(Text) }), nul())
		.changeTick("manage", { gives: ["read", "land", "archive", "setResponsible", "close"] })
		.changeTick("work", {
			gives: [
				"read",
				"progress",
				"checkReady",
				"ready",
				"block",
				"finish",
				"agentLand",
				"startRun",
				"answer",
				"landFor",
				"close",
			],
		}),
);

/** A board: one per workspace, held by every session below it. Version 6 keeps an approval through a merge conflict. */
export const BoardKind = BoardKindV5.evolve((e) =>
	e
		/** Whether a person's approval still holds, so `ready` lands the card and nobody is to be asked. */
		.addMethod("approved", obj(one), bool())
		.changeTick("work", {
			gives: [
				"read",
				"progress",
				"checkReady",
				"ready",
				"block",
				"finish",
				"agentLand",
				"startRun",
				"answer",
				"landFor",
				"close",
				"approved",
			],
		}),
);
export type BoardId = IdOf<typeof BoardKind>;
export const BoardId = str<BoardId>();

/** An agent offers its card: a person lands it or says what to change. Its answer doesn't wake the agent. */
export const Review = boardPlugin.request("review", {
	version: 1,
	input: obj({ board: BoardId, card: CardId, number: int(), title: str(), summary: str() }),
	answer: union([obj({ land: lit(true) }), obj({ land: lit(false), text: Text })]),
	answeredBy: { atLeast: editor },
	raisedBy: "agents",
	workerRaise: true,
	notice: false,
	title: messages.message("reviewTitle"),
	describe: ({ number, title }) => `#${number} ${title}`,
	waiting: "Waiting for a person to land the card or ask for changes",
});
