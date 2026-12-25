// What a card changed, to be read and judged: what its agent says and the files on the left, every change in one scroll
// beside them, comments right below the lines they are about, and the ways on always in sight.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button } from "@earendil-works/elanor-react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	ArrowBackIcon,
	CloseSmallIcon,
	EditIcon,
	ErrorLine,
	ExpandMoreIcon,
	useAction,
	useNarrowViewport,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./board.module.css";
import type { BoardHeld } from "./board-hold.ts";
import { byIdOf } from "./card-actions.tsx";
import { Changes } from "./card-panel.tsx";
import { shownOf, useT } from "./card-state.ts";
import { Counts, useUnsent } from "./change-link.tsx";
import type { Card, CardId, ChangedFile, Diff, FileTexts, Note } from "./contract.ts";
import { placeOf } from "./notes.ts";
import type { Lines, Viewer, ViewerItem } from "./viewer-api.ts";
import { loadViewer } from "./viewer-load.ts";
import { Draft, NO_DRAFT, Seen, Split } from "./web-plugin.ts";

/** The part of a file's changes someone saw: another content is news. */
const contentOf = (file: ChangedFile) => `${file.oldId}:${file.newId}`;
const keyOf = (file: ChangedFile) => `${file.path}\n${contentOf(file)}`;

type Shown = { readonly diff: Diff; readonly texts: ReadonlyMap<string, FileTexts> };

/** A card's changes with their texts, which arrive file by file; `reload` reads them as they are now. */
function useChanges(held: BoardHeld, card: Card | undefined) {
	const action = useAction(held);
	const run = useRef(action.overlap);
	run.current = action.overlap;
	const [shown, setShown] = useState<Shown>();
	const [round, setRound] = useState(0);
	const read = held.can.read;
	const id = card?.id;
	const known = useRef(new Map<string, FileTexts>());
	const newest = held.data.changes.find((each) => each.card === id);
	const newer = shown !== undefined && newest !== undefined && newest.to !== shown.diff.to;
	// Nobody writes while a card is judged: what changed since is simply shown. A working agent's changes would move the
	// page under its reader, so there they are offered.
	const follow = newer && card?.stage !== "working" ? newest.to : "";
	// biome-ignore lint/correctness/useExhaustiveDependencies: `round` and `follow` ask for another read.
	useEffect(() => {
		if (id === undefined || read === undefined) return;
		let current = true;
		void run.current(async (ctx) => {
			const diff = await read.diff({ card: id }, ctx);
			if (!current) return;
			const have = new Map(
				diff.files.flatMap((file) => {
					const text = known.current.get(keyOf(file));
					return text === undefined ? [] : [[file.path, text] as const];
				}),
			);
			const show = () => current && setShown({ diff, texts: new Map(have) });
			show();
			const byPath = new Map(diff.files.map((file) => [file.path, file]));
			let left = diff.files.filter((file) => !have.has(file.path)).map((file) => file.path);
			while (current && left.length > 0) {
				const now = left.slice(0, 500);
				const { files, rest } = await read.diffFiles({ card: id, from: diff.from, to: diff.to, paths: now }, ctx);
				if (files.length === 0) return;
				for (const file of files) {
					have.set(file.path, file);
					const of = byPath.get(file.path);
					if (of !== undefined) known.current.set(keyOf(of), file);
				}
				left = [...rest, ...left.slice(500)];
				show();
			}
		});
		return () => {
			current = false;
		};
	}, [id, read, round, follow]);
	return {
		shown,
		newer: newer && follow === "",
		reload: () => setRound((now) => now + 1),
		error: action.error,
		pending: action.pending,
	};
}

type Writing = Lines & { readonly id: string; readonly quote: string };

