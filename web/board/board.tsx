// A board: one field to put a thought down, and its columns. Cards move by dragging, by their menu and by the keyboard.
// While someone drags, the columns hold still; a move shows at once and goes back if it is refused.

import { Button } from "@earendil-works/elanor-react";
import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	SettingsIcon,
	SmartToyIcon,
	useAction,
	useMessages,
	useNarrowViewport,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { type KeyboardEvent, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ABANDONED, AT_ONCE_MAX, type Card, type CardId, STAGES, type Status } from "../../contract.ts";
import { messages } from "../../messages.ts";
import { inColumn, isAbandoned, markOf, orderFor, queueOf } from "../../shared/cards.ts";
import styles from "../board.module.css";
import type { BoardHeld } from "../board-hold.ts";
import { byIdOf, CardMenu, isFull, mayMove, type Run } from "../card/actions.tsx";
import { ChangeLink } from "../card/change-link.tsx";
import { shownOf, titled } from "../card-state.ts";
import { Composer, useDraft } from "../parts/composer.tsx";
import { Picture } from "../parts/pictures.tsx";
import { useKeptScroll, useSwipe } from "../parts/touch.ts";
import { Shown } from "../slots.ts";
import { Runs, useTell } from "./orchestrator.tsx";

export type BoardProps = {
	readonly held: BoardHeld;
	readonly workspace: WorkspaceId;
	readonly board: ThingId;
	readonly name: string;
	readonly open: CardId | undefined;
	readonly onOpen: (card: CardId | undefined) => void;
	readonly onSettings: () => void;
	/** Whether the orchestrator shows beside the board. */
	readonly orchestrating: boolean;
	readonly onOrchestrator: (on: boolean) => void;
};

/** What was just done, and how to take it back. */
type Undo = { readonly text: string; readonly back: Parameters<Run>[0] };
const UNDO_MS = 8_000;
/** What a card says of itself when it waits for someone. */
const NEEDING: readonly string[] = ["asking", "review", "failed", "stalled"];

