// Pi's Inbox in the app: every request waiting for the reader, of cards and of any other session, answered right here
// with the form its plugin gives it, and those already closed. The same requests as in Coding: an answer here is the
// answer there.

import { type RequestId, RequestInbox, type RequestView } from "@earendil-works/pi-roam/v1";
import {
	ArrowBackIcon,
	ErrorLine,
	InboxIcon,
	RequestSheet,
	useAction,
	useHeld,
	useLinks,
	useNarrowViewport,
	useRequest,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import styles from "../board.module.css";
import type { Boards } from "../boards.tsx";
import { ago, useT } from "../card-state.ts";

const REVISION = ["revision"] as const;
const PAGE = 50;

type Page = { readonly rows: readonly RequestView[]; readonly next?: RequestId | undefined };

function useInboxHold() {
	const hold = useHeld(RequestInbox, {}, REVISION);
	const held = hold.kind === "ready" ? hold.held : undefined;
	return { hold, held, plain: held?.plain, revision: held?.data.revision };
}

/** How many requests wait for the reader. */
export function useInboxCount(): number {
	const { held, plain, revision } = useInboxHold();
	const [count, setCount] = useState(0);
	const action = useAction(held);
	const run = useRef(action.overlap);
	run.current = action.overlap;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new revision says to count again.
	useEffect(() => {
		if (plain === undefined) return;
		let current = true;
		void run
			.current((ctx) => plain.count({}, ctx))
			.then((result) => {
				if (current && result.kind === "done") setCount(result.value);
			});
		return () => {
			current = false;
		};
	}, [plain, revision]);
	return count;
}

export function InboxScreen({
	all,
	request,
	onPick,
}: {
	readonly all: Boards;
	readonly request: RequestId | undefined;
	readonly onPick: (request: RequestId | undefined) => void;
}) {
	const t = useT();
	const narrow = useNarrowViewport();
	const { hold, held, plain, revision } = useInboxHold();
	const [closed, setClosed] = useState(false);
	const [page, setPage] = useState<{ readonly closed: boolean; readonly value: Page }>();
	const action = useAction(held);
	const run = useRef(action.overlap);
	run.current = action.overlap;
	/** Rows already loaded are read again whole, so More stays opened up through a new revision. */
	const wanted = useRef(PAGE);
	const load = (closed: boolean) => {
		if (plain === undefined) return () => {};
		let current = true;
		void run
			.current(async (ctx) => {
				const rows: RequestView[] = [];
				let next: RequestId | undefined;
				do {
					const after = next === undefined ? {} : { after: next };
					const got: Page = closed
						? await plain.page({ closed: true, limit: PAGE, ...after }, ctx)
						: await plain.actionablePage({ limit: PAGE, ...after }, ctx);
					rows.push(...got.rows);
					next = got.next;
				} while (next !== undefined && rows.length < wanted.current);
				return { rows, next };
			})
			.then((result) => {
				if (current && result.kind === "done") setPage({ closed, value: result.value });
			});
		return () => {
			current = false;
		};
	};
	const loads = useRef(load);
	loads.current = load;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new revision says to read the list again.
	useEffect(() => loads.current(closed), [plain, revision, closed]);
	const state = useRequest(request);
	const now = Date.now();
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	const rows = page?.closed === closed ? page.value.rows : undefined;
	return (
		<div className={styles.todo} data-kanban-inbox="">
			{narrow && request !== undefined ? null : (
				<div className={styles.todoList}>
					<h1>{t("inbox")}</h1>
					<div className={styles.tabs} role="tablist">
						{[false, true].map((each) => (
							<button
								aria-selected={closed === each}
								key={String(each)}
								onClick={() => {
									wanted.current = PAGE;
									setClosed(each);
									onPick(undefined);
								}}
								role="tab"
								type="button"
							>
								{t(each ? "inboxClosed" : "inboxWaiting")}
							</button>
						))}
					</div>
					<ErrorLine text={action.error} />
					{rows?.length === 0 ? <p className={styles.empty}>{t(closed ? "inboxNoClosed" : "todoEmpty")}</p> : null}
					<ol>
						{rows?.map((row) => {
							const Icon = state.iconFor(row) ?? InboxIcon;
							return (
								<li key={row.request}>
									<button
										aria-current={row.request === request ? "true" : undefined}
										className={styles.todoRow}
										data-request={row.request}
										onClick={() => onPick(row.request)}
										type="button"
									>
										<span className={styles.todoHead}>
											<Icon />
											<span className={styles.quiet}>{sourceOf(row, all)}</span>
											<span className={styles.grow} />
											<span className={styles.quiet}>{ago(row.outcome?.at ?? row.raisedAt, now, t)}</span>
										</span>
										<b>{state.renderDescription(row)}</b>
										{row.outcome === null ? null : (
											<span className={styles.cardLine}>{t(`outcome_${row.outcome.kind}`)}</span>
										)}
									</button>
								</li>
							);
						})}
					</ol>
					{page?.closed === closed && page.value.next !== undefined ? (
						<button
							className={styles.textButton}
							onClick={() => {
								wanted.current += PAGE;
								loads.current(closed);
							}}
							type="button"
						>
							{t("moreSessions")}
						</button>
					) : null}
				</div>
			)}
			{request === undefined ? null : (
				<section className={styles.panel} data-inbox-request={request}>
					<header className={styles.panelHead}>
						<button
							aria-label={t("close")}
							className={styles.iconButton}
							onClick={() => onPick(undefined)}
							type="button"
						>
							<ArrowBackIcon />
						</button>
						{state.shown === undefined ? null : <Origin all={all} view={state.shown} />}
					</header>
					<div className={styles.details}>
						{state.unavailable ? (
							<p className={styles.empty}>{t("inboxGone")}</p>
						) : (
							<RequestSheet requester={null} state={state} />
						)}
					</div>
				</section>
			)}
		</div>
	);
}

/** The card a request's session belongs to. */
function cardOf(view: RequestView, all: Boards) {
	const session = view.conversation?.session;
	if (session === undefined) return undefined;
	for (const board of all.boards) {
		const card = board.held.data.cards.find((each) => each.session === session);
		if (card !== undefined) return { board, card };
	}
	return undefined;
}

function sourceOf(view: RequestView, all: Boards): string {
	const found = cardOf(view, all);
	return found === undefined ? view.asker : `${found.board.place} #${found.card.number}`;
}

/** Where the question comes from: its card, else its session, both in this app. */
function Origin({ view, all }: { view: RequestView; all: Boards }) {
	const t = useT();
	const links = useLinks();
	const found = cardOf(view, all);
	if (found !== undefined)
		return (
			<a
				className={styles.link}
				href={links.href(
					{ kind: "thing", workspace: found.board.workspace, thing: found.board.thing },
					{ kind: "piece", piece: ["~card", found.card.id] },
				)}
			>
				{found.board.place} #{found.card.number} {found.card.title}
			</a>
		);
	const session = view.conversation?.session;
	return session === undefined ? (
		<span className={styles.quiet}>{view.asker}</span>
	) : (
		<a className={styles.link} href={links.href({ kind: "workspace", workspace: session })}>
			{t("openSession")}
		</a>
	);
}
