// The board on a real temporary Pi with real repositories and real sessions (a scripted model): cards and who may do
// what, then a card's whole life: a worktree and session, pictures reaching the agent, the review, landing, cleaning up,
// and what happens when an agent stops without a word, waits for other cards, or work never lands.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	Request,
	RequestInbox,
	type SessionId,
	ThingsList,
	until,
	type WorkspaceId,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner as machineOwner,
	type PagePerson,
	person,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { type BoardId, BoardKind, type Card, type CardId, FIRST_CONFIG, type NewCard } from "../contract.ts";
import { NS, turnOn } from "./script.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
/** A 1x1 PNG. */
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);

let t: TestServer;
let folder: string;
let owner: PagePerson;
let project: WorkspaceId;
let board: BoardId;

type Root = Ctx<PiRoamPrincipal>;

function sh(command: string, cwd = folder): string {
	return execFileSync("sh", ["-c", command], { cwd, encoding: "utf8" }).trim();
}

beforeEach(async () => {
	folder = await realpath(await mkdtemp(join(tmpdir(), "kanbanestrator-")));
	sh(
		"git init -q -b main && git config user.name T && git config user.email t@example.com && echo one > a && git add . && git commit -qm first",
	);
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const machine = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
		const by = { kind: "person", person: owner.person } as const;
		const input = { folder: ids.folder(folder), machine };
		project = (await makeWorkspace(things, Project, { workspace: pi, name: "Project", input, by }, ctx)).workspace;
		const location = input;
		board = (await makeThing(things, BoardKind, { workspace: project, name: "Board", input: { location }, by }, ctx))
			.thing as BoardId;
	}, context);
});

afterEach(async () => {
	await t?.close(context);
	await rm(folder, { recursive: true, force: true });
});

async function as<T>(who: PagePerson, fn: (ctx: Root) => Promise<T>): Promise<T> {
	return (await t.client(who, context)).root(fn, context);
}

async function held(ctx: Root) {
	const ref = await ctx.get(BoardKind.contract, { workspace: project, thing: board });
	return {
		read: withTicks(ref, "read")!,
		write: withTicks(ref, "write")!,
		manage: withTicks(ref, "manage")!,
		settings: withTicks(ref, "settings")!,
	};
}

async function script(answers: readonly string[]): Promise<void> {
	await as(owner, async (ctx) => {
		const provider = await testModelProvider(t, { workspace: project, by: owner, script: answers }, ctx);
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		const list = await ctx.get(ThingsList, { workspace: project, kind: SessionDefaultsKind.name, from: "here" });
		const [row] = (await until(list.list, (now) => now.rows.length > 0, within("the defaults", ctx))).rows;
		const defaults = await ctx.get(SessionDefaultsKind.contract, {
			workspace: project,
			thing: idOf(SessionDefaultsKind, row!)!,
		});
		await withTicks(defaults, "edit")!.setFields({ model }, ctx);
	});
}

/** A turn that runs `code` on this test's board. */
const turn = (code: string) => turnOn(board, code);

const plain = (title: string, more: Partial<NewCard> = {}): NewCard => ({ title, begin: "backlog", ...more });

async function waitCard(id: CardId, test: (card: Card) => boolean, what: string): Promise<Card> {
	return as(owner, async (ctx) => {
		const { read } = await held(ctx);
		let last: Card | undefined;
		try {
			const all = await until(
				read.cards,
				(now) => {
					last = now.find((card) => card.id === id);
					return last !== undefined && test(last);
				},
				withAbortSignal(AbortSignal.timeout(30_000), ctx),
			);
			return all.find((card) => card.id === id)!;
		} catch (error) {
			const said = last?.session ? await transcript(last.session) : "";
			throw new Error(`${what}: ${JSON.stringify(last)}\n${said.slice(-3000)}`, { cause: error });
		}
	});
}

async function transcript(session: SessionId): Promise<string> {
	return as(owner, async (ctx) => {
		const agent = await agentOf(session, ctx);
		const main = (await until(agent.main, (key) => key !== null, within("main", ctx)))!;
		const feed = withTicks(await ctx.get(AgentConversation, { session, conversation: main }), "read")!;
		return JSON.stringify(await feed.entries({ limit: 100, order: "ascending" }, ctx));
	});
}

async function agentOf(session: SessionId, ctx: Root) {
	const list = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [row] = (await until(list.list, (now) => now.rows.length > 0, within("the agent", ctx))).rows;
	return ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
}

