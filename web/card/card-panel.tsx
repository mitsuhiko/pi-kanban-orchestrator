// One card: what it needs from the reader first (a review, an answer, a failure), then its words, files and thread, with
// its agent's session a tab away, or beside it when the panel fills the window.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button } from "@earendil-works/elanor-react";
import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	CloseIcon,
	CloseSmallIcon,
	ConfirmPopover,
	DockToRightIcon,
	EditIcon,
	ErrorLine,
	OpenInFullIcon,
	useAction,
	useNarrowViewport,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { SessionFrame } from "@earendil-works/pi-roam/v1/web/coding";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Card, CardDetail, CardId, Entry } from "../../contract.ts";
import { isAbandoned, isDone } from "../../shared/cards.ts";
import styles from "../board.module.css";
import type { BoardHeld } from "../board-hold.ts";
import { ago, shownOf, useT } from "../card-state.ts";
import { Composer, useDraft } from "../parts/composer.tsx";
import { FileList } from "../parts/pictures.tsx";
import { Wide } from "../slots.ts";
import { byIdOf, CardMenu, isFull, mayClose, type Run } from "./actions.tsx";
import { ChangeLink, useUnsent } from "./change-link.tsx";

export type PanelProps = {
	readonly held: BoardHeld;
	readonly workspace: WorkspaceId;
	readonly board: ThingId;
	readonly card: CardId;
	readonly onClose?: (() => void) | undefined;
	readonly onOpen: (card: CardId) => void;
};

/** A card's description, thread and files, read again whenever the card changes; the last ones show meanwhile. */
function useDetail(
	held: BoardHeld,
	card: Card | undefined,
): { detail: CardDetail | undefined; error: string | undefined } {
	const [detail, setDetail] = useState<{ card: CardId; value: CardDetail }>();
	const action = useAction(held);
	const run = useRef(action.overlap);
	run.current = action.overlap;
	const read = held.can.read;
	const id = card?.id;
	// biome-ignore lint/correctness/useExhaustiveDependencies: the counts and `changedAt` say that something new is there to read.
	useEffect(() => {
		if (id === undefined || read === undefined) return;
		let current = true;
		void run
			.current((ctx) => read.card({ card: id }, ctx))
			.then((result) => {
				if (current && result.kind === "done") setDetail({ card: id, value: result.value });
			});
		return () => {
			current = false;
		};
		// `changedAt` and the counts say that something new is there to read.
	}, [id, read, card?.changedAt, card?.comments, card?.files]);
	return { detail: detail?.card === id ? detail?.value : undefined, error: action.error };
}

export function CardPanel({ held, workspace, board, card: id, onClose, onOpen }: PanelProps) {
	const t = useT();
	const byId = byIdOf(held);
	const card = byId.get(id);
	const [wide, setWide] = usePageSlot(Wide);
	const narrow = useNarrowViewport();
	const action = useAction(held);
	const { detail, error } = useDetail(held, card);
	const mark = card === undefined ? undefined : shownOf(card, byId, t);
	// An open question is answered where it was asked.
	const asks = mark?.mark === "asking";
	const [tab, setTab] = useState<"card" | "agent">(asks ? "agent" : "card");
	// biome-ignore lint/correctness/useExhaustiveDependencies: another card starts on its own tab.
	useEffect(() => setTab(asks ? "agent" : "card"), [id, asks]);
	if (card === undefined || mark === undefined)
		return (
			<aside className={styles.panel}>
				<PanelHead onClose={onClose} />
				<p className={styles.empty}>{t("gone")}</p>
			</aside>
		);
	const run: Run = (call) => void action.overlap(call);
	const both = wide && !narrow;
	const manage = held.can.manage;
	const session = card.session;
	return (
		<aside aria-label={card.title} className={styles.panel} data-wide={both ? "" : undefined} data-panel={card.id}>
			<PanelHead onClose={onClose}>
				<span className={styles.number}>#{card.number}</span>
				{mark.label === undefined ? null : (
					<span className={styles.mark} data-tone={mark.tone}>
						{mark.label}
					</span>
				)}
				{both || session === null ? null : (
					<div className={styles.tabs} role="tablist">
						{(["card", "agent"] as const).map((each) => (
							<button
								aria-selected={tab === each}
								key={each}
								onClick={() => setTab(each)}
								role="tab"
								type="button"
							>
								{t(each)}
							</button>
						))}
					</div>
				)}
				<span className={styles.grow} />
				<CardMenu
					board={board}
					card={card}
					held={held}
					onArchive={() =>
						manage === undefined
							? undefined
							: run((ctx) => manage.archive({ card: card.id, archived: true }, ctx))
					}
					run={run}
					workspace={workspace}
				/>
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
			</PanelHead>
			<div className={styles.panelBody}>
				{both || session === null || tab === "card" ? (
					<div className={styles.details}>
						<ErrorLine text={action.error ?? error} />
						<Title card={card} held={held} key={`title-${card.id}`} run={run} />
						<ChangeLink board={board} card={card} held={held} workspace={workspace} />
						<Needs card={card} detail={detail} held={held} key={`needs-${card.id}`} run={run} />
						<Words card={card} detail={detail} held={held} key={`words-${card.id}`} />
						<Facts byId={byId} card={card} held={held} onOpen={onOpen} run={run} />
						<Thread byId={byId} card={card} detail={detail} held={held} key={`thread-${card.id}`} />
						{isDone(card) && held.can.write !== undefined ? (
							<FollowUp card={card} held={held} onOpen={onOpen} />
						) : null}
					</div>
				) : null}
				{both || (session !== null && tab === "agent") ? (
					<div className={styles.session}>
						{session === null ? (
							<p className={styles.empty}>{t("noSession")}</p>
						) : (
							<SessionFrame key={session} session={session} />
						)}
					</div>
				) : null}
			</div>
		</aside>
	);
}

