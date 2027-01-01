// What a card changed, read from git: a snapshot of its worktree as it is now (uncommitted and new files with it), or
// the commit it landed as. Reading never touches the worktree or its index: a snapshot is a tree git writes from a copy
// of the index, so what is shown stays the same while the agent works on.

import type { ChangedFile, Diff, FileTexts } from "../contract.ts";
import { GitProblem, type Repo, type Run } from "./git.ts";

const TIMEOUT = 120;
/** The most of one side of a file that is shown, and of all files in one answer (the link takes 1 MiB a message). */
const FILE_MAX = 300_000;
const ANSWER_MAX = 600_000;
/** The most files listed. */
export const FILES_MAX = 2_000;
/** What git's answers may take while they are read. */
const KEPT = 16 * 1024 * 1024;

async function git(run: Run, cwd: string, args: readonly string[]): Promise<string> {
	const answer = await run(["git", ...args], { cwd, timeout: TIMEOUT, keep: KEPT });
	if (answer.code !== 0) throw new GitProblem(answer.err.trim() || `git ${args[0]} failed`);
	return answer.out;
}

const SNAPSHOT = `set -e
index=$(git rev-parse --path-format=absolute --git-path index)
copy="$index.kanban.$$"
trap 'rm -f "$copy" "$copy.lock"' EXIT
if [ -f "$index" ]; then cp -p "$index" "$copy"; fi
export GIT_INDEX_FILE="$copy"
git add -A . >/dev/null
git write-tree`;

/** The two ends of what the worktree at `path` changed: where it left `base` (a full ref), and how it is now. */
export async function worktreeRange(run: Run, path: string, base: string): Promise<{ from: string; to: string }> {
	const from = (await git(run, path, ["merge-base", base, "HEAD"])).trim();
	const answer = await run(["sh", "-c", SNAPSHOT], { cwd: path, timeout: TIMEOUT });
	if (answer.code !== 0) throw new GitProblem(answer.err.trim() || "The worktree can't be read.");
	return { from, to: answer.out.trim().split("\n").at(-1) ?? "" };
}

