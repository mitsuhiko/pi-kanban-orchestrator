// The git layer against real repositories in temporary folders: a card's worktree from start to removal, every way to
// land, and each refusal that must keep work safe.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	baseBranch,
	type LandOptions,
	land,
	makeWorktree,
	type Place,
	preciousIgnored,
	type Repo,
	type Run,
	removeWorktree,
	repoOf,
	saveWork,
	slug,
	workState,
	worktreePath,
} from "../server/git.ts";

const ENV = {
	...process.env,
	GIT_AUTHOR_NAME: "T",
	GIT_AUTHOR_EMAIL: "t@example.com",
	GIT_COMMITTER_NAME: "T",
	GIT_COMMITTER_EMAIL: "t@example.com",
	GIT_CONFIG_GLOBAL: "/dev/null",
};

const run: Run = (command, { cwd }) =>
	new Promise((resolve) => {
		const [file, args] = typeof command === "string" ? ["sh", ["-c", command]] : [command[0]!, command.slice(1)];
		execFile(file, args, { cwd, env: ENV }, (error, out, err) => {
			resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, out, err });
		});
	});

let root: string;
let top: string;
let repo: Repo;

async function sh(cwd: string, command: string): Promise<string> {
	const answer = await run(command, { cwd });
	assert.equal(answer.code, 0, answer.err);
	return answer.out.trim();
}

const OPTIONS: LandOptions = {
	shape: "squash",
	publish: "local",
	checks: [],
	title: "The card",
	body: "What it did",
	step: async () => {},
};

async function started(name: string): Promise<Place> {
	const place = { path: worktreePath(repo, "", name), branch: `card/${name}`, base: "main" };
	await makeWorktree(run, repo, place, false);
	return place;
}

beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), "kanbanestrator-git-")));
	top = join(root, "project");
	await mkdir(top);
	await sh(top, "git init -q -b main && echo one > a && echo .env > .gitignore && git add . && git commit -qm first");
	repo = (await repoOf(run, top))!;
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("a worktree", () => {
	it("is made once, stays out of git status, and is found again", async () => {
		const place = await started("x");
		await makeWorktree(run, repo, place, false);
		assert.equal(await sh(top, "git status --porcelain"), "");
		assert.equal(await sh(place.path, "git branch --show-current"), "card/x");
		assert.equal((await readFile(join(top, ".git/info/exclude"), "utf8")).match(/worktrees/g)?.length, 1);
	});

	it("comes back from its branch when its folder is gone", async () => {
		const place = await started("x");
		await sh(place.path, "echo two > b && git add . && git commit -qm b");
		await rm(place.path, { recursive: true });
		await makeWorktree(run, repo, place, false);
		assert.ok(existsSync(join(place.path, "b")));
	});

	it("can live outside the project", () => {
		assert.equal(worktreePath(repo, "../trees", "x"), join(root, "trees/x"));
		assert.equal(worktreePath(repo, "/tmp/trees/", "x"), "/tmp/trees/x");
	});
});

