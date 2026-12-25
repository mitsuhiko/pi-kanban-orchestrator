// What a card's state says to people: its one highlighted mark, the line under its title, and times.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { Card, CardId, Job } from "../contract.ts";
import { messages } from "../messages.ts";
import { type Mark, markOf } from "../shared/cards.ts";

/** The texts in the reader's language. */
export function useT() {
	return useMessages(messages).t;
}
export type T = ReturnType<typeof useT>;

export type Tone = "negative" | "warning" | "information" | "positive" | "quiet";

const MARKS: Readonly<Record<Mark, readonly [Parameters<T>[0] | undefined, Tone]>> = {
	failed: ["markFailed", "negative"],
	asking: ["markAsking", "warning"],
	stalled: ["markStalled", "warning"],
	stopped: ["markStopped", "quiet"],
	review: ["markReview", "information"],
	working: [undefined, "quiet"],
	blocked: ["markBlocked", "quiet"],
	queued: ["markQueued", "quiet"],
	running: ["markRunning", "positive"],
	none: [undefined, "quiet"],
};

const STEPS = {
	queued: "stepQueued",
	worktree: "stepWorktree",
	setup: "stepSetup",
	session: "stepSession",
	updating: "stepUpdating",
	checking: "stepChecking",
	publishing: "stepPublishing",
	waiting: "stepWaiting",
	removing: "stepRemoving",
} as const satisfies Record<Job["step"], Parameters<T>[0]>;

export type Shown = {
	readonly mark: Mark;
	readonly tone: Tone;
	readonly label: string | undefined;
	readonly line: string;
};

export function shownOf(card: Card, byId: ReadonlyMap<CardId, Card>, t: T): Shown {
	const mark = markOf(card, byId);
	const [key, tone] = MARKS[mark];
	const label = key === undefined ? undefined : t(key as "markFailed");
	return { mark, tone, label, line: lineOf(card, mark, byId, t) };
}

function lineOf(card: Card, mark: Mark, byId: ReadonlyMap<CardId, Card>, t: T): string {
	if (card.problem !== null) return card.problem.text.split("\n")[0] ?? "";
	if (card.job !== null) return t(card.job.kind === "pr" ? "stepPr" : STEPS[card.job.step]);
	if (mark === "review") return firstLine(card.summary);
	if (mark === "blocked") {
		const waits = card.blockedBy
			.map((id) => byId.get(id))
			.filter((each) => each !== undefined && each.stage !== "done");
		const names = waits.map((each) => `#${each!.number}`).join(", ");
		return card.autoStart ? `${names} · ${t("willStart")}` : names;
	}
	if (card.progress !== "" && card.stage === "working") return card.progress;
	return card.stage === "done" ? firstLine(card.summary) : plain(card.excerpt);
}

/** An excerpt (its lines joined already) without its Markdown marks. */
function plain(text: string): string {
	return text.replace(/(^|\s)(#{1,6}|>|[*-])\s+/g, "$1").replace(/[*`_]{1,2}(?=\S)|(?<=\S)[*`_]{1,2}/g, "");
}

/** A summary's first line without its Markdown marks. */
function firstLine(text: string): string {
	return (text.trim().split("\n")[0] ?? "").replace(/^[#>*\-\s]+|[*`_]{1,2}(?=\S)|(?<=\S)[*`_]{1,2}/g, "");
}

/** How long ago, in the shortest words that say it. */
export function ago(at: number, now: number, t: T): string {
	const minutes = Math.floor((now - at) / 60_000);
	if (minutes < 1) return t("now");
	if (minutes < 60) return t("minutes", minutes);
	if (minutes < 60 * 24) return t("hours", Math.floor(minutes / 60));
	return t("days", Math.floor(minutes / 1440));
}

/** A text's title and rest: the first line, cut at a word when it is long. */
export function titled(text: string): { readonly title: string; readonly description: string } {
	const [first = "", ...rest] = text.trim().split("\n");
	const line = first.trim();
	const more = rest.join("\n").trim();
	if (line.length <= 120) return { title: line, description: more };
	const cut = line.slice(0, 117).replace(/\s+\S*$/, "");
	return { title: `${cut}…`, description: [line, more].filter((part) => part !== "").join("\n\n") };
}