export function BoardScreen({
	held,
	workspace,
	board,
	name,
	open,
	onOpen,
	onSettings,
	orchestrating,
	onOrchestrator,
}: BoardProps) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const action = useAction(held);
	const { cards: stored, info } = held.data;
	const [drag, setDrag] = useState<{ readonly card: CardId; readonly frozen: readonly Card[] }>();
	const [over, setOver] = useState<{ readonly status: string; readonly before: string }>();
	/** Moves on their way, as they will be. */
	const [moving, setMoving] = useState<ReadonlyMap<CardId, Partial<Card>>>(new Map());
	const [undo, setUndo] = useState<Undo>();
	const [tab, setTab] = usePageSlot(Shown, board);
	const [archive, setArchive] = useState(false);
	const byId = byIdOf(held);
	const cards = useMemo(() => {
		const base = drag === undefined ? stored : drag.frozen;
		return moving.size === 0 ? base : base.map((card) => ({ ...card, ...moving.get(card.id) }));
	}, [stored, drag, moving]);
	const statuses = useMemo(
		() => STAGES.flatMap((stage) => info.statuses.filter((status) => status.stage === stage)),
		[info.statuses],
	);
	useEffect(() => {
		if (undo === undefined) return;
		const timer = setTimeout(() => setUndo(undefined), UNDO_MS);
		return () => clearTimeout(timer);
	}, [undo]);
	const run: Run = (call) => void action.overlap(call);

	const move = (id: CardId, status: Status, before: string) => {
		const card = byId.get(id);
		const write = held.can.write;
		if (card === undefined || write === undefined || !mayMove(card, status, held)) return;
		const column = inColumn(stored, card.status);
		const next = column[column.findIndex((each) => each.id === id) + 1]?.id ?? "";
		if (card.status === status.id && (before === next || before === id)) return;
		// Starting and landing take their time and say so on the card: only its place shows at once.
		const toss = status.id === ABANDONED;
		const shown = { status: status.id, order: orderFor(stored, status.id, id, before) };
		setMoving((all) => new Map(all).set(id, shown));
		void action
			.overlap((ctx) => write.move({ card: id, status: status.id, before }, ctx))
			.then((result) => {
				// The stored card says the same by now, or the move was refused.
				setMoving((all) => {
					const rest = new Map(all);
					if (rest.get(id) === shown) rest.delete(id);
					return rest;
				});
				// Nothing was under way on a card of the backlog: giving it up is a move like any other.
				if (result.kind === "done" && (card.stage === status.stage || (toss && card.stage === "backlog")))
					setUndo({
						text: t("didMove", card.title),
						back: (ctx) => write.move({ card: id, status: card.status, before: next }, ctx),
					});
			});
	};
	const onArchive = (card: Card) => {
		const manage = held.can.manage;
		if (manage === undefined) return;
		void action
			.overlap((ctx) => manage.archive({ card: card.id, archived: true }, ctx))
			.then((result) => {
				// A card with work left asks first, on its panel.
				if (result.kind !== "done") return;
				if (card.session !== null || card.branch !== "") return onOpen(card.id);
				setUndo({
					text: t("didArchive", card.title),
					back: (ctx) => manage.archive({ card: card.id, archived: false }, ctx),
				});
			});
	};

	const firstWorking = statuses.find((status) => status.stage === "working")?.id;
	const dragged = drag === undefined ? undefined : byId.get(drag.card);
	const put = cards.filter((card) => card.archived);
	const needing = (status: Status) => inColumn(cards, status.id).some((card) => NEEDING.includes(markOf(card, byId)));
	// A phone shows one column: at first the one that needs someone, or else where the work is.
	const [first] = useState(
		() =>
			statuses.find(needing) ??
			statuses.find((each) => each.stage === "working" && inColumn(cards, each.id).length > 0) ??
			statuses[0],
	);
	const tabs = statuses.filter(
		(status) => status.id !== ABANDONED || tab === ABANDONED || inColumn(cards, ABANDONED).length > 0,
	);
	const shownTab = (tabs.find((status) => status.id === tab) ?? first)?.id;
	const root = useRef<HTMLDivElement>(null);
	useKeptScroll(root, narrow ? `${board}:${shownTab}` : board);
	const strip = useRef<HTMLDivElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another tab may be out of sight.
	useLayoutEffect(() => {
		const [box, now] = [strip.current, strip.current?.querySelector<HTMLElement>("[aria-selected=true]")];
		if (box && now) box.scrollLeft = now.offsetLeft - (box.clientWidth - now.offsetWidth) / 2;
	}, [shownTab, narrow]);
	const swipe = useSwipe((by) => {
		const next = tabs[tabs.findIndex((status) => status.id === shownTab) + by];
		if (next !== undefined) setTab(next.id);
	});
	/** The arrow keys go from card to card, across columns too. */
	const onKey = (event: KeyboardEvent<HTMLElement>) => {
		if (event.target instanceof HTMLElement && event.target.closest("textarea, input, [role=menu]") !== null) return;
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (event.key === "c") {
			event.preventDefault();
			root.current?.querySelector<HTMLElement>("[data-capture] textarea")?.focus();
			return;
		}
		const now = (event.target as HTMLElement).closest<HTMLElement>("[data-card]");
		if (now === null) return;
		const columns = [...(root.current?.querySelectorAll<HTMLElement>("[data-column]") ?? [])].map((column) => [
			...column.querySelectorAll<HTMLElement>("[data-card]"),
		]);
		const x = columns.findIndex((column) => column.includes(now));
		const y = columns[x]?.indexOf(now) ?? 0;
		let to: HTMLElement | undefined;
		if (event.key === "ArrowDown") to = columns[x]?.[y + 1];
		else if (event.key === "ArrowUp") to = columns[x]?.[y - 1];
		else if (event.key === "ArrowRight") to = columns.slice(x + 1).find((column) => column.length > 0)?.[0];
		else if (event.key === "ArrowLeft") to = columns.slice(0, x).findLast((column) => column.length > 0)?.[0];
		else return;
		event.preventDefault();
		to?.focus();
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys move between the cards inside.
		<div className={styles.board} data-kanban-board="" onKeyDown={onKey} ref={root} {...(narrow ? swipe : {})}>
			<header className={styles.boardHead}>
				<h1>{name}</h1>
				{info.config.paused ? <span className={styles.badge}>{t("pause")}</span> : null}
				<button
					aria-label={t("settings")}
					className={styles.iconButton}
					onClick={onSettings}
					title={t("settings")}
					type="button"
				>
					<SettingsIcon />
				</button>
				<span className={styles.grow} />
				<button
					aria-label={t("orchestrator")}
					aria-pressed={orchestrating}
					className={styles.lead}
					data-orchestrator-open=""
					onClick={() => onOrchestrator(!orchestrating)}
					type="button"
				>
					<SmartToyIcon />
					<span>{t("orchestrator")}</span>
				</button>
			</header>
			{held.can.write === undefined ? null : (
				<Capture
					board={board}
					held={held}
					onAdded={(stage) => setTab(statuses.find((status) => status.stage === stage)?.id ?? "")}
					onTold={() => onOrchestrator(true)}
				/>
			)}
			<Runs held={held} />
			<ErrorLine text={action.error} />
			{narrow ? (
				<div className={`${styles.tabs} ${styles.columnTabs}`} ref={strip} role="tablist">
					{tabs.map((status) => (
						<button
							aria-selected={status.id === shownTab}
							key={status.id}
							onClick={() => setTab(status.id)}
							role="tab"
							type="button"
						>
							{status.name} <span className={styles.quiet}>{inColumn(cards, status.id).length}</span>
							{needing(status) ? <span className={styles.needsDot} /> : null}
						</button>
					))}
				</div>
			) : null}
			<div className={styles.columns}>
				{statuses
					.filter((status) => !narrow || status.id === shownTab)
					.map((status) => {
						const mine = inColumn(cards, status.id);
						const takes = dragged !== undefined && mayMove(dragged, status, held);
						const target = over?.status === status.id && takes;
						return (
							<section
								aria-label={status.name}
								className={styles.column}
								data-column={status.id}
								data-slim={status.id === ABANDONED && mine.length === 0 && !narrow ? "" : undefined}
								data-over={target ? "" : undefined}
								data-refuses={dragged !== undefined && !takes ? "" : undefined}
								key={status.id}
								onDragLeave={(event) => {
									if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined);
								}}
								onDragOver={(event) => {
									if (!takes) return;
									event.preventDefault();
									event.dataTransfer.dropEffect = "move";
									const before = beforeAt(event.currentTarget, event.clientY, dragged?.id);
									if (over?.status !== status.id || over.before !== before)
										setOver({ status: status.id, before });
								}}
								onDrop={(event) => {
									event.preventDefault();
									const card = drag?.card;
									const before = over?.before ?? "";
									setDrag(undefined);
									setOver(undefined);
									if (card !== undefined) move(card, status, before);
								}}
							>
								<h2>
									<span
										className={styles.stageDot}
										data-stage={status.id === ABANDONED ? ABANDONED : status.stage}
									/>
									<span className={styles.columnTitle}>{status.name}</span>
									<span className={styles.quiet}>{mine.length}</span>
									{drag !== undefined || held.can.write === undefined ? null : status.stage === "backlog" ? (
										<QueueAll cards={mine} held={held} onDone={setUndo} run={run} />
									) : null}
									{status.stage === "working" && status.id === firstWorking ? (
										<AtOnce held={held} run={run} />
									) : null}
									{target && dragged !== undefined && dragged.stage !== status.stage ? (
										<span className={styles.dropHint}>
											{status.id === ABANDONED
												? t("dropToAbandon")
												: isAbandoned(dragged)
													? null
													: status.stage === "done"
														? t("dropToLand")
														: status.stage === "working" && dragged.stage === "backlog"
															? t("dropToStart")
															: null}
										</span>
									) : null}
								</h2>
								<div className={styles.cards}>
									{mine.map((card) => (
										<div data-gap={target && over?.before === card.id ? "" : undefined} key={card.id}>
											<Tile
												board={board}
												byId={byId}
												card={card}
												dragging={drag?.card === card.id}
												held={held}
												onArchive={onArchive}
												onDrag={(on) => {
													setDrag(on ? { card: card.id, frozen: stored } : undefined);
													if (!on) setOver(undefined);
												}}
												movable={!narrow}
												onOpen={onOpen}
												open={open === card.id}
												run={run}
												workspace={workspace}
											/>
										</div>
									))}
									{target && over?.before === "" ? <div data-gap="" /> : null}
									{mine.length === 0 && !target ? (
										<p className={styles.empty}>
											{t(stored.length === 0 && status.stage === "backlog" ? "emptyBoard" : "emptyColumn")}
										</p>
									) : null}
								</div>
							</section>
						);
					})}
			</div>
			{put.length === 0 ? null : (
				<details
					className={styles.archive}
					onToggle={(event) => setArchive(event.currentTarget.open)}
					open={archive}
				>
					<summary>{t("archived", put.length)}</summary>
					{archive
						? put.map((card) => (
								<div className={styles.archiveRow} key={card.id}>
									<button className={styles.textButton} onClick={() => onOpen(card.id)} type="button">
										#{card.number} {card.title}
									</button>
									{held.can.manage === undefined ? null : (
										<Button
											hierarchy="tertiary"
											onClick={() =>
												run((ctx) => held.can.manage!.archive({ card: card.id, archived: false }, ctx))
											}
										>
											{t("restore")}
										</Button>
									)}
								</div>
							))
						: null}
				</details>
			)}
			{undo === undefined ? null : (
				// biome-ignore lint/a11y/useSemanticElements: an output is for a form's result; this says what was just done.
				<div className={styles.undo} role="status">
					<span>{undo.text}</span>
					<button
						className={styles.textButton}
						onClick={() => {
							run(undo.back);
							setUndo(undefined);
						}}
						type="button"
					>
						{t("undo")}
					</button>
				</div>
			)}
		</div>
	);
}