function PanelHead({ onClose, children }: { onClose: (() => void) | undefined; children?: ReactNode }) {
	const t = useT();
	return (
		<header className={styles.panelHead}>
			{children}
			{onClose === undefined ? null : (
				<button aria-label={t("close")} className={styles.iconButton} onClick={onClose} type="button">
					<CloseIcon />
				</button>
			)}
		</header>
	);
}

/** What the card asks of its reader now, with the ways on. */
function Needs({ held, card, detail, run }: { held: BoardHeld; card: Card; detail: CardDetail | undefined; run: Run }) {
	const t = useT();
	const { write, manage } = held.can;
	const [asking, setAsking] = useState(false);
	const problem = card.problem;
	const review = card.stage === "review" && problem === null && (card.job === null || card.job.kind === "pr");
	const offered = detail?.entries.findLast((entry) => entry.kind === "review");
	const pictures = detail?.files.filter((file) => offered !== undefined && file.entry === offered.id) ?? [];
	const land = (label: string) =>
		manage === undefined ? null : (
			<Button data-land="" hierarchy="primary" onClick={() => run((ctx) => manage.land({ card: card.id }, ctx))}>
				{label}
			</Button>
		);

	if (problem !== null) {
		const archive = problem.kind === "archive";
		const agent = problem.kind === "agent" || problem.kind === "stalled" || problem.kind === "stopped";
		return (
			<section className={styles.needs} data-tone={agent && problem.kind !== "agent" ? "warning" : "negative"}>
				<p className={styles.problem}>{problem.text}</p>
				<div className={styles.buttons}>
					{archive && manage !== undefined ? (
						<>
							<Button
								hierarchy="secondary"
								onClick={() =>
									run((ctx) => manage.archive({ card: card.id, archived: true, work: "keep" }, ctx))
								}
							>
								{t("keepBranch")}
							</Button>
							<ConfirmPopover
								act={t("discard")}
								onConfirm={async (ctx) =>
									void (await manage.archive({ card: card.id, archived: true, work: "discard" }, ctx))
								}
								text={t("discardText")}
								title={t("discardSure")}
								trigger={
									<Button hierarchy="secondary" semantic="negative">
										{t("discard")}
									</Button>
								}
							/>
							<Button
								hierarchy="tertiary"
								onClick={() => run((ctx) => manage.archive({ card: card.id, archived: false }, ctx))}
							>
								{t("cancel")}
							</Button>
						</>
					) : write === undefined ? null : (
						<Button hierarchy="primary" onClick={() => run((ctx) => write.again({ card: card.id }, ctx))}>
							{t(agent ? "goOn" : problem.kind === "cleanup" ? "deleteAnyway" : "retry")}
						</Button>
					)}
					{card.stage === "review" && write !== undefined ? (
						<Button hierarchy="secondary" onClick={() => setAsking(true)}>
							{t("requestChanges")}
						</Button>
					) : null}
				</div>
				{asking ? <Changes card={card} close={() => setAsking(false)} held={held} /> : null}
			</section>
		);
	}
	if (review)
		return (
			<section className={styles.needs} data-tone="information">
				<h3>{t("reviewSays")}</h3>
				{card.summary === "" ? (
					<p className={styles.quiet}>{t("noSummary")}</p>
				) : (
					<div className={styles.words}>
						<Markdown text={card.summary} />
					</div>
				)}
				<FileList files={pictures} held={held} />
				{card.pr === "" ? null : <PullRequest url={card.pr} />}
				{asking ? (
					<Changes card={card} close={() => setAsking(false)} held={held} />
				) : (
					<div className={styles.buttons}>
						{card.job === null ? land(t(card.branch === "" ? "markDone" : "landIt")) : null}
						{write === undefined || card.session === null ? null : (
							<Button data-changes="" hierarchy="secondary" onClick={() => setAsking(true)}>
								{t("requestChanges")}
							</Button>
						)}
						{manage === undefined || !mayClose(card) ? null : (
							<ConfirmPopover
								act={t("closeCard")}
								onConfirm={async (ctx) => void (await manage.close({ card: card.id }, ctx))}
								text={t("closeText")}
								title={t("closeSure")}
								trigger={
									<Button data-close="" hierarchy="tertiary">
										{t("closeCard")}
									</Button>
								}
							/>
						)}
					</div>
				)}
			</section>
		);
	if (card.archived || write === undefined) return null;
	const backlog = held.data.info.statuses.find((status) => status.stage === "backlog");
	if (isAbandoned(card) && card.job === null && backlog !== undefined)
		return (
			<section className={styles.needs} data-abandoned="">
				<h3>{t("abandoned")}</h3>
				<p className={styles.quiet}>{t("abandonedMore")}</p>
				<div className={styles.buttons}>
					<Button
						hierarchy="secondary"
						onClick={() => run((ctx) => write.move({ card: card.id, status: backlog.id, before: "" }, ctx))}
					>
						{t("takeUp")}
					</Button>
				</div>
			</section>
		);
	if (card.worker !== "agent" && card.job === null && (card.stage === "working" || card.stage === "backlog"))
		return (
			<div className={styles.buttons}>
				{land(t("markDone"))}
				{card.stage === "backlog" ? (
					<Button hierarchy="secondary" onClick={() => run((ctx) => write.start({ card: card.id }, ctx))}>
						{t("start")}
					</Button>
				) : null}
			</div>
		);
	if (card.stage === "backlog" && card.autoStart)
		return (
			<div className={styles.buttons}>
				<Button
					hierarchy="secondary"
					onClick={() => run((ctx) => write.change({ card: card.id, change: { autoStart: false } }, ctx))}
				>
					{t("unqueue")}
				</Button>
			</div>
		);
	if (card.stage === "backlog" && card.job === null)
		return (
			<div className={styles.buttons}>
				<Button
					disabled={shownOf(card, byIdOf(held), t).mark === "blocked"}
					hierarchy="primary"
					onClick={() => run((ctx) => write.start({ card: card.id }, ctx))}
				>
					{t(isFull(held) ? "queue" : "start")}
				</Button>
			</div>
		);
	return null;
}

