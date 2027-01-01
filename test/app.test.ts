// The app in a real browser on a real Pi with real sessions: every flow a person has, as they do it. Screenshots go to
// `PI_ROAM_SHOTS` (`/tmp/pi-roam-shots`): look at them after a change of the looks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	ThingsList,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	ids,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	SHOTS,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { type BoardId, BoardKind, type Card, type NewCard } from "../contract.ts";
import { NS, turnOn } from "./script.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const APP = "app=mitsuhiko.kanbanestrator.app";

let page: OpenedPage;
let folder: string;
let pi: WorkspaceId;
let project: WorkspaceId;
let board: BoardId;
type Root = Ctx<PiRoamPrincipal>;

const sh = (command: string) => execFileSync("sh", ["-c", command], { cwd: folder, encoding: "utf8" }).trim();
const shot = (name: string) => page.browser.screenshot(join(SHOTS, `kanban-${name}.png`));

/** What each card's agent does, by its title; its second turn ends. */
const WORK = `
if (mine.title.startsWith("Dark")) {
  await ${NS}progress({ board, card: mine.id, text: "Trying the new palette on the settings page" });
  await tools.bash({ command: "sleep 100" });
} else if (mine.title.startsWith("Fix")) {
  await tools.bash({ command: "echo fixed > login.txt && git add . && git commit -qm fix" });
  await ${NS}ready({ board, card: mine.id, summary: "The button now shows a spinner and can't be pressed twice.\\n\\n- Added a **pending** state to the login form\\n- Tested by hand and with a new test", screenshots: ["${ROOT.replace(/\\/g, "/")}test/shot.png"] });
} else if (mine.title.startsWith("Which")) {
  await tools.pi__things__workspace__ask({ question: "Should old exports keep working?", choices: ["Yes", "No"] });
}
return 1;`;

beforeEach(async () => {
	folder = await realpath(await mkdtemp(join(tmpdir(), "kanbanestrator-app-")));
	sh(
		"git init -q -b main && git config user.name T && git config user.email t@example.com && echo one > a && git add . && git commit -qm first",
	);
	page = await openPage({ plugins: [ROOT, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, context);
	await makeProject();
});
afterEach(async () => {
	await page?.close(context);
	await rm(folder, { recursive: true, force: true });
});

async function makeProject(): Promise<void> {
	await page.server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		pi = await things.pi({}, ctx);
		const machine = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
		const by = { kind: "person", person: page.as.person } as const;
		const input = { folder: ids.folder(folder), machine };
		project = (await makeWorkspace(things, Project, { workspace: pi, name: "Webshop", input, by }, ctx)).workspace;
	}, context);
}

async function asOwner<T>(fn: (ctx: Root) => Promise<T>): Promise<T> {
	return (await page.server.client(page.as, context)).root(fn, context);
}