it("keeps cards in order, refuses circles, and lets a Viewer only read", async () => {
	await as(owner, async (ctx) => {
		const { read, write } = await held(ctx);
		const [a, b, c] = await write.create(
			{ cards: [plain("A", { description: "What\nto do" }), plain("B"), plain("C", { blockedBy: ["#1"] })] },
			ctx,
		);
		let cards = await until(read.cards, (now) => now.length === 3, within("three cards", ctx));
		assert.deepEqual(
			cards.map((card) => card.number),
			[1, 2, 3],
		);
		assert.deepEqual(cards.find((card) => card.id === c)?.blockedBy, [a]);
		assert.equal(cards.find((card) => card.id === a)?.excerpt, "What to do");
		await assert.rejects(write.change({ card: a!, change: { blockedBy: [c!] } }, ctx), /errorCycle/);
		await assert.rejects(write.start({ card: c! }, ctx), /errorBlocked/);
		await write.move({ card: c!, status: "backlog", before: a! }, ctx);
		cards = await until(
			read.cards,
			(now) => now.find((card) => card.id === c)!.order < now.find((card) => card.id === a)!.order,
			within("the move", ctx),
		);
		await write.comment({ card: b!, text: "Hello", toAgent: true }, ctx);
		const detail = await read.card({ card: b! }, ctx);
		assert.equal(detail.entries[0]?.text, "Hello");
		await assert.rejects(write.create({ cards: [plain("  ")] }, ctx));
	});
	const ann = await person(t, { name: "Ann", in: [project], role: "viewer" }, context);
	const bob = await person(t, { name: "Bob", in: [project], role: "participant" }, context);
	await as(ann, async (ctx) => {
		const { read, write } = await held(ctx);
		assert.equal(write, undefined);
		await until(read.cards, (now) => now.length === 3, within("Ann's board", ctx));
	});
	await as(bob, async (ctx) => {
		const { read, write, manage, settings } = await held(ctx);
		assert.equal(manage, undefined);
		assert.equal(settings, undefined);
		const [first] = await until(read.cards, (now) => now.length === 3, within("Bob's board", ctx));
		await assert.rejects(write.move({ card: first!.id, status: "done", before: "" }, ctx), /manage/);
	});
});

it("carries a card from a screenshot to landed work, and leaves nothing behind", async () => {
	await script([
		turn(
			`await ${NS}progress({ board, card: mine.id, text: "Writing b" });
await tools.bash({ command: "echo two > b && git add b && git commit -qm wip && printf shot > shot.txt && mv shot.txt /tmp/kb-shot.txt" });
await ${NS}ready({ board, card: mine.id, summary: "Added b, ran nothing", screenshots: ["/tmp/kb-shot.txt"] }); return 1;`,
		),
		"Offered.",
	]);
	const id = await as(owner, async (ctx) => {
		const { write } = await held(ctx);
		const file = await write.upload(
			{ name: "shot.png", mime: "image/png", offset: 0, data: new Uint8Array(PNG), done: true },
			ctx,
		);
		const [made] = await write.create(
			{ cards: [plain("Add <b>", { description: "See picture", files: [file] })] },
			ctx,
		);
		await write.start({ card: made! }, ctx);
		return made!;
	});
	const offered = await waitCard(id, (card) => card.stage === "review" && card.run === "idle", "the review");
	assert.equal(offered.summary, "Added b, ran nothing");
	assert.equal(offered.problem, null);
	assert.ok(offered.worktree.startsWith(join(folder, ".worktrees/1-add-b")));
	assert.equal(sh("git status --porcelain"), "", "the project folder stays clean");
	const said = await transcript(offered.session!);
	assert.ok(said.includes("Add &lt;b&gt;"));
	assert.ok(said.includes('"type":"image"'), "the picture is in the message itself");

	// The same question is in the Inbox; its answer lands the card.
	await as(owner, async (ctx) => {
		const inbox = await ctx.get(RequestInbox, {});
		const { rows } = await inbox.actionablePage({ limit: 10 }, ctx);
		assert.equal(rows.length, 1);
		await withTicks(await ctx.get(Request, { request: rows[0]!.request }), "respond")!.answer(
			{ answer: { land: true } },
			ctx,
		);
	});
	const done = await waitCard(id, (card) => card.stage === "done" && card.job === null, "the landing");
	assert.equal(done.problem, null);
	assert.equal(sh("git log --format=%s"), "Add <b>\nfirst");
	assert.equal(sh("cat b"), "two");
	assert.equal(sh("git branch --list 'card/*'"), "");
	assert.ok(!existsSync(offered.worktree));
	assert.equal((await transcript(offered.session!)).match(/pi\.assistant/g)?.length, 2, "landing wakes no agent");
	await as(owner, async (ctx) => {
		const agent = await agentOf(done.session!, ctx);
		await until(agent.location, (at) => at?.folder === folder, within("the session in the project folder", ctx));
	});
});

it("sends changes back to the agent, reminds a silent one once, then calls it stalled", async () => {
	await script([
		turn(
			`await tools.bash({ command: "echo x > b && git add b && git commit -qm x" }); await ${NS}ready({ board, card: mine.id, summary: "First" }); return 1;`,
		),
		"Offered.",
		"I think it is fine.",
		"Really.",
	]);
	const id = await as(owner, async (ctx) => {
		const [made] = await (await held(ctx)).write.create({ cards: [plain("Card", { begin: "now" })] }, ctx);
		return made!;
	});
	await waitCard(id, (card) => card.stage === "review" && card.run === "idle", "the review");
	await as(owner, async (ctx) => (await held(ctx)).write.requestChanges({ card: id, text: "Make it y" }, ctx));
	const stalled = await waitCard(id, (card) => card.problem?.kind === "stalled", "the stall");
	assert.equal(stalled.stage, "working");
	const said = await transcript(stalled.session!);
	assert.ok(said.includes("Make it y"));
	assert.equal(said.match(/You stopped, but the card still says/g)?.length, 1);
	await as(owner, async (ctx) => {
		const { rows } = await (await ctx.get(RequestInbox, {})).actionablePage({ limit: 10 }, ctx);
		assert.equal(rows.length, 0, "the review was closed");
	});
});

