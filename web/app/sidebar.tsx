// The sidebar: what needs the reader, and each board with what runs on it.

import {
	AddIcon,
	ForumIcon,
	homePath,
	InboxIcon,
	TaskAltIcon,
	useLinks,
	ViewColumn2Icon,
} from "@earendil-works/pi-roam/v1/web";
import { BoardApp, type Card, type CardId } from "../../contract.ts";
import { queueOf, todoOf } from "../../shared/cards.ts";
import styles from "../board.module.css";
import type { Boards } from "../boards.tsx";
import { byIdOf } from "../card/actions.tsx";
import { ago, shownOf, useT } from "../card-state.ts";
import { useAdding } from "./add-board.tsx";
import { useInboxCount } from "./inbox.tsx";
import { useMyId, useNow } from "./me.ts";
import type { AppRoute } from "./route.ts";

/** The cards something happens on by itself, the longest in Working first. */
function runningOf(cards: readonly Card[]): Card[] {
	return cards
		.filter(
			(card) =>
				!card.archived && card.problem === null && !card.asking && (card.run === "busy" || card.job !== null),
		)
		.sort((a, b) => a.number - b.number);
}

export function Rail({
	all,
	card,
	focus,
	home,
}: {
	all: Boards;
	card: CardId | undefined;
	focus: string | undefined;
	home: AppRoute["kind"] | undefined;
}) {
	const t = useT();
	const links = useLinks();
	const me = useMyId();
	const todo = all.boards.reduce((sum, board) => sum + todoOf(board.held.data.cards, me).length, 0);
	const now = useNow();
	return (
		<nav aria-label={t("rail")} className={styles.rail}>
			<a
				aria-current={home === "main" || home === "card" ? "page" : undefined}
				className={styles.railRow}
				href={homePath([], BoardApp)}
			>
				<TaskAltIcon />
				<span className={styles.grow}>{t("todo")}</span>
				{todo === 0 ? null : <span className={styles.count}>{todo}</span>}
			</a>
			<InboxRow here={home === "inbox"} />
			<a
				aria-current={home === "all" ? "page" : undefined}
				className={styles.railRow}
				href={homePath(["~all"], BoardApp)}
			>
				<ViewColumn2Icon />
				<span className={styles.grow}>{t("overview")}</span>
			</a>
			<h2 className={styles.railHead}>{t("boards")}</h2>
			{all.boards.map((board) => {
				const cards = board.held.data.cards;
				const byId = byIdOf(board.held);
				const running = runningOf(cards);
				const queued = queueOf(cards, board.held.data.info.statuses).length;
				const needs = todoOf(cards, me).length;
				const target = { kind: "thing", workspace: board.workspace, thing: board.thing } as const;
				return (
					<div key={board.thing}>
						<a
							aria-current={
								card === undefined && (focus === board.thing || focus === board.workspace) ? "page" : undefined
							}
							className={styles.railRow}
							href={links.href(target, { kind: "piece", piece: [] })}
							title={t("boardCounts", running.length, needs)}
						>
							<span className={styles.grow}>{board.place}</span>
							{needs === 0 ? null : <span className={styles.count}>{needs}</span>}
						</a>
						{running.map((each) => (
							<a
								aria-current={card === each.id ? "page" : undefined}
								className={styles.runningRow}
								data-running={each.id}
								href={links.href(target, { kind: "piece", piece: ["~card", each.id] })}
								key={each.id}
								title={each.title}
							>
								<span aria-hidden className={each.run === "busy" ? styles.liveDot : styles.spinner} />
								<span className={styles.runningTitle}>
									#{each.number} {each.title}
								</span>
								<span className={styles.runningTime}>{ago(each.changedAt, now, t)}</span>
								<span className={styles.runningLine}>{shownOf(each, byId, t).line || t("working")}</span>
							</a>
						))}
						{queued === 0 ? null : <p className={styles.queuedLine}>{t("queuedCount", queued)}</p>}
					</div>
				);
			})}
			<AddBoardRow />
			<span className={styles.grow} />
			<a
				aria-current={home === "sessions" ? "page" : undefined}
				className={styles.railRow}
				data-quiet=""
				href={homePath(["~sessions"], BoardApp)}
			>
				<ForumIcon />
				<span className={styles.grow}>{t("otherSessions")}</span>
			</a>
		</nav>
	);
}

/** Pi's Inbox: requests of every session, not only of cards. */
function InboxRow({ here }: { here: boolean }) {
	const t = useT();
	const count = useInboxCount();
	return (
		<a aria-current={here ? "page" : undefined} className={styles.railRow} href={homePath(["~inbox"], BoardApp)}>
			<InboxIcon />
			<span className={styles.grow}>{t("inbox")}</span>
			{count === 0 ? null : <span className={styles.count}>{count}</span>}
		</a>
	);
}

function AddBoardRow() {
	const t = useT();
	const adding = useAdding();
	return (
		<button className={styles.railRow} disabled={adding.pending} onClick={adding.ask} type="button">
			<AddIcon />
			<span className={styles.grow}>{t("addBoard")}</span>
		</button>
	);
}