/** Puts a column's cards in the queue, or takes them out again: the board does the waiting. */
function QueueAll({
	held,
	cards,
	run,
	onDone,
}: {
	held: BoardHeld;
	cards: readonly Card[];
	run: Run;
	onDone: (undo: Undo) => void;
}) {
	const { t } = useMessages(messages);
	const write = held.can.write;
	const queued = queueOf(cards, held.data.info.statuses);
	const free = cards.filter((card) => card.worker === "agent" && !card.autoStart && card.job === null);
	const set = (which: readonly Card[], autoStart: boolean) => async (ctx: Parameters<Undo["back"]>[0]) => {
		// In order, so the first of them starts first.
		for (const card of which) await write?.change({ card: card.id, change: { autoStart } }, ctx);
	};
	if (write === undefined || (queued.length === 0 && free.length < 2)) return null;
	const all = queued.length === 0;
	const which = all ? free : queued;
	return (
		<button
			className={styles.columnAct}
			onClick={() => {
				run(set(which, all));
				onDone({ text: t(all ? "didQueue" : "didClear", which.length), back: set(which, !all) });
			}}
			title={all ? t("queueAllTitle") : t("queuedCount", queued.length)}
			type="button"
		>
			{t(all ? "queueAll" : "clearQueue")}
		</button>
	);
}

