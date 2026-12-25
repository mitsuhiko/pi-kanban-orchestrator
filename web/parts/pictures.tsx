// A board's files on the page: read in pieces through the board (so whoever may read it sees them, and nobody else),
// kept as blob URLs while something shows them. Pictures show in place and full screen; other files are saved.

import { type Context, formatBytes } from "@earendil-works/pi-roam/v1";
import {
	DescriptionIcon,
	DownloadIcon,
	ImageIcon,
	useAction,
	useMessages,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { type CardFile, type FileId, IMAGE_TYPES } from "../../contract.ts";
import { messages } from "../../messages.ts";
import styles from "../board.module.css";
import type { BoardHeld } from "../board-hold.ts";

/** How long a picture nobody shows any more stays loaded: a card closed and opened again shows it at once. */
const KEPT_MS = 60_000;

type Loaded = { url: Promise<string>; users: number; timer: ReturnType<typeof setTimeout> | undefined };
const loaded = new Map<FileId, Loaded>();

async function read(held: BoardHeld, file: FileId, ctx: Context): Promise<Blob> {
	const reads = held.can.read;
	if (reads === undefined) throw new Error("no access");
	const parts: BlobPart[] = [];
	let offset = 0;
	for (;;) {
		const { info, data } = await reads.readFile({ file, offset }, ctx);
		// The wire's bytes are over an ordinary buffer.
		parts.push(data as Uint8Array<ArrayBuffer>);
		offset += data.length;
		if (offset >= info.size || data.length === 0) return new Blob(parts, { type: info.mime });
	}
}

/** The blob URL of picture `file`, while the component shows it. */
export function usePicture(held: BoardHeld, file: FileId | null): string | undefined {
	const [url, setUrl] = useState<string>();
	const action = useAction(held);
	const run = useRef(action.overlap);
	run.current = action.overlap;
	// biome-ignore lint/correctness/useExhaustiveDependencies: the file decides what is read; a new hold of the same board reads the same one.
	useEffect(() => {
		if (file === null) return;
		let entry = loaded.get(file);
		if (entry === undefined) {
			const url = new Promise<string>((resolve, reject) => {
				void run.current(async (ctx) => {
					try {
						resolve(URL.createObjectURL(await read(held, file, ctx)));
					} catch (error) {
						reject(error);
						loaded.delete(file);
					}
				});
			});
			entry = { url, users: 0, timer: undefined };
			loaded.set(file, entry);
		}
		const mine = entry;
		mine.users += 1;
		clearTimeout(mine.timer);
		let shown = true;
		mine.url.then(
			(now) => shown && setUrl(now),
			() => {},
		);
		return () => {
			shown = false;
			mine.users -= 1;
			if (mine.users > 0) return;
			mine.timer = setTimeout(() => {
				loaded.delete(file);
				mine.url.then(URL.revokeObjectURL, () => {});
			}, KEPT_MS);
		};
		// The file decides what is read; a new hold of the same board reads the same one.
	}, [file]);
	return url;
}

export function Picture({ held, file, name }: { held: BoardHeld; file: FileId; name: string }) {
	const url = usePicture(held, file);
	return url === undefined ? (
		<span className={styles.pictureWait} aria-hidden>
			<ImageIcon />
		</span>
	) : (
		<img alt={name} draggable={false} src={url} />
	);
}

/** Files under a text: pictures as a grid that opens full screen, the rest as chips that save them. */
export function FileList({ held, files }: { held: BoardHeld; files: readonly CardFile[] }) {
	const { t } = useMessages(messages);
	const pictures = files.filter((file) => IMAGE_TYPES.includes(file.mime));
	const others = files.filter((file) => !IMAGE_TYPES.includes(file.mime));
	const [open, setOpen] = useState<number>();
	if (files.length === 0) return null;
	return (
		<div className={styles.files}>
			{pictures.length === 0 ? null : (
				<div className={styles.pictures} data-count={Math.min(pictures.length, 3)}>
					{pictures.map((file, index) => (
						<button
							aria-label={t("openPicture", file.name)}
							className={styles.picture}
							key={file.id}
							onClick={() => setOpen(index)}
							type="button"
						>
							<Picture file={file.id} held={held} name={file.name} />
						</button>
					))}
				</div>
			)}
			{others.map((file) => (
				<FileChip file={file} held={held} key={file.id} />
			))}
			{open === undefined ? null : (
				<Viewer at={open} close={() => setOpen(undefined)} go={setOpen} held={held} pictures={pictures} />
			)}
		</div>
	);
}

function FileChip({ held, file }: { held: BoardHeld; file: CardFile }) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const [media, setMedia] = useState<string>();
	useEffect(() => () => (media === undefined ? undefined : URL.revokeObjectURL(media)), [media]);
	const plays = /^(video|audio)\/(mp4|webm|quicktime|mpeg|ogg|wav)$/.test(file.mime);
	const load = () =>
		action.run(async (ctx) => {
			const url = URL.createObjectURL(await read(held, file.id, ctx));
			if (plays) return setMedia(url);
			const link = document.createElement("a");
			link.href = url;
			link.download = file.name;
			link.click();
			setTimeout(() => URL.revokeObjectURL(url), 10_000);
		});
	if (media !== undefined)
		return file.mime.startsWith("video/") ? (
			// biome-ignore lint/a11y/useMediaCaption: someone's screen recording has no captions.
			<video autoPlay className={styles.media} controls src={media} />
		) : (
			// biome-ignore lint/a11y/useMediaCaption: someone's recording has no captions.
			<audio autoPlay className={styles.media} controls src={media} />
		);
	return (
		<button
			aria-label={t(plays ? "playFile" : "saveFile", file.name)}
			className={styles.fileChip}
			disabled={action.pending}
			onClick={() => void load()}
			type="button"
		>
			{plays ? <DescriptionIcon /> : <DownloadIcon />}
			<span className={styles.fileName}>{file.name}</span>
			<span className={styles.quiet}>{action.error ?? formatBytes(file.size)}</span>
		</button>
	);
}

/** One picture over the page: the arrow keys and Escape work, and Back closes it. */
function Viewer({
	held,
	pictures,
	at,
	go,
	close,
}: {
	held: BoardHeld;
	pictures: readonly CardFile[];
	at: number;
	go: (at: number) => void;
	close: () => void;
}) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const file = pictures[at];
	const url = usePicture(held, file?.id ?? null);
	const box = useRef<HTMLDialogElement>(null);
	const closing = useRef(close);
	closing.current = close;
	const { open } = sheet;
	useEffect(() => {
		open("picture", { ended: () => closing.current() });
		box.current?.showModal();
	}, [open]);
	if (file === undefined) return null;
	const step = (by: number) => go((at + by + pictures.length) % pictures.length);
	return (
		<dialog
			aria-label={file.name}
			className={styles.viewer}
			onCancel={(event) => {
				event.preventDefault();
				sheet.close();
			}}
			onClick={(event) => {
				if (event.target === event.currentTarget) sheet.close();
			}}
			onKeyDown={(event) => {
				event.stopPropagation();
				if (event.key === "ArrowRight") step(1);
				if (event.key === "ArrowLeft") step(-1);
			}}
			ref={box}
		>
			{url === undefined ? null : <img alt={file.name} src={url} />}
			<div className={styles.viewerFoot}>
				<span>
					{file.name}
					{pictures.length > 1 ? ` · ${at + 1}/${pictures.length}` : ""}
				</span>
				<button onClick={() => sheet.close()} type="button">
					{t("close")}
				</button>
			</div>
		</dialog>
	);
}
