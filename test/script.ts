// What scripted agents do in tests: a turn that runs code with the board's tools at hand.
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import type { BoardId } from "../contract.ts";

export const NS = "tools.mitsuhiko__kanbanestrator__board__";

/** A turn that runs `code` with `board` and `mine`, the card of the session's worktree. */
export function turnOn(board: BoardId, code: string): string {
	return callAnswer("codemode", {
		code: `const board = ${JSON.stringify(board)};
const all = (await ${NS}cards({ board })).cards;
const cwd = (await tools.bash({ command: "pwd" })).output.trim();
const mine = all.find((c) => c.worktree !== "" && cwd.endsWith(c.worktree.split("/").at(-1)));
${code}`,
	});
}