/** How many agents work at once, changed right where it shows. */
function AtOnce({ held, run }: { held: BoardHeld; run: Run }) {
	const { t } = useMessages(messages);
	const { atOnce } = held.data;
	const edit = held.can.settings;
	if (edit === undefined) return <span className={styles.columnAct}>{t("atMost", atOnce)}</span>;
	const choices = [...new Set([1, 2, 3, 4, 5, 6, 8, 10, 15, 20, atOnce])].filter((n) => n <= AT_ONCE_MAX);
	return (
		<select
			aria-label={t("atOnce")}
			className={styles.columnAct}
			onChange={(event) => run((ctx) => edit.setAtOnce({ atOnce: Number(event.target.value) }, ctx))}
			title={t("atOnceHelp")}
			value={atOnce}
		>
			{choices
				.sort((a, b) => a - b)
				.map((n) => (
					<option key={n} value={n}>
						{t("atMost", n)}
					</option>
				))}
		</select>
	);
}

/** The card a drop at `y` goes before (`""`: after them all). */
function beforeAt(column: HTMLElement, y: number, dragged: CardId | undefined): string {
	for (const element of column.querySelectorAll<HTMLElement>("[data-card]")) {
		if (element.dataset.card === dragged) continue;
		const box = element.getBoundingClientRect();
		if (y < box.top + box.height / 2) return element.dataset.card ?? "";
	}
	return "";
}

