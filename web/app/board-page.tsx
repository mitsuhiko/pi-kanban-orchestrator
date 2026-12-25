// A board as a page: found by its place or itself, with its open card, its orchestrator, its settings or a card's
// changes.

import { Button } from "@earendil-works/elanor-react";
import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	type AppProps,
	ArrowBackIcon,
	ErrorLine,
	HostedView,
	NotAvailable,
	useNarrowViewport,
	useThings,
	useWorkspace,
	ViewColumn2Icon,
} from "@earendil-works/pi-roam/v1/web";
import { BoardKind, type CardId } from "../../contract.ts";
import { BoardScreen } from "../board/board.tsx";
import { OrchestratorPanel } from "../board/orchestrator.tsx";
import { BoardSettings } from "../board/settings.tsx";
import styles from "../board.module.css";
import { type BoardHeld, useBoard } from "../board-hold.ts";
import type { Boards } from "../boards.tsx";
import { CardPanel } from "../card/card-panel.tsx";
import { useT } from "../card-state.ts";
import { ChangesPage } from "../changes/changes.tsx";
import { Resizer, useColumn } from "../parts/resizer.tsx";
import { useAdding } from "./add-board.tsx";
import { type AppRoute, MAIN } from "./route.ts";

export function AtPlace({
	workspace,
	name,
	route,
}: {
	workspace: WorkspaceId;
	name: string;
	route: AppProps<AppRoute>["route"];
}) {
	const t = useT();
	const adding = useAdding();
	const things = useThings(workspace, { kind: BoardKind, from: "here" });
	const hold = useWorkspace(workspace, ["info"]);
	if (things.kind === "loading" || hold.kind === "loading") return null;
	if (things.kind !== "ready" || hold.kind !== "ready") return <NotAvailable />;
	const row = things.rows.find((each) => each.letIn);
	const place = hold.held.data.info.name || name;
	if (row !== undefined) return <AtBoard name={place} route={route} thing={row.thing} workspace={workspace} />;
	return (
		<div className={styles.nothing}>
			<ViewColumn2Icon />
			<h1>{t("noBoardHere", place)}</h1>
			{hold.held.can.make === undefined ? null : (
				<Button disabled={adding.pending} hierarchy="primary" onClick={() => adding.make(workspace)}>
					{t("addBoard")}
				</Button>
			)}
		</div>
	);
}

export function AtThing({
	all,
	workspace,
	thing,
	path,
	route,
}: {
	all: Boards;
	workspace: WorkspaceId;
	thing: ThingId;
	path: AppProps["path"];
	route: AppProps<AppRoute>["route"];
}) {
	const things = useThings(workspace, { kind: BoardKind });
	if (things.kind === "loading") return null;
	const known =
		all.boards.some((board) => board.thing === thing) ||
		(things.kind === "ready" && things.rows.some((row) => row.thing === thing));
	if (known) return <AtBoard name={path.at(-1)?.name ?? ""} route={route} thing={thing} workspace={workspace} />;
	// Anything else shows as it shows everywhere.
	return (
		<HostedView
			onPiece={(piece, how) => (how === "push" ? route.go(MAIN, piece) : route.replace(MAIN, piece))}
			piece={route.inner}
			target={{ kind: "thing", workspace, thing }}
		/>
	);
}

function AtBoard({
	workspace,
	thing,
	name,
	route,
}: {
	workspace: WorkspaceId;
	thing: ThingId;
	name: string;
	route: AppProps<AppRoute>["route"];
}) {
	const hold = useBoard(workspace, thing);
	if (hold.kind === "loading") return null;
	if (hold.kind === "unavailable") return <NotAvailable />;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	return <Board held={hold.held} name={name} route={route} thing={thing} workspace={workspace} />;
}

/** A board with its open card beside it, or its settings; over the board on a phone. */
export function Board({
	held,
	workspace,
	thing,
	name,
	route,
}: {
	held: BoardHeld;
	workspace: WorkspaceId;
	thing: ThingId;
	name: string;
	route: AppProps<AppRoute>["route"];
}) {
	const t = useT();
	const narrow = useNarrowViewport();
	const card = route.value.kind === "card" ? route.value.card : undefined;
	const panelStyle = useColumn("panel");
	const leading = route.value.kind === "orchestrator";
	const onOpen = (next: CardId | undefined) => {
		if (next === undefined) route.go(MAIN);
		else if (card === undefined) route.go({ kind: "card", card: next });
		else route.replace({ kind: "card", card: next });
	};
	if (route.value.kind === "changes")
		return (
			<ChangesPage
				card={route.value.card}
				held={held}
				key={route.value.card}
				onClose={() => route.go({ kind: "card", card: route.value.kind === "changes" ? route.value.card : "" })}
			/>
		);
	if (route.value.kind === "settings")
		return (
			<div className={styles.settingsPage}>
				<header className={styles.boardHead}>
					<button
						aria-label={t("close")}
						className={styles.iconButton}
						onClick={() => route.go(MAIN)}
						type="button"
					>
						<ArrowBackIcon />
					</button>
					<h1>
						{name}: {t("settings")}
					</h1>
				</header>
				<BoardSettings held={held} workspace={workspace} />
			</div>
		);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the open card from anywhere in the board.
		<div
			className={styles.split}
			style={panelStyle}
			onKeyDown={(event) => {
				if (event.key !== "Escape" || card === undefined || event.defaultPrevented) return;
				// The session beside the card has uses of its own for Escape.
				if (
					event.target instanceof HTMLElement &&
					event.target.closest(`.${styles.session}, textarea, input`) !== null
				)
					return;
				onOpen(undefined);
				document.querySelector<HTMLElement>(`[data-card="${card}"]`)?.focus();
			}}
		>
			{narrow && (card !== undefined || leading) ? null : (
				<BoardScreen
					board={thing}
					held={held}
					name={name}
					onOpen={onOpen}
					onOrchestrator={(on) => {
						const to: AppRoute = on ? { kind: "orchestrator" } : MAIN;
						if (route.value.kind === "main" || !on) route.go(to);
						else route.replace(to);
					}}
					onSettings={() => route.go({ kind: "settings" })}
					orchestrating={leading}
					open={card}
					workspace={workspace}
				/>
			)}
			{narrow || (card === undefined && !leading) ? null : <Resizer column="panel" />}
			{leading ? (
				<OrchestratorPanel
					board={thing}
					held={held}
					onClose={() => route.go(MAIN)}
					onGuide={() => route.go({ kind: "settings" })}
				/>
			) : null}
			{card === undefined ? null : (
				<CardPanel
					board={thing}
					card={card}
					held={held}
					onClose={() => onOpen(undefined)}
					onOpen={onOpen}
					workspace={workspace}
				/>
			)}
		</div>
	);
}