it("gives a conflict back to the agent, and archiving asks before unlanded work goes", async () => {
	await script([
		turn(
			`await tools.bash({ command: "echo theirs > a && git commit -qam x" }); await ${NS}ready({ board, card: mine.id, summary: "Changed a" }); return 1;`,
		),
		"Offered.",
		// It says it merged and didn't: the approval holds once, then a person is asked.
		turn(`await ${NS}ready({ board, card: mine.id, summary: "Again" }); return 1;`),
		"Offered again.",
		turn(`await ${NS}ready({ board, card: mine.id, summary: "And again" }); return 1;`),
		"Offered once more.",
	]);
	const id = await as(owner, async (ctx) => {
		const [made] = await (await held(ctx)).write.create({ cards: [plain("Card", { begin: "now" })] }, ctx);
		return made!;
	});
	const offered = await waitCard(id, (card) => card.stage === "review" && card.run === "idle", "the review");
	sh("echo ours > a && git commit -qam y");
	await as(owner, async (ctx) => (await held(ctx)).manage.land({ card: id }, ctx));
	const asks = (card: Card) => card.stage === "review" && card.summary === "And again" && card.run === "idle";
	assert.equal((await waitCard(id, asks, "the offer for review")).job, null);
	const said = await transcript(offered.session!);
	assert.equal(said.match(/conflicts in:/g)?.length, 2);
	assert.equal(said.match(/approved the card, and that still holds/g)?.length, 1);

	await as(owner, async (ctx) => (await held(ctx)).manage.archive({ card: id, archived: true }, ctx));
	const asked = await waitCard(id, (card) => card.problem?.kind === "archive", "the question");
	assert.match(asked.problem!.text, /1 commit/);
	assert.ok(existsSync(asked.worktree));
	await as(owner, async (ctx) => (await held(ctx)).manage.archive({ card: id, archived: true, work: "keep" }, ctx));
	await waitCard(id, (card) => card.archived, "the archive");
	assert.ok(!existsSync(asked.worktree));
	assert.equal(sh(`git show ${asked.branch}:a`), "theirs");
});

it("starts a card once those it waits for have landed, on top of their work", async () => {
	await script([
		turn(
			`await tools.bash({ command: "test ! -f b && echo b > b || cat b > c; git add . && git commit -qm x" });
await ${NS}land({ board, card: mine.id, summary: "Done" }); return 1;`,
		),
		"Landing.",
		turn(
			`await tools.bash({ command: "cat b > c; git add . && git commit -qm x" });
await ${NS}land({ board, card: mine.id, summary: "Done" }); return 1;`,
		),
		"Landing.",
	]);
	const [first, second] = await as(owner, async (ctx) => {
		const { write, settings } = await held(ctx);
		await settings.configure({ config: { ...FIRST_CONFIG, agentsLand: true, checks: ["test -f b"] } }, ctx);
		return write.create(
			{ cards: [plain("One", { begin: "now" }), plain("Two", { begin: "when-unblocked", blockedBy: ["#1"] })] },
			ctx,
		);
	});
	await waitCard(first!, (card) => card.stage === "done", "the first");
	const done = await waitCard(second!, (card) => card.stage === "done" && card.job === null, "the second");
	assert.equal(done.problem, null);
	assert.equal(sh("cat c"), "b");
	assert.equal(sh("git log --format=%s"), "Two\nOne\nfirst");
});

it("goes on where it was after a restart, in the middle of a start and of a landing", async () => {
	await script([
		turn(
			`await tools.bash({ command: "echo b > b && git add . && git commit -qm x" }); await ${NS}ready({ board, card: mine.id, summary: "Done" }); return 1;`,
		),
		"Offered.",
	]);
	const id = await as(owner, async (ctx) => {
		const { write, settings } = await held(ctx);
		await settings.configure({ config: { ...FIRST_CONFIG, setup: ["sleep 2"], checks: ["sleep 2"] } }, ctx);
		return (await write.create({ cards: [plain("Card", { begin: "now" })] }, ctx))[0]!;
	});
	await waitCard(id, (card) => card.job?.step === "setup", "the setup");
	t = await t.restart(context);
	const offered = await waitCard(id, (card) => card.stage === "review" && card.run === "idle", "the review");
	assert.equal((await transcript(offered.session!)).match(/You are the agent for this Kanban card/g)?.length, 1);
	await as(owner, async (ctx) => (await held(ctx)).manage.land({ card: id }, ctx));
	await waitCard(id, (card) => card.job?.step === "checking", "the checks");
	t = await t.restart(context);
	const done = await waitCard(id, (card) => card.stage === "done" && card.job === null, "the landing");
	assert.equal(done.problem, null);
	assert.equal(sh("git log --format=%s"), "Card\nfirst");
	assert.ok(!existsSync(offered.worktree));
});

