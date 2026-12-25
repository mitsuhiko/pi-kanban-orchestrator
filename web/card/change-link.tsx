// How much a card changed, as a link to the changes, wherever a card shows.

import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useLinks, useMe } from "@earendil-works/pi-roam/v1/web";
import { useMemo } from "react";
import type { Card, CardId, Note } from "../../contract.ts";
import styles from "../board.module.css";
import type { BoardHeld } from "../board-hold.ts";
import { useT } from "../card-state.ts";
import own from "../changes/changes.module.css";

/** The reader's comments on lines of `card` that wait to be sent. */
export function useUnsent(held: BoardHeld, card: CardId): readonly Note[] {
	const me = useMe();
	const { notes } = held.data;
	return useMemo(
		() =>
			notes.filter(
				(note) =>
					note.card === card &&
					!note.sent &&
					note.author.kind === "person" &&
					me?.kind === "person" &&
					note.author.person === me.person,
			),
		[notes, card, me],
	);
}

export function Counts({ added, removed }: { added: number; removed: number }) {
	return (
		<span className={own.counts}>
			{added === 0 ? null : <span data-added="">+{added}</span>}
			{removed === 0 ? null : <span data-removed="">−{removed}</span>}
		</span>
	);
}

export function ChangeLink({
	held,
	card,
	workspace,
	board,
	short = false,
}: {
	held: BoardHeld;
	card: Card;
	workspace: WorkspaceId;
	board: ThingId;
	/** On a tile: the numbers alone. */
	short?: boolean;
}) {
	const t = useT();
	const links = useLinks();
	const count = held.data.changes.find((each) => each.card === card.id);
	const work = card.branch !== "" || card.landed !== null;
	if (!work || card.archived || (short && (count === undefined || count.files === 0))) return null;
	return (
		// Its click has to reach the document, where Pi follows links without a load: the tile around it leaves links alone.
		<a
			className={short ? own.changesShort : own.changesLink}
			data-changes-link=""
			href={links.href({ kind: "thing", workspace, thing: board }, { kind: "piece", piece: ["~changes", card.id] })}
			title={t("seeChanges")}
		>
			{short ? null : <b className={styles.grow}>{t("seeChanges")}</b>}
			{count === undefined ? null : (
				<>
					<span>{t("fileCount", count.files)}</span>
					<Counts added={count.added} removed={count.removed} />
				</>
			)}
		</a>
	);
}
