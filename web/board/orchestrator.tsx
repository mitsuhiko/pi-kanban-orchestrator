// Talking to a board's orchestrator: its one long session beside the board, and before that the field whose first
// message makes it. Also the strip of its runs above the columns.

import { Button } from "@earendil-works/elanor-react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	CloseIcon,
	DockToRightIcon,
	EditIcon,
	ErrorLine,
	ExpandMoreIcon,
	OpenInFullIcon,
	SmartToyIcon,
	useAction,
	useNarrowViewport,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { SessionFrame } from "@earendil-works/pi-roam/v1/web/coding";
import { useRef } from "react";
import type { Card, CardId } from "../../contract.ts";
import { isAbandoned, isDone, markOf } from "../../shared/cards.ts";
import styles from "../board.module.css";
import type { BoardHeld } from "../board-hold.ts";
import { byIdOf } from "../card/actions.tsx";
import { useT } from "../card-state.ts";
import { Composer, type DraftNow, useDraft } from "../parts/composer.tsx";
import { RunsOpen, Wide } from "../slots.ts";

/** Sends a draft to the orchestrator; a retry of the same words says them once. */
export function useTell(held: BoardHeld, draft: DraftNow, told: () => void) {
	const action = useAction(held);
	const id = useRef(uuidv7());
	const tell = held.can.write?.tell;
	const send = () => {
		if (draft.empty || draft.uploading || tell === undefined) return;
		void action
			.run((ctx) =>
				tell({ id: id.current, text: draft.text.trim(), files: draft.files.map((file) => file.id) }, ctx),
			)
			.then((result) => {
				if (result.kind !== "done") return;
				id.current = uuidv7();
				draft.clear();
				told();
			});
	};
	return { send, pending: action.pending, error: action.error };
}

export function OrchestratorPanel({
	held,
	board,
	onClose,
	onGuide,
}: {
	held: BoardHeld;
	board: string;
	onClose: () => void;
	onGuide: () => void;
}) {
	const t = useT();
	const narrow = useNarrowViewport();
	const [wide, setWide] = usePageSlot(Wide);
	const { session } = held.data.orchestrator;
	const both = wide && !narrow;
	return (
		<aside
			aria-label={t("orchestrator")}
			className={styles.panel}
			data-orchestrator=""
			data-wide={both ? "" : undefined}
		>
			<header className={styles.panelHead}>
				<SmartToyIcon />
				<b className={styles.grow}>{t("orchestrator")}</b>
				<button
					aria-label={t("guide")}
					className={styles.iconButton}
					onClick={onGuide}
					title={t("guide")}
					type="button"
				>
					<EditIcon />
				</button>
				{narrow ? null : (
					<button
						aria-label={t(both ? "narrow" : "widen")}
						className={styles.iconButton}
						onClick={() => setWide(!wide)}
						title={t(both ? "narrow" : "widen")}
						type="button"
					>
						{both ? <DockToRightIcon /> : <OpenInFullIcon />}
					</button>
				)}
				<button aria-label={t("close")} className={styles.iconButton} onClick={onClose} type="button">
					<CloseIcon />
				</button>
			</header>
			{session === null ? (
				<First board={board} held={held} />
			) : (
				<div className={styles.session}>
					<SessionFrame key={session} session={session} />
				</div>
			)}
		</aside>
	);
}

/** Before its first message: what it is for, in things one might ask of it. */
function First({ held, board }: { held: BoardHeld; board: string }) {
	const t = useT();
	const draft = useDraft(held, `${board}:orchestrator`);
	const { send, pending, error } = useTell(held, draft, () => {});
	return (
		<div className={styles.details}>
			<p>{t("orchestratorIntro")}</p>
			<div className={styles.examples}>
				{[t("exampleRun"), t("examplePlan"), t("exampleState")].map((example) => (
					<button className={styles.example} key={example} onClick={() => draft.setText(example)} type="button">
						{example}
					</button>
				))}
			</div>
			<Composer
				autoFocus
				draft={draft}
				error={error}
				held={held}
				label={t("tellOrchestrator")}
				onSubmit={send}
				placeholder={t("tellOrchestrator")}
			>
				<span className={styles.grow} />
				<Button disabled={draft.empty || draft.uploading || pending} hierarchy="primary" onClick={send}>
					{t("send")}
				</Button>
			</Composer>
		</div>
	);
}

/** How far some cards are together: what is done, under way and waiting for a person. */
function Progress({ cards, byId }: { cards: readonly Card[]; byId: ReadonlyMap<CardId, Card> }) {
	const t = useT();
	const marks = cards.map((card) => markOf(card, byId));
	const count = (...which: string[]) => marks.filter((mark) => which.includes(mark)).length;
	const done = cards.filter(isDone).length;
	const given = cards.filter(isAbandoned).length;
	const running = count("running", "working");
	const queued = count("queued", "blocked");
	const needs = count("asking", "review", "failed", "stalled", "stopped");
	const parts = [
		t("runDone", done, cards.length),
		...(given > 0 ? [t("runAbandoned", given)] : []),
		...(running > 0 ? [t("runRunning", running)] : []),
		...(queued > 0 ? [t("queuedCount", queued)] : []),
	];
	return (
		<>
			<progress aria-label={t("runDone", done, cards.length)} max={Math.max(cards.length, 1)} value={done} />
			<span className={styles.runCounts}>
				<span className={styles.quiet}>{parts.join(" · ")}</span>
				{needs === 0 ? null : (
					<span className={styles.mark} data-tone="warning">
						{t("runNeeds", needs)}
					</span>
				)}
			</span>
		</>
	);
}

/** The active runs. More than one is a single line for all of them, which opens to a list that scrolls. */
export function Runs({ held }: { held: BoardHeld }) {
	const t = useT();
	const action = useAction(held);
	const byId = byIdOf(held);
	const [opened, setOpened] = usePageSlot(RunsOpen);
	const active = held.data.runs.filter((run) => run.state === "active");
	if (active.length === 0) return null;
	const many = active.length > 1;
	const cardsOf = (ids: Iterable<CardId>) => [...ids].flatMap((id) => byId.get(id) ?? []);
	const write = held.can.write;
	return (
		<div className={styles.runs}>
			{many ? (
				<button
					aria-expanded={opened}
					className={`${styles.run} ${styles.runsHead}`}
					data-runs=""
					onClick={() => setOpened(!opened)}
					type="button"
				>
					<b className={styles.runTitle}>{t("runCount", active.length)}</b>
					{/* A card in two runs counts once. */}
					<Progress byId={byId} cards={cardsOf(new Set(active.flatMap((run) => run.cards)))} />
					<ExpandMoreIcon />
				</button>
			) : null}
			{many && !opened ? null : (
				<div className={styles.runList}>
					{active.map((run) => (
						<section aria-label={run.title} className={styles.run} data-run={run.id} key={run.id}>
							<b className={styles.runTitle} title={run.goal === "" ? run.title : `${run.title}\n${run.goal}`}>
								{run.title}
							</b>
							<Progress byId={byId} cards={cardsOf(run.cards)} />
							{write === undefined ? null : (
								<button
									aria-label={`${t("stopRun")}: ${run.title}`}
									className={styles.textButton}
									onClick={() => void action.run((ctx) => write.stopRun({ run: run.id }, ctx))}
									title={t("stopRunHelp")}
									type="button"
								>
									{t("stopRun")}
								</button>
							)}
						</section>
					))}
				</div>
			)}
			<ErrorLine text={action.error} />
		</div>
	);
}