it("starts as many as the board allows, in the order people chose, and the next when one gives its place up", async () => {
	await script([
		turn(
			`if (mine.title === "Asks") { await tools.pi__things__workspace__ask({ question: "Which?" }); return 1; }
await tools.bash({ command: "until test -e " + ${JSON.stringify(folder)} + "/go-" + mine.number + "; do sleep 0.1; done" });
await ${NS}finish({ board, card: mine.id, summary: "Done" }); return 1;`,
		),
		"Over.",
	]);
	const working = (cards: readonly Card[]) =>
		cards.filter((card) => card.stage === "working").map((card) => card.number);
	const waitBoard = (test: (cards: readonly Card[]) => boolean, what: string) =>
		as(owner, async (ctx) => until((await held(ctx)).read.cards, test, within(what, ctx)));
	const [a, b, c, d] = await as(owner, async (ctx) => {
		const { read, write, settings } = await held(ctx);
		assert.equal(await until(read.atOnce, () => true, ctx), 3);
		await settings.setAtOnce({ atOnce: 1 }, ctx);
		await until(read.atOnce, (now) => now === 1, within("the limit", ctx));
		return write.create({ cards: [plain("A"), plain("B"), plain("Asks"), plain("D")] }, ctx);
	});
	await as(owner, async (ctx) => {
		const { write } = await held(ctx);
		await write.start({ card: a! }, ctx);
		// No room: queued where it stands. The order in the column decides, not who was queued first.
		await write.start({ card: d! }, ctx);
		await write.move({ card: b!, status: "working", before: "" }, ctx);
		await write.change({ card: c!, change: { autoStart: true } }, ctx);
	});
	const full = await waitBoard((cards) => cards.filter((card) => card.autoStart).length === 3, "three queued");
	assert.deepEqual(working(full), [1]);
	assert.ok(full.every((card) => card.number === 1 || card.stage === "backlog"));
	// Watched all along: never more than one at work.
	let most = 0;
	const watching = new AbortController();
	const watched = as(owner, async (ctx) => {
		const { read } = await held(ctx);
		await until(
			read.cards,
			(cards) => {
				most = Math.max(most, cards.filter((card) => card.stage === "working" && !card.asking).length);
				return false;
			},
			withAbortSignal(watching.signal, ctx),
		).catch(() => undefined);
	});
	sh("touch go-1");
	await waitCard(b!, (card) => card.stage === "working", "the next in order");
	sh("touch go-2");
	// The one that asks gives its place to the last.
	await waitCard(d!, (card) => card.stage === "working", "the last");
	assert.equal((await waitCard(c!, (card) => card.asking, "the question")).stage, "working");
	sh("touch go-4");
	await waitCard(d!, (card) => card.stage === "done", "the end");
	watching.abort();
	await watched;
	assert.equal(most, 1);
});

it("works through a run with its orchestrator: told, sending back, answering, over", async () => {
	// Every session has this one script: the orchestrator is the one whose folder is no worktree.
	const lead = (code: string, agent: string) =>
		turn(`if (mine === undefined) { ${code} } else { ${agent} } return 1;`);
	const offer = (name: string) =>
		`await tools.bash({ command: "echo ${name} > " + mine.number + ".txt && git add . && git commit -qm x" }); await ${NS}ready({ board, card: mine.id, summary: "${name}" });`;
	await script([
		lead(
			`const made = (await ${NS}create({ board, cards: [{ title: "Plain", begin: "backlog" }, { title: "Asks", begin: "backlog" }] })).cards;
await ${NS}run({ board, title: "Both", goal: "Two files", cards: made });`,
			`if (mine.title === "Asks") await tools.pi__things__workspace__ask({ question: "Red or blue?" }); else { ${offer("weak")} }`,
		),
		"Over to them.",
		// Told of the offer and the question, together or one after the other.
		lead(
			`for (const c of all) { if (c.stage === "review" && c.summary === "weak") await ${NS}send_back({ board, card: c.id, text: "Better" }); if (c.asking) await ${NS}answer({ board, card: c.id, text: "Blue" }); }`,
			offer("good"),
		),
		"Dealt with.",
		lead(
			`for (const c of all) { if (c.stage === "review" && c.summary === "weak") await ${NS}send_back({ board, card: c.id, text: "Better" }); if (c.asking) await ${NS}answer({ board, card: c.id, text: "Blue" }); }`,
			"",
		),
		"Fine.",
	]);
	await as(owner, async (ctx) => {
		const { read, write } = await held(ctx);
		assert.match((await until(read.orchestrator, () => true, ctx)).guide, /Questions from agents/);
		await write.tell({ id: "one", text: "Make both files" }, ctx);
	});
	const session = await as(
		owner,
		async (ctx) =>
			(await until((await held(ctx)).read.orchestrator, (now) => now.session !== null, within("its session", ctx)))
				.session!,
	);
	const [plainCard, asks] = await as(owner, async (ctx) =>
		until(
			(await held(ctx)).read.cards,
			(now) => now.length === 2 && now.every((card) => card.stage === "review" && card.summary === "good"),
			withAbortSignal(AbortSignal.timeout(60_000), ctx),
		),
	);
	assert.equal(plainCard!.responsible?.person, owner.person, "its cards are for who wrote to it first");
	await as(owner, async (ctx) => {
		const { read, manage } = await held(ctx);
		const [run] = await until(read.runs, (now) => now.length === 1, within("the run", ctx));
		assert.equal(run!.state, "active");
		const { entries } = await read.card({ card: asks!.id }, ctx);
		assert.ok(entries.some((each) => each.text === "Blue" && each.author.kind === "agent"));
		// The question went away with its answer; both reviews still ask a person.
		const { rows } = await (await ctx.get(RequestInbox, {})).actionablePage({ limit: 10 }, ctx);
		assert.equal(rows.length, 2);
		await manage.land({ card: plainCard!.id }, ctx);
		await manage.land({ card: asks!.id }, ctx);
		await until(read.runs, (now) => now[0]?.state === "done", within("the end", ctx));
	});
	const said = await transcript(session);
	assert.ok(said.includes("Make both files"));
	assert.ok(said.includes("The run is over"));
	assert.equal(sh("cat 1.txt 2.txt"), "good\ngood");
	assert.equal(sh("git status --porcelain"), "");
});

