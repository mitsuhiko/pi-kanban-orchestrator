// How the page holds a board: its columns, settings and cards, shared by every component that shows some of it.

import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type Held, useThing } from "@earendil-works/pi-roam/v1/web";
import { type BoardId, BoardKind } from "../contract.ts";

export const BOARD_READ = ["info", "cards", "atOnce", "orchestrator", "runs", "changes", "notes"] as const;

export type BoardHeld = Held<(typeof BoardKind)["contract"], typeof BOARD_READ>;

export function useBoard(workspace: WorkspaceId, thing: ThingId | undefined) {
	return useThing(BoardKind, workspace, thing as BoardId | undefined, BOARD_READ);
}