function PullRequest({ url }: { url: string }) {
	const t = useT();
	// Only what `gh` answers for a web address becomes a link.
	return url.startsWith("https://") ? (
		<a className={styles.link} href={url} rel="noreferrer" target="_blank">
			{t("pullRequest")} {url.split("/").at(-1)}
		</a>
	) : null;
}

/** What should change: words and pictures, sent to the agent as one message. */
export function Changes({ held, card, close }: { held: BoardHeld; card: Card; close: () => void }) {
	const t = useT();
	const draft = useDraft(held, `${card.id}:changes`);
	const action = useAction(held);
	const write = held.can.write;
	const notes = useUnsent(held, card.id).length;
	const empty = draft.empty && notes === 0;
	const submit = () => {
		if (empty || draft.uploading || write === undefined) return;
		void action
			.run((ctx) =>
				write.requestChanges(
					{
						card: card.id,
						text: draft.text.trim() || (draft.files.length > 0 ? "See the attached files." : ""),
						files: draft.files.map((file) => file.id),
					},
					ctx,
				),
			)
			.then((result) => {
				if (result.kind !== "done") return;
				draft.clear();
				close();
			});
	};
	return (
		<Composer
			autoFocus
			draft={draft}
			error={action.error}
			held={held}
			label={t("whatChanges")}
			onKeyDown={(event) => {
				if (event.key !== "Escape") return;
				event.preventDefault();
				event.stopPropagation();
				close();
			}}
			onSubmit={submit}
			placeholder={t("whatChanges")}
			rows={3}
		>
			{notes === 0 ? null : <span className={styles.quiet}>{t("unsentNotes", notes)}</span>}
			<span className={styles.grow} />
			<Button hierarchy="tertiary" onClick={close}>
				{t("cancel")}
			</Button>
			<Button disabled={empty || draft.uploading || action.pending} hierarchy="primary" onClick={submit}>
				{t("sendChanges")}
			</Button>
		</Composer>
	);
}