it("keeps the orchestrator's powers to it, and stops a run where it is", async () => {
	await script([turn(`if (mine !== undefined) await tools.bash({ command: "sleep 60" }); return 1;`), "Hm."]);
	const cards = await as(owner, async (ctx) => {
		const { read, write, settings } = await held(ctx);
		await settings.setAtOnce({ atOnce: 1 }, ctx);
		await settings.setGuide({ guide: "Be bold." }, ctx);
		await until(read.orchestrator, (now) => now.guide === "Be bold.", within("the guide", ctx));
		await write.tell({ id: "one", text: "Hello" }, ctx);
		return write.create({ cards: [plain("A"), plain("B")] }, ctx);
	});
	const session = await as(
		owner,
		async (ctx) => (await until((await held(ctx)).read.orchestrator, (now) => now.session !== null, ctx)).session!,
	);
	const asAgent = async <T>(session: SessionId, fn: (ctx: Root) => Promise<T>) =>
		(await t.client({ kind: "worker", session }, context)).root(fn, context);
	const run = await asAgent(session, async (ctx) => {
		const ref = await ctx.get(BoardKind.contract, { workspace: session, thing: board });
		const work = withTicks(ref, "work")!;
		await assert.rejects(work.landFor({ card: cards[0]! }, ctx), /errorAgentsLand/);
		return work.startRun({ title: "Run", goal: "", cards }, ctx);
	});
	const first = await waitCard(cards[0]!, (card) => card.stage === "working" && card.run === "busy", "the first");
	await asAgent(first.session!, async (ctx) => {
		const ref = await ctx.get(BoardKind.contract, { workspace: first.session!, thing: board });
		await assert.rejects(withTicks(ref, "work")!.startRun({ title: "X", goal: "", cards }, ctx), /orchestrator/);
		await assert.rejects(
			withTicks(ref, "write")!.requestChanges({ card: cards[1]!, text: "X" }, ctx),
			/orchestrator/,
		);
		await assert.rejects(withTicks(ref, "write")!.tell({ id: "x", text: "X" }, ctx), /errorPeopleOnly/);
	});
	await as(owner, async (ctx) => (await held(ctx)).write.stopRun({ run }, ctx));
	const second = await waitCard(cards[1]!, (card) => !card.autoStart, "the second");
	assert.equal(second.stage, "backlog");
	assert.equal((await waitCard(cards[0]!, () => true, "the first")).run, "busy", "agents at work go on");
});

