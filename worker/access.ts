// What the board's tools share: finding a board as the calling agent, and moving files to and from it.

import {
	agentKind,
	agentTool,
	type Ctx,
	type PiRoamPrincipal,
	type Reference,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { getThingWith } from "@earendil-works/pi-roam/v1/worker/harness";
import { BoardId, BoardKind, CardId } from "../contract.ts";

const THINGS = agentTool(Workspace.name, "things");

export const FROM = `\`board\` from ${THINGS}({ kind: "${agentKind(BoardKind.name)}" }), your assignment or a make's answer`;

export const CARD_FROM = "`card` is a card's id, from cards or create";

export const OWN = "Only for the card your session belongs to.";

export const LEADS = "Only for the board's orchestrator.";

export const board = { board: BoardId };

export const oneCard = { board: BoardId, card: CardId };

export const read = (id: BoardId, ctx: Root) => getThingWith(BoardKind, id, "read", ctx);

export const write = (id: BoardId, ctx: Root) => getThingWith(BoardKind, id, "write", ctx);

export const work = (id: BoardId, ctx: Root) => getThingWith(BoardKind, id, "work", ctx);

/** Pictures put into one message, and the largest one: the rest are named, and `attachment` opens them. */
export const PICTURES = 6;

export const PICTURE_MAX = 15 * 1024 * 1024;

/** File `file` of a board, whole. */
export async function downloaded(target: Pick<Board, "readFile">, file: string, max: number, ctx: Root) {
	const parts: Uint8Array[] = [];
	let offset = 0;
	for (;;) {
		if (target.readFile === undefined) throw new Error("You may not read this board.");
		const { info, data } = await target.readFile({ file, offset }, ctx);
		if (info.size > max) return { info, data: undefined };
		parts.push(data);
		offset += data.length;
		if (offset >= info.size || data.length === 0) return { info, data: Buffer.concat(parts) };
	}
}

export type Root = Ctx<PiRoamPrincipal>;

export type Board = Reference<typeof BoardKind.contract>;
