// Comments on lines: one as it stands, and the field that writes one.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button } from "@earendil-works/elanor-react";
import { CloseSmallIcon, EditIcon, ErrorLine, useAction, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef } from "react";
import type { Card, Note } from "../../contract.ts";
import type { Lines } from "../../viewer/api.ts";
import styles from "../board.module.css";
import type { BoardHeld } from "../board-hold.ts";
import { useT } from "../card-state.ts";
import { Draft, NO_DRAFT } from "../slots.ts";
import own from "./changes.module.css";

export type Writing = Lines & { readonly id: string; readonly quote: string };

/** One comment on lines, below them; `place`: says where it was. */
export function NoteCard({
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
		<article className={own.note} data-note={note.id}>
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
export function NoteWriter({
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
		<div className={own.note} data-writing="">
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
