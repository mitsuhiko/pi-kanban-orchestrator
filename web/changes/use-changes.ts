// A card's changes on the page: read once, their texts file by file.

import { useAction } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import type { Card, ChangedFile, Diff, FileTexts } from "../../contract.ts";
import type { BoardHeld } from "../board-hold.ts";

/** The part of a file's changes someone saw: another content is news. */
export const contentOf = (file: ChangedFile) => `${file.oldId}:${file.newId}`;

const keyOf = (file: ChangedFile) => `${file.path}\n${contentOf(file)}`;

type Shown = { readonly diff: Diff; readonly texts: ReadonlyMap<string, FileTexts> };

/** A card's changes with their texts, which arrive file by file; `reload` reads them as they are now. */
export function useChanges(held: BoardHeld, card: Card | undefined) {
	const action = useAction(held);
	const run = useRef(action.overlap);
	run.current = action.overlap;
	const [shown, setShown] = useState<Shown>();
	const [round, setRound] = useState(0);
	const read = held.can.read;
	const id = card?.id;
	const known = useRef(new Map<string, FileTexts>());
	const newest = held.data.changes.find((each) => each.card === id);
	const newer = shown !== undefined && newest !== undefined && newest.to !== shown.diff.to;
	// Nobody writes while a card is judged: what changed since is simply shown. A working agent's changes would move the
	// page under its reader, so there they are offered.
	const follow = newer && card?.stage !== "working" ? newest.to : "";
	// biome-ignore lint/correctness/useExhaustiveDependencies: `round` and `follow` ask for another read.
	useEffect(() => {
		if (id === undefined || read === undefined) return;
		let current = true;
		void run.current(async (ctx) => {
			const diff = await read.diff({ card: id }, ctx);
			if (!current) return;
			const have = new Map(
				diff.files.flatMap((file) => {
					const text = known.current.get(keyOf(file));
					return text === undefined ? [] : [[file.path, text] as const];
				}),
			);
			const show = () => current && setShown({ diff, texts: new Map(have) });
			show();
			const byPath = new Map(diff.files.map((file) => [file.path, file]));
			let left = diff.files.filter((file) => !have.has(file.path)).map((file) => file.path);
			while (current && left.length > 0) {
				const now = left.slice(0, 500);
				const { files, rest } = await read.diffFiles({ card: id, from: diff.from, to: diff.to, paths: now }, ctx);
				if (files.length === 0) return;
				for (const file of files) {
					have.set(file.path, file);
					const of = byPath.get(file.path);
					if (of !== undefined) known.current.set(keyOf(of), file);
				}
				left = [...rest, ...left.slice(500)];
				show();
			}
		});
		return () => {
			current = false;
		};
	}, [id, read, round, follow]);
	return {
		shown,
		newer: newer && follow === "",
		reload: () => setRound((now) => now + 1),
		error: action.error,
		pending: action.pending,
	};
}