describe("landing", () => {
	for (const [shape, parents] of [
		["squash", 1],
		["merge", 2],
		["rebase", 1],
	] as const) {
		it(`as a ${shape} moves main, updates its checkout and leaves unrelated edits alone`, async () => {
			const place = await started("x");
			await sh(place.path, "echo two > b && git add . && git commit -qm b1 && echo 3 >> b && git commit -qam b2");
			await sh(top, "echo other > c && git add c && git commit -qm c && echo mine >> a");
			const answer = await land(run, repo, place, { ...OPTIONS, shape });
			assert.equal(answer.kind, "landed");
			if (answer.kind !== "landed") return;
			assert.equal(await sh(top, "git rev-parse main"), answer.commit);
			assert.equal(await sh(top, "cat b"), "two\n3");
			assert.equal(await sh(top, "git status --porcelain"), "M a");
			assert.equal((await sh(top, "git show -s --format=%P main")).split(" ").length, parents);
			if (shape !== "rebase") assert.equal(await sh(top, "git show -s --format=%s main"), "The card");
			await removeWorktree(run, repo, place, { tip: answer.tip });
			assert.ok(!existsSync(place.path));
			assert.equal(await sh(top, "git branch --list 'card/*'"), "");
			// Run again, as after a stop: nothing left to do, nothing broken.
			await removeWorktree(run, repo, place, { tip: answer.tip });
		});
	}

	it("gives a conflict to the agent and puts the worktree back", async () => {
		const place = await started("x");
		await sh(place.path, "echo theirs > a && git commit -qam x");
		await sh(top, "echo ours > a && git commit -qam y");
		for (const shape of ["squash", "rebase"] as const) {
			const answer = await land(run, repo, place, { ...OPTIONS, shape });
			assert.equal(answer.kind, "agent");
			if (answer.kind === "agent") assert.match(answer.text, /conflicts in:\na/);
			assert.equal(await sh(place.path, "git status --porcelain"), "");
			assert.equal(await sh(place.path, "git branch --show-current"), "card/x");
		}
	});

	it("refuses uncommitted work, and overlapping edits in the project folder", async () => {
		const place = await started("x");
		await sh(place.path, "echo new > b");
		assert.equal((await land(run, repo, place, OPTIONS)).kind, "agent");
		await sh(place.path, "echo theirs > a && git add . && git commit -qm x");
		await sh(top, "echo mine > a");
		const before = await sh(top, "git rev-parse main");
		assert.equal((await land(run, repo, place, OPTIONS)).kind, "person");
		assert.equal(await sh(top, "git rev-parse main"), before);
		assert.equal(await sh(top, "cat a"), "mine");
	});

	it("runs the checks on the merged result, and starts over when a commit arrives meanwhile", async () => {
		const place = await started("x");
		await sh(place.path, "echo b > b && git add . && git commit -qm b");
		await sh(top, "echo c > c && git add . && git commit -qm c");
		const failed = await land(run, repo, place, { ...OPTIONS, checks: ["echo nope; exit 3"] });
		assert.ok(failed.kind === "agent" && failed.why === "checks" && failed.text.includes("nope"));
		const late = "test -f b && test -f c && { test -f late || { echo l > late; git add .; git commit -qm late; }; }";
		const answer = await land(run, repo, place, { ...OPTIONS, checks: [late] });
		assert.equal(answer.kind, "landed");
		assert.equal(await sh(top, "cat late"), "l");
	});

	it("answers nothing when the base has it all, and moves a base checked out nowhere", async () => {
		const place = await started("x");
		assert.equal((await land(run, repo, place, OPTIONS)).kind, "nothing");
		await sh(place.path, "echo b > b && git add . && git commit -qm b");
		await sh(top, "git checkout -qb elsewhere");
		const answer = await land(run, repo, place, OPTIONS);
		assert.equal(answer.kind, "landed");
		if (answer.kind === "landed") assert.equal(await sh(top, "git rev-parse main"), answer.commit);
	});

	it("pushes, and lands on top of what others pushed", async () => {
		await sh(root, "git init -q --bare -b main origin.git && git clone -q origin.git other");
		await sh(top, "git remote add origin ../origin.git && git push -q origin main");
		const place = { path: worktreePath(repo, "", "x"), branch: "card/x", base: "main" };
		await makeWorktree(run, repo, place, true);
		await sh(place.path, "echo b > b && git add . && git commit -qm b");
		await sh(
			join(root, "other"),
			"git pull -q origin main && echo o > o && git add . && git commit -qm o && git push -q origin HEAD:main",
		);
		const answer = await land(run, repo, place, { ...OPTIONS, publish: "push" });
		assert.equal(answer.kind, "landed");
		assert.equal(await sh(top, "git rev-parse main"), await sh(join(root, "origin.git"), "git rev-parse main"));
		assert.equal(await sh(top, "cat o b"), "o\nb");
	});
});