it("shows what a card changed, sends comments on lines with the request, and keeps what landed", async () => {
	await script([
		turn(
			`await tools.bash({ command: "printf 'one\\ntwo\\nthree\\n' > a && git commit -qam x" }); await ${NS}ready({ board, card: mine.id, summary: "Counted" });`,
		),
		"Over.",
		turn(
			`await tools.bash({ command: "printf 'one\\n2\\nthree\\n' > a && git commit -qam y" }); await ${NS}ready({ board, card: mine.id, summary: "Again" });`,
		),
		"Over.",
	]);
	const [id] = await as(owner, async (ctx) =>
		(await held(ctx)).write.create({ cards: [plain("Count", { begin: "now" })] }, ctx),
	);
	const card = id!;
	await waitCard(card, (now) => now.stage === "review" && now.run === "idle", "the first offer");
	await as(owner, async (ctx) => {
		const { read, write } = await held(ctx);
		await until(read.changes, (now) => now[0]?.added === 2, within("the count", ctx));
		const diff = await read.diff({ card }, ctx);
		assert.deepEqual([diff.landed, diff.files.map((file) => file.path)], [false, ["a"]]);
		const { files } = await read.diffFiles({ card, from: diff.from, to: diff.to, paths: ["a", "../b"] }, ctx);
		assert.deepEqual(files, [{ path: "a", oldText: "one\n", newText: "one\ntwo\nthree\n", hidden: "no" }]);
		// Only what a diff of this card names is read: no other object of the repository.
		await assert.rejects(
			read.diffFiles({ card, from: diff.from, to: sh("git rev-parse HEAD^{tree}"), paths: ["a"] }, ctx),
			/errorOldChanges/,
		);
		const on = { card, path: "a", side: "new" as const };
		await write.note({ ...on, id: "n1", line: 2, endLine: 2, quote: "two", text: "A digit" }, ctx);
		await write.note({ ...on, id: "n1", line: 2, endLine: 2, quote: "two", text: "A digit, please" }, ctx);
		await until(read.notes, (now) => now.length === 1 && now[0]!.text === "A digit, please", within("the note", ctx));
		await write.requestChanges({ card, text: "" }, ctx);
		await until(read.notes, (now) => now[0]!.sent, within("it to be sent", ctx));
		const { entries } = await read.card({ card }, ctx);
		assert.equal(
			entries.find((entry) => entry.kind === "comment")?.text,
			"**`a:2`**\n```\ntwo\n```\nA digit, please",
		);
		await assert.rejects(
			write.note({ ...on, id: "n1", line: 1, endLine: 1, quote: "one", text: "Changed" }, ctx),
			/errorNote/,
		);
	});
	const again = await waitCard(card, (now) => now.summary === "Again" && now.run === "idle", "the second offer");
	assert.ok((await transcript(again.session!)).includes("A digit, please"));
	await as(owner, async (ctx) => (await held(ctx)).manage.land({ card }, ctx));
	await waitCard(card, (now) => now.stage === "done" && now.job === null, "the landing");
	await as(owner, async (ctx) => {
		const { read } = await held(ctx);
		const diff = await read.diff({ card }, ctx);
		assert.equal(diff.landed, true);
		const { files } = await read.diffFiles({ card, from: diff.from, to: diff.to, paths: ["a"] }, ctx);
		assert.equal(files[0]!.newText, "one\n2\nthree\n");
	});
});

