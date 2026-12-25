// Reading a card's changes from real repositories, and finding comments again in changed text.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { Note } from "../contract.ts";
import { filesBetween, textsOf, worktreeRange } from "../server/diff.ts";
import type { Run } from "../server/git.ts";
import { placeOf, withNotes } from "../shared/notes.ts";
import { buildViewer } from "../viewer/build.mjs";
import { VIEWER_VERSION } from "../viewer/version.ts";

let folder: string;
const sh = (command: string) => execFileSync("sh", ["-c", command], { cwd: folder, encoding: "utf8" }).trim();
const run: Run = async (command, { cwd }) => {
	const [file, ...args] = typeof command === "string" ? ["sh", "-c", command] : command;
	const answer = spawnSync(file!, args, { cwd, encoding: "utf8", maxBuffer: 1e9 });
	return { code: answer.status ?? 1, out: answer.stdout, err: answer.stderr };
};

beforeEach(async () => {
	folder = realpathSync(await mkdtemp(join(tmpdir(), "kanbanestrator-changes-")));
	sh(`git init -q -b main && git config user.name T && git config user.email t@example.com
seq 1 50 > moved.txt && echo one > a.txt && echo gone > gone.txt && printf 'a\\0b' > pic.bin
git add . && git commit -qm first && git switch -qc work`);
});
afterEach(() => rm(folder, { recursive: true, force: true }));

it("reads committed, uncommitted and new files alike, and touches nothing", async () => {
	sh(`echo two >> a.txt && git commit -qam a && echo staged > s.txt && git add s.txt && echo "new ünï" > 'new file.txt'
git mv moved.txt dir.txt && git rm -q gone.txt && printf 'a\\0c' > pic.bin && echo three >> a.txt`);
	const before = [sh("git status --porcelain"), sh("git diff --cached | git hash-object --stdin")];
	const { from, to } = await worktreeRange(run, folder, "refs/heads/main");
	assert.equal(from, sh("git rev-parse main"));
	const { files } = await filesBetween(run, folder, from, to);
	assert.deepEqual(
		files.map((file) => [file.status, file.path, file.previous, file.added, file.removed, file.binary]),
		[
			["changed", "a.txt", "", 2, 0, false],
			["renamed", "dir.txt", "moved.txt", 0, 0, false],
			["deleted", "gone.txt", "", 0, 1, false],
			["added", "new file.txt", "", 1, 0, false],
			["changed", "pic.bin", "", 0, 0, true],
			["added", "s.txt", "", 1, 0, false],
		],
	);
	const texts = await textsOf(run, folder, files);
	assert.deepEqual(texts.rest, []);
	assert.deepEqual(texts.files[0], { path: "a.txt", oldText: "one\n", newText: "one\ntwo\nthree\n", hidden: "no" });
	assert.equal(texts.files[2]!.newText, "");
	assert.equal(texts.files[3]!.newText, "new ünï\n");
	assert.equal(texts.files[4]!.hidden, "binary");
	assert.deepEqual([sh("git status --porcelain"), sh("git diff --cached | git hash-object --stdin")], before);
	assert.equal(sh("ls .git | grep -c kanban || true"), "0");
});

it("gives texts in parts, and says when a file is too long", async () => {
	for (let i = 0; i < 4; i++) await writeFile(join(folder, `big${i}.txt`), `${i}\n`.repeat(125_000));
	await writeFile(join(folder, "huge.txt"), "x\n".repeat(200_000));
	const { from, to } = await worktreeRange(run, folder, "refs/heads/main");
	const { files } = await filesBetween(run, folder, from, to);
	const first = await textsOf(run, folder, files);
	assert.deepEqual(first.rest, ["big2.txt", "big3.txt", "huge.txt"]);
	const second = await textsOf(
		run,
		folder,
		files.filter((file) => first.rest.includes(file.path)),
	);
	assert.deepEqual(second.rest, []);
	assert.equal(second.files.find((file) => file.path === "huge.txt")!.hidden, "large");
});

it("finds a comment's lines where they went, or says they are gone", () => {
	const note = { line: 2, quote: "b\nc" };
	assert.equal(placeOf(note, "a\nb\nc\nd"), 2);
	assert.equal(placeOf(note, "x\ny\na\nb\nc"), 4);
	assert.equal(placeOf(note, "a\nb\nd"), undefined);
	const told = withNotes("Two things.", [
		{ path: "a.md", line: 2, endLine: 3, side: "new", quote: "```\nx", text: "Why?" } as Note,
	]);
	assert.equal(told, "Two things.\n\n**`a.md:2-3`**\n````\n```\nx\n````\nWhy?");
});

it("ships the viewer as its source builds it", async () => {
	const folder = fileURLToPath(new URL("../viewer/dist/", import.meta.url));
	const built = await buildViewer();
	assert.deepEqual(readdirSync(folder).sort(), built.map((file) => file.name).sort(), "run `npm run viewer`");
	for (const { name, contents } of built)
		assert.ok(readFileSync(join(folder, name)).equals(contents), `${name}: run \`npm run viewer\``);
	assert.match(VIEWER_VERSION, /^[0-9a-f]{16}$/);
});