/** The title, edited in place. */
function Title({ held, card, run }: { held: BoardHeld; card: Card; run: Run }) {
	const t = useT();
	const write = card.archived ? undefined : held.can.write;
	const [title, setTitle] = useState<string>();
	const done = () => {
		const next = title?.trim();
		setTitle(undefined);
		if (next === undefined || next === "" || next === card.title || write === undefined) return;
		run((ctx) => write.change({ card: card.id, change: { title: next.slice(0, 200) } }, ctx));
	};
	if (write === undefined) return <h2 className={styles.title}>{card.title}</h2>;
	return (
		<textarea
			aria-label={t("title")}
			className={styles.title}
			maxLength={200}
			onBlur={done}
			onChange={(event) => setTitle(event.target.value.replace(/\n/g, " "))}
			onKeyDown={(event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					event.currentTarget.blur();
				}
				if (event.key === "Escape") {
					event.stopPropagation();
					setTitle(undefined);
				}
			}}
			rows={1}
			value={title ?? card.title}
		/>
	);
}

/** The description and its files, edited in place. */
function Words({ held, card, detail }: { held: BoardHeld; card: Card; detail: CardDetail | undefined }) {
	const t = useT();
	const write = card.archived ? undefined : held.can.write;
	const [editing, setEditing] = useState(false);
	const files = detail?.files.filter((file) => file.entry === "") ?? [];
	return (
		<section className={styles.block}>
			{editing && write !== undefined && detail !== undefined ? (
				<EditDescription card={card} close={() => setEditing(false)} description={detail.description} held={held} />
			) : detail === undefined ? null : detail.description === "" ? (
				write === undefined ? null : (
					<button className={styles.textButton} onClick={() => setEditing(true)} type="button">
						{t("addDescription")}
					</button>
				)
			) : (
				<div className={styles.words}>
					<Markdown text={detail.description} />
					{write === undefined ? null : (
						<button
							aria-label={t("editDescription")}
							className={styles.edit}
							onClick={() => setEditing(true)}
							title={t("editDescription")}
							type="button"
						>
							<EditIcon />
						</button>
					)}
				</div>
			)}
			<FileList files={files} held={held} />
		</section>
	);
}

function EditDescription({
	held,
	card,
	description,
	close,
}: {
	held: BoardHeld;
	card: Card;
	description: string;
	close: () => void;
}) {
	const t = useT();
	const draft = useDraft(held, `${card.id}:description`);
	const action = useAction(held);
	const started = useRef(false);
	// The text as it is, unless an unsent edit waits here.
	useEffect(() => {
		if (started.current) return;
		started.current = true;
		if (draft.empty) draft.setText(description);
	}, [draft, description]);
	const write = held.can.write;
	const submit = () => {
		if (draft.uploading || write === undefined) return;
		void action
			.run((ctx) =>
				write.change(
					{ card: card.id, change: { description: draft.text, files: draft.files.map((file) => file.id) } },
					ctx,
				),
			)
			.then((result) => {
				if (result.kind !== "done") return;
				draft.clear();
				close();
			});
	};
	const cancel = () => {
		draft.clear();
		close();
	};
	return (
		<Composer
			autoFocus
			draft={draft}
			error={action.error}
			held={held}
			label={t("description")}
			onSubmit={submit}
			placeholder={t("description")}
			rows={6}
		>
			<span className={styles.grow} />
			<Button hierarchy="tertiary" onClick={cancel}>
				{t("cancel")}
			</Button>
			<Button disabled={draft.uploading || action.pending} hierarchy="primary" onClick={submit}>
				{t("save")}
			</Button>
		</Composer>
	);
}