async function makeBoard(work = WORK): Promise<void> {
	await page.server.host.root(async (ctx) => {
		const by = { kind: "person", person: page.as.person } as const;
		const made = await makeThing(
			await ctx.get(Things, {}),
			BoardKind,
			{ workspace: project, name: "Board", input: {}, by },
			ctx,
		);
		board = made.thing as BoardId;
	}, context);
	await asOwner(async (ctx) => {
		const provider = await testModelProvider(
			page.server,
			{ workspace: project, by: page.as, script: [turnOn(board, work), "Done for now."] },
			ctx,
		);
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

async function create(cards: NewCard[]): Promise<void> {
	await asOwner(async (ctx) => {
		const ref = await ctx.get(BoardKind.contract, { workspace: project, thing: board });
		await withTicks(ref, "write")!.create({ cards }, ctx);
	});
}

async function waitCards(test: (cards: readonly Card[]) => boolean, what: string): Promise<void> {
	await asOwner(async (ctx) => {
		const ref = await ctx.get(BoardKind.contract, { workspace: project, thing: board });
		await until(withTicks(ref, "read")!.cards, test, within(what, ctx));
	});
}

const boardAddress = (rest = "") => `/w/${pi}/${project}/t/${board}${rest}?${APP}`;
const has = (text: string) => `document.body.innerText.includes(${JSON.stringify(text)})`;
const button = (text: string) =>
	`[...document.querySelectorAll("button")].find((b) => b.innerText.trim() === ${JSON.stringify(text)} && !b.disabled)`;
const press = async (text: string) => {
	await page.browser.wait(`${button(text)} !== undefined`);
	await page.browser.evaluate(`${button(text)}.click()`);
};

const SEED: NewCard[] = [
	{
		title: "Fix double submit on login",
		begin: "now",
		description: "Pressing **Log in** twice sends two requests.",
		labels: ["bug"],
	},
	{ title: "Which export format should the report use?", begin: "now", labels: ["reports"] },
	{ title: "Dark mode for the settings page", begin: "now", description: "Use the new palette." },
	{ title: "Write the release notes", begin: "when-unblocked", blockedBy: ["#1", "#3"] },
	{
		title: "Speed up the product search, which takes several seconds for customers with large catalogues",
		begin: "backlog",
		description: "Most of the time is spent in the filter query.",
	},
	{ title: "Call the printer about the new labels", begin: "backlog", mine: true },
];

it(
	"adds a board to a project, takes a card with a picture, and shows it all on a board",
	{ timeout: 40_000 },
	async () => {
		const { browser } = page;
		await page.open(`/?${APP}`);
		await browser.wait(has("Nothing needs you."));
		await shot("empty-home");
		// An existing project is picked by name.
		const row = (title: string) => `[data-command-menu] [data-command-row=${JSON.stringify(title)}]`;
		await press("Add a board");
		await browser.settled(row("Webshop"));
		await shot("add-board");
		await browser.click(row("Webshop"));
		await browser.wait('document.querySelector("[data-capture] textarea") !== null');
		await shot("empty-board");
		// The board found the project's folder by itself.
		await browser.evaluate('document.querySelector("[aria-label=\\"Board settings\\"]").click()');
		await browser.wait(has("Checks before landing"));
		assert.ok(await browser.evaluate<boolean>(has(folder.split("/").at(-1)!)));
		await shot("settings");
		// Real presses, where a person would: every control gets its own, and nothing lies over the page.
		const pressAt = (selector: string) =>
			browser.evaluate<boolean>(
				`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e === hit || e.contains(hit); })()`,
			);
		for (const control of ["input[type=checkbox]", "select", "textarea", 'input[value=".worktrees"]'])
			assert.ok(await pressAt(`[data-kanban-settings] ${control}`), `${control} can be pressed`);
		assert.ok(await pressAt('a[href*="~inbox"]'), "and so can the sidebar");
		await browser.click("[data-kanban-settings] input[type=checkbox]");
		await browser.wait('document.querySelector("[data-kanban-settings] input[type=checkbox]").checked');
		await browser.click("[data-kanban-settings] input[type=checkbox]");
		await browser.wait('!document.querySelector("[data-kanban-settings] input[type=checkbox]").checked');
		await browser.back();
		await browser.wait('document.querySelector("[data-capture] textarea") !== null');
		await browser.type("[data-capture] textarea", "A button that does nothing");
		await browser.evaluate(`(async () => {
		const canvas = document.createElement("canvas"); canvas.width = 800; canvas.height = 500;
		const c = canvas.getContext("2d"); c.fillStyle = "#dde7ff"; c.fillRect(0,0,800,500); c.fillStyle = "#3355cc"; c.fillRect(300,200,200,60);
		const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
		const data = new DataTransfer(); data.items.add(new File([blob], "shot.png", { type: "image/png" }));
		document.querySelector("[data-capture] textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
	})()`);
		await browser.wait('document.querySelector("[data-capture] li img") !== null');
		await shot("capture");
		await browser.enter();
		await browser.wait('document.querySelector("[data-card] img") !== null');
		assert.equal(await browser.evaluate('document.querySelector("[data-capture] textarea").value'), "");
		await shot("captured");
	},
);

it("works through To do: reviews with pictures, lands, answers, and drags", { timeout: 40_000 }, async () => {
	const { browser } = page;
	await makeBoard();
	await create(SEED);
	await waitCards(
		(cards) =>
			cards.some((card) => card.stage === "review" && card.run === "idle") &&
			cards.some((card) => card.asking) &&
			cards.some((card) => card.progress !== ""),
		"the agents at work",
	);
	await page.open(boardAddress());
	await browser.wait('document.querySelectorAll("[data-card]").length === 6');
	await browser.wait('document.querySelector("[data-card] img") !== null');
	await shot("board");
	await browser.colorScheme("dark");
	await shot("board-dark");
	await browser.colorScheme("light");

	// Drag a backlog card to Working: it starts.
	await browser.evaluate(`(async () => {
		const card = [...document.querySelectorAll('[data-column="backlog"] [data-card]')].find((c) => c.innerText.includes("Speed up"));
		const column = document.querySelector('[data-column="working"]');
		const data = new DataTransfer();
		const at = column.getBoundingClientRect();
		const fire = (on, type) => on.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: at.x + 50, clientY: at.bottom - 20 }));
		const frame = () => new Promise((done) => setTimeout(done, 50));
		fire(card, "dragstart"); await frame();
		fire(column, "dragover"); await frame();
		window.dropHint = column.innerText;
		fire(column, "drop"); fire(card, "dragend");
	})()`);
	assert.match(await browser.evaluate<string>("window.dropHint"), /Drop to start/);
	await waitCards(
		(cards) => cards.some((card) => card.title.startsWith("Speed") && card.stage === "working"),
		"the drop",
	);

	// To do: the question first, then the review; landing brings the next one.
	await page.open(`/?${APP}`);
	await browser.wait('document.querySelectorAll("[data-todo]").length >= 2');
	await shot("todo");
	await browser.evaluate(
		'[...document.querySelectorAll("[data-todo]")].find((b) => b.innerText.includes("Fix double")).click()',
	);
	await browser.wait('document.querySelector("[data-panel] [data-land]") !== null');
	await browser.wait('document.querySelector("[data-panel] img") !== null');
	await shot("review");
	assert.ok((await browser.box('[data-panel] textarea[aria-label="Title"]')).height > 20, "the title shows");
	const typeface = (selector: string) =>
		browser.evaluate<string>(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).fontFamily`);
	assert.equal(await typeface('[data-panel] [class*="words"] p'), await typeface("[data-panel] [data-land]"));
	await browser.click("[data-land]");
	await waitCards((cards) => cards.some((each) => each.landed !== null && each.job === null), "the landing");
	assert.equal(sh("cat login.txt"), "fixed");
	await browser.wait('!document.querySelector("[data-panel]")?.innerText.includes("Fix double")');
	await shot("next");
	// A question is answered where it was asked, beside the card.
	await browser.evaluate(
		'[...document.querySelectorAll("[data-todo]")].find((b) => b.innerText.includes("Which export")).click()',
	);
	await browser.wait(has("Should old exports keep working?"));
	await shot("question");
	await browser.click('[aria-label="Full width"]');
	await browser.wait('document.querySelector("[data-panel][data-wide]") !== null');
	await shot("wide");
	await browser.click('[aria-label="Beside the board"]');

	await page.open(`/?${APP}`.replace("?", "-/~all?"));
	await browser.wait(has("All boards"));
	await shot("overview");
});

it("fits a phone", { timeout: 40_000 }, async () => {
	const { browser } = page;
	await makeBoard();
	await create(SEED);
	await waitCards(
		(cards) =>
			cards.some((card) => card.stage === "review" && card.run === "idle") && cards.some((card) => card.asking),
		"the agents",
	);
	await browser.size(PHONE);
	await page.open(`/?${APP}`);
	await browser.wait('document.querySelectorAll("[data-todo]").length >= 2');
	await shot("phone-todo");
	await browser.evaluate(
		'[...document.querySelectorAll("[data-todo]")].find((b) => b.innerText.includes("Fix double")).click()',
	);
	await browser.wait('document.querySelector("[data-panel] img") !== null');
	await shot("phone-review");
	assert.ok(
		await browser.evaluate<boolean>("document.documentElement.scrollWidth <= innerWidth"),
		"nothing sticks out",
	);
	await page.open(boardAddress());
	await browser.wait('document.querySelector("[data-card]") !== null');
	await shot("phone-board");
	await browser.click('[aria-label="Show boards"]');
	await browser.wait(has("All boards"));
	await shot("phone-rail");
});

it("makes a project with its board, and answers the Inbox, without leaving the app", { timeout: 40_000 }, async () => {
	const { browser } = page;
	const row = (title: string) => `[data-command-menu] [data-command-row=${JSON.stringify(title)}]`;
	await page.open(`/?${APP}`);
	await browser.wait(has("Nothing needs you."));
	await press("Add a board");
	await browser.settled(row("New project…"));
	await browser.click(row("New project…"));
	const picker = "[data-coding-folder] [data-sessions-location]";
	await browser.wait(`document.querySelector(${JSON.stringify(picker)}) !== null`);
	await shot("new-project");
	await browser.click(picker);
	await browser.settled(row("Home"));
	await browser.click(row("Home"));
	await browser.wait('document.querySelector("[data-command-menu]") === null');
	await browser.wait('document.querySelector("[data-things-make-go]:not([disabled])") !== null');
	await browser.click("[data-things-make-go]");
	await browser.wait('document.querySelector("[data-capture] textarea") !== null');
	assert.ok(await browser.evaluate<boolean>('document.querySelector("[data-kanban-app]") !== null'));
	await shot("project-made");

	await makeBoard();
	await create(SEED.slice(0, 2));
	await waitCards(
		(cards) =>
			cards.some((card) => card.asking) && cards.some((card) => card.stage === "review" && card.run === "idle"),
		"the agents",
	);
	await browser.wait(`document.querySelector('a[href*="~inbox"]') !== null`);
	await browser.click('a[href*="~inbox"]');
	await browser.wait('document.querySelectorAll("[data-kanban-inbox] [data-request]").length === 2');
	assert.ok(
		await browser.evaluate<boolean>('document.querySelector("[data-kanban-app]") !== null'),
		"still in the app",
	);
	await browser.evaluate(
		'[...document.querySelectorAll("[data-request]")].find((b) => b.innerText.includes("old exports")).click()',
	);
	await browser.wait(
		'document.querySelector("[data-inbox-request] input[type=radio], [data-inbox-request] [role=radio]") !== null',
	);
	await shot("inbox");
	await browser.evaluate(
		'[...document.querySelectorAll("[data-request]")].find((b) => b.innerText.includes("Fix double")).click()',
	);
	await browser.wait('document.querySelector("[data-inbox-request]")?.innerText.includes("Request changes")');
	await shot("inbox-review");
	await browser.evaluate(
		'[...document.querySelectorAll("[data-inbox-request] button")].find((b) => b.innerText.trim() === "Land").click()',
	);
	await waitCards((cards) => cards.some((card) => card.landed !== null && card.job === null), "the landing");
	await press("Closed");
	await browser.wait('document.querySelector("[data-kanban-inbox] [data-request]")?.innerText.includes("Answered")');
});

it(
	"queues a whole backlog, shows what runs under its board, and lists the other sessions apart",
	{
		timeout: 40_000,
	},
	async () => {
		const { browser } = page;
		await makeBoard();
		await create(
			["one", "two", "three", "four", "five"].map((name) => ({ title: `Dark ${name}`, begin: "backlog" as const })),
		);
		await page.open(boardAddress());
		await press("Queue all");
		await browser.wait('document.querySelectorAll("[data-running]").length === 3');
		await browser.wait(has("2 queued"));
		await browser.wait('document.querySelector("[data-running]").innerText.includes("Trying the new palette")');
		assert.equal(
			await browser.evaluate("document.querySelectorAll('[data-column=\"working\"] [data-card]').length"),
			3,
		);
		await shot("queue");
		await press("Clear queue");
		await browser.wait(`!${has("2 queued")}`);
		await browser.click('a[href*="~sessions"]');
		await browser.wait('document.querySelector("[data-kanban-sessions]") !== null');
		await browser.wait(has("Every session belongs to a card."));
		await shot("sessions");
	},
);

it("talks to the orchestrator beside the board, and shows its run", { timeout: 40_000 }, async () => {
	const { browser } = page;
	await makeBoard(`
if (mine === undefined) {
	const cards = all.filter((c) => c.stage === "backlog").map((c) => c.id);
	if (cards.length > 0) await ${NS}run({ board, title: "Clear the backlog", goal: "Everything done", cards });
	return 1;
}
await ${NS}progress({ board, card: mine.id, text: "Reading the code" });
await tools.bash({ command: "sleep 100" }); return 1;`);
	await create(["one", "two", "three", "four", "five"].map((title) => ({ title, begin: "backlog" as const })));
	await page.open(boardAddress());
	await browser.wait('document.querySelector("[data-orchestrator-open]") !== null');
	await browser.click("[data-orchestrator-open]");
	await press("Work through everything in the backlog and tell me what came of it.");
	await shot("orchestrator-first");
	await browser.click("[data-orchestrator] textarea");
	await browser.enter();
	await browser.wait('document.querySelector("[data-run]") !== null');
	await browser.wait('document.querySelector("[data-run]").innerText.includes("3 running")');
	await browser.wait('document.querySelector("[data-orchestrator]").innerText.includes("Work through everything")');
	await shot("orchestrator");
	// Later words go through the session's own field, or from the board's.
	await browser.click('[data-orchestrator] [aria-label="Close"]');
	await browser.type("[data-capture] textarea", "And how is it going?");
	await browser.click("[data-ask-orchestrator]");
	await browser.wait('document.querySelector("[data-orchestrator]")?.innerText.includes("And how is it going?")');
	await browser.click('[data-orchestrator] [aria-label="Instructions for the orchestrator"]');
	await browser.wait(
		'(() => { const e = [...document.querySelectorAll("textarea")].find((e) => e.value.includes("Questions from agents")); return e !== undefined && e.getBoundingClientRect().top < innerHeight; })()',
	);
	await shot("guide");
});

it("reads a card's changes, comments on a line and sends it back", { timeout: 60_000 }, async () => {
	const { browser } = page;
	sh(`mkdir -p src docs && cat > src/cart.ts <<'E'
export type Item = { name: string; price: number };

/** What everything costs. */
export function total(items: Item[]): number {
	let sum = 0;
	for (const item of items) sum += item.price;
	return sum;
}
E
echo "# Shop" > docs/shop.md && git add . && git commit -qm cart`);
	await makeBoard(`
if (mine.stage === "working") {
	await tools.bash({ command: \`cat > src/cart.ts <<'E'
export type Item = { name: string; price: number; count: number };

/** What everything costs, with the discount taken off. */
export function total(items: Item[], discount = 0): number {
	const sum = items.reduce((all, item) => all + item.price * item.count, 0);
	return sum * (1 - discount);
}
E
printf '# Shop\\n\\nPrices count **every** item.\\n' > docs/shop.md; echo '{ "rate": 0.1 }' > src/discount.json; git add . && git commit -qm discount\` });
	await ${NS}ready({ board, card: mine.id, summary: "The cart counts items and takes a **discount**.\\n\\n- \`total\` has a second parameter\\n- Documented in the shop's page" });
}
return 1;`);
	await create([{ title: "Discounts in the cart", begin: "now" }]);
	await waitCards((cards) => cards.some((card) => card.stage === "review" && card.run === "idle"), "the offer");
	await page.open(boardAddress());
	await browser.wait('document.querySelector("[data-card] [data-changes-link]")?.innerText.includes("3 files")');
	await shot("counts");
	// From the tile and from the open card alike, the page goes on without a load, and Back returns.
	await browser.evaluate("window.sameLoad = true");
	await browser.click("[data-card]");
	await browser.click("[data-panel] [data-changes-link]");
	await browser.wait('document.querySelector("[data-changes-page]") !== null');
	await browser.back();
	await browser.wait('document.querySelector("[data-panel]") !== null');
	await browser.back();
	await browser.wait('document.querySelector("[data-panel]") === null');
	await browser.click("[data-card] [data-changes-link]");
	await browser.wait('document.querySelector("[data-changes-page] diffs-container") !== null');
	assert.equal(await browser.evaluate("window.sameLoad"), true, "without a load");
	const inView = (test: string) =>
		`[...document.querySelectorAll("diffs-container")].some((e) => { const r = e.shadowRoot; return ${test}; })`;
	await browser.wait(inView('r.textContent.includes("discount = 0")'));
	// Colored, although the page refuses inline styles: a token has another color than plain text.
	await browser.wait(
		inView('new Set([...r.querySelectorAll("[data-line] span")].map((s) => getComputedStyle(s).color)).size > 2'),
	);
	await shot("changes");
	// A comment from the button beside a line, under real presses.
	const line = await browser.evaluate<{ x: number; y: number }>(
		`(() => { for (const e of document.querySelectorAll("diffs-container")) for (const l of e.shadowRoot.querySelectorAll("[data-line]")) if (l.textContent.includes("return sum * (1")) { const b = l.getBoundingClientRect(); return { x: b.x + 40, y: b.y + b.height / 2 }; } })()`,
	);
	assert.ok(line);
	await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: line.x, y: line.y });
	const plus = inView('r.querySelector("[data-utility-button]") !== null');
	await browser.wait(plus);
	const at = await browser.evaluate<{ x: number; y: number }>(
		`(() => { for (const e of document.querySelectorAll("diffs-container")) { const b = e.shadowRoot.querySelector("[data-utility-button]")?.getBoundingClientRect(); if (b?.width) return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; } })()`,
	);
	for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
		await browser.call("Input.dispatchMouseEvent", {
			type,
			...at,
			button: type === "mouseMoved" ? "none" : "left",
			clickCount: 1,
		});
	await browser.type("[data-writing] textarea", "Round this to cents.");
	await shot("comment");
	await press("Add comment");
	await browser.wait('document.querySelector("[data-note]")?.innerText.includes("Round this to cents.")');
	await browser.click('[data-slot="after:docs/shop.md"] input');
	await browser.wait(has("1 of 3 viewed"));
	await press("In one column");
	await shot("changes-commented");
	await browser.colorScheme("dark");
	await shot("changes-dark");
	await browser.colorScheme("light");
	assert.ok(
		!(await browser.evaluate<boolean>(inView('r.querySelector("kb-style")?.getBoundingClientRect().height > 0'))),
	);
	await browser.size(PHONE);
	await shot("changes-phone");
	await browser.size(DESKTOP);
	await browser.click("[data-changes-page] [data-changes]");
	await browser.wait(has("1 comment goes to the agent with this."));
	await press("Send to the agent");
	await asOwner(async (ctx) => {
		const ref = await ctx.get(BoardKind.contract, { workspace: project, thing: board });
		const read = withTicks(ref, "read")!;
		await until(read.notes, (now) => now[0]?.sent === true, within("the comment", ctx));
		assert.match(read.notes.value[0]!.quote, /return sum \* \(1 - discount\)/);
	});
	assert.deepEqual(
		await browser.evaluate(
			"performance.getEntriesByType('resource').filter((e) => e.name.includes('/viewer/') && e.responseStatus >= 400).length",
		),
		0,
	);
});

it("drags the side columns to a width that stays", { timeout: 45_000 }, async () => {
	const { browser } = page;
	await makeBoard();
	await create([{ title: "A card", begin: "backlog" }]);
	await page.open(boardAddress());
	const widthOf = async (selector: string) => Math.round((await browser.box(selector)).width);
	const middle = async (name: string) => {
		const box = await browser.box(`[data-resizer="${name}"]`);
		return { x: box.x, y: box.y + box.height / 2 };
	};
	const drag = async (name: string, by: number) => {
		const { x, y } = await middle(name);
		const mouse = (type: string, to: number, more = {}) =>
			browser.call("Input.dispatchMouseEvent", { type, x: to, y, button: "left", clickCount: 1, ...more });
		await mouse("mouseMoved", x, { button: "none" });
		await mouse("mousePressed", x, { buttons: 1 });
		for (const part of [0.3, 0.7, 1]) await mouse("mouseMoved", x + by * part, { buttons: 1 });
		await mouse("mouseReleased", x + by);
	};
	await browser.wait('document.querySelector("[data-resizer=rail]") !== null');
	const rail = "[data-kanban-app] > nav";
	const first = await widthOf(rail);
	await drag("rail", 100);
	assert.equal(await widthOf(rail), first + 100);
	await drag("rail", -900);
	assert.equal(await widthOf(rail), 160, "never too narrow to use");
	await drag("rail", 140);
	await browser.reload();
	await browser.wait('document.querySelector("[data-resizer=rail]") !== null');
	assert.equal(await widthOf(rail), 300, "kept over a reload");
	// The panel grows the other way, and its own width isn't the sidebar's.
	await browser.click("[data-card]");
	await browser.wait('document.querySelector("[data-resizer=panel]") !== null');
	const panel = await widthOf("[data-panel]");
	await drag("panel", -80);
	assert.equal(await widthOf("[data-panel]"), panel + 80);
	assert.equal(await widthOf(rail), 300);
	await shot("resized");
	// Full width is all there is beside the sidebar, which stays, whatever width the panel was given.
	await browser.click('[data-panel] [aria-label="Full width"]');
	await browser.wait('document.querySelector("[data-panel][data-wide]") !== null');
	assert.equal(await widthOf("[data-panel]"), (await widthOf("[data-kanban-app]")) - 300);
	assert.equal((await browser.box("[data-panel]")).x, 300);
	assert.ok(
		await browser.evaluate('document.querySelector("[data-resizer=panel]").getBoundingClientRect().height === 0'),
	);
	await shot("wide");
	await browser.click('[data-panel] [aria-label="Beside the board"]');
	await browser.wait('document.querySelector("[data-panel][data-wide]") === null');
	await browser.evaluate(
		'document.querySelector("[data-resizer=rail]").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))',
	);
	await browser.wait(`Math.round(document.querySelector("${rail}").getBoundingClientRect().width) === ${first}`);
	await browser.size(PHONE);
	await browser.wait('document.querySelector("[data-resizer]") === null');
});

it("abandons a card from its menu, and takes it up again", { timeout: 40_000 }, async () => {
	const { browser } = page;
	await makeBoard();
	await create([
		{ title: "Rewrite it all in one go", begin: "backlog" },
		{ title: "Fix the footer", begin: "backlog" },
	]);
	await page.open(boardAddress());
	await browser.wait('document.querySelectorAll("[data-card]").length === 2');
	// Empty, it is a strip that fits beside the others, so there is somewhere to drop.
	const strip = await browser.box("[data-column=abandoned]");
	assert.ok(strip.x + strip.width <= DESKTOP.width, "in sight without scrolling");
	await shot("abandoned-empty");
	await browser.click('[data-card] [aria-label^="More for"]');
	await browser.click('[data-card-act="to-abandoned"]');
	const inIt = 'document.querySelector("[data-column=abandoned] [data-card]")';
	await browser.wait(`${inIt} !== null`);
	await browser.colorScheme("light");
	await browser.evaluate(`${inIt}.scrollIntoView()`);
	await shot("abandoned");
	await browser.click("[data-column=abandoned] [data-card]");
	await press("Take it up again");
	await browser.wait(`${inIt} === null`);
});

it("follows every kind of link of its own without loading the page anew", { timeout: 45_000 }, async () => {
	const { browser } = page;
	await makeBoard();
	await create(SEED);
	await waitCards((cards) => cards.some((card) => card.stage === "review" && card.run === "idle"), "a review");
	await page.open(boardAddress());
	await browser.wait('document.querySelector("[data-card] [data-changes-link]") !== null');
	await browser.evaluate("window.sameLoad = true");
	const follow = async (selector: string, there: string) => {
		await browser.wait(`document.querySelector(${JSON.stringify(selector)}) !== null`);
		await browser.click(selector);
		await browser.wait(there);
		assert.equal(await browser.evaluate("window.sameLoad === true"), true, `${selector} loaded the page anew`);
	};
	const at = (part: string) => `location.pathname.includes(${JSON.stringify(part)})`;
	await follow("[data-card] [data-changes-link]", at("~changes"));
	await follow("nav [data-running]", at("~card"));
	await follow('nav a[href*="~all"]', at("~all"));
	await follow('main a[href*="~card"]', at("~card"));
	await follow('nav a[href*="~sessions"]', at("~sessions"));
	await follow('nav a[href*="~inbox"]', at("~inbox"));
	const offered = '[...document.querySelectorAll("[data-request]")].find((e) => e.innerText.includes("Fix"))';
	await browser.wait(`${offered} !== undefined`);
	const review = await browser.evaluate<string>(`${offered}.dataset.request`);
	for (const part of ["~changes", "~card"]) {
		await follow('nav a[href*="~inbox"]', at("~inbox"));
		await browser.click(`[data-request="${review}"]`);
		await follow(`[data-inbox-request] a[href*="${part}"]`, at(part));
	}
});

it("works by touch on a phone: swipes, keeps its place, and comments with a tap", { timeout: 45_000 }, async () => {
	const { browser } = page;
	await makeBoard();
	await create([
		SEED[0]!,
		...Array.from({ length: 14 }, (_, at): NewCard => ({ title: `Later thing ${at + 1}`, begin: "backlog" })),
	]);
	await waitCards((cards) => cards.some((card) => card.stage === "review" && card.run === "idle"), "a review");
	await browser.size(PHONE);
	await page.open(boardAddress());
	const shown = 'document.querySelector("[data-column]")?.dataset.column';
	const stage = async (name: string) => browser.wait(`${shown} === ${JSON.stringify(name)}`);
	const tap = async (x: number, y: number) => {
		await browser.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
		await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	};
	// What needs someone comes first; a swipe goes to the column before.
	await stage("review");
	await browser.swipe(100, 600, 300, 600);
	await stage("working");
	await browser.swipe(100, 600, 300, 600);
	await stage("backlog");
	// The whole board scrolls under a finger that starts on a card, and its tabs stay in sight.
	const board = 'document.querySelector("[data-kanban-board]").scrollTop';
	await browser.swipe(200, 700, 200, 200);
	await browser.wait(`${board} > 200`);
	assert.ok((await browser.box("[data-kanban-board] [role=tablist]")).y < 80, "the tabs stay");
	assert.equal(await browser.evaluate(shown), "backlog");
	await shot("phone-scrolled");
	// It glides on after the finger is gone.
	let before = -1;
	for (let now = await browser.evaluate<number>(board); now !== before; now = await browser.evaluate<number>(board)) {
		before = now;
		await new Promise((done) => setTimeout(done, 250));
	}
	await tap(150, 500);
	await browser.wait('document.querySelector("[data-panel]") !== null');
	assert.equal((await browser.box("[data-panel]")).width, PHONE.width, "the card has the whole width");
	await browser.click('[data-panel] [aria-label="Close"]');
	await stage("backlog");
	assert.ok(Math.abs((await browser.evaluate<number>(board)) - before) < 2, "back where it was");

	// A line that is tapped takes a comment; long ones go on below.
	await browser.evaluate(
		'[...document.querySelectorAll("[role=tab]")].find((e) => e.innerText.startsWith("Review")).click()',
	);
	await browser.click("[data-card] [data-changes-link]");
	const line = 'document.querySelector("diffs-container")?.shadowRoot?.querySelector("[data-line]")';
	await browser.wait(`${line} != null`);
	const at = await browser.evaluate<{ x: number; y: number }>(
		`(() => { const box = ${line}.getBoundingClientRect(); return { x: box.x + 40, y: box.y + box.height / 2 }; })()`,
	);
	await tap(at.x, at.y);
	await browser.wait('document.querySelector("[data-writing] textarea") !== null');
	await shot("phone-comment");
	assert.ok(await browser.evaluate<boolean>("document.documentElement.scrollWidth <= innerWidth"));
});

it("lines up with the title bar a phone's shell shares with it", { timeout: 45_000 }, async () => {
	await page.close(context);
	// A plugin may not lie inside another one.
	const shell = await mkdtemp(join(tmpdir(), "kanban-test-shell-"));
	await cp(join(ROOT, "test/shell"), shell, { recursive: true });
	await symlink(join(ROOT, "node_modules"), join(shell, "node_modules"));
	page = await openPage({ plugins: [ROOT, TEST_MODEL_PROVIDER, shell], as: owner, viewport: PHONE }, context);
	await makeProject();
	const { browser } = page;
	await makeBoard();
	await create([SEED[2]!]);
	await waitCards((cards) => cards.some((card) => card.run === "busy" && card.session !== null), "an agent");
	await page.open(boardAddress());
	await browser.click("[data-card]");
	await browser.wait('document.querySelector("[data-panel] textarea") !== null');
	await browser.settled("[data-phone-menu]");
	const middle = async (selector: string) => {
		const box = await browser.box(selector);
		return Math.round(box.x + box.width / 2);
	};
	const head = "[data-panel] > header";
	// The app's button has the place the shell keeps, so there is one menu button, not two.
	assert.equal((await browser.box('[aria-label="Show boards"]')).x, 8);
	assert.equal(await middle(`${head} > [aria-label^="More for"]`), await middle("[data-phone-menu]"));
	assert.equal(await middle(`${head} > [aria-label="Close"]`), PHONE.width - 24);
	await shot("phone-shell");
	await browser.evaluate('document.querySelector("[data-panel] [aria-label=Comment]").scrollIntoView()');
	await shot("phone-shell-comment");
	await browser.click('[aria-label="Show boards"]');
	await browser.wait(has("All boards"));
});

it("keeps many runs to one line, which opens to a list that scrolls", { timeout: 45_000 }, async () => {
	const { browser } = page;
	const titles = [
		"Virtual threads: stacks or coroutines",
		"Linux, and the plan for library, intrinsics and Windows",
		"Fewer allocations",
		"Trial: errors in signatures",
		"Shorter services: `provide x;` and `needs A, B`",
		"Structured concurrency in the language, and the build in simp",
		"Faster tests",
	];
	await makeBoard(`
if (mine === undefined) {
	const cards = all.filter((c) => c.stage === "backlog").map((c) => c.id);
	const titles = ${JSON.stringify(titles)};
	for (const [at, title] of titles.entries()) await ${NS}run({ board, title, goal: "", cards: cards.slice(at, at + 1) });
	return 1;
}
await tools.bash({ command: "sleep 100" }); return 1;`);
	await create(titles.map((title) => ({ title, begin: "backlog" as const })));
	await page.open(boardAddress("/-/~orchestrator"));
	await browser.click("[data-orchestrator] textarea");
	await browser.type("[data-orchestrator] textarea", "Go");
	await browser.enter();
	await browser.wait('document.querySelector("[data-runs]")?.innerText.includes("7 runs")');
	await browser.wait('document.querySelector("[data-runs]").innerText.includes("3 running")');
	await shot("runs-beside");
	await browser.click('[data-orchestrator] [aria-label="Close"]');
	assert.ok((await browser.box("[data-runs]")).height < 48, "one line");
	assert.equal(await browser.evaluate('document.querySelectorAll("[data-run]").length'), 0);
	await browser.click("[data-runs]");
	await browser.wait('document.querySelectorAll("[data-run]").length === 7');
	const list = 'document.querySelector("[data-run]").parentElement';
	assert.ok(
		await browser.evaluate<boolean>(`${list}.clientHeight < 200 && ${list}.scrollHeight > ${list}.clientHeight`),
	);
	await shot("runs");
	await browser.size(PHONE);
	await browser.settled("[data-runs]");
	await shot("phone-runs");
	assert.ok((await browser.box("[data-runs]")).height < 48, "one line on a phone too");
	assert.ok((await browser.box("[data-runs] > b")).x < 40, "named first");
	assert.ok((await browser.box("[data-runs] > svg")).x > 330, "the arrow last");
	assert.ok(await browser.evaluate<boolean>("document.documentElement.scrollWidth <= innerWidth"));
	// It stays as someone left it.
	await browser.reload();
	await browser.wait('document.querySelectorAll("[data-run]").length === 7');
});

it("closes a card without landing, from its review", { timeout: 45_000 }, async () => {
	const { browser } = page;
	await makeBoard();
	await create([SEED[0]!]);
	await waitCards((cards) => cards.some((card) => card.stage === "review" && card.run === "idle"), "a review");
	await page.open(boardAddress());
	await browser.click("[data-card]");
	await browser.click("[data-panel] [data-close]");
	await browser.wait(has("Its work stays on its branch"));
	await shot("close-sure");
	await browser.click('[role="dialog"] button:last-of-type');
	await waitCards((cards) => cards.some((card) => card.stage === "done" && card.job === null), "the end");
	await browser.wait('document.querySelector("[data-panel]").innerText.includes("Closed without landing.")');
	await shot("closed");
	// What it found can still be read.
	await browser.click("[data-panel] [data-changes-link]");
	await browser.wait('document.querySelector("[data-changes-page] diffs-container") !== null');
});
