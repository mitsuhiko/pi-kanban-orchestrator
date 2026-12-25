// The app: boards in the sidebar and one screen beside it. At home that is To do (what needs the reader, over all boards)
// and the overview; at a board, the board; at a session, the session; at a place, its board or the offer of one. The
// sidebar stays mounted: collapsed behind a button on a phone.

import { Button } from "@earendil-works/elanor-react";
import { PI_WORKSPACE, type RequestId, sessionOf, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	AppCannotShow,
	type AppProps,
	ArrowBackIcon,
	ErrorLine,
	ForumIcon,
	HostedView,
	homePath,
	InboxIcon,
	MenuIcon,
	NotAvailable,
	type RouteShape,
	TaskAltIcon,
	useAction,
	useLinks,
	useMe,
	useNarrowViewport,
	useSelection,
	useSheet,
	useThings,
	useWorkspace,
	ViewColumn2Icon,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { SessionFrame } from "@earendil-works/pi-roam/v1/web/coding";
import { useEffect, useMemo, useRef, useState } from "react";
import { AddBoardContext, useAddBoard, useAdding } from "./add-board.tsx";
import styles from "./board.module.css";
import { type BoardHeld, useBoard } from "./board-hold.ts";
import { BoardScreen } from "./board-view.tsx";
import { type Boards, type Found, useBoards } from "./boards.tsx";
import { byIdOf } from "./card-actions.tsx";
import { CardPanel } from "./card-panel.tsx";
import { ago, shownOf, useT } from "./card-state.ts";
import { inColumn, markOf, queueOf, todoOf } from "./cards.ts";
import { ChangesPage } from "./changes-view.tsx";
import { BoardApp, BoardKind, type Card, type CardId, CardSessions, STAGES } from "./contract.ts";
import { InboxScreen, useInboxCount } from "./inbox-view.tsx";
import { OrchestratorPanel } from "./orchestrator-panel.tsx";
import { BoardSettings } from "./settings-view.tsx";

/** What the app shows at its address: the focus's main screen (with a card open), its settings, or the overview. */
export type AppRoute =
	| { readonly kind: "main" }
	| { readonly kind: "card"; readonly card: CardId }
	| { readonly kind: "changes"; readonly card: CardId }
	| { readonly kind: "settings" }
	/** The board with its orchestrator beside it. */
	| { readonly kind: "orchestrator" }
	| { readonly kind: "all" }
	| { readonly kind: "sessions" }
	| { readonly kind: "inbox"; readonly request?: RequestId };

const MAIN: AppRoute = { kind: "main" };

export const appRoute: RouteShape<AppRoute> = {
	parse: (segments) => {
		const [first, second] = segments;
		if (first === "~card" && second !== undefined && segments.length === 2)
			return { value: { kind: "card", card: second }, inner: [] };
		if (first === "~changes" && second !== undefined && segments.length === 2)
			return { value: { kind: "changes", card: second }, inner: [] };
		if (first === "~settings" && segments.length === 1) return { value: { kind: "settings" }, inner: [] };
		if (first === "~orchestrator" && segments.length === 1) return { value: { kind: "orchestrator" }, inner: [] };
		if (first === "~all" && segments.length === 1) return { value: { kind: "all" }, inner: [] };
		if (first === "~sessions" && segments.length === 1) return { value: { kind: "sessions" }, inner: [] };
		if (first === "~inbox" && segments.length <= 2)
			return {
				value: second === undefined ? { kind: "inbox" } : { kind: "inbox", request: second as RequestId },
				inner: [],
			};
		return first?.startsWith("~") ? undefined : { value: MAIN, inner: segments };
	},
	format: (value) => {
		switch (value.kind) {
			case "main":
				return [];
			case "card":
				return ["~card", value.card];
			case "changes":
				return ["~changes", value.card];
			case "settings":
				return ["~settings"];
			case "orchestrator":
				return ["~orchestrator"];
			case "all":
				return ["~all"];
			case "sessions":
				return ["~sessions"];
			case "inbox":
				return value.request === undefined ? ["~inbox"] : ["~inbox", value.request];
		}
	},
};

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
			<div className={styles.app} data-kanban-app="">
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
					rail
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

/** The time, moving on every half minute, so "2 min" stays true. */
function useNow(): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);
	return now;
}

/** The cards something happens on by itself, the longest in Working first. */
function runningOf(cards: readonly Card[]): Card[] {
	return cards
		.filter(
			(card) =>
				!card.archived && card.problem === null && !card.asking && (card.run === "busy" || card.job !== null),
		)
		.sort((a, b) => a.number - b.number);
}

/** The reader's id; `""` until it is known. */
function useMyId(): string {
	const me = useMe();
	return me?.kind === "person" ? me.person : "";
}

// ---------------------------------------------------------------- sidebar

