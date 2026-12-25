// The texts people read.
import { boardPlugin } from "./plugin.ts";

export const messages = boardPlugin.messages({
	en: {
		app: "Kanbanestrator",
		kindTitle: "Kanban board",
		view: "Board",
		tickRead: "Read",
		tickWrite: "Work with cards",
		tickLand: "Land and archive",
		tickConfigure: "Configure",
		tickWork: "Report on its own card",
		reviewTitle: "Review",

		errorCard: "That card no longer exists.",
		errorColumn: "That column no longer exists.",
		errorStages: "Every stage needs at least one column, and a column in use can't be removed.",
		errorCycle: "These cards would wait for each other.",
		errorBlocked: "This card still waits for other cards.",
		errorPaused: "The board is paused. Resume it in the board's settings.",
		errorArchived: "This card is archived.",
		errorBusy: "Something is already under way for this card.",
		errorNotYours: "Only the card's own agent can do that.",
		errorPeopleOnly: "Only a person can do that.",
		errorNoAgent: "This card has no agent yet.",
		errorSend: "You can't write to this card's session.",
		errorStage: "The card isn't where it can do that.",
		errorAgentsLand: "On this board a person lands cards. Use ready instead.",
		errorDirty: (files: string) => `The worktree has changes that aren't committed:\n${files}`,
		errorUnlanded: "The branch has commits that haven't landed. Use ready to offer them.",
		errorFile: "That file doesn't exist.",
		errorFileSize: "A file can be at most 100 MB.",
		errorUpload: "The upload was interrupted. Try again.",
		errorOneBoard: "There is already a board here.",
	},
});