/** What the branch of a card closed without landing holds. */
export async function branchRange(
	run: Run,
	repo: Repo,
	branch: string,
	base: string,
): Promise<{ from: string; to: string }> {
	const to = (await git(run, repo.top, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`])).trim();
	return { from: (await git(run, repo.top, ["merge-base", base, to])).trim(), to };
}

/** What commit `commit` brought, for a card that landed before its range was kept. */
export async function commitRange(run: Run, repo: Repo, commit: string): Promise<{ from: string; to: string }> {
	return { from: (await git(run, repo.top, ["rev-parse", "--verify", `${commit}^1`])).trim(), to: commit };
}

const STATUS: Readonly<Record<string, ChangedFile["status"]>> = { A: "added", D: "deleted", R: "renamed" };
const NONE = /^0+$/;
/** A submodule: its "file" is a commit of another repository. */
const SUBMODULE = "160000";

/** The files between `from` and `to` (commits or trees). */
export async function filesBetween(run: Run, cwd: string, from: string, to: string): Promise<Omit<Diff, "landed">> {
	const parts = (await git(run, cwd, ["diff-tree", "-r", "-z", "-M", "--raw", "--numstat", from, to])).split("\0");
	const files: ChangedFile[] = [];
	let at = 0;
	for (; parts[at]?.startsWith(":"); at++) {
		const [before = "", after = "", oldId = "", newId = "", letter = "M"] = parts[at]!.slice(1).split(" ");
		const moved = letter.startsWith("R") || letter.startsWith("C");
		const first = parts[++at] ?? "";
		const path = moved ? (parts[++at] ?? "") : first;
		files.push({
			path,
			previous: moved ? first : "",
			status: STATUS[letter[0] ?? ""] ?? "changed",
			added: 0,
			removed: 0,
			binary: before === SUBMODULE || after === SUBMODULE,
			oldId: NONE.test(oldId) ? "" : oldId,
			newId: NONE.test(newId) ? "" : newId,
		});
	}
	const counts = new Map<string, readonly [string, string]>();
	for (; at < parts.length; at++) {
		const [added, removed, path] = parts[at]!.split("\t");
		if (added === undefined || removed === undefined || path === undefined) continue;
		// A moved file's names follow in parts of their own, the new one last.
		if (path === "") at += 2;
		counts.set(path === "" ? (parts[at] ?? "") : path, [added, removed]);
	}
	const counted = files.map((file): ChangedFile => {
		const [added, removed] = counts.get(file.path) ?? ["0", "0"];
		if (added === "-") return { ...file, binary: true };
		return { ...file, added: Number(added), removed: Number(removed) };
	});
	return { from, to, files: counted.slice(0, FILES_MAX), more: Math.max(0, counted.length - FILES_MAX) };
}

/**
 * The texts of `files`, as many as fit one answer (at least one); `rest`: the paths to ask for next. A binary or very
 * long file says so instead.
 */
export async function textsOf(
	run: Run,
	cwd: string,
	files: readonly ChangedFile[],
): Promise<{ files: FileTexts[]; rest: string[] }> {
	const ids = (file: ChangedFile) => (file.binary ? [] : [file.oldId, file.newId].filter((id) => id !== ""));
	const wanted = [...new Set(files.flatMap(ids))];
	const sizes = new Map<string, number>();
	if (wanted.length > 0)
		for (const line of (await batch(run, cwd, "--batch-check", wanted)).toString("utf8").split("\n")) {
			const [id, , size] = line.split(" ");
			if (id !== undefined && size !== undefined) sizes.set(id, Number(size));
		}
	const large = (file: ChangedFile) => ids(file).some((id) => (sizes.get(id) ?? 0) > FILE_MAX);
	const taken: ChangedFile[] = [];
	let total = 0;
	for (const file of files) {
		const size = large(file) ? 0 : ids(file).reduce((sum, id) => sum + (sizes.get(id) ?? 0), 0);
		if (taken.length > 0 && total + size > ANSWER_MAX) break;
		total += size;
		taken.push(file);
	}
	const read = [...new Set(taken.filter((file) => !large(file)).flatMap(ids))];
	const texts = new Map<string, string>();
	if (read.length > 0) {
		const out = await batch(run, cwd, "--batch", read);
		// Each: `<id> <type> <size>\n`, its bytes, `\n`.
		for (let at = 0; at < out.length; ) {
			const line = out.indexOf(10, at);
			if (line === -1) break;
			const [id = "", , size] = out.toString("utf8", at, line).split(" ");
			if (size === undefined) {
				at = line + 1;
				continue;
			}
			const end = line + 1 + Number(size);
			texts.set(id, out.toString("utf8", line + 1, end));
			at = end + 1;
		}
	}
	return {
		files: taken.map((file) => ({
			path: file.path,
			oldText: large(file) ? "" : (texts.get(file.oldId) ?? ""),
			newText: large(file) ? "" : (texts.get(file.newId) ?? ""),
			hidden: file.binary ? "binary" : large(file) ? "large" : "no",
		})),
		rest: files.slice(taken.length).map((file) => file.path),
	};
}

/** Objects as `git cat-file` answers them; through base64, as programs' output is read as text. */
async function batch(run: Run, cwd: string, how: "--batch" | "--batch-check", ids: readonly string[]): Promise<Buffer> {
	const answer = await run(["sh", "-c", `printf '%s\\n' "$@" | git cat-file ${how} | base64`, "sh", ...ids], {
		cwd,
		timeout: TIMEOUT,
		keep: KEPT,
	});
	if (answer.code !== 0) throw new GitProblem(answer.err.trim() || "git cat-file failed");
	return Buffer.from(answer.out, "base64");
}

/** Lines `line` to `endLine` of file `path` in the worktree at `top`; `undefined`: there are none. */
export async function linesOf(
	run: Run,
	top: string,
	path: string,
	line: number,
	endLine: number,
): Promise<string | undefined> {
	const answer = await run(["sed", "-n", `${line},${endLine}p`, `./${path}`], { cwd: top, timeout: 30 });
	return answer.code === 0 && answer.out !== "" ? answer.out.replace(/\n$/, "") : undefined;
}
