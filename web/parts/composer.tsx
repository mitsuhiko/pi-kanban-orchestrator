// Where people write: a growing field that takes pasted and dropped files, uploads them at once with their progress, and
// keeps everything unsent across reloads. Used for new cards, descriptions, comments and change requests.

import { type Context, uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	CloseSmallIcon,
	ErrorLine,
	UploadFileIcon,
	useAction,
	useMessages,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { type KeyboardEvent, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { CHUNK, FILE_MAX, type FileId, IMAGE_TYPES } from "../../contract.ts";
import { messages } from "../../messages.ts";
import styles from "../board.module.css";
import type { BoardHeld } from "../board-hold.ts";
import { Draft, type DraftFile, NO_DRAFT } from "../slots.ts";
import { Picture } from "./pictures.tsx";
import { byTouch } from "./touch.ts";

type Upload = { readonly key: string; readonly file: File; readonly done: number; readonly error?: string };

async function send(held: BoardHeld, file: File, told: (done: number) => void, ctx: Context): Promise<FileId> {
	const write = held.can.write;
	if (write === undefined) throw new Error("no access");
	// A pasted screenshot has no name of its own.
	const name = file.name === "" ? "image.png" : file.name.slice(-255);
	let id: FileId | undefined;
	let offset = 0;
	do {
		const data = new Uint8Array(await file.slice(offset, offset + CHUNK).arrayBuffer());
		const done = offset + data.length >= file.size;
		id = await write.upload(
			{ ...(id === undefined ? {} : { file: id }), name, mime: file.type, offset, data, done },
			ctx,
		);
		offset += data.length;
		told(offset);
	} while (offset < file.size);
	return id;
}

/** What someone is writing for `part`, with its files. */
export function useDraft(held: BoardHeld, part: string) {
	const [draft, setDraft] = usePageSlot(Draft, part);
	const [uploads, setUploads] = useState<readonly Upload[]>([]);
	const action = useAction(held);
	const { t } = useMessages(messages);
	const one = (upload: Upload) => {
		const patch = (change: Partial<Upload>) =>
			setUploads((all) => all.map((each) => (each.key === upload.key ? { ...each, ...change } : each)));
		if (upload.file.size > FILE_MAX) return patch({ error: t("errorFileSize") });
		void action
			.overlap(async (ctx) => {
				const id = await send(held, upload.file, (done) => patch({ done }), ctx);
				const { type: mime } = upload.file;
				setUploads((all) => all.filter((each) => each.key !== upload.key));
				setDraft((now) => ({ ...now, files: [...now.files, { id, name: upload.file.name || "image.png", mime }] }));
			})
			.then((result) => {
				if (result.kind === "failed") patch({ error: result.error });
			});
	};
	return {
		text: draft.text,
		files: draft.files as readonly DraftFile[],
		uploads,
		uploading: uploads.some((each) => each.error === undefined),
		empty: draft.text.trim() === "" && draft.files.length === 0,
		setText: (text: string) => setDraft((now) => ({ ...now, text })),
		add: (files: readonly File[]) => {
			const added = files.map((file) => ({ key: uuidv7(), file, done: 0 }));
			setUploads((all) => [...all, ...added]);
			for (const upload of added) one(upload);
		},
		again: (upload: Upload) => {
			setUploads((all) =>
				all.map((each) => (each.key === upload.key ? { key: each.key, file: each.file, done: 0 } : each)),
			);
			one(upload);
		},
		drop: (id: string) => {
			setUploads((all) => all.filter((each) => each.key !== id));
			setDraft((now) => ({ ...now, files: now.files.filter((file) => file.id !== id) }));
		},
		clear: () => setDraft({ ...NO_DRAFT, files: [] }),
	};
}
export type DraftNow = ReturnType<typeof useDraft>;

export function Composer({
	held,
	draft,
	label,
	placeholder,
	rows = 1,
	autoFocus,
	field: given,
	onSubmit,
	onKeyDown,
	children,
	error,
}: {
	held: BoardHeld;
	draft: DraftNow;
	label: string;
	placeholder: string;
	rows?: number;
	autoFocus?: boolean;
	field?: RefObject<HTMLTextAreaElement | null>;
	/** Enter without Shift; with `rows` above 1, Cmd or Ctrl and Enter. */
	onSubmit: (how: { readonly alt: boolean }) => void;
	onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
	children?: ReactNode;
	error?: string | undefined;
}) {
	const { t } = useMessages(messages);
	const own = useRef<HTMLTextAreaElement>(null);
	const field = given ?? own;
	const picker = useRef<HTMLInputElement>(null);
	const [over, setOver] = useState(false);
	// As tall as its words, up to the stylesheet's bound.
	// biome-ignore lint/correctness/useExhaustiveDependencies: its height follows its words.
	useLayoutEffect(() => {
		const element = field.current;
		if (element === null) return;
		element.style.blockSize = "auto";
		element.style.blockSize = `${element.scrollHeight}px`;
	}, [draft.text, field]);
	useLayoutEffect(() => {
		if (autoFocus && !byTouch()) field.current?.focus();
	}, [autoFocus, field]);
	const pasted = (list: FileList | undefined): File[] => [...(list ?? [])];
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: only files are dropped here; the button in its foot picks them too.
		<div
			className={styles.composer}
			data-over={over ? "" : undefined}
			onDragLeave={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
			}}
			onDragOver={(event) => {
				if (!event.dataTransfer.types.includes("Files")) return;
				event.preventDefault();
				setOver(true);
			}}
			onDrop={(event) => {
				setOver(false);
				if (event.dataTransfer.files.length === 0) return;
				event.preventDefault();
				event.stopPropagation();
				draft.add(pasted(event.dataTransfer.files));
			}}
		>
			<textarea
				aria-label={label}
				onChange={(event) => draft.setText(event.target.value)}
				onKeyDown={(event) => {
					onKeyDown?.(event);
					if (event.defaultPrevented || event.key !== "Enter" || event.nativeEvent.isComposing) return;
					const mod = event.metaKey || event.ctrlKey;
					if (rows > 1 || byTouch() ? !mod : event.shiftKey) return;
					event.preventDefault();
					onSubmit({ alt: mod });
				}}
				onPaste={(event) => {
					const files = pasted(event.clipboardData.files);
					if (files.length === 0) return;
					event.preventDefault();
					draft.add(files);
				}}
				placeholder={placeholder}
				ref={field}
				rows={rows}
				value={draft.text}
			/>
			{draft.files.length === 0 && draft.uploads.length === 0 ? null : (
				<ul className={styles.draftFiles}>
					{draft.files.map((file) => (
						<li key={file.id}>
							{IMAGE_TYPES.includes(file.mime) ? <Picture file={file.id} held={held} name={file.name} /> : null}
							<span className={styles.fileName}>{file.name}</span>
							<button aria-label={t("removeFile", file.name)} onClick={() => draft.drop(file.id)} type="button">
								<CloseSmallIcon />
							</button>
						</li>
					))}
					{draft.uploads.map((upload) => (
						<li data-failed={upload.error === undefined ? undefined : ""} key={upload.key} title={upload.error}>
							<span className={styles.fileName}>{upload.file.name || "image.png"}</span>
							{upload.error === undefined ? (
								<progress
									aria-label={t("uploading", upload.file.name)}
									max={upload.file.size || 1}
									value={upload.done}
								/>
							) : (
								<button className={styles.textButton} onClick={() => draft.again(upload)} type="button">
									{t("retry")}
								</button>
							)}
							<button
								aria-label={t("removeFile", upload.file.name)}
								onClick={() => draft.drop(upload.key)}
								type="button"
							>
								<CloseSmallIcon />
							</button>
						</li>
					))}
				</ul>
			)}
			<ErrorLine text={error} />
			<div className={styles.composerFoot}>
				<button
					aria-label={t("attach")}
					className={styles.iconButton}
					onClick={() => picker.current?.click()}
					title={t("attach")}
					type="button"
				>
					<UploadFileIcon />
				</button>
				<input
					hidden
					multiple
					onChange={(event) => {
						draft.add(pasted(event.target.files ?? undefined));
						event.target.value = "";
					}}
					ref={picker}
					type="file"
				/>
				{children}
			</div>
		</div>
	);
}
