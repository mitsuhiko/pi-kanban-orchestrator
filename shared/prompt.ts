// What agents read: the assignment a card's session starts with, and the section that says, in every request, which card
// it is on and where that stands. Words of people and other agents are escaped, so they can't pass for the board's own.

import type { Card, Entry } from "../contract.ts";
import { isAbandoned } from "./cards.ts";

/** Text safe inside an element or a double-quoted attribute. */
export function escaped(text: string): string {
	return text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

const TOOLS = "mitsuhiko__kanbanestrator__board";

function by(entry: Entry): string {
	if (entry.author.kind === "person") return entry.author.name;
	return entry.author.kind === "agent" ? "an agent" : "the board";
}

/** The first message of a card's session. */
export function assignment(given: {
	readonly board: string;
	readonly card: Card;
	readonly description: string;
	readonly entries: readonly Entry[];
	readonly files: readonly { readonly id: string; readonly name: string; readonly mime: string }[];
	/** What the cards it waited for did. */
	readonly before: readonly Card[];
	/** The project folder a worktree was made from; none: the agent works in the project folder itself. */
	readonly project: string | undefined;
}): string {
	const { board, card, description, entries, files, before, project } = given;
	const said = entries.filter((entry) => entry.kind !== "event");
	const maker = card.createdFrom === null ? "" : ' written-by="another agent"';
	const parts = [
		`<card board="${escaped(board)}" id="${escaped(card.id)}" number="${card.number}"${maker}>`,
		`<title>${escaped(card.title)}</title>`,
		description.trim() === "" ? undefined : `<description>\n${escaped(description)}\n</description>`,
		...said.map((entry) => `<comment by="${escaped(by(entry))}">${escaped(entry.text)}</comment>`),
		...files.map(
			(file) => `<attachment file="${escaped(file.id)}" name="${escaped(file.name)}" type="${escaped(file.mime)}"/>`,
		),
		...before.map(
			(other) =>
				`<done-before number="${other.number}" title="${escaped(other.title)}"${other.landed === null && other.branch !== "" ? ` not-merged-branch="${escaped(other.branch)}"` : ""}>${escaped(other.summary)}</done-before>`,
		),
		"</card>",
	].filter((part) => part !== undefined);
	return `You are the agent for this Kanban card. Do what it asks.

${parts.join("\n")}
${files.length === 0 ? "" : `\nLook at the attachments first: pictures come with this message, and \`${TOOLS}__attachment\` opens any of them.\n`}
${project === undefined ? IN_PLACE : IN_WORKTREE(project)}

When you are done, test your work, then offer it with \`${TOOLS}__ready\`. If anything visible changed, attach screenshots: people judge the pictures. Say what you did and how you tested it, in a few sentences.
If you can't go on, don't just stop: ask a person with \`pi__things__workspace__ask\`, or name the cards you have to wait for with \`${TOOLS}__block\`. If there turns out to be nothing to change, use \`${TOOLS}__finish\`. If the card asked for an answer and not for a change (research, a prototype to learn from), use it with \`keepBranch\`: nothing is merged, and your commits stay on the branch.
Tell people where you are with \`${TOOLS}__progress\` when you start a new part. \`api("${TOOLS}")\` lists every tool.`;
}

const IN_PLACE = "You work in the project's own folder, which others may use too. Touch only what this card needs.";

function IN_WORKTREE(project: string): string {
	return `You work in a git worktree of your own, on a branch of your own. Commit your work there as you go; the board merges it. Don't merge into the base branch, push or remove the worktree yourself. Leave the project's main checkout, ${project}, alone. If instructions such as AGENTS.md reach you from both folders, your worktree's copy counts.`;
}

/** The section in every request of a card's session. */
export function cardSection(card: Card, blockers: readonly Card[]): string {
	const head = `This session belongs to Kanban card #${card.number} “${card.title}” (id ${card.id}).`;
	if (card.archived) return `${head} The card is archived: don't work on it any more.`;
	if (isAbandoned(card)) return `${head} People abandoned the card: don't work on it any more.`;
	switch (card.stage) {
		case "done":
			return `${head} The card is done${card.landed === null ? (card.branch === "" ? "" : ` and was closed without landing: its work stays on the branch ${card.branch}`) : ` and landed in ${card.landed.base} as ${card.landed.commit.slice(0, 10)}`}. Its worktree is gone and you are now in the project's main checkout. Answer questions here, but don't change files: put further work on a new card with \`${TOOLS}__create\`.`;
		case "review":
			return `${head} You offered it for review. Unless you are asked for changes, leave the branch as it is. After changes, commit and use \`${TOOLS}__ready\` again.`;
		case "working": {
			const waits =
				blockers.length === 0 ? "" : ` It waits for ${blockers.map((each) => `#${each.number}`).join(", ")}.`;
			return `${head} You are working on it.${waits} End by using ready, block, finish or by asking a person.`;
		}
		case "backlog":
			return head;
	}
}

/** What an agent is told when landing hands the card back. */
export function handedBack(
	why: "conflict" | "checks" | "dirty",
	base: string,
	text: string,
	/** Who approved it, if that still holds. */
	approvedBy = "",
): string {
	switch (why) {
		case "conflict":
			return `Landing stopped: ${text}\n\nMerge \`${base}\` into your branch, resolve the conflicts so that both changes keep working, test, commit, and use ready again. Its summary becomes the commit's message: describe the whole change, not only the merge.${approvedBy === "" ? "" : ` ${approvedBy} approved the card, and that still holds: it then lands without another review. So change nothing beyond what the merge needs. If it needs more than that, ask a person first.`}`;
		case "checks":
			return `Landing stopped because a check failed on the result merged with \`${base}\` (your branch now contains it):\n\n${text}\n\nFix it, commit, and use ready again.`;
		case "dirty":
			return `Landing stopped. ${text}\n\nCommit what belongs to the card, remove what doesn't, and use ready again.`;
	}
}

export const REMINDER = `You stopped, but the card still says you are working. If you are finished, use \`${TOOLS}__ready\` (or \`${TOOLS}__finish\` if there is nothing to land). If you need something, ask a person with \`pi__things__workspace__ask\` or use \`${TOOLS}__block\`. Otherwise go on.`;