/** What the card waits for, its labels, who answers for it, and where its work is. */
function Facts({
	held,
	card,
	byId,
	run,
	onOpen,
}: {
	held: BoardHeld;
	card: Card;
	byId: ReadonlyMap<CardId, Card>;
	run: Run;
	onOpen: (card: CardId) => void;
}) {
	const t = useT();
	const write = card.archived || card.stage === "done" ? undefined : held.can.write;
	const [labels, setLabels] = useState<string>();
	const change = (blockedBy: CardId[]) => run((ctx) => write!.change({ card: card.id, change: { blockedBy } }, ctx));
	// Once work is offered, waiting for more cards makes no sense.
	const others = (card.stage === "review" ? [] : held.data.cards).filter(
		(each) => each.id !== card.id && !each.archived && each.stage !== "done" && !card.blockedBy.includes(each.id),
	);
	const from = card.createdFrom === null ? undefined : byId.get(card.createdFrom);
	return (
		<dl className={styles.facts}>
			{card.blockedBy.length === 0 && (write === undefined || others.length === 0) ? null : (
				<>
					<dt>{t("waitsFor")}</dt>
					<dd>
						{card.blockedBy.map((id) => {
							const other = byId.get(id);
							if (other === undefined) return null;
							return (
								<span className={styles.label} data-done={isDone(other) ? "" : undefined} key={id}>
									<button className={styles.textButton} onClick={() => onOpen(id)} type="button">
										#{other.number} {other.title}
									</button>
									{write === undefined ? null : (
										<button
											aria-label={t("removeBlocker", other.title)}
											onClick={() => change(card.blockedBy.filter((each) => each !== id))}
											type="button"
										>
											<CloseSmallIcon />
										</button>
									)}
								</span>
							);
						})}
						{write === undefined || others.length === 0 ? null : (
							<select
								aria-label={t("addBlocker")}
								className={styles.select}
								onChange={(event) => {
									if (event.target.value !== "") change([...card.blockedBy, event.target.value]);
								}}
								value=""
							>
								<option value="">{t("addBlocker")}</option>
								{others.map((each) => (
									<option key={each.id} value={each.id}>
										#{each.number} {each.title}
									</option>
								))}
							</select>
						)}
					</dd>
				</>
			)}
			{write === undefined && card.labels.length === 0 ? null : (
				<>
					<dt>{t("labels")}</dt>
					<dd>
						{write === undefined ? (
							card.labels.join(", ")
						) : (
							<input
								aria-label={t("labels")}
								className={styles.field}
								onBlur={() => {
									if (labels === undefined) return;
									const next = labels
										.split(",")
										.flatMap((label) => (label.trim() === "" ? [] : [label.trim().slice(0, 40)]));
									setLabels(undefined);
									run((ctx) => write.change({ card: card.id, change: { labels: next.slice(0, 20) } }, ctx));
								}}
								onChange={(event) => setLabels(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Enter") event.currentTarget.blur();
								}}
								placeholder={t("labelsHint")}
								value={labels ?? card.labels.join(", ")}
							/>
						)}
					</dd>
				</>
			)}
			<dt>{t("responsible")}</dt>
			<dd>{card.responsible?.name ?? t("nobody")}</dd>
			{card.branch === "" ? null : (
				<>
					<dt>{t("branch")}</dt>
					<dd>
						<code title={card.worktree}>{card.branch}</code>
					</dd>
				</>
			)}
			{card.landed === null ? null : (
				<>
					<dt>{t("stage_done")}</dt>
					<dd>
						{t("landedIn", card.landed.base, card.landed.commit.slice(0, 10))}
						{card.landed.note === "" ? null : <p className={styles.quiet}>{card.landed.note}</p>}
					</dd>
				</>
			)}
			{card.pr === "" ? null : (
				<>
					<dt>{t("pullRequest")}</dt>
					<dd>
						<PullRequest url={card.pr} />
					</dd>
				</>
			)}
			{from === undefined ? null : (
				<>
					<dt />
					<dd>
						<button className={styles.textButton} onClick={() => onOpen(from.id)} type="button">
							{t("from", from.number)}
						</button>
					</dd>
				</>
			)}
		</dl>
	);
}

