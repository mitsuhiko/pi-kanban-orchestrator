// The app: boards in the sidebar and one screen beside it. At home that is To do and the overviews; at a board, the
// board; at a session, the session; at a place, its board or the offer of one. The sidebar stays mounted: collapsed
// behind a button on a phone.

import { PI_WORKSPACE, sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { AppCannotShow, type AppProps, MenuIcon, useNarrowViewport, useSheet } from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { SessionFrame } from "@earendil-works/pi-roam/v1/web/coding";
import { useEffect, useRef } from "react";
import { BoardApp } from "../../contract.ts";
import styles from "../board.module.css";
import { useBoards } from "../boards.tsx";
import { useT } from "../card-state.ts";
import { Resizer, useColumn } from "../parts/resizer.tsx";
import { AddBoardContext, useAddBoard } from "./add-board.tsx";
import { AtPlace, AtThing } from "./board-page.tsx";
import { InboxScreen } from "./inbox.tsx";
import { Overview } from "./overview.tsx";
import type { AppRoute } from "./route.ts";
import { Sessions } from "./sessions.tsx";
import { Rail } from "./sidebar.tsx";
import { Todo } from "./todo.tsx";

export function BoardsApp({ root, path, focus, route }: AppProps<AppRoute>) {
	const t = useT();
	const narrow = useNarrowViewport();
	const sheet = useSheet();
	const { all, walk } = useBoards(root ?? PI_WORKSPACE);
	const { adding, parts } = useAddBoard(root ?? PI_WORKSPACE, all);
	const shown = `${JSON.stringify(focus)}${route.value.kind}`;
	const drawer = narrow && sheet.isOpen("rail");
	const { close } = sheet;
	// Somewhere else was picked in the drawer.
	const last = useRef(shown);
	useEffect(() => {
		if (last.current !== shown && drawer) close();
		last.current = shown;
	}, [shown, drawer, close]);
	const railStyle = useColumn("rail");
	const rail = (
		<Rail
			all={all}
			card={route.value.kind === "card" ? route.value.card : undefined}
			focus={focus?.kind === "thing" ? focus.thing : focus?.kind === "workspace" ? focus.workspace : undefined}
			home={focus === null ? route.value.kind : undefined}
		/>
	);
	return (
		<AddBoardContext.Provider value={adding}>
			<div className={styles.app} data-kanban-app="" style={railStyle}>
				{walk}
				{parts}
				{narrow ? (
					<TitleBarItem id="mitsuhiko.kanbanestrator.rail">
						<button
							aria-expanded={drawer}
							aria-label={t("openRail")}
							className={styles.iconButton}
							onClick={() => sheet.open("rail")}
							type="button"
						>
							<MenuIcon />
						</button>
					</TitleBarItem>
				) : null}
				{narrow ? (
					drawer ? (
						<div className={styles.drawer}>
							{rail}
							<button aria-label={t("close")} className={styles.scrim} onClick={close} type="button" />
						</div>
					) : null
				) : (
					<>
						{rail}
						<Resizer column="rail" />
					</>
				)}
				<main className={styles.main}>
					{focus === null ? (
						route.value.kind === "all" ? (
							<Overview all={all} />
						) : route.value.kind === "sessions" ? (
							<Sessions all={all} root={root ?? PI_WORKSPACE} />
						) : route.value.kind === "inbox" ? (
							<InboxScreen
								all={all}
								onPick={(request) => {
									const to: AppRoute = request === undefined ? { kind: "inbox" } : { kind: "inbox", request };
									// From one request to the next, Back leaves the open one once.
									if (route.value.kind === "inbox" && route.value.request !== undefined) route.replace(to);
									else route.go(to);
								}}
								request={route.value.request}
							/>
						) : (
							<Todo all={all} route={route} />
						)
					) : focus.kind === "thing" ? (
						<AtThing all={all} path={path} route={route} thing={focus.thing} workspace={focus.workspace} />
					) : focus.kind === "workspace" ? (
						path.at(-1)?.kind === SessionWorkspace.name ? (
							<SessionFrame key={focus.workspace} session={sessionOf(focus.workspace)} />
						) : (
							<AtPlace
								key={focus.workspace}
								name={path.at(-1)?.name ?? ""}
								route={route}
								workspace={focus.workspace}
							/>
						)
					) : (
						<AppCannotShow app={BoardApp} target={focus} />
					)}
				</main>
			</div>
		</AddBoardContext.Provider>
	);
}