it("abandons a card: its agent stops, its work stays on its branch, and taking it up goes on from there", async () => {
	await script([
		turn(`if (mine.title === "Try") await tools.bash({ command: "echo half > half.txt; sleep 100" }); return 1;`),
		"Hm.",
	]);
	const [id, next, idea] = await as(owner, async (ctx) =>
		(await held(ctx)).write.create(
			{
				cards: [
					plain("Try", { begin: "now" }),
					plain("Next", { blockedBy: ["#1"], begin: "when-unblocked" }),
					plain("Idea"),
				],
			},
			ctx,
		),
	);
	const working = await waitCard(id!, (card) => card.run === "busy" && card.worktree !== "", "the start");
	for (let i = 0; i < 200 && !existsSync(join(working.worktree, "half.txt")); i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
	await as(owner, async (ctx) => {
		const { read, write } = await held(ctx);
		const { statuses } = await until(read.info, () => true, ctx);
		assert.equal(statuses.at(-1)!.id, "abandoned");
		await write.move({ card: id!, status: "abandoned", before: "" }, ctx);
	});
	const over = await waitCard(id!, (card) => card.status === "abandoned" && card.job === null, "the end");
	assert.deepEqual(
		[over.stage, over.landed, over.branch, over.problem, over.archived],
		["done", null, "", null, false],
	);
	assert.ok(!existsSync(working.worktree));
	assert.equal(sh(`git show ${working.branch}:half.txt`), "half");
	assert.equal(sh("git log --oneline main | wc -l"), "1");
	await as(owner, async (ctx) => {
		const { read, write, settings } = await held(ctx);
		const { entries } = await read.card({ card: id! }, ctx);
		assert.deepEqual(
			entries.slice(-2).map((entry) => entry.text),
			["Abandoned.", `Its work is on the branch ${working.branch}.`],
		);
		// What waited for it was not unblocked by giving it up.
		assert.equal((await waitCard(next!, () => true, "the next")).stage, "backlog");
		await assert.rejects(write.move({ card: id!, status: "done", before: "" }, ctx), /errorStage/);
		const { statuses } = await until(read.info, () => true, ctx);
		await assert.rejects(
			settings.configure({ statuses: statuses.filter((status) => status.id !== "abandoned") }, ctx),
			/errorStages/,
		);
		// An idea nobody started goes and comes back as easily.
		await write.move({ card: idea!, status: "abandoned", before: "" }, ctx);
		await waitCard(idea!, (card) => card.status === "abandoned" && card.job === null, "the idea");
		await write.move({ card: idea!, status: "backlog", before: "" }, ctx);
		await write.move({ card: id!, status: "backlog", before: "" }, ctx);
		await write.start({ card: id! }, ctx);
	});
	const again = await waitCard(id!, (card) => card.session !== null && card.worktree !== "", "it to go on");
	assert.notEqual(again.session, working.session);
	assert.ok(existsSync(join(again.worktree, "half.txt")));
});

it("closes research without landing: done, nothing merged, its work on its branch", async () => {
	await script([
		turn(`await tools.bash({ command: "echo " + mine.title + " > notes.md; git add . && git commit -qm notes" });
if (mine.title === "Own") {
	let refused = "";
	try { await ${NS}finish({ board, card: mine.id, summary: "Use A" }); } catch (error) { refused = String(error); }
	await ${NS}finish({ board, card: mine.id, summary: "Use A. " + refused, keepBranch: true });
} else if (mine.title === "Next") await ${NS}finish({ board, card: mine.id, summary: "Next", keepBranch: true });
else await ${NS}ready({ board, card: mine.id, summary: "Use B" });
return 1;`),
		"Hm.",
	]);
	const [own, other, next] = await as(owner, async (ctx) =>
		(await held(ctx)).write.create(
			{
				cards: [
					plain("Own", { begin: "now" }),
					plain("Other", { begin: "now" }),
					plain("Next", { blockedBy: ["#2"], begin: "when-unblocked" }),
				],
			},
			ctx,
		),
	);
	const closed = (card: Card) => card.stage === "done" && card.job === null;
	// By its own agent, which is told of the way when it tries the other one.
	const mine = await waitCard(own!, closed, "the agent's own");
	assert.match(mine.summary, /^Use A\. .*keepBranch/s);
	assert.deepEqual([mine.status, mine.landed, mine.worktree, mine.problem], ["done", null, "", null]);
	assert.equal(sh(`git show ${mine.branch}:notes.md`), "Own");
	// By a person who may land; something left lying around is saved with it.
	const offered = await waitCard(other!, (card) => card.stage === "review" && card.run === "idle", "the offer");
	sh("echo more > more.txt", offered.worktree);
	const bob = await person(t, { name: "Bob", in: [project], role: "participant" }, context);
	await as(bob, async (ctx) => assert.equal((await held(ctx)).manage, undefined));
	await as(owner, async (ctx) => (await held(ctx)).manage.close({ card: other! }, ctx));
	const theirs = await waitCard(other!, closed, "the person's");
	assert.ok(!existsSync(offered.worktree));
	assert.equal(theirs.branch, offered.branch);
	assert.equal(theirs.summary, "Use B");
	assert.equal(sh(`git show ${theirs.branch}:more.txt`), "more");
	assert.equal(sh("git log --oneline main | wc -l"), "1", "nothing merged");
	// Unlike a card given up, it is done: what waited for it starts.
	await waitCard(next!, closed, "what waited");
	await as(owner, async (ctx) => {
		const { read, manage } = await held(ctx);
		const { entries } = await read.card({ card: other! }, ctx);
		assert.deepEqual(
			entries.slice(-2).map((entry) => entry.text),
			["Closed without landing.", `Its work is on the branch ${theirs.branch}.`],
		);
		const diff = await read.diff({ card: other! }, ctx);
		assert.deepEqual(diff.files.map((file) => file.path).sort(), ["more.txt", "notes.md"]);
		await assert.rejects(manage.close({ card: other! }, ctx), /errorStage/);
		// Archiving it asks about the branch, and can throw it away.
		await manage.archive({ card: other!, archived: true }, ctx);
		await waitCard(other!, (card) => card.problem?.kind === "archive", "the question");
		await manage.archive({ card: other!, archived: true, work: "discard" }, ctx);
	});
	await waitCard(other!, (card) => card.archived, "the archive");
	assert.equal(sh(`git branch --list ${theirs.branch}`), "");
});

it("lets the orchestrator close a card in review, and no other agent", async () => {
	await script([
		turn(`if (mine !== undefined) {
	await tools.bash({ command: "echo x > notes.md; git add . && git commit -qm notes" });
	await ${NS}ready({ board, card: mine.id, summary: "Found it" });
} else for (const card of all) if (card.stage === "review") await ${NS}close_card({ board, card: card.id });
return 1;`),
		"Hm.",
	]);
	const cards = await as(owner, async (ctx) =>
		(await held(ctx)).write.create({ cards: [plain("A", { begin: "now" }), plain("B", { begin: "now" })] }, ctx),
	);
	const review = (card: Card) => card.stage === "review" && card.run === "idle";
	const [first] = await Promise.all(cards.map((id) => waitCard(id, review, "the offer")));
	await assert.rejects(
		async () =>
			(await t.client({ kind: "worker", session: first!.session! }, context)).root(async (ctx) => {
				const ref = await ctx.get(BoardKind.contract, { workspace: first!.session!, thing: board });
				await withTicks(ref, "work")!.close({ card: cards[1]! }, ctx);
			}, context),
		/orchestrator/,
	);
	await as(owner, async (ctx) => (await held(ctx)).write.tell({ id: "one", text: "Close them" }, ctx));
	for (const id of cards) {
		const card = await waitCard(id, (now) => now.stage === "done" && now.job === null, "the end");
		assert.deepEqual([card.landed, card.summary], [null, "Found it"]);
		assert.equal(sh(`git show ${card.branch}:notes.md`), "x");
	}
	// Nobody is asked about them any more: closing a review takes a moment.
	await as(owner, async (ctx) => {
		const inbox = await ctx.get(RequestInbox, {});
		for (let left = 1, tries = 0; left > 0; tries++) {
			left = (await inbox.actionablePage({ limit: 10 }, ctx)).rows.length;
			assert.ok(tries < 100, "no requests");
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	});
});

const MERGE = `await tools.bash({ command: "git merge -q main; echo both > a && git commit -qam merged" });`;
const CHANGE = `await tools.bash({ command: "echo theirs > a && git commit -qam x" });`;
const OFFER = (summary: string) => `await ${NS}ready({ board, card: mine.id, summary: "${summary}" }); return 1;`;

/** A card offered with a change that main, changed since, conflicts with. */
async function conflicting(config: Partial<typeof FIRST_CONFIG> = {}): Promise<Card> {
	const id = await as(owner, async (ctx) => {
		const { write, settings } = await held(ctx);
		await settings.configure({ config: { ...FIRST_CONFIG, ...config } }, ctx);
		return (await write.create({ cards: [plain("Card", { begin: "now" })] }, ctx))[0]!;
	});
	const offered = await waitCard(id, (card) => card.stage === "review" && card.run === "idle", "the review");
	sh("echo ours > a && git commit -qam y");
	return offered;
}

const openRequests = () =>
	as(owner, async (ctx) => (await (await ctx.get(RequestInbox, {})).actionablePage({ limit: 10 }, ctx)).rows.length);

it("lands an approved card by itself once its agent solved a merge conflict", async () => {
	await script([turn(CHANGE + OFFER("First")), "Offered.", turn(MERGE + OFFER("Whole")), "Merged."]);
	const { id, session } = await conflicting({ checks: ["grep -q . a"] });
	await as(owner, async (ctx) => (await held(ctx)).manage.land({ card: id }, ctx));
	const done = await waitCard(id, (card) => card.stage === "done" && card.job === null, "the landing");
	assert.equal(done.problem, null);
	assert.equal(sh("cat a"), "both");
	assert.equal(sh("git log --format=%s"), "Card\ny\nfirst");
	assert.ok((await transcript(session!)).includes("approved the card, and that still holds"));
	assert.equal(await openRequests(), 0);
	await as(owner, async (ctx) => {
		const { entries } = await (await held(ctx)).read.card({ card: id }, ctx);
		const events = entries.map((each) => each.text);
		assert.ok(events.some((text) => text.startsWith("Landing again: ")));
		assert.ok(events.some((text) => /^Landed in main .* Approved by /.test(text)));
	});
});

it("asks again when a check fails after the merge", async () => {
	await script([
		turn(CHANGE + OFFER("First")),
		"Offered.",
		turn(MERGE + OFFER("Merged")),
		"Merged.",
		turn(`await tools.bash({ command: "echo ok > ok && git add ok && git commit -qm ok" }); ${OFFER("Fixed")}`),
		"Fixed.",
	]);
	const { id } = await conflicting({ checks: ["test -f ok"] });
	await as(owner, async (ctx) => (await held(ctx)).manage.land({ card: id }, ctx));
	const asks = (card: Card) => card.stage === "review" && card.summary === "Fixed" && card.run === "idle";
	assert.equal((await waitCard(id, asks, "the review")).job, null);
	assert.equal(sh("git log --format=%s"), "y\nfirst");
	assert.equal(await openRequests(), 1);
});

it("asks again when a person wants something else while the conflict is solved", async () => {
	await script([
		turn(CHANGE + OFFER("First")),
		"Offered.",
		turn(
			`await tools.bash({ command: "until test -f ${folder}/.git/go; do sleep 0.1; done" }); ${MERGE}${OFFER("Merged")}`,
		),
		"Merged.",
		"Noted.",
	]);
	const { id } = await conflicting();
	await as(owner, async (ctx) => (await held(ctx)).manage.land({ card: id }, ctx));
	const solving = await waitCard(id, (card) => card.stage === "working" && card.run === "busy", "the merge");
	assert.match(solving.progress, /^Approved/);
	await as(owner, async (ctx) =>
		(await held(ctx)).write.comment({ card: id, text: "Rename it too", toAgent: true }, ctx),
	);
	assert.equal((await waitCard(id, () => true, "the card")).progress, "");
	sh("touch .git/go");
	const asks = (card: Card) => card.stage === "review" && card.summary === "Merged" && card.run === "idle";
	assert.equal((await waitCard(id, asks, "the review")).job, null);
	assert.equal(sh("git log --format=%s"), "y\nfirst");
	assert.equal(await openRequests(), 1);
});
