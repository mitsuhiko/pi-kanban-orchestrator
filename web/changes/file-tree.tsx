// The changed files by folder.

import type { ChangedFile, Note } from "../../contract.ts";
import styles from "../board.module.css";
import { Counts } from "../card/change-link.tsx";
import own from "./changes.module.css";

/** The changed files by folder. */
export function FileTree({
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
		<div className={own.fileTree}>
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