describe("worktrees with initialized submodules", () => {
	async function checkout() {
		await sh(root, "git clone -q project lib");
		await sh(top, "git -c protocol.file.allow=always submodule add -q ../lib lib && git commit -qm lib");
		const place = await started("x");
		await sh(place.path, "git -c protocol.file.allow=always submodule update -q --init");
		return place;
	}

	it("removes the clean checkout after landing without touching the project's submodule", async () => {
		const place = await checkout();
		await sh(place.path, "echo b > b && git add b && git commit -qm b");
		const answer = await land(run, repo, place, OPTIONS);
		assert.equal(answer.kind, "landed");
		if (answer.kind !== "landed") return;
		await removeWorktree(run, repo, place, { tip: answer.tip });
		assert.ok(!existsSync(place.path));
		assert.equal(await sh(top, "git branch --list card/x"), "");
		assert.equal(await readFile(join(top, "lib/a"), "utf8"), "one\n");
	});

	it("reports ignored submodule data until the project has identical copies", async () => {
		const place = await checkout();
		await sh(place.path, "echo secret > lib/.env");
		await sh(top, "echo different > lib/.env");
		assert.deepEqual(await preciousIgnored(run, repo, place), ["lib/.env"]);
		await sh(top, "echo secret > lib/.env");
		assert.deepEqual(await preciousIgnored(run, repo, place), []);
		await removeWorktree(run, repo, place, { tip: await sh(place.path, "git rev-parse HEAD") });
		assert.ok(!existsSync(place.path));
		assert.equal(await readFile(join(top, "lib/.env"), "utf8"), "secret\n");
	});

	it("reports ignored databases and keys under nested submodules with project-relative paths", async () => {
		await sh(root, "git clone -q project leaf && git clone -q project outer");
		await sh(
			join(root, "outer"),
			"git -c protocol.file.allow=always submodule add -q ../leaf 'inner lib' && git commit -qm nested",
		);
		await sh(top, "git -c protocol.file.allow=always submodule add -q ../outer outer && git commit -qm outer");
		const place = await started("nested");
		await sh(place.path, "git -c protocol.file.allow=always submodule update -q --init --recursive");
		const inner = join(place.path, "outer/inner lib");
		await sh(
			inner,
			'echo private/ >> "$(git rev-parse --git-path info/exclude)" && mkdir private && touch private/data.db private/id.key',
		);
		assert.deepEqual(await preciousIgnored(run, repo, place), [
			"outer/inner lib/private/data.db",
			"outer/inner lib/private/id.key",
		]);
	});

	it("keeps parent edits, ignored submodule changes and local submodule commits", async () => {
		const place = await checkout();
		const tip = await sh(place.path, "git rev-parse HEAD");
		const remove = () => removeWorktree(run, repo, place, { tip });
		await sh(place.path, "echo mine > new");
		await assert.rejects(remove(), /new/);
		await sh(place.path, "rm new && git config submodule.lib.ignore all && echo mine >> lib/a");
		await assert.rejects(remove(), /lib/);
		await sh(join(place.path, "lib"), "git commit -qam mine && git switch -q --detach HEAD^");
		await assert.rejects(remove(), /local commits/);
		assert.ok(existsSync(place.path));
	});
});

describe("unlanded work", () => {
	it("is never removed without force", async () => {
		const place = await started("x");
		await sh(place.path, "echo b > b");
		assert.deepEqual((await workState(run, repo, place)).dirty, ["?? b"]);
		await assert.rejects(removeWorktree(run, repo, place, { tip: "" }));
		await saveWork(run, place);
		assert.equal((await workState(run, repo, place)).ahead, 1);
		await removeWorktree(run, repo, place, { tip: "", keepBranch: true });
		assert.equal(await sh(top, "git show card/x:b"), "b");
		await assert.rejects(removeWorktree(run, repo, place, { tip: "" }), /haven't landed/);
		await removeWorktree(run, repo, place, { tip: "", force: true });
		assert.equal(await sh(top, "git branch --list 'card/*'"), "");
	});

	it("names ignored files that look like someone's data", async () => {
		const place = await started("x");
		await sh(place.path, "echo KEY=1 > .env");
		assert.deepEqual(await preciousIgnored(run, repo, place), [".env"]);
		await sh(top, "echo KEY=1 > .env");
		assert.deepEqual(await preciousIgnored(run, repo, place), []);
	});
});

it("finds the base branch and says when there is no commit", async () => {
	assert.equal(await baseBranch(run, repo, ""), "main");
	await assert.rejects(baseBranch(run, repo, "gone"), /no branch/);
	const empty = join(root, "empty");
	await mkdir(empty);
	assert.equal(await repoOf(run, empty), undefined);
	await sh(empty, "git init -q -b main");
	await assert.rejects(baseBranch(run, (await repoOf(run, empty))!, ""), /first commit/);
});

it("makes names from titles", () => {
	assert.equal(slug("Größere Übersicht: Fix THE bug!"), "grossere-ubersicht-fix-the-bug");
	assert.equal(slug("日本"), "card");
});