export function ChangesPage({ held, card: id, onClose }: { held: BoardHeld; card: CardId; onClose: () => void }) {
	const t = useT();
	const narrow = useNarrowViewport();
	const byId = byIdOf(held);
	const card = byId.get(id);
	const { shown, newer, reload, error } = useChanges(held, card);
	const [splitSet, setSplit] = usePageSlot(Split);
	const split = splitSet && !narrow;
	const [seen, setSeen] = usePageSlot(Seen, id);
	const [folded, setFolded] = useState<ReadonlyMap<string, boolean>>(new Map());
	const [writing, setWriting] = useState<Writing>();
	const [asking, setAsking] = useState(false);
	const action = useAction(held);
	const unsent = useUnsent(held, id);
	const viewer = useRef<Viewer>(undefined);
	const notes = useMemo(() => held.data.notes.filter((note) => note.card === id), [held.data.notes, id]);
	const write = card === undefined || card.archived || card.stage === "done" ? undefined : held.can.write;

	const seenIds = useMemo(() => new Map(seen.files.map((file) => [file.path, file.id])), [seen]);
	const isSeen = (file: ChangedFile) => seenIds.get(file.path) === contentOf(file);
	const setFileSeen = (file: ChangedFile, on: boolean) => {
		setSeen((now) => ({
			files: [
				...now.files.filter((each) => each.path !== file.path),
				...(on ? [{ path: file.path, id: contentOf(file) }] : []),
			],
		}));
		setFolded((now) => new Map(now).set(file.path, on));
	};

	/** Where each comment is in the text as shown; `undefined`: its lines are gone. */
	const placed = useMemo(() => {
		const places = new Map<string, number | undefined>();
		for (const note of notes) {
			const texts = shown?.texts.get(note.path);
			if (texts !== undefined)
				places.set(note.id, placeOf(note, note.side === "old" ? texts.oldText : texts.newText));
			else if (shown !== undefined && !shown.diff.files.some((file) => file.path === note.path))
				places.set(note.id, undefined);
		}
		return places;
	}, [notes, shown]);
	const lost = notes.filter((note) => placed.has(note.id) && placed.get(note.id) === undefined);

	const files = shown?.diff.files ?? [];
	const cache = useRef(new Map<string, { of: string; item: ViewerItem }>());
	const items = files.flatMap((file): ViewerItem[] => {
		const texts = shown?.texts.get(file.path);
		if (texts === undefined) return [];
		const marks = notes.flatMap((note) => {
			const line = placed.get(note.id);
			if (note.path !== file.path || line === undefined || note.id === writing?.id) return [];
			return [{ key: `note:${note.id}`, side: note.side, line: line + note.endLine - note.line }];
		});
		if (writing?.path === file.path) marks.push({ key: "writing", side: writing.side, line: writing.endLine });
		const collapsed = texts.hidden !== "no" || (folded.get(file.path) ?? isSeen(file));
		// The viewer draws a file again only when it is another object.
		const of = JSON.stringify([contentOf(file), marks, collapsed]);
		const before = cache.current.get(file.path);
		if (before?.of === of) return [before.item];
		const { oldText, newText } = texts;
		const { path, previous, oldId, newId } = file;
		const item = { path, previous, oldId, newId, oldText, newText, collapsed, marks };
		cache.current.set(path, { of, item });
		return [item];
	});

	const comment = (lines: Lines) => {
		if (write === undefined) return;
		const texts = shown?.texts.get(lines.path);
		if (texts === undefined) return;
		const text = (lines.side === "old" ? texts.oldText : texts.newText).split("\n");
		setWriting({ ...lines, id: uuidv7(), quote: text.slice(lines.line - 1, lines.endLine).join("\n") });
	};
	const stopWriting = () => {
		setWriting(undefined);
		viewer.current?.clearSelection();
	};

	if (card === undefined) return <p className={styles.empty}>{t("gone")}</p>;
	const mark = shownOf(card, byId, t);
	const total = held.data.changes.find((each) => each.card === id);
	const manage = held.can.manage;
	const judged = card.stage === "review" && card.problem === null && (card.job === null || card.job.kind === "pr");
	const go = (file: ChangedFile, note?: Note) => {
		setFolded((now) => new Map(now).set(file.path, false));
		const line = note === undefined ? undefined : placed.get(note.id);
		requestAnimationFrame(() =>
			viewer.current?.show(
				file.path,
				note === undefined || line === undefined ? undefined : { side: note.side, line },
			),
		);
	};
	const rail = (
		<>
			{card.summary === "" ? null : (
				<section className={styles.changesSummary}>
					<h2>{t("reviewSays")}</h2>
					<div className={styles.words}>
						<Markdown text={card.summary} />
					</div>
				</section>
			)}
			<section className={styles.changesFiles}>
				<h2>
					<span className={styles.grow}>{t("fileCount", files.length)}</span>
					{files.length === 0 ? null : (
						<span className={styles.quiet}>{t("seenCount", files.filter(isSeen).length, files.length)}</span>
					)}
				</h2>
				<FileTree files={files} isSeen={isSeen} notes={notes} onPick={go} />
				{shown === undefined || shown.diff.more === 0 ? null : (
					<p className={styles.quiet}>{t("moreFiles", shown.diff.more)}</p>
				)}
			</section>
			{lost.length === 0 ? null : (
				<section className={styles.changesLost}>
					<h2>{t("noteLost")}</h2>
					{lost.map((note) => (
						<NoteCard card={card} held={held} key={note.id} note={note} place onEdit={undefined} />
					))}
				</section>
			)}
		</>
	);
	return (
		<div className={styles.changesPage} data-changes-page={id}>
			<header className={styles.changesHead}>
				<button aria-label={t("backToCard")} className={styles.iconButton} onClick={onClose} type="button">
					<ArrowBackIcon />
				</button>
				<h1>
					<span className={styles.number}>#{card.number}</span> {card.title}
				</h1>
				{mark.label === undefined ? null : (
					<span className={styles.mark} data-tone={mark.tone}>
						{mark.label}
					</span>
				)}
				{total === undefined ? null : <Counts added={total.added} removed={total.removed} />}
				<span className={styles.grow} />
				{narrow ? null : (
					<div className={styles.tabs} role="tablist">
						{([true, false] as const).map((each) => (
							<button
								aria-selected={split === each}
								key={String(each)}
								onClick={() => setSplit(each)}
								role="tab"
								type="button"
							>
								{t(each ? "sideBySide" : "inOneColumn")}
							</button>
						))}
					</div>
				)}
				{judged && write !== undefined && card.session !== null ? (
					<Button data-changes="" hierarchy="secondary" onClick={() => setAsking(true)}>
						{t("requestChanges")}
						{unsent.length === 0 ? "" : ` (${unsent.length})`}
					</Button>
				) : null}
				{!judged && unsent.length > 0 && write !== undefined && card.session !== null ? (
					<Button
						disabled={action.pending}
						hierarchy="primary"
						onClick={() => void action.run((ctx) => write.comment({ card: id, text: "", toAgent: true }, ctx))}
					>
						{t("sendNotes", unsent.length)}
					</Button>
				) : null}
				{judged && card.job === null && manage !== undefined ? (
					<Button
						data-land=""
						disabled={action.pending}
						hierarchy="primary"
						onClick={() => void action.run((ctx) => manage.land({ card: id }, ctx))}
					>
						{t("landIt")}
					</Button>
				) : null}
			</header>
			<ErrorLine text={action.error ?? error} />
			{asking && judged ? (
				<div className={styles.changesAsk}>
					<Changes card={card} close={() => setAsking(false)} held={held} />
				</div>
			) : null}
			{newer ? (
				// biome-ignore lint/a11y/useSemanticElements: an output is for a form's result; this says what happened elsewhere.
				<div className={styles.changesNewer} role="status">
					{t("newerChanges")}
					<button className={styles.textButton} onClick={reload} type="button">
						{t("showNewer")}
					</button>
				</div>
			) : null}
			<div className={styles.changesBody}>
				{narrow ? (
					<details className={styles.changesFold}>
						<summary>{t("fileCount", files.length)}</summary>
						{rail}
					</details>
				) : (
					<aside className={styles.changesRail}>{rail}</aside>
				)}
				{shown !== undefined && files.length === 0 ? (
					<p className={styles.empty}>{t("noChanges")}</p>
				) : (
					<Viewed
						commentable={write !== undefined}
						items={items}
						onComment={comment}
						split={split}
						viewer={viewer}
						slot={(key) => {
							if (key === "writing")
								return writing === undefined ? null : (
									<NoteWriter card={card} close={stopWriting} held={held} key={writing.id} writing={writing} />
								);
							const [kind, rest] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
							if (kind === "note") {
								const note = notes.find((each) => each.id === rest);
								return note === undefined ? null : (
									<NoteCard
										card={card}
										held={held}
										note={note}
										onEdit={unsent.includes(note) ? () => setWriting(note) : undefined}
									/>
								);
							}
							const file = files.find((each) => each.path === rest);
							const item = items.find((each) => each.path === rest);
							if (file === undefined || item === undefined) return null;
							const hidden = shown?.texts.get(rest)?.hidden ?? "no";
							if (kind === "before")
								return (
									<button
										aria-expanded={!item.collapsed}
										aria-label={t(item.collapsed ? "unfoldFile" : "foldFile", rest)}
										className={styles.foldFile}
										disabled={hidden !== "no"}
										onClick={() => setFolded((now) => new Map(now).set(rest, !item.collapsed))}
										type="button"
									>
										<ExpandMoreIcon />
									</button>
								);
							return (
								<span className={styles.fileTools}>
									{hidden === "no" ? null : (
										<span className={styles.quiet}>
											{t(hidden === "binary" ? "hiddenBinary" : "hiddenLarge")}
										</span>
									)}
									<label className={styles.check}>
										<input
											checked={isSeen(file)}
											onChange={(event) => setFileSeen(file, event.target.checked)}
											type="checkbox"
										/>
										{t("seen")}
									</label>
								</span>
							);
						}}
					/>
				)}
			</div>
		</div>
	);
}

