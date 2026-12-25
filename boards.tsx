// Every board the reader may see, found by walking the places below one: each place's own board and the places in it.
// The walk stays mounted for the app's life, so To do and the counts are right on every screen. A place without a board
// that may have one is offered it.

import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useThings, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useState } from "react";
import { type BoardHeld, useBoard } from "./board-hold.ts";
import { BoardKind } from "./contract.ts";

export type Found = {
	readonly workspace: WorkspaceId;
	readonly place: string;
	readonly thing: ThingId;
	readonly name: string;
	readonly held: BoardHeld;
};
export type PlaceFound = { readonly workspace: WorkspaceId; readonly place: string };

export type Boards = {
	readonly boards: readonly Found[];
	/** Places without a board where the reader may make one. */
	readonly places: readonly PlaceFound[];
};

type Told = {
	readonly board: (thing: ThingId, found: Found | undefined) => void;
	readonly place: (workspace: WorkspaceId, found: PlaceFound | undefined) => void;
};

/** The boards found so far, and the walk that finds them: render it once. */
export function useBoards(root: WorkspaceId) {
	const [boards, setBoards] = useState<ReadonlyMap<ThingId, Found>>(new Map());
	const [places, setPlaces] = useState<ReadonlyMap<WorkspaceId, PlaceFound>>(new Map());
	const told = useMemo<Told>(
		() => ({
			board: (thing, found) => setBoards((all) => changed(all, thing, found)),
			place: (workspace, found) => setPlaces((all) => changed(all, workspace, found)),
		}),
		[],
	);
	const all = useMemo<Boards>(() => {
		const byPlace = <F extends PlaceFound>(found: Iterable<F>) =>
			[...found].sort((a, b) => a.place.localeCompare(b.place));
		return { boards: byPlace(boards.values()), places: byPlace(places.values()) };
	}, [boards, places]);
	return { all, walk: <Level root={root} told={told} top workspace={root} /> };
}

function changed<K, V>(all: ReadonlyMap<K, V>, key: K, value: V | undefined): ReadonlyMap<K, V> {
	if (all.get(key) === value) return all;
	const next = new Map(all);
	if (value === undefined) next.delete(key);
	else next.set(key, value);
	return next;
}

const LEVEL = ["info", "children"] as const;

function Level({
	workspace,
	root,
	told,
	top,
}: {
	workspace: WorkspaceId;
	root: WorkspaceId;
	told: Told;
	top?: boolean;
}) {
	const hold = useWorkspace(workspace, LEVEL);
	const things = useThings(workspace, { kind: BoardKind, from: "here" });
	const info = hold.kind === "ready" ? hold.held.data.info : undefined;
	const place = info?.name ?? "";
	const rows = things.kind === "ready" ? things.rows.filter((row) => row.letIn && row.available) : undefined;
	const makes = hold.kind === "ready" && hold.held.can.make !== undefined && top !== true;
	const free = rows !== undefined && rows.length === 0 && makes;
	useEffect(() => {
		told.place(workspace, free ? { workspace, place } : undefined);
		return () => told.place(workspace, undefined);
	}, [told, workspace, free, place]);
	if (hold.kind !== "ready") return null;
	return (
		<>
			{rows?.map((row) => (
				<Watched
					key={row.thing}
					name={row.name}
					place={place}
					thing={row.thing}
					told={told}
					workspace={workspace}
				/>
			))}
			{/* A session is a leaf: it holds no boards of its own worth a look. */}
			{hold.held.data.children.rows
				.filter((row) => !row.leaf)
				.map((row) => (
					<Level key={row.workspace} root={root} told={told} workspace={row.workspace} />
				))}
		</>
	);
}

function Watched({
	workspace,
	thing,
	place,
	name,
	told,
}: {
	workspace: WorkspaceId;
	thing: ThingId;
	place: string;
	name: string;
	told: Told;
}) {
	const hold = useBoard(workspace, thing);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const cards = held?.data.cards;
	const info = held?.data.info;
	// biome-ignore lint/correctness/useExhaustiveDependencies: told again whenever what the board shows changed.
	useEffect(() => {
		if (held === undefined) return;
		told.board(thing, { workspace, place, thing, name, held });
		// Told again whenever what the board shows changed.
	}, [told, thing, workspace, place, name, held, cards, info]);
	useEffect(() => () => told.board(thing, undefined), [told, thing]);
	return null;
}
