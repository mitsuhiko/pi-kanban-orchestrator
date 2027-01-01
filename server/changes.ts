// A card's changes for the page and the board's counts: finds where its work is, reads it, and keeps the count.

import type { Context, Reference } from "@earendil-works/pi-roam/v1";
import type { Things } from "@earendil-works/pi-roam/v1/server";
import type { MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import type { CardId, ChangeCount, Diff, FileTexts } from "../contract.ts";
import { branchRange, commitRange, filesBetween, textsOf, worktreeRange } from "./diff.ts";
import { repoOf } from "./git.ts";
import { runOn } from "./machine.ts";
import type { Store, StoredBoard, StoredCard } from "./store.ts";

/**
 * The diffs read lately, by card: texts are given only of files in one of them, so a caller can't name any object of
 * the repository. Bounded: the oldest goes first, and the page reads the diff anew.
 */
const read = new Map<string, Diff>();
const READ_MAX = 200;
const keyOf = (card: CardId, from: string, to: string) => `${card}\n${from}\n${to}`;

export function countOf(
	card: CardId,
	{ from, to, files, more }: Pick<Diff, "from" | "to" | "files" | "more">,
): ChangeCount {
	return {
		card,
		from,
		to,
		files: files.length + more,
		added: files.reduce((sum, file) => sum + file.added, 0),
		removed: files.reduce((sum, file) => sum + file.removed, 0),
	};
}

/** What card `row` changed; `undefined`: it has no work of its own. Keeps the count the board shows. */
export async function readChanges(
	store: Pick<Store, "setChanges" | "changesOf">,
	things: Reference<typeof Things>,
	keep: MachineKeep,
	{ board, card, body, inner }: StoredCard,
	at: StoredBoard,
	ctx: Context,
): Promise<Diff | undefined> {
	const landed = body.stage === "done" ? body.landed : null;
	if (at.location === null || (landed === null && body.branch === "")) return undefined;
	const run = await runOn(things, keep, at.workspace, at.location.machine, ctx);
	const repo = await repoOf(run, at.location.folder);
	if (repo === undefined) return undefined;
	// Closed without landing: the worktree is gone, the branch is not.
	const closed = landed === null && body.worktree === "";
	let range: { from: string; to: string };
	if (landed === null) {
		const base = at.config.publish === "local" ? "refs/heads" : "refs/remotes/origin";
		const from = `${base}/${inner.base}`;
		range = closed ? await branchRange(run, repo, body.branch, from) : await worktreeRange(run, body.worktree, from);
	} else {
		// Kept as it landed; a card of an older version has only its commit.
		const known = await store.changesOf({ board, card }, ctx);
		range = known?.to === landed.commit ? known : await commitRange(run, repo, landed.commit);
	}
	const diff: Diff = {
		...(await filesBetween(run, landed === null && !closed ? body.worktree : repo.top, range.from, range.to)),
		landed: landed !== null,
	};
	const key = keyOf(card, diff.from, diff.to);
	read.delete(key);
	read.set(key, diff);
	for (const old of read.keys()) {
		if (read.size <= READ_MAX) break;
		read.delete(old);
	}
	await store.setChanges({ board, card, body: countOf(card, diff) }, ctx);
	return diff;
}

/** The texts of files of a diff read before; `undefined`: it is forgotten, read it again. */
export async function readTexts(
	things: Reference<typeof Things>,
	keep: MachineKeep,
	at: StoredBoard,
	{ card, from, to, paths }: { card: CardId; from: string; to: string; paths: readonly string[] },
	ctx: Context,
): Promise<{ files: FileTexts[]; rest: string[] } | undefined> {
	const diff = read.get(keyOf(card, from, to));
	if (diff === undefined || at.location === null) return undefined;
	const run = await runOn(things, keep, at.workspace, at.location.machine, ctx);
	const byPath = new Map(diff.files.map((file) => [file.path, file]));
	return textsOf(
		run,
		at.location.folder,
		paths.flatMap((path) => byPath.get(path) ?? []),
	);
}