/** One field: the first line is the title. Enter adds a card, with Cmd or Ctrl it starts too. */
export function Capture({
	held,
	board,
	onTold,
	onAdded,
}: {
	held: BoardHeld;
	board: ThingId;
	onTold: () => void;
	/** Where the new card went. */
	onAdded: (stage: "backlog" | "working") => void;
}) {
	const { t } = useMessages(messages);
	const draft = useDraft(held, `${board}:new`);
	const action = useAction(held);
	const [mine, setMine] = useState(false);
	const tell = useTell(held, draft, onTold);
	const write = held.can.write;
	const submit = ({ alt }: { alt: boolean }) => {
		if (write === undefined || draft.uploading) return;
		const { title, description } = titled(draft.text);
		// A picture alone is a card too: it can say more than a title.
		const named = title === "" ? (draft.files[0]?.name ?? "") : title;
		if (named === "") return;
		const files = draft.files.map((file) => file.id);
		void action
			.run((ctx) =>
				write.create(
					{ cards: [{ title: named.slice(0, 200), description, files, begin: alt ? "now" : "backlog", mine }] },
					ctx,
				),
			)
			.then((result) => {
				if (result.kind !== "done") return;
				draft.clear();
				onAdded(alt && !isFull(held) ? "working" : "backlog");
			});
	};
	return (
		<div className={styles.capture} data-capture="" data-used={draft.empty ? undefined : ""}>
			<Composer
				draft={draft}
				error={action.error ?? tell.error}
				held={held}
				label={t("capture")}
				onSubmit={submit}
				placeholder={t("capture")}
			>
				<span className={styles.hint}>{t("captureHint")}</span>
				{draft.empty ? null : (
					<>
						<label className={styles.check}>
							<input checked={mine} onChange={(event) => setMine(event.target.checked)} type="checkbox" />
							{t("mineToo")}
						</label>
						<Button
							disabled={draft.uploading || action.pending}
							hierarchy="secondary"
							onClick={() => submit({ alt: false })}
						>
							{t("addCard")}
						</Button>
						{mine ? null : (
							<Button
								disabled={draft.uploading || action.pending}
								hierarchy="primary"
								onClick={() => submit({ alt: true })}
							>
								{t("addAndStart")}
							</Button>
						)}
						<Button
							data-ask-orchestrator=""
							disabled={draft.uploading || tell.pending}
							hierarchy="tertiary"
							iconStart={<SmartToyIcon />}
							onClick={tell.send}
						>
							{t("askOrchestrator")}
						</Button>
					</>
				)}
			</Composer>
		</div>
	);
}

