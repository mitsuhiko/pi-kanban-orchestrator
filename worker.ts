// The plugin in a session: the board's tools, what the session's agent is told of its card or its board, and the way
// words reach it.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { thingHarness, thingTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { BoardKind } from "./contract.ts";
import { boardPlugin } from "./plugin.ts";
import { isDone } from "./shared/cards.ts";
import { orchestratorSection } from "./shared/orchestrator.ts";
import { cardSection } from "./shared/prompt.ts";
import { serveCardAgent } from "./worker/card-agent.ts";
import {
	attach,
	attachment,
	block,
	card,
	cards,
	comment,
	create,
	edit,
	finish,
	land,
	make,
	progress,
	ready,
	start,
} from "./worker/card-tools.ts";
import { answer, closeCard, landFor, note, run, sendBack } from "./worker/orchestrator-tools.ts";

export default defineFacet((host, self) => {
	serveCardAgent(host);
	contribute(host, boardPlugin.id("section"), (part) => {
		const session = part.registry(WorkerRuntime).value.session;
		thingHarness(part, BoardKind, (things) => {
			const boards = things.flatMap((held) => {
				const cards = held.ref.cards;
				return cards === undefined ? [] : [cards];
			});
			const mine = (): string | undefined => {
				for (const { value } of boards) {
					const card = value.find((each) => each.session === session);
					if (card !== undefined)
						return cardSection(
							card,
							value.filter((each) => card.blockedBy.includes(each.id) && !isDone(each)),
						);
				}
				return undefined;
			};
			/** What the orchestrator goes by, in every request: its memory is the board, not the conversation. */
			const leading = (): string | undefined => {
				for (const { ref, thing } of things) {
					const { orchestrator, cards, runs, info } = ref;
					if (orchestrator?.value.session !== session || cards === undefined) continue;
					return orchestratorSection({
						board: thing,
						guide: orchestrator.value.guide,
						runs: runs?.value ?? [],
						cards: cards.value,
						mayLand: info?.value.config.agentsLand === true,
					});
				}
				return undefined;
			};
			return {
				prompt: [
					{ key: "kanban_card", render: () => mine() },
					{ key: "kanban_orchestrator", render: () => leading() },
				],
			};
		});
	});
	thingTools(self, BoardKind, {
		description:
			"Kanban boards: plan work as cards people and agents share, start cards (each gets an agent in a git worktree " +
			"of its own), and report on your own card.",
		instructions: INSTRUCTIONS,
		tools: ({ here }) => [
			make(here),
			cards(),
			card(),
			create(),
			edit(),
			start(),
			comment(),
			attach(),
			attachment(),
			progress(),
			ready(),
			block(),
			finish(),
			land(),
			run(),
			sendBack(),
			answer(),
			landFor(),
			closeCard(),
			note(),
		],
	});
});

const INSTRUCTIONS = `A board has four stages: backlog, working, review, done. A started card gets a session of its own whose agent works in a git worktree on a branch; people look at what it offers and land it. A card in the column \`abandoned\` was given up by people: it is over, but not done, and cards waiting for it still wait. Leave it alone.

To split up work, make several cards in one create call. Say in each description everything its agent needs: it reads the card, not your conversation. Use blockedBy for real dependencies only (\`#1\` is the first card of the same call); a card starts from what its blockers landed. begin is \`now\`, \`when-unblocked\` or \`backlog\` (a person decides): choose \`now\` only for work you were asked to get done. The board lets only a few agents work at once and queues the rest by itself, so never wait for a place or start cards in portions.

On your own card: progress while you work, attach and ready when it can be landed, block when other cards must be done first, finish when there is nothing to land. Always end by one of ready, block, finish or by asking a person.`;
