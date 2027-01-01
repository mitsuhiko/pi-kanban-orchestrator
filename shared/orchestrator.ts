// The orchestrator's words and rules: what it is told in every request, what it is told when cards of a run change, and
// the instructions it starts with. Pure: the worker renders the section, the engine sends the news.

import { type BoardId, type Card, type CardId, type Run, STAGES } from "../contract.ts";
import { isAbandoned, isDone } from "./cards.ts";

/** What it goes by until people write their own. */
export const DEFAULT_GUIDE = `## Questions from agents
- Answer yourself when the card, the run's goal or the code settles it.
- Leave it to me when it is about how the product should behave, about security or a public interface, or when both answers are reasonable.

## Judging results
- Read the summary and the diff, not only the summary. Check it against the card.
- Send work back when it misses what the card asks or wasn't tested. Say exactly what is missing.
- When it is good, leave it in review and say so in a comment on the card, unless you may land it.

## Reporting
- Tell me when a run is over: what was done, what needs me, what you would do next. Keep it short.
- In between, write only when something needs me.`;

const TOOLS = "mitsuhiko__kanbanestrator__board";

/** What a run is told about, one word per card; anything else is quiet progress. */
function stateOf(card: Card | undefined): string {
	if (card === undefined || (card.archived && card.stage !== "done")) return "archived";
	if (isAbandoned(card)) return "abandoned";
	if (card.stage === "done") return "done";
	if (card.problem !== null) return `problem:${card.problem.kind}`;
	if (card.asking) return "asking";
	if (card.stage === "review" && card.job === null) return "review";
	return "";
}

export type News = {
	/** The cards whose state is new to the orchestrator. */
	readonly news: readonly CardId[];
	/** Every card's state, as it will have been told. */
	readonly now: Readonly<Record<CardId, string>>;
	/** Whether nothing is left to happen in the run. */
	readonly over: boolean;
};

export function newsOf(run: Run, told: Readonly<Record<CardId, string>>, cards: ReadonlyMap<CardId, Card>): News {
	const now: Record<CardId, string> = {};
	const news: CardId[] = [];
	for (const id of run.cards) {
		const state = stateOf(cards.get(id));
		now[id] = state;
		if (state !== "" && state !== told[id]) news.push(id);
	}
	return { news, now, over: Object.values(now).every((state) => ["done", "abandoned", "archived"].includes(state)) };
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** The message about a run's `news`. */
export function runNews(run: Run, news: readonly CardId[], cards: ReadonlyMap<CardId, Card>, over: boolean): string {
	const lines = news.map((id) => {
		const card = cards.get(id);
		if (card === undefined) return `- Card ${id} is gone.`;
		const name = `#${card.number} “${card.title}” (${card.id})`;
		const state = stateOf(card);
		if (state === "done")
			return `- ${name} is done${card.landed === null ? (card.branch === "" ? "" : `, its work left on the branch ${card.branch} without landing`) : ` and landed as ${card.landed.commit.slice(0, 10)}`}: ${cut(card.summary, 600)}`;
		if (state === "review")
			return `- ${name} is offered for review, in ${card.worktree || "no worktree"}: ${cut(card.summary, 1_000)}`;
		if (state === "asking") return `- ${name}: its agent asked a question. Read it in its thread or session.`;
		if (state === "abandoned") return `- ${name} was abandoned by a person: leave it.`;
		if (state === "archived") return `- ${name} was archived.`;
		return `- ${name} is stuck: ${cut(card.problem?.text ?? "", 600)}`;
	});
	const done = run.cards.filter((id) => isDone(cards.get(id))).length;
	const head = `Run “${run.title}”: ${done} of ${run.cards.length} done.`;
	const end = over
		? "\n\nThe run is over. Check it against its goal and tell the people what came of it."
		: "\n\nDo what your instructions say about these. The rest goes on by itself.";
	return `${head}\n\n${lines.join("\n")}${end}`;
}

/** The section in every request of the orchestrator's session. */
export function orchestratorSection(given: {
	readonly board: BoardId;
	readonly guide: string;
	readonly runs: readonly Run[];
	readonly cards: readonly Card[];
	readonly mayLand: boolean;
}): string {
	const { board, guide, runs, cards, mayLand } = given;
	const byId = new Map(cards.map((card) => [card.id, card]));
	const counts = STAGES.map(
		(stage) =>
			`${cards.filter((card) => card.stage === stage && !card.archived && !isAbandoned(card)).length} ${stage}`,
	).join(", ");
	const active = runs
		.filter((run) => run.state === "active")
		.map((run) => {
			const states = run.cards.map((id) => {
				const card = byId.get(id);
				return `#${card?.number ?? "?"} ${stateOf(card) || (card?.stage ?? "gone")}`;
			});
			return `- “${run.title}”. Goal: ${run.goal}\n  ${states.join(", ")}`;
		});
	return `You are the orchestrator of Kanban board ${board}. People talk to you about the board as a whole; the work itself is done by the agents of its cards. This session goes on for as long as the board does, so keep what matters on cards and in runs: older messages get lost.

How you work:
- Look at the board with \`${TOOLS}__cards\` before you act. Turn what people want into cards whose descriptions say everything their agents need, then work through them with \`${TOOLS}__run\`. The board starts them, a few at once, and starts the next as places free up: never wait, poll or start cards in portions yourself.
- After starting a run, say so in one sentence and end your turn. You are told when cards are offered, ask, get stuck or are done.
- \`${TOOLS}__send-back\` returns weak work to its agent, \`${TOOLS}__note\` comments on lines of its change (before you send it back, or for the people who review it), \`${TOOLS}__answer\` answers an agent's question. ${mayLand ? `You may land good work with \`${TOOLS}__land-card\`.` : "People land the cards; you can't."} A card whose result is an answer and not a change (research, a prototype) you close with \`${TOOLS}__close-card\`: nothing is merged and its commits stay on its branch. Never do that to get a change past the people who should judge it.
- You are in the project's main checkout. Read it and the cards' worktrees as you like, but change no files: work belongs on cards.

Now: ${counts}.${active.length === 0 ? " No run is active." : `\nActive runs:\n${active.join("\n")}`}

What the people of this board want from you:
<instructions>
${guide}
</instructions>`;
}
