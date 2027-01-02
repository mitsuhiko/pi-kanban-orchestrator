// The git work behind cards, on whatever machine the repository is on: a worktree and branch per started card, landing
// its branch into the base, and removing both. Mechanical steps only: a conflict, a failing check or overlapping edits
// is an answer (`LandAnswer`), never something solved here.
//
// Rules: merging happens in the card's worktree, never in the project folder; what lands is exactly the tree that was
// checked; the base only moves forward from the commit the branch was brought up to; nothing is removed that isn't in
// the base unless the caller says discard. Every step looks at what is there first, so each can run again after a stop.

/** What a program answered. */
export type RunResult = { readonly code: number; readonly out: string; readonly err: string };

/** Runs a program (a list) or a shell command (a string) in `cwd` on the repository's machine. */
export type Run = (
	command: string | readonly string[],
	/** `keep`: the most characters of its output that are kept. */
	options: { readonly cwd: string; readonly timeout?: number; readonly keep?: number },
) => Promise<RunResult>;

/** A failure in words a person can act on. */
export class GitProblem extends Error {}

/** How long a command people configured (setup, checks) may run, in seconds. */
const COMMAND_TIMEOUT = 30 * 60;
const GIT_TIMEOUT = 5 * 60;

/** How much of a command's output a problem keeps: its end, where failures say what went wrong. */
const TAIL = 4_000;

/** How often a landing starts over because the base moved meanwhile. */
const LAND_TRIES = 4;

/** The repository a board's folder is in. */
export type Repo = {
	/** The checkout's top folder. */
	readonly top: string;
	/** The board's folder below it (`""`: the top itself; else ending in `/`). */
	readonly prefix: string;
	/** Shared by every worktree of the repository: what landings queue by. */
	readonly common: string;
};

async function git(run: Run, cwd: string, args: readonly string[]): Promise<RunResult> {
	return run(["git", ...args], { cwd, timeout: GIT_TIMEOUT });
}

/** Git's answer, trimmed; a failure throws git's own words. */
async function must(run: Run, cwd: string, args: readonly string[]): Promise<string> {
	const answer = await git(run, cwd, args);
	if (answer.code !== 0) throw new GitProblem(words(answer, `git ${args[0]} failed`));
	return answer.out.trim();
}

function words(answer: RunResult, otherwise: string): string {
	const text = (answer.err.trim() || answer.out.trim()).slice(-TAIL);
	return text === "" ? otherwise : text;
}

