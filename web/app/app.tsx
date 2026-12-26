// The app: boards in the sidebar and one screen beside it. At home that is To do and the overviews; at a board, the
// board; at a session, the session; at a place, its board or the offer of one. The sidebar stays mounted: collapsed
// behind a button on a phone.

import { IconButton } from "@earendil-works/elanor-react";
import { PI_WORKSPACE, sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AppCannotShow,
	type AppProps,
	DockToRightIcon,
	MenuIcon,
	useNarrowViewport,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem, usePhoneNavigation, useSharedPhoneBar } from "@earendil-works/pi-roam/v1/web/chrome";
import { SessionFrame } from "@earendil-works/pi-roam/v1/web/coding";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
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

/** Radius and the Pi apps share their title bar on a phone, and keep a place in it for the app's sidebar button. */
function SharedRail({ rail }: { rail: ReactNode }) {
	usePhoneNavigation({ rail, row: null, notice: undefined });
	return null;
}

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
	const { open } = sheet;
	const opens = useRef(open);
	opens.current = open;
	const shared = useSharedPhoneBar();
	const opener = useMemo(
		() => (
			<IconButton
				aria-expanded={drawer}
				aria-label={t("openRail")}
				className={shared ? undefined : styles.railOpen}
				density={shared ? "default" : "compact"}
				hierarchy="tertiary"
				onClick={() => opens.current("rail")}
			>
				{shared ? <DockToRightIcon /> : <MenuIcon />}
			</IconButton>
		),
		[drawer, shared, t],
	);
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
					shared ? (
						<SharedRail rail={opener} />
					) : (
						<TitleBarItem id="mitsuhiko.kanbanestrator.rail">{opener}</TitleBarItem>
					)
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
