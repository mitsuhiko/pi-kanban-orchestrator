// What a card changed, to be read and judged: what its agent says and the files on the left, every change in one scroll
// beside them, comments right below the lines they are about, and the ways on always in sight.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button } from "@earendil-works/elanor-react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	ArrowBackIcon,
	ErrorLine,
	ExpandMoreIcon,
	useAction,
	useNarrowViewport,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { useMemo, useRef, useState } from "react";
import type { CardId, ChangedFile, Note } from "../../contract.ts";
import { placeOf } from "../../shared/notes.ts";
import type { Lines, Viewer, ViewerItem } from "../../viewer/api.ts";
import styles from "../board.module.css";
import type { BoardHeld } from "../board-hold.ts";
import { byIdOf } from "../card/actions.tsx";
import { Changes } from "../card/card-panel.tsx";
import { Counts, useUnsent } from "../card/change-link.tsx";
import { shownOf, useT } from "../card-state.ts";
import { Resizer, useColumn } from "../parts/resizer.tsx";
import { Seen, Split } from "../slots.ts";
import own from "./changes.module.css";
import { FileTree } from "./file-tree.tsx";
import { NoteCard, NoteWriter, type Writing } from "./notes.tsx";
import { contentOf, useChanges } from "./use-changes.ts";
import { Viewed } from "./viewed.tsx";

export function ChangesPage({ held, card: id, onClose }: { held: BoardHeld; card: CardId; onClose: () => void }) {
	const t = useT();
	const narrow = useNarrowViewport();
	const filesStyle = useColumn("files");
	const byId = byIdOf(held);
	const card = byId.get(id);
	const { shown, newer, reload, error } = useChanges(held, card);
	const [splitSet, setSplit] = usePageSlot(Split);
	const split = splitSet && !narrow;
	const [seen, setSeen] = usePageSlot(Seen, id);
	const [folded, setFolded] = useState<ReadonlyMap<string, boolean>>(new Map());
	const [writing, setWriting] = useState<Writing>();
	const [asking, setAsking] = useState(false);
	/** On a phone, whether the files show over the changes. */
	const [listing, setListing] = useState(false);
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
		setListing(false);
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
				<section className={own.changesSummary}>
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
				<section className={own.changesLost}>
					<h2>{t("noteLost")}</h2>
					{lost.map((note) => (
						<NoteCard card={card} held={held} key={note.id} note={note} place onEdit={undefined} />
					))}
				</section>
			)}
		</>
	);
	return (
		<div className={own.changesPage} data-changes-page={id}>
			<header className={own.changesHead}>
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
				<div className={own.changesAsk}>
					<Changes card={card} close={() => setAsking(false)} held={held} />
				</div>
			) : null}
			{newer ? (
				// biome-ignore lint/a11y/useSemanticElements: an output is for a form's result; this says what happened elsewhere.
				<div className={own.changesNewer} role="status">
					{t("newerChanges")}
					<button className={styles.textButton} onClick={reload} type="button">
						{t("showNewer")}
					</button>
				</div>
			) : null}
			<div className={own.changesBody} style={filesStyle}>
				{narrow ? (
					<details
						className={own.changesFold}
						onToggle={(event) => setListing(event.currentTarget.open)}
						open={listing}
					>
						<summary>
							{t("fileCount", files.length)}
							{write === undefined ? null : <span className={styles.quiet}>{t("tapToComment")}</span>}
						</summary>
						{rail}
					</details>
				) : (
					<>
						<aside className={own.changesRail}>{rail}</aside>
						<Resizer column="files" />
					</>
				)}
				{shown !== undefined && files.length === 0 ? (
					<p className={styles.empty}>{t("noChanges")}</p>
				) : (
					<Viewed
						commentable={write !== undefined}
						items={items}
						onComment={comment}
						split={split}
						wrap={narrow}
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
										className={own.foldFile}
										disabled={hidden !== "no"}
										onClick={() => setFolded((now) => new Map(now).set(rest, !item.collapsed))}
										type="button"
									>
										<ExpandMoreIcon />
									</button>
								);
							return (
								<span className={own.fileTools}>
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