function Thread({
	held,
	card,
	detail,
	byId,
}: {
	held: BoardHeld;
	card: Card;
	detail: CardDetail | undefined;
	byId: ReadonlyMap<CardId, Card>;
}) {
	const t = useT();
	// biome-ignore lint/correctness/useExhaustiveDependencies: the times are as of the thread's last read.
	const now = useMemo(() => Date.now(), [detail]);
	return (
		<section aria-label={t("thread")} className={styles.block}>
			{detail === undefined ? null : (
				<ol className={styles.thread}>
					{detail.entries.map((entry) => (
						<li data-kind={entry.kind} key={entry.id}>
							<header>
								<b>{whoOf(entry, card.id, byId, held.data.orchestrator.session, t)}</b>
								<time dateTime={new Date(entry.at).toISOString()} title={new Date(entry.at).toLocaleString()}>
									{ago(entry.at, now, t)}
								</time>
								{entry.delivery === "none" ? null : (
									<span
										className={styles.quiet}
										title={t(entry.delivery === "sent" ? "delivered" : "onItsWay")}
									>
										→ {t("agent")}
										{entry.delivery === "pending" ? "…" : ""}
									</span>
								)}
							</header>
							{entry.kind === "event" ? (
								<p>{entry.text}</p>
							) : (
								<div className={styles.words}>
									<Markdown text={entry.text} />
								</div>
							)}
							<FileList files={detail.files.filter((file) => file.entry === entry.id)} held={held} />
						</li>
					))}
				</ol>
			)}
			{held.can.write === undefined || card.archived ? null : <Reply card={card} held={held} />}
		</section>
	);
}

function whoOf(
	entry: Entry,
	own: CardId,
	byId: ReadonlyMap<CardId, Card>,
	leads: string | null,
	t: ReturnType<typeof useT>,
): string {
	switch (entry.author.kind) {
		case "person":
			return entry.author.name;
		case "board":
			return t("byBoard");
		case "agent": {
			if (entry.author.session === leads) return t("orchestrator");
			const card = entry.author.card === undefined ? undefined : byId.get(entry.author.card);
			return card === undefined || card.id === own ? t("byAgent") : t("byAgentOf", card.number);
		}
	}
}

function Reply({ held, card }: { held: BoardHeld; card: Card }) {
	const t = useT();
	const draft = useDraft(held, `${card.id}:comment`);
	const action = useAction(held);
	const [quiet, setQuiet] = useState(false);
	const write = held.can.write;
	const reaches = card.session !== null;
	const toAgent = reaches && !quiet;
	const submit = () => {
		if (draft.empty || draft.uploading || write === undefined) return;
		void action
			.run((ctx) =>
				write.comment(
					{ card: card.id, text: draft.text.trim(), files: draft.files.map((file) => file.id), toAgent },
					ctx,
				),
			)
			.then((result) => {
				if (result.kind === "done") draft.clear();
			});
	};
	const words = t(!reaches ? "comment" : toAgent ? "commentToAgent" : "commentForPeople");
	return (
		<Composer
			draft={draft}
			error={action.error}
			held={held}
			label={t("comment")}
			onSubmit={submit}
			placeholder={words}
		>
			{reaches ? (
				<label className={styles.check}>
					<input checked={!quiet} onChange={(event) => setQuiet(!event.target.checked)} type="checkbox" />
					{t("toAgent")}
				</label>
			) : null}
			<span className={styles.grow} />
			<Button disabled={draft.empty || draft.uploading || action.pending} hierarchy="secondary" onClick={submit}>
				{t("send")}
			</Button>
		</Composer>
	);
}

/** More work after a card landed belongs on a new one, with a worktree of its own. */
function FollowUp({ held, card, onOpen }: { held: BoardHeld; card: Card; onOpen: (card: CardId) => void }) {
	const t = useT();
	const action = useAction(held);
	return (
		<div className={styles.buttons}>
			<Button
				disabled={action.pending}
				hierarchy="tertiary"
				onClick={() =>
					void action
						.run((ctx) =>
							held.can.write!.create(
								{
									cards: [
										{
											title: card.title,
											description: `${t("followUpText", card.number, card.title)}${card.summary}`,
											labels: [...card.labels],
											begin: "backlog",
										},
									],
								},
								ctx,
							),
						)
						.then((result) => {
							if (result.kind === "done" && result.value[0] !== undefined) onOpen(result.value[0]);
						})
				}
			>
				{t("followUp")}
			</Button>
			<ErrorLine text={action.error} />
		</div>
	);
}