const Tile = memo(function Tile({
	held,
	card,
	byId,
	workspace,
	board,
	open,
	dragging,
	run,
	movable,
	onOpen,
	onDrag,
	onArchive,
}: {
	held: BoardHeld;
	card: Card;
	byId: ReadonlyMap<CardId, Card>;
	workspace: WorkspaceId;
	board: ThingId;
	open: boolean;
	dragging: boolean;
	run: Run;
	/** By dragging: not on a phone, where a finger scrolls and its menu moves it. */
	movable: boolean;
	onOpen: (card: CardId) => void;
	onDrag: (on: boolean) => void;
	onArchive: (card: Card) => void;
}) {
	const { t } = useMessages(messages);
	const shown = shownOf(card, byId, t);
	const write = held.can.write;
	const seen = useSeen();
	return (
		// biome-ignore lint/a11y/useSemanticElements: a card holds buttons of its own, which a button may not.
		<article
			aria-label={`#${card.number} ${card.title}${shown.label === undefined ? "" : `, ${shown.label}`}`}
			className={styles.card}
			data-card={card.id}
			data-dragging={dragging ? "" : undefined}
			data-mark={shown.mark}
			data-open={open ? "" : undefined}
			draggable={movable && write !== undefined}
			onClick={(event) => {
				// A link in the card goes where it says, not to the card too.
				if (event.target instanceof Element && event.target.closest("a") !== null) return;
				onOpen(card.id);
			}}
			onDragEnd={() => onDrag(false)}
			onDragStart={(event) => {
				event.dataTransfer.setData("text/plain", card.title);
				event.dataTransfer.effectAllowed = "move";
				// The browser draws the dragged picture from the card as it is now: change it a moment later.
				setTimeout(() => onDrag(true));
			}}
			onKeyDown={(event) => {
				if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
				event.preventDefault();
				onOpen(card.id);
			}}
			ref={seen.ref}
			// biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: it opens the card, and holds buttons of its own, which a button may not.
			role="button"
			tabIndex={0}
		>
			{card.cover === null ? null : (
				<div className={styles.cover}>{seen.now ? <Picture file={card.cover} held={held} name="" /> : null}</div>
			)}
			<div className={styles.cardHead}>
				<span className={styles.number}>#{card.number}</span>
				<span className={styles.cardTitle}>{card.title}</span>
				<CardMenu
					board={board}
					card={card}
					className={styles.cardMenu}
					held={held}
					onArchive={onArchive}
					run={run}
					workspace={workspace}
				/>
			</div>
			{shown.line === "" ? null : <p className={styles.cardLine}>{shown.line}</p>}
			<div className={styles.cardFoot}>
				{shown.label === undefined ? null : (
					<span className={styles.mark} data-tone={shown.tone}>
						{shown.label}
					</span>
				)}
				{shown.mark === "working" ? <span aria-hidden className={styles.spinner} /> : null}
				{card.labels.map((label) => (
					<span className={styles.label} key={label}>
						{label}
					</span>
				))}
				{card.worker === "agent" ? null : <span className={styles.label}>{card.worker.name}</span>}
				<ChangeLink board={board} card={card} held={held} short workspace={workspace} />
				{card.stage === "backlog" && shown.mark === "none" && write !== undefined ? (
					<button
						className={styles.quickStart}
						onClick={(event) => {
							event.stopPropagation();
							run((ctx) => write.start({ card: card.id }, ctx));
						}}
						type="button"
					>
						{t(card.worker === "agent" && isFull(held) ? "queue" : "startShort")}
					</button>
				) : null}
			</div>
		</article>
	);
});

/** Whether the element was on screen yet: pictures load only once theirs was. */
function useSeen() {
	const ref = useRef<HTMLElement>(null);
	const [now, setNow] = useState(false);
	useEffect(() => {
		const element = ref.current;
		if (element === null || now) return;
		const watch = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) setNow(true);
			},
			{ rootMargin: "300px" },
		);
		watch.observe(element);
		return () => watch.disconnect();
	}, [now]);
	return { ref, now };
}
