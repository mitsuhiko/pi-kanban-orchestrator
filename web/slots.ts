// The plugin's names on the page, and what it keeps there: people's unsent words and how they like the panel.

import { arr, bool, int, obj, str } from "@earendil-works/pi-roam/v1";
import { plugin } from "@earendil-works/pi-roam/v1/web";

const boardWeb = plugin("mitsuhiko.kanbanestrator");

const DraftFile = obj({ id: str(), name: str(), mime: str() });
export type DraftFile = { readonly id: string; readonly name: string; readonly mime: string };
export type DraftValue = { readonly text: string; readonly files: readonly DraftFile[] };
export const NO_DRAFT: DraftValue = { text: "", files: [] };

/** Words not sent yet, by what they are for: they survive a reload, their uploads with them. */
export const Draft = boardWeb.pageSlot<{ text: string; files: { id: string; name: string; mime: string }[] }>("draft", {
	initial: { text: "", files: [] },
	stored: { version: 1, schema: obj({ text: str(), files: arr(DraftFile) }), evict: "last" },
});

/** The files of a card someone looked through, each with the content they saw: a changed file is unseen again. */
export const Seen = boardWeb.pageSlot<{ files: { path: string; id: string }[] }>("seen", {
	initial: { files: [] },
	stored: { version: 1, schema: obj({ files: arr(obj({ path: str(), id: str() })) }), evict: "last" },
});

/** Whether changes show side by side. */
export const Split = boardWeb.pageSlot("split", { initial: true, stored: { version: 1, schema: bool() } });

/** The column a phone shows of a board, until the page is loaded anew. */
export const Shown = boardWeb.pageSlot<string>("shown", { initial: "" });

/** How wide someone made a side column, in pixels, by its name; 0: as it comes. */
export const Widths = boardWeb.pageSlot("width", { initial: 0, stored: { version: 1, schema: int({ min: 0 }) } });

/** Whether several runs show one by one, rather than as one line. */
export const RunsOpen = boardWeb.pageSlot("runs", { initial: false, stored: { version: 1, schema: bool() } });

/** Whether an open card fills the space beside the sidebar, its session beside it. */
export const Wide = boardWeb.pageSlot("wide", { initial: false, stored: { version: 1, schema: bool() } });
