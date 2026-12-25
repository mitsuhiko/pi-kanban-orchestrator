// Comments on lines: where one shows in the text as it is now, and how they are put to an agent. Pure.

import type { Note } from "../contract.ts";

/** How far from its line a note's text is looked for, in lines: beyond, it is about something else. */
const NEAR = 200;

/** The first line of `note` in `text` now; `undefined` when its lines are no longer there. */
export function placeOf(note: Pick<Note, "line" | "quote">, text: string): number | undefined {
	const lines = text.split("\n");
	const quote = note.quote.split("\n");
	const fits = (at: number) => at >= 0 && quote.every((each, index) => lines[at + index] === each);
	const start = note.line - 1;
	if (note.quote === "") return start < lines.length ? note.line : undefined;
	for (let off = 0; off <= NEAR; off++) for (const at of [start + off, start - off]) if (fits(at)) return at + 1;
	return undefined;
}

/** `text` with the comments on lines after it, as an agent and the thread read them. */
export function withNotes(text: string, notes: readonly Note[]): string {
	if (notes.length === 0) return text;
	const parts = notes.map((note) => {
		const lines = note.endLine > note.line ? `${note.line}-${note.endLine}` : `${note.line}`;
		const where = `**\`${note.path}:${lines}\`**${note.side === "old" ? " (as it was before)" : ""}`;
		// A fence longer than any in the quote.
		const longest = Math.max(2, ...[...note.quote.matchAll(/`+/g)].map(([each]) => each.length));
		const fence = "`".repeat(longest + 1);
		return `${where}\n${note.quote === "" ? "" : `${fence}\n${note.quote}\n${fence}\n`}${note.text}`;
	});
	return [text.trim(), ...parts].filter((part) => part !== "").join("\n\n");
}