/** The viewer's box: loads it, hands it the files, and draws the page's parts into the places it gives. */
function Viewed({
	items,
	split,
	commentable,
	onComment,
	slot,
	viewer,
}: {
	items: readonly ViewerItem[];
	split: boolean;
	commentable: boolean;
	onComment: (lines: Lines) => void;
	slot: (key: string) => React.ReactNode;
	viewer: React.RefObject<Viewer | undefined>;
}) {
	const t = useT();
	const root = useRef<HTMLDivElement>(null);
	const [ready, setReady] = useState<Viewer>();
	const [failed, setFailed] = useState(false);
	const slots = useRef(new Map<string, HTMLElement>());
	const [keys, setKeys] = useState<readonly string[]>([]);
	const latest = useRef(onComment);
	useLayoutEffect(() => {
		latest.current = onComment;
	});
	const slotOf = useCallback((key: string) => {
		let element = slots.current.get(key);
		if (element === undefined) {
			element = document.createElement("div");
			element.dataset.slot = key;
			slots.current.set(key, element);
			// Asked for while the viewer draws: React draws into it right after.
			queueMicrotask(() => setKeys([...slots.current.keys()]));
		}
		return element;
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `split` changes on the viewer that is there.
	useEffect(() => {
		let made: Viewer | undefined;
		let gone = false;
		loadViewer().then(
			(api) => {
				if (gone || root.current === null) return;
				made = api.create(root.current, {
					split,
					commentable,
					slot: slotOf,
					onComment: (lines) => latest.current(lines),
				});
				viewer.current = made;
				setReady(made);
			},
			() => setFailed(true),
		);
		return () => {
			gone = true;
			made?.destroy();
			viewer.current = undefined;
			setReady(undefined);
		};
	}, [commentable, slotOf, viewer]);
	useLayoutEffect(() => ready?.setSplit(split), [ready, split]);
	const drawn = useRef<readonly ViewerItem[]>([]);
	useLayoutEffect(() => {
		if (ready === undefined) return;
		const before = drawn.current;
		if (before.length === items.length && items.every((item, index) => item === before[index])) return;
		drawn.current = items;
		ready.setItems(items);
	}, [ready, items]);
	// A new viewer has nothing yet.
	useLayoutEffect(() => {
		if (ready === undefined) drawn.current = [];
	}, [ready]);
	return (
		<div className={styles.changesView} data-ready={ready === undefined ? undefined : ""}>
			{failed ? <ErrorLine text={t("viewerFailed")} /> : null}
			{ready === undefined && !failed ? <p className={styles.empty}>{t("loadingViewer")}</p> : null}
			<div className={styles.changesScroll} ref={root} />
			{keys.map((key) => createPortal(slot(key), slots.current.get(key)!, key))}
		</div>
	);
}

/** The changed files by folder. */
function FileTree({
	files,
	notes,
	isSeen,
	onPick,
}: {
	files: readonly ChangedFile[];
	notes: readonly Note[];
	isSeen: (file: ChangedFile) => boolean;
	onPick: (file: ChangedFile) => void;
}) {
	const folders = new Map<string, ChangedFile[]>();
	for (const file of files) {
		const folder = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
		folders.set(folder, [...(folders.get(folder) ?? []), file]);
	}
	return (
		<div className={styles.fileTree}>
			{[...folders].map(([folder, inside]) => (
				<div key={folder}>
					{folder === "" ? null : (
						<p className={styles.quiet} title={folder}>
							{/* Its end says more than its start. */}
							<bdi>{folder}</bdi>
						</p>
					)}
					{inside.map((file) => {
						const count = notes.filter((note) => note.path === file.path).length;
						return (
							<button
								data-file={file.path}
								data-seen={isSeen(file) ? "" : undefined}
								data-status={file.status}
								key={file.path}
								onClick={() => onPick(file)}
								title={file.previous === "" ? file.path : `${file.previous} → ${file.path}`}
								type="button"
							>
								<span className={styles.grow}>{file.path.slice(folder === "" ? 0 : folder.length + 1)}</span>
								{count === 0 ? null : <span className={styles.count}>{count}</span>}
								<Counts added={file.added} removed={file.removed} />
							</button>
						);
					})}
				</div>
			))}
		</div>
	);
}

/** One comment on lines, below them; `place`: says where it was. */
function NoteCard({
	held,
	card,
	note,
	place = false,
	onEdit,
}: {
	held: BoardHeld;
	card: Card;
	note: Note;
	place?: boolean;
	onEdit: (() => void) | undefined;
}) {
	const t = useT();
	const action = useAction(held);
	const write = card.archived ? undefined : held.can.write;
	const who =
		note.author.kind === "person"
			? note.author.name
			: note.author.kind === "agent" && note.author.session === held.data.orchestrator.session
				? t("orchestrator")
				: t("byAgent");
	return (
		<article className={styles.note} data-note={note.id}>
			<header>
				<b>{who}</b>
				<span className={styles.quiet}>{t(note.sent ? "noteSent" : "noteDraft")}</span>
				<span className={styles.grow} />
				{onEdit === undefined || write === undefined ? null : (
					<button aria-label={t("editNote")} className={styles.iconButton} onClick={onEdit} type="button">
						<EditIcon />
					</button>
				)}
				{write === undefined ? null : (
					<button
						aria-label={t("removeNote")}
						className={styles.iconButton}
						onClick={() => void action.run((ctx) => write.removeNote({ card: card.id, id: note.id }, ctx))}
						type="button"
					>
						<CloseSmallIcon />
					</button>
				)}
			</header>
			{place ? (
				<p className={styles.quiet}>
					{note.path}:{note.line}
				</p>
			) : null}
			<div className={styles.words}>
				<Markdown text={note.text} />
			</div>
			<ErrorLine text={action.error} />
		</article>
	);
}

/** The field of a new comment, or of an unsent one being changed. */
function NoteWriter({
	held,
	card,
	writing,
	close,
}: {
	held: BoardHeld;
	card: Card;
	writing: Writing;
	close: () => void;
}) {
	const t = useT();
	const action = useAction(held);
	// Kept for the card, not the line: words typed survive a reload and a line picked anew.
	const editing = "text" in writing ? (writing.text as string) : undefined;
	const [draft, setDraft] = usePageSlot(Draft, `${card.id}:note${editing === undefined ? "" : `:${writing.id}`}`);
	const field = useRef<HTMLTextAreaElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, as it opens.
	useEffect(() => {
		if (editing !== undefined && draft.text === "") setDraft({ ...NO_DRAFT, files: [], text: editing });
		field.current?.focus({ preventScroll: true });
	}, []);
	const text = draft.text.trim();
	const done = () => {
		setDraft({ ...NO_DRAFT, files: [] });
		close();
	};
	const submit = () => {
		const write = held.can.write;
		if (text === "" || write === undefined) return;
		const { id, path, side, line, endLine, quote } = writing;
		void action
			.run((ctx) =>
				write.note({ card: card.id, id, path, side, line, endLine, quote: quote.slice(0, 20_000), text }, ctx),
			)
			.then((result) => {
				if (result.kind === "done") done();
			});
	};
	const where = writing.endLine > writing.line ? `${writing.line}–${writing.endLine}` : `${writing.line}`;
	return (
		<div className={styles.note} data-writing="">
			<textarea
				aria-label={t("noteOn", `${writing.path}:${where}`)}
				className={styles.field}
				maxLength={8_000}
				onChange={(event) => setDraft((now) => ({ ...now, text: event.target.value }))}
				onKeyDown={(event) => {
					// The viewer has keys of its own.
					event.stopPropagation();
					if (event.nativeEvent.isComposing) return;
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
					if (event.key === "Escape") done();
				}}
				placeholder={t("notePlaceholder")}
				ref={field}
				rows={3}
				value={draft.text}
			/>
			<ErrorLine text={action.error} />
			<div className={styles.buttons}>
				<Button disabled={text === "" || action.pending} hierarchy="primary" onClick={submit}>
					{t(editing === undefined ? "addNote" : "save")}
				</Button>
				<Button hierarchy="tertiary" onClick={done}>
					{t("cancel")}
				</Button>
			</div>
		</div>
	);
}
