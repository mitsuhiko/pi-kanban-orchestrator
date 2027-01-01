// Everything a person may do with a card, once: its menu, the panel's buttons, the keyboard and drops all come here, so
// nothing can only be done by dragging. Each answers a refusal through the caller's `useAction`.

import { IconButton } from "@earendil-works/elanor-react";
import type { Context, ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Menu, MoreHorizIcon, useLinks, useMessages } from "@earendil-works/pi-roam/v1/web";
import { ABANDONED, type Card, type CardId, type Status } from "../../contract.ts";
import { messages } from "../../messages.ts";
import { inColumn, isAbandoned, markOf, takesPlace } from "../../shared/cards.ts";
import type { BoardHeld } from "../board-hold.ts";

export type Run = (call: (ctx: Context) => Promise<unknown>) => void;

/** Where a card may go: what the server would refuse isn't offered. */
export function mayMove(card: Card, to: Status, held: BoardHeld): boolean {
	const { write, manage } = held.can;
	if (write === undefined || card.archived) return false;
	if (card.status === to.id) return true;
	if (isAbandoned(card)) return card.job === null && to.stage === "backlog";
	if (to.id === ABANDONED)
		return manage !== undefined && card.stage !== "done" && (card.job === null || card.job.kind === "pr");
	if (card.job !== null && card.stage !== to.stage) return false;
	if (card.stage === to.stage) return true;
	switch (to.stage) {
		case "working":
			return card.stage === "backlog" ? markOf(card, byIdOf(held)) !== "blocked" : card.stage === "review";
		case "review":
			return card.stage === "working";
		case "done":
			return manage !== undefined && (card.stage !== "backlog" || card.worker !== "agent");
		case "backlog":
			return card.stage !== "done" && card.session === null;
	}
}

/** Whether a card may be closed without landing: it has work that could land. */
export function mayClose(card: Card): boolean {
	return (
		!card.archived &&
		card.branch !== "" &&
		(card.stage === "working" || card.stage === "review") &&
		(card.job === null || card.job.kind === "pr")
	);
}

/** Whether every place of the board is taken: a card started now is queued. */
export function isFull(held: BoardHeld): boolean {
	const byId = byIdOf(held);
	return held.data.cards.filter((card) => takesPlace(card, byId)).length >= held.data.atOnce;
}

const maps = new WeakMap<readonly Card[], ReadonlyMap<CardId, Card>>();
export function byIdOf(held: BoardHeld): ReadonlyMap<CardId, Card> {
	const cards = held.data.cards;
	let map = maps.get(cards);
	if (map === undefined) {
		map = new Map(cards.map((card) => [card.id, card]));
		maps.set(cards, map);
	}
	return map;
}

export function CardMenu({
	held,
	card,
	run,
	workspace,
	board,
	onArchive,
	className,
}: {
	held: BoardHeld;
	card: Card;
	run: Run;
	workspace: WorkspaceId;
	board: ThingId;
	onArchive: (card: Card) => void;
	className?: string | undefined;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { write, manage } = held.can;
	const { statuses } = held.data.info;
	const mark = markOf(card, byIdOf(held));
	const column = inColumn(held.data.cards, card.status);
	const at = column.findIndex((each) => each.id === card.id);
	const items: { key: string; label: string; act: () => void }[] = [];
	const add = (key: string, label: string, act: () => void) => items.push({ key, label, act });
	if (write !== undefined && !card.archived) {
		if (card.autoStart && card.stage === "backlog")
			add("unqueue", t("unqueue"), () =>
				run((ctx) => write.change({ card: card.id, change: { autoStart: false } }, ctx)),
			);
		else if (card.stage === "backlog" && mark !== "blocked" && card.job === null)
			add("start", t(card.worker === "agent" && isFull(held) ? "queue" : "start"), () =>
				run((ctx) => write.start({ card: card.id }, ctx)),
			);
		if (card.stage === "backlog" && mark === "blocked" && card.worker === "agent" && !card.autoStart)
			add("later", t("startLater"), () =>
				run((ctx) => write.change({ card: card.id, change: { autoStart: true } }, ctx)),
			);
		if (card.run === "busy" || (card.job !== null && card.job.step !== "publishing" && card.job.step !== "removing"))
			add("stop", t("stop"), () => run((ctx) => write.stop({ card: card.id }, ctx)));
		for (const status of statuses)
			if (status.id !== card.status && mayMove(card, status, held))
				add(
					`to-${status.id}`,
					status.id === ABANDONED
						? t("abandon")
						: isAbandoned(card)
							? t("takeUp")
							: status.stage === "done" && card.stage !== "done"
								? t("landIt")
								: t("moveTo", status.name),
					() => run((ctx) => write.move({ card: card.id, status: status.id, before: "" }, ctx)),
				);
		const above = column[at - 1];
		if (above !== undefined)
			add("up", t("moveUp"), () =>
				run((ctx) => write.move({ card: card.id, status: card.status, before: above.id }, ctx)),
			);
		if (at !== -1 && at < column.length - 1)
			add("down", t("moveDown"), () =>
				run((ctx) => write.move({ card: card.id, status: card.status, before: column[at + 2]?.id ?? "" }, ctx)),
			);
	}
	add("copy", t("copyLink"), () => {
		const href = links.href({ kind: "thing", workspace, thing: board }, { kind: "piece", piece: ["~card", card.id] });
		void navigator.clipboard?.writeText(new URL(href, location.href).href);
	});
	if (manage !== undefined) {
		if (mayClose(card)) add("close", t("closeCard"), () => run((ctx) => manage.close({ card: card.id }, ctx)));
		if (!card.archived)
			add("mine", t("takeOver"), () => run((ctx) => manage.setResponsible({ card: card.id, mine: true }, ctx)));
		if (card.archived)
			add("restore", t("restore"), () => run((ctx) => manage.archive({ card: card.id, archived: false }, ctx)));
		else if (card.job === null || card.job.kind === "pr") add("archive", t("archive"), () => onArchive(card));
	}
	return (
		<Menu.Root>
			<Menu.Trigger
				render={
					<IconButton
						aria-label={t("cardMenu", card.title)}
						className={className}
						onClick={(event) => event.stopPropagation()}
					>
						<MoreHorizIcon />
					</IconButton>
				}
			/>
			<Menu.Portal>
				<Menu.Positioner align="end" sideOffset={4}>
					<Menu.Popup onClick={(event) => event.stopPropagation()}>
						{items.map(({ key, label, act }) => (
							<Menu.Item data-card-act={key} key={key} onClick={act}>
								{label}
							</Menu.Item>
						))}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}