/** The repository holding `folder`; `undefined` when it is in none. */
export async function repoOf(run: Run, folder: string): Promise<Repo | undefined> {
	const top = await git(run, folder, ["rev-parse", "--show-toplevel"]);
	if (top.code !== 0) return undefined;
	const prefix = await must(run, folder, ["rev-parse", "--show-prefix"]);
	const common = await must(run, folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	return { top: top.out.trim(), prefix, common };
}

async function commitOf(run: Run, cwd: string, ref: string): Promise<string | undefined> {
	const answer = await git(run, cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
	return answer.code === 0 ? answer.out.trim() : undefined;
}

/** The branch work lands in: `asked`, else the remote's default, `main`, `master`, or the one checked out. */
export async function baseBranch(run: Run, repo: Repo, asked: string): Promise<string> {
	if (asked !== "") {
		if ((await commitOf(run, repo.top, `refs/heads/${asked}`)) === undefined)
			throw new GitProblem(`There is no branch “${asked}” in ${repo.top}.`);
		return asked;
	}
	const remote = await git(run, repo.top, ["symbolic-ref", "--short", "--quiet", "refs/remotes/origin/HEAD"]);
	const candidates = [...(remote.code === 0 ? [remote.out.trim().replace(/^origin\//, "")] : []), "main", "master"];
	for (const name of candidates) if ((await commitOf(run, repo.top, `refs/heads/${name}`)) !== undefined) return name;
	const head = await git(run, repo.top, ["symbolic-ref", "--short", "--quiet", "HEAD"]);
	const name = head.out.trim();
	if (head.code === 0 && (await commitOf(run, repo.top, `refs/heads/${name}`)) !== undefined) return name;
	throw new GitProblem("The repository has no commit to start from yet. Make a first commit, then retry.");
}

/** One worktree as git lists it. */
type Listed = { readonly path: string; readonly branch: string | undefined };

async function worktrees(run: Run, repo: Repo): Promise<Listed[]> {
	const out = await must(run, repo.top, ["worktree", "list", "--porcelain"]);
	return out.split("\n\n").flatMap((block) => {
		const lines = block.split("\n");
		const path = lines.find((line) => line.startsWith("worktree "))?.slice(9);
		const branch = lines.find((line) => line.startsWith("branch refs/heads/"))?.slice(18);
		return path === undefined ? [] : [{ path, branch }];
	});
}

/** Where a card's worktree goes: `folder` (the board's setting) relative to the repository unless a full path. */
export function worktreePath(repo: Repo, folder: string, name: string): string {
	const base = folder === "" ? ".worktrees" : folder.replace(/\/+$/, "");
	return base.startsWith("/") ? `${base}/${name}` : normalized(`${repo.top}/${base}/${name}`);
}

function normalized(path: string): string {
	const parts: string[] = [];
	for (const part of path.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") parts.pop();
		else parts.push(part);
	}
	return `/${parts.join("/")}`;
}

/** Keeps worktrees inside the repository out of `git status`, without touching the project's own files. */
async function exclude(run: Run, repo: Repo, path: string): Promise<void> {
	if (!path.startsWith(`${repo.top}/`)) return;
	const inside = path.slice(repo.top.length + 1, path.lastIndexOf("/"));
	const line = `/${inside}/`;
	if (inside === "") return;
	const answer = await run(
		[
			"sh",
			"-c",
			'mkdir -p "$1/info" && touch "$1/info/exclude" && { grep -qxF "$2" "$1/info/exclude" || printf "\\n%s\\n" "$2" >> "$1/info/exclude"; }',
			"sh",
			repo.common,
			line,
		],
		{ cwd: repo.top, timeout: 30 },
	);
	if (answer.code !== 0) throw new GitProblem(words(answer, "Could not write .git/info/exclude"));
}

/** A card's place in the repository, decided before anything is made. */
export type Place = { readonly path: string; readonly branch: string; readonly base: string };

/** Makes the worktree and branch of `place`, or finds them as an earlier try left them. */
export async function makeWorktree(run: Run, repo: Repo, place: Place, remote: boolean): Promise<void> {
	await must(run, repo.top, ["worktree", "prune"]);
	const there = (await worktrees(run, repo)).find((each) => each.branch === place.branch);
	if (there !== undefined) return;
	await exclude(run, repo, place.path);
	if ((await commitOf(run, repo.top, `refs/heads/${place.branch}`)) !== undefined) {
		await must(run, repo.top, ["worktree", "add", "--quiet", place.path, place.branch]);
		return;
	}
	if (remote) await must(run, repo.top, ["fetch", "--quiet", "origin", place.base]);
	const from = remote ? `refs/remotes/origin/${place.base}` : `refs/heads/${place.base}`;
	await must(run, repo.top, ["worktree", "add", "--quiet", "--no-track", "-b", place.branch, place.path, from]);
}

/** Runs the commands people set for the board, in order; the first failure's words, or none. */
export async function runCommands(run: Run, cwd: string, commands: readonly string[]): Promise<string | undefined> {
	for (const command of commands) {
		const answer = await run(command, { cwd, timeout: COMMAND_TIMEOUT });
		if (answer.code !== 0) {
			const output = `${answer.out}\n${answer.err}`.trim().slice(-TAIL);
			return `\`${command}\` failed with exit code ${answer.code}.\n${output}`;
		}
	}
	return undefined;
}

/** What a card's worktree holds that the base doesn't. */
export type WorkState = {
	/** Changed or new files not committed, as `git status --porcelain` lists them. */
	readonly dirty: readonly string[];
	/** Commits the base doesn't have. */
	readonly ahead: number;
	/** The branch's commit; `""`: no branch. */
	readonly tip: string;
	readonly exists: boolean;
};

/** Reads what `place` holds now. `landed`: the branch commit already landed (a squash leaves it out of the base). */
export async function workState(run: Run, repo: Repo, place: Place, landed = ""): Promise<WorkState> {
	const tip = (await commitOf(run, repo.top, `refs/heads/${place.branch}`)) ?? "";
	const exists = (await worktrees(run, repo)).some((each) => each.branch === place.branch);
	const reachable = exists && (await git(run, place.path, ["rev-parse", "--git-dir"])).code === 0;
	const status = reachable ? await must(run, place.path, ["status", "--porcelain"]) : "";
	const dirty = status === "" ? [] : status.split("\n");
	if (tip === "" || tip === landed) return { dirty, ahead: 0, tip, exists: reachable };
	const against = (await commitOf(run, repo.top, `refs/heads/${place.base}`)) === undefined ? "HEAD" : place.base;
	const count = await must(run, repo.top, ["rev-list", "--count", `${against}..${tip}`]);
	return { dirty, ahead: Number(count), tip, exists: reachable };
}

export type Shape = "squash" | "merge" | "rebase";
export type Publish = "local" | "push" | "pr";

export type LandOptions = {
	readonly shape: Shape;
	readonly publish: Publish;
	readonly checks: readonly string[];
	readonly title: string;
	readonly body: string;
	/** Told before each part, for people watching. */
	readonly step: (step: "updating" | "checking" | "publishing") => Promise<void>;
};

export type LandAnswer =
	/** `commit` is in the base; `tip` is the branch's commit it came from. `note`: something left for a person. */
	| {
			readonly kind: "landed";
			readonly commit: string;
			/** The base before it. */
			readonly from: string;
			readonly tip: string;
			readonly note?: string;
	  }
	/** Nothing in the branch the base doesn't have. */
	| { readonly kind: "nothing"; readonly tip: string }
	/** A pull request is open at `url`. */
	| { readonly kind: "pr"; readonly url: string; readonly tip: string }
	/** For the card's agent: `text` says what to solve. */
	| { readonly kind: "agent"; readonly why: "checks" | "dirty"; readonly text: string }
	/** As `agent`: `from` is the base's commit the branch conflicts with. */
	| { readonly kind: "agent"; readonly why: "conflict"; readonly text: string; readonly from: string }
	/** For a person. */
	| { readonly kind: "person"; readonly text: string };

/** Lands the branch of `place` into its base. Safe to run again: a landing already in the base answers `nothing`. */
export async function land(run: Run, repo: Repo, place: Place, options: LandOptions): Promise<LandAnswer> {
	const remote = options.publish !== "local";
	const baseRef = remote ? `refs/remotes/origin/${place.base}` : `refs/heads/${place.base}`;
	for (let attempt = 0; attempt < LAND_TRIES; attempt++) {
		await options.step("updating");
		const branch = (await git(run, place.path, ["symbolic-ref", "--short", "--quiet", "HEAD"])).out.trim();
		if (branch !== place.branch)
			return {
				kind: "agent",
				why: "dirty",
				text: `The worktree must have the branch \`${place.branch}\` checked out (it has ${branch === "" ? "a detached commit" : `\`${branch}\``}).`,
			};
		const dirty = await must(run, place.path, ["status", "--porcelain"]);
		if (dirty !== "")
			return {
				kind: "agent",
				why: "dirty",
				text: `The worktree has changes that aren't committed:\n${dirty.slice(0, TAIL)}`,
			};
		if (remote) await must(run, repo.top, ["fetch", "--quiet", "origin", place.base]);
		const from = await commitOf(run, repo.top, baseRef);
		if (from === undefined) return { kind: "person", text: `The branch “${place.base}” is gone.` };
		const before = await must(run, place.path, ["rev-parse", "HEAD"]);
		if ((await git(run, place.path, ["merge-base", "--is-ancestor", before, from])).code === 0)
			return { kind: "nothing", tip: before };

		const conflict = await broughtUpTo(run, place, from, options.shape);
		if (conflict !== undefined) return { kind: "agent", why: "conflict", text: conflict, from };
		const tip = await must(run, place.path, ["rev-parse", "HEAD"]);
		const tree = await must(run, place.path, ["rev-parse", "HEAD^{tree}"]);
		// Every change of the branch is in the base already (another card brought it): the commit would be empty.
		if (tree === (await must(run, repo.top, ["rev-parse", `${from}^{tree}`]))) return { kind: "nothing", tip };

		if (options.checks.length > 0) {
			await options.step("checking");
			const failed = await runCommands(run, place.path, options.checks);
			if (failed !== undefined) return { kind: "agent", why: "checks", text: failed };
			// Agents and people can write while checks run: only what was checked lands.
			const now = await must(run, place.path, ["rev-parse", "HEAD"]);
			const changed = await must(run, place.path, ["status", "--porcelain", "--untracked-files=no"]);
			if (changed !== "")
				return {
					kind: "agent",
					why: "dirty",
					text: `Files changed while the checks ran:\n${changed.slice(0, TAIL)}`,
				};
			if (now !== tip) continue;
		}

		await options.step("publishing");
		if (options.publish === "pr") return pullRequest(run, place, options, tip);
		const message = options.body.trim() === "" ? options.title : `${options.title}\n\n${options.body.trim()}`;
		const commit =
			options.shape === "rebase"
				? tip
				: await must(run, repo.top, [
						"commit-tree",
						tree,
						"-p",
						from,
						...(options.shape === "merge" ? ["-p", tip] : []),
						"-m",
						message,
					]);
		if (options.publish === "push") {
			const pushed = await git(run, repo.top, ["push", "--quiet", "origin", `${commit}:refs/heads/${place.base}`]);
			if (pushed.code !== 0) {
				await must(run, repo.top, ["fetch", "--quiet", "origin", place.base]);
				if ((await commitOf(run, repo.top, baseRef)) !== from) continue; // Someone else landed first.
				return { kind: "person", text: `The push was refused.\n${words(pushed, "")}` };
			}
			await must(run, repo.top, ["fetch", "--quiet", "origin", place.base]);
			const local = await forward(run, repo, place.base, commit);
			return {
				kind: "landed",
				commit,
				from,
				tip,
				...(local === undefined ? {} : { note: `Pushed, but your local ${place.base} wasn't updated. ${local}` }),
			};
		}
		const refused = await forward(run, repo, place.base, commit);
		if (refused === undefined) return { kind: "landed", commit, from, tip };
		if ((await commitOf(run, repo.top, baseRef)) !== from) continue;
		return { kind: "person", text: refused };
	}
	return { kind: "person", text: `“${place.base}” kept moving while this card was landing. Try again.` };
}

/** Brings `from` into the card's branch; a conflict's words, everything put back. */
async function broughtUpTo(run: Run, place: Place, from: string, shape: Shape): Promise<string | undefined> {
	if ((await git(run, place.path, ["merge-base", "--is-ancestor", from, "HEAD"])).code === 0) return undefined;
	const rebase = shape === "rebase";
	const answer = await git(
		run,
		place.path,
		rebase ? ["rebase", "--quiet", from] : ["merge", "--quiet", "--no-edit", from],
	);
	if (answer.code === 0) return undefined;
	const files = (await git(run, place.path, ["diff", "--name-only", "--diff-filter=U"])).out.trim();
	await git(run, place.path, [rebase ? "rebase" : "merge", "--abort"]);
	if (files === "") throw new GitProblem(words(answer, `Could not bring ${place.base} into the branch.`));
	return `Bringing \`${place.base}\` into the branch conflicts in:\n${files}`;
}

/**
 * Moves local branch `base` forward to `commit`: where it is checked out, there (git keeps unrelated edits and refuses
 * overlapping ones), else directly. Why not, in words, when it can't.
 */
async function forward(run: Run, repo: Repo, base: string, commit: string): Promise<string | undefined> {
	const old = await commitOf(run, repo.top, `refs/heads/${base}`);
	if (old === undefined || old === commit) return undefined;
	const checkout = (await worktrees(run, repo)).find((each) => each.branch === base);
	if (checkout !== undefined) {
		const merged = await git(run, checkout.path, ["merge", "--quiet", "--ff-only", commit]);
		return merged.code === 0 ? undefined : words(merged, `Could not update ${base} in ${checkout.path}.`);
	}
	if ((await git(run, repo.top, ["merge-base", "--is-ancestor", old, commit])).code !== 0)
		return `Your local ${base} has commits of its own.`;
	const moved = await git(run, repo.top, ["update-ref", `refs/heads/${base}`, commit, old]);
	return moved.code === 0 ? undefined : words(moved, `Could not update ${base}.`);
}

async function pullRequest(run: Run, place: Place, options: LandOptions, tip: string): Promise<LandAnswer> {
	const pushed = await git(run, place.path, ["push", "--quiet", "--force-with-lease", "-u", "origin", place.branch]);
	if (pushed.code !== 0) return { kind: "person", text: `The branch couldn't be pushed.\n${words(pushed, "")}` };
	const known = await run(["gh", "pr", "view", place.branch, "--json", "url,state"], { cwd: place.path, timeout: 60 });
	const open = known.code === 0 ? (JSON.parse(known.out) as { url: string; state: string }) : undefined;
	if (open?.state === "OPEN") return { kind: "pr", url: open.url, tip };
	const made = await run(
		[
			"gh",
			"pr",
			"create",
			"--base",
			place.base,
			"--head",
			place.branch,
			"--title",
			options.title,
			"--body",
			options.body,
		],
		{ cwd: place.path, timeout: 120 },
	);
	if (made.code !== 0) return { kind: "person", text: `The pull request couldn't be opened.\n${words(made, "")}` };
	return { kind: "pr", url: made.out.trim().split("\n").at(-1) ?? "", tip };
}

/** A pull request's state now, from `gh`; `commit`: what it was merged as. */
export async function pullRequestState(
	run: Run,
	repo: Repo,
	url: string,
): Promise<{ readonly state: "OPEN" | "MERGED" | "CLOSED"; readonly commit: string }> {
	const answer = await run(["gh", "pr", "view", url, "--json", "state,mergeCommit"], { cwd: repo.top, timeout: 60 });
	if (answer.code !== 0) throw new GitProblem(words(answer, "gh could not read the pull request"));
	const read = JSON.parse(answer.out) as {
		state: "OPEN" | "MERGED" | "CLOSED";
		mergeCommit: { oid: string } | null;
	};
	return { state: read.state, commit: read.mergeCommit?.oid ?? "" };
}

/**
 * Ignored files a removal would delete that are likely someone's data: settings and databases, not dependencies, builds
 * or caches; a copy of the project's own is none.
 */
export async function preciousIgnored(run: Run, repo: Repo, place: Place): Promise<string[]> {
	// Keep the decision to discard ignored data at the same authorization boundary as the parent.
	const modules = await paths(run, place.path, [
		"submodule",
		"--quiet",
		"foreach",
		"--recursive",
		'printf "%s\\000" "$displaypath"',
	]);
	const own: string[] = [];
	for (const prefix of ["", ...modules.map((path) => `${path}/`)]) {
		const ignored = await paths(run, `${place.path}/${prefix}`, [
			"ls-files",
			"--others",
			"--ignored",
			"--exclude-standard",
			"-z",
			"--",
			"*.env*",
			"*.sqlite",
			"*.sqlite3",
			"*.db",
			"*.pem",
			"*.key",
		]);
		for (const file of ignored) {
			if (!PRECIOUS.test(file.split("/").at(-1) ?? "")) continue;
			const path = `${prefix}${file}`;
			const same = await run(["cmp", "-s", `${repo.top}/${path}`, `${place.path}/${path}`], {
				cwd: place.path,
				timeout: 60,
			});
			if (same.code !== 0) own.push(path);
		}
	}
	return own;
}

/** A failed or truncated listing must not be mistaken for permission to remove files. */
async function paths(run: Run, cwd: string, args: string[]): Promise<string[]> {
	const keep = 1024 * 1024;
	const result = await run(["git", ...args], { cwd, timeout: GIT_TIMEOUT, keep });
	if (result.code !== 0) throw new GitProblem(words(result, `Cannot inspect ${cwd}`));
	if (result.out.length >= keep || (result.out && !result.out.endsWith("\0")))
		throw new GitProblem(`Incomplete file listing in ${cwd}`);
	return result.out.split("\0").filter(Boolean);
}

/** Settings and databases: what people edit by hand or fill with data. */
const PRECIOUS = /^\.env(\..+)?$|\.(sqlite3?|db|pem|key)$/;

/**
 * Removes the worktree and branch of `place`. Without `force`, git refuses modified or untracked files, and the branch
 * goes only while it is still at `tip`, the commit that landed. `keepBranch` leaves the branch. Safe to repeat.
 */
export async function removeWorktree(
	run: Run,
	repo: Repo,
	place: Place,
	options: { readonly tip: string; readonly force?: boolean; readonly keepBranch?: boolean },
): Promise<void> {
	await must(run, repo.top, ["worktree", "prune"]);
	const there = (await worktrees(run, repo)).find((each) => each.branch === place.branch || each.path === place.path);
	if (there !== undefined) {
		const removed = await git(run, repo.top, [
			"worktree",
			"remove",
			...(options.force ? ["--force"] : []),
			there.path,
		]);
		if (removed.code !== 0) {
			// Git refuses even clean populated submodules. Recheck what --force would otherwise skip.
			if (
				options.force ||
				there.branch !== place.branch ||
				there.path !== place.path ||
				!(await cleanSubmodules(run, there.path))
			)
				throw new GitProblem(words(removed, "git worktree remove failed"));
			await must(run, repo.top, ["worktree", "remove", "--force", there.path]);
		}
	}
	if (options.keepBranch) return;
	const tip = await commitOf(run, repo.top, `refs/heads/${place.branch}`);
	if (tip === undefined) return;
	if (!options.force && tip !== options.tip)
		throw new GitProblem(`The branch ${place.branch} has commits that haven't landed.`);
	await must(run, repo.top, ["branch", "--quiet", "-D", place.branch]);
}

/** Only populated submodules need the workaround. Their private Git directories go away too. */
async function cleanSubmodules(run: Run, cwd: string): Promise<boolean> {
	const populated = await must(run, cwd, [
		"submodule",
		"--quiet",
		"foreach",
		"--recursive",
		`local_commits=$(git rev-list -1 HEAD --all --reflog --not --remotes) || exit 1
		if test -n "$local_commits"; then
			echo "Submodule $displaypath has local commits or stashes" >&2
			exit 1
		fi
		echo populated`,
	]);
	if (!populated) return false;
	const dirty = await must(run, cwd, [
		"status",
		"--porcelain",
		"--untracked-files=normal",
		"--ignore-submodules=none",
	]);
	if (dirty) throw new GitProblem(`Uncommitted changes in ${cwd}:\n${dirty}`);
	return true;
}

/** Commits everything in the worktree, so keeping the branch keeps the work. */
export async function saveWork(run: Run, place: Place): Promise<void> {
	await must(run, place.path, ["add", "-A"]);
	await must(run, place.path, [
		"commit",
		"--quiet",
		"--no-verify",
		"-m",
		"Unfinished work, saved when its card was put away",
	]);
}

/** A short name for a branch and folder from a card's title. */
export function slug(title: string): string {
	const plain = title
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replaceAll("ß", "ss")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/, "");
	return plain === "" ? "card" : plain;
}
