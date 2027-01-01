// A Pi that ran an older version opens its boards with the plugin as it is now: the old code (from this repository's
// history) makes a board and a card, then the same Pi starts with the new code.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { ids, owner as machineOwner, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { AT_ONCE, type BoardId, BoardKind } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
/** The last commit of each version as people ran it. */
const OLD = { "0.1.0": "5b68ea4", "0.2.0": "8908409", "0.3.0": "ff115ca", "0.6.2": "5438955", "0.7.0": "91b4bdb" };

for (const [version, commit] of Object.entries(OLD))
	it(`keeps a ${version} board and its cards`, () => upgrades(commit));

async function upgrades(commit: string): Promise<void> {
	const plugin = await mkdtemp(join(tmpdir(), "kanbanestrator-old-"));
	const folder = await mkdtemp(join(tmpdir(), "kanbanestrator-project-"));
	execFileSync("sh", ["-c", `git -C "$1" archive ${commit} | tar -x -C "$2"`, "sh", ROOT, plugin]);
	await symlink(join(ROOT, "node_modules"), join(plugin, "node_modules"));
	let t = await testServer({ plugins: [plugin] }, context);
	try {
		const owner = await machineOwner(t, context);
		const by = { kind: "person", person: owner.person } as const;
		const asOwner = async <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
			(await t.client(owner, context)).root(fn, context);
		const old = (await import(join(plugin, "contract.ts"))) as { BoardKind: typeof BoardKind };
		const { project, board } = await t.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const machine = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
			const input = { folder: ids.folder(folder), machine };
			const pi = await things.pi({}, ctx);
			const { workspace } = await makeWorkspace(things, Project, { workspace: pi, name: "P", input, by }, ctx);
			const made = await makeThing(things, old.BoardKind, { workspace, name: "Board", input: {}, by }, ctx);
			return { project: workspace, board: made.thing as BoardId };
		}, context);
		await asOwner(async (ctx) => {
			const ref = await ctx.get(old.BoardKind.contract, { workspace: project, thing: board });
			await withTicks(ref, "write")!.create(
				{ cards: [{ title: "Kept", description: "All of it", begin: "backlog" }] },
				ctx,
			);
		});
		for (const name of await readdir(plugin))
			if (name !== "node_modules") await rm(join(plugin, name), { recursive: true });
		for (const name of await readdir(ROOT))
			if (!["node_modules", ".git"].includes(name))
				await cp(join(ROOT, name), join(plugin, name), { recursive: true });
		t = await t.restart(context);
		await asOwner(async (ctx) => {
			const ref = await ctx.get(BoardKind.contract, { workspace: project, thing: board });
			const read = withTicks(ref, "read")!;
			const [card] = await until(read.cards, (now) => now.length === 1, within("the card", ctx));
			assert.equal(card?.title, "Kept");
			assert.equal((await read.card({ card: card!.id }, ctx)).description, "All of it");
			assert.equal(read.atOnce.value, AT_ONCE);
			assert.equal((await until(read.info, () => true, ctx)).statuses.at(-1)?.id, "abandoned");
			assert.deepEqual([read.changes.value, read.notes.value, read.runs.value], [[], [], []]);
			const [another] = await withTicks(ref, "write")!.create({ cards: [{ title: "New", begin: "backlog" }] }, ctx);
			assert.ok(another);
			await withTicks(ref, "settings")!.setAtOnce({ atOnce: 7 }, ctx);
			await until(read.atOnce, (now) => now === 7, within("the limit", ctx));
		});
	} finally {
		await t.close(context);
		await rm(plugin, { recursive: true, force: true });
		await rm(folder, { recursive: true, force: true });
	}
}
