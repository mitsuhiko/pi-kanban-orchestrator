// The tools of a board's orchestrator: runs, and judging what comes back.

import { arr, int, obj, opt, str, uuidv7 } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { CardId } from "../contract.ts";
import { board, CARD_FROM, FROM, LEADS, oneCard, work, write } from "./access.ts";

export function run() {
	return defineTool({
		name: "run",
		description:
			`Works through cards towards a goal (${FROM}): queues those not started; the board starts them, a few at once, in ` +
			"the order of their column. End your turn after it: you are told when cards are offered, ask, fail or are done, " +
			`and once all are. \`goal\` is what you check the results against. Answers \`{ run }\`. ${LEADS}`,
		parameters: obj({
			...board,
			title: str({ min: 1, max: 200 }),
			goal: str({ max: 10_000 }),
			cards: arr(CardId, { min: 1, max: 500 }),
		}),
		structuredOutputSchema: obj({ run: str() }),
		execute: async ({ board: id, ...args }, _api, context) =>
			answered({ run: await chord(async (ctx) => (await work(id, ctx)).startRun(args, ctx), context) }),
	});
}

export function sendBack() {
	return defineTool({
		name: "send-back",
		description: `Sends a card in review back to its agent with what to change (${FROM}; ${CARD_FROM}). ${LEADS}`,
		parameters: obj({ ...oneCard, text: str({ min: 1, max: 50_000 }) }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, text }, _api, context) => {
			await chord(async (ctx) => (await write(id, ctx)).requestChanges({ card: which, text }, ctx), context);
			return answered({});
		},
	});
}

export function note() {
	return defineTool({
		name: "note",
		description:
			`Leaves a comment on lines \`line\` to \`endLine\` of a card's file as it is in its worktree now (${FROM}; ${CARD_FROM}; ` +
			"`path` from the repository's top). People see it beside the change. It goes to the card's agent with your next " +
			"`send-back` or `comment` to it.",
		parameters: obj({
			...oneCard,
			path: str({ min: 1, max: 4_000 }),
			line: int({ min: 1 }),
			endLine: opt(int({ min: 1 })),
			text: str({ min: 1, max: 8_000 }),
		}),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, path, line, endLine, text }, _api, context) => {
			await chord(
				async (ctx) =>
					(await write(id, ctx)).note(
						{ card: which, id: uuidv7(), path, side: "new", line, endLine: endLine ?? line, text },
						ctx,
					),
				context,
			);
			return answered({});
		},
	});
}

export function answer() {
	return defineTool({
		name: "answer",
		description:
			`Answers what a card's agent asked, in a person's stead (${FROM}; ${CARD_FROM}): the open question is taken back ` +
			`from them. Leave it to them when your instructions say so or you aren't sure. ${LEADS}`,
		parameters: obj({ ...oneCard, text: str({ min: 1, max: 50_000 }) }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, text }, _api, context) => {
			await chord(async (ctx) => (await work(id, ctx)).answer({ card: which, text }, ctx), context);
			return answered({});
		},
	});
}

export function landFor() {
	return defineTool({
		name: "land-card",
		description: `Lands a card in review, on boards that let agents land (${FROM}; ${CARD_FROM}); elsewhere a person does. ${LEADS}`,
		parameters: obj(oneCard),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which }, _api, context) => {
			await chord(async (ctx) => (await work(id, ctx)).landFor({ card: which }, ctx), context);
			return answered({});
		},
	});
}

export function closeCard() {
	return defineTool({
		name: "close-card",
		description:
			`Closes a card that isn't to land, in review or with its agent stopped (${FROM}; ${CARD_FROM}): research, a ` +
			"prototype. It counts as done, nothing is merged and its commits stay on its branch. `summary`: the result, if the " +
			`card's own summary doesn't say it. ${LEADS}`,
		parameters: obj({ ...oneCard, summary: opt(str({ min: 1, max: 20_000 })) }),
		structuredOutputSchema: obj({}),
		execute: async ({ board: id, card: which, summary }, _api, context) => {
			await chord(
				async (ctx) =>
					(await work(id, ctx)).close({ card: which, ...(summary === undefined ? {} : { summary }) }, ctx),
				context,
			);
			return answered({});
		},
	});
}
