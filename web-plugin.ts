// The plugin's names on the page, and what it keeps there: people's unsent words and how they like the panel.

import { arr, bool, obj, str } from "@earendil-works/pi-roam/v1";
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

/** Whether an open card fills the window, its session beside it. */
export const Wide = boardWeb.pageSlot("wide", { initial: false, stored: { version: 1, schema: bool() } });