function Rail({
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

/** The empty screens' way on. */
function AddBoardButton() {
	const t = useT();
	const adding = useAdding();
	return (
		<Button disabled={adding.pending} hierarchy="primary" onClick={adding.ask}>
			{t("addBoard")}
		</Button>
	);
}

/** The sessions of Pi that no card has, to look something up: the board shows the others. */
function Sessions({ all, root }: { all: Boards; root: WorkspaceId }) {
	const t = useT();
	const links = useLinks();
	const list = useSelection(CardSessions, { workspace: root });
	const action = useAction(undefined);
	const now = useNow();
	const [text, setText] = useState("");
	const mine = useMemo(
		() =>
			new Set(
				all.boards.flatMap((board) => [
					board.held.data.orchestrator.session as string | null,
					...board.held.data.cards.map((card) => card.session),
				]),
			),
		[all],
	);
	const placeOf = useMemo(() => new Map(all.boards.map((board) => [board.workspace, board.place])), [all]);
	if (list.kind === "failed") return <ErrorLine text={list.error} />;
	if (list.kind !== "ready") return null;
	const wanted = text.trim().toLowerCase();
	const rows = list.rows.filter((row) => !mine.has(row.row) && row.name.toLowerCase().includes(wanted));
	return (
		<div className={styles.todoList} data-kanban-sessions="">
			<h1>{t("otherSessions")}</h1>
			<p className={styles.quiet}>{t("otherSessionsMore")}</p>
			<SearchField label={t("searchSessions")} onChange={setText} value={text} />
			{rows.length === 0 && wanted === "" ? <p className={styles.empty}>{t("noSessions")}</p> : null}
			<ol>
				{rows.map((row) => (
					<li key={row.row}>
						<a className={styles.todoRow} href={links.href({ kind: "workspace", workspace: row.row })}>
							<span className={styles.todoHead}>
								{row.attention === "working" ? <span aria-hidden className={styles.liveDot} /> : null}
								<b className={styles.grow}>{row.name}</b>
								<span className={styles.quiet}>{ago(row.touchedAt, now, t)}</span>
							</span>
							{placeOf.get(row.parent) === undefined ? null : (
								<span className={styles.quiet}>{placeOf.get(row.parent)}</span>
							)}
						</a>
					</li>
				))}
			</ol>
			{list.moreAfter ? (
				<button
					className={styles.textButton}
					onClick={() => void action.run((ctx) => list.more(ctx))}
					type="button"
				>
					{t("moreSessions")}
				</button>
			) : null}
		</div>
	);
}

function SearchField({ label, value, onChange }: { label: string; value: string; onChange: (text: string) => void }) {
	return (
		<input
			aria-label={label}
			className={styles.field}
			onChange={(event) => onChange(event.target.value)}
			placeholder={label}
			type="search"
			value={value}
		/>
	);
}

// ---------------------------------------------------------------- home

/** What needs the reader, over all boards: a list, and what it takes to answer beside it. */
function Todo({ all, route }: { all: Boards; route: AppProps<AppRoute>["route"] }) {
	const t = useT();
	const me = useMyId();
	const narrow = useNarrowViewport();
	const items = useMemo(
		() => all.boards.flatMap((board) => todoOf(board.held.data.cards, me).map((card) => ({ board, card }))),
		[all, me],
	);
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
				<div className={styles.todoList}>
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

/** Every board as a row: how many cards each stage has, and those that move or need someone. */
function Overview({ all }: { all: Boards }) {
	const t = useT();
	const links = useLinks();
	if (all.boards.length === 0)
		return (
			<div className={styles.nothing}>
				<ViewColumn2Icon />
				<h1>{t("noBoards")}</h1>
				<p className={styles.quiet}>{t("noBoardsMore")}</p>
				<AddBoardButton />
			</div>
		);
	const live = (board: Found): Card[] => {
		const byId = byIdOf(board.held);
		return board.held.data.cards
			.filter((card) => !card.archived && card.stage !== "done" && !["none", "blocked"].includes(markOf(card, byId)))
			.slice(0, 12);
	};
	return (
		<div className={styles.overview}>
			<h1>{t("overview")}</h1>
			{all.boards.map((board) => {
				const target = { kind: "thing", workspace: board.workspace, thing: board.thing } as const;
				const byId = byIdOf(board.held);
				return (
					<section key={board.thing}>
						<header>
							<h2>
								<a href={links.href(target, { kind: "piece", piece: [] })}>{board.place}</a>
							</h2>
							{STAGES.map((stage) => (
								<span className={styles.quiet} key={stage}>
									<span className={styles.stageDot} data-stage={stage} /> {t(`stage_${stage}`)}{" "}
									{board.held.data.info.statuses
										.filter((status) => status.stage === stage)
										.reduce((sum, status) => sum + inColumn(board.held.data.cards, status.id).length, 0)}
								</span>
							))}
						</header>
						<div className={styles.liveCards}>
							{live(board).map((card) => {
								const state = shownOf(card, byId, t);
								return (
									<a
										className={styles.liveCard}
										href={links.href(target, { kind: "piece", piece: ["~card", card.id] })}
										key={card.id}
									>
										<span className={styles.todoHead}>
											{state.label === undefined ? (
												<span aria-hidden className={styles.spinner} />
											) : (
												<span className={styles.mark} data-tone={state.tone}>
													{state.label}
												</span>
											)}
											<span className={styles.quiet}>#{card.number}</span>
										</span>
										<b>{card.title}</b>
										<span className={styles.cardLine}>{state.line}</span>
									</a>
								);
							})}
						</div>
					</section>
				);
			})}
		</div>
	);
}

// ---------------------------------------------------------------- one place

function AtPlace({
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

function AtThing({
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
