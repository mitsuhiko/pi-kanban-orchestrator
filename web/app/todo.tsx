// To do: what needs the reader, over all boards, and what it takes to answer beside it.

import { type AppProps, TaskAltIcon, useNarrowViewport } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CardId } from "../../contract.ts";
import { todoOf } from "../../shared/cards.ts";
import styles from "../board.module.css";
import type { Boards } from "../boards.tsx";
import { byIdOf } from "../card/actions.tsx";
import { CardPanel } from "../card/card-panel.tsx";
import { ago, shownOf, useT } from "../card-state.ts";
import { useKeptScroll } from "../parts/touch.ts";
import { AddBoardButton } from "./add-board-button.tsx";
import { useMyId } from "./me.ts";
import { type AppRoute, MAIN } from "./route.ts";

/** What needs the reader, over all boards: a list, and what it takes to answer beside it. */
export function Todo({ all, route }: { all: Boards; route: AppProps<AppRoute>["route"] }) {
	const t = useT();
	const me = useMyId();
	const narrow = useNarrowViewport();
	const items = useMemo(
		() => all.boards.flatMap((board) => todoOf(board.held.data.cards, me).map((card) => ({ board, card }))),
		[all, me],
	);
	const list = useRef<HTMLDivElement>(null);
	const picked = route.value.kind === "card" ? route.value.card : undefined;
	const at = items.findIndex((item) => item.card.id === picked);
	/** Where the open card stood: once it is dealt with, the one that took its place opens. */
	const place = useRef(0);
	if (at !== -1) place.current = at;
	const acted = picked !== undefined && at === -1;
	const next = items[Math.min(place.current, items.length - 1)];
	// A card opened from the panel (one this one waits for) shows although it is nothing to do.
	const elsewhere = acted ? all.boards.find((board) => byIdOf(board.held).has(picked)) : undefined;
	const [followed, setFollowed] = useState<CardId>();
	useEffect(() => {
		if (!acted || followed === picked) return;
		if (next !== undefined && !narrow) route.replace({ kind: "card", card: next.card.id });
		else if (elsewhere !== undefined || next === undefined) route.replace(MAIN);
	}, [acted, followed, picked, next, narrow, elsewhere, route]);
	const shown =
		at !== -1
			? items[at]
			: elsewhere !== undefined && followed === picked
				? { board: elsewhere, card: byIdOf(elsewhere.held).get(picked!)! }
				: undefined;
	useKeptScroll(list, narrow && shown !== undefined ? "" : "todo");
	const now = Date.now();
	if (items.length === 0 && shown === undefined)
		return (
			<div className={styles.nothing}>
				<TaskAltIcon />
				<h1>{t("todoEmpty")}</h1>
				<p className={styles.quiet}>{t(all.boards.length === 0 ? "noBoardsMore" : "todoEmptyMore")}</p>
				{all.boards.length === 0 ? <AddBoardButton /> : null}
			</div>
		);
	return (
		<div className={styles.todo}>
			{narrow && shown !== undefined ? null : (
				<div className={styles.todoList} ref={list}>
					<h1>{t("todo")}</h1>
					<ol>
						{items.map(({ board, card }) => {
							const state = shownOf(card, byIdOf(board.held), t);
							return (
								<li key={card.id}>
									<button
										aria-current={card.id === picked ? "true" : undefined}
										className={styles.todoRow}
										data-todo={card.id}
										onClick={() =>
											picked === undefined
												? route.go({ kind: "card", card: card.id })
												: route.replace({ kind: "card", card: card.id })
										}
										type="button"
									>
										<span className={styles.todoHead}>
											{state.label === undefined ? null : (
												<span className={styles.mark} data-tone={state.tone}>
													{state.label}
												</span>
											)}
											<span className={styles.quiet}>
												{board.place} #{card.number}
											</span>
											<span className={styles.grow} />
											<span className={styles.quiet}>{ago(card.changedAt, now, t)}</span>
										</span>
										<b>{card.title}</b>
										{state.line === "" ? null : <span className={styles.cardLine}>{state.line}</span>}
									</button>
								</li>
							);
						})}
					</ol>
				</div>
			)}
			{shown === undefined ? null : (
				<CardPanel
					board={shown.board.thing}
					card={shown.card.id}
					held={shown.board.held}
					key={shown.board.thing}
					onClose={() => route.go(MAIN)}
					onOpen={(card) => {
						setFollowed(card);
						route.go({ kind: "card", card });
					}}
					workspace={shown.board.workspace}
				/>
			)}
		</div>
	);
}
