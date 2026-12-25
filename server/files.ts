// The boards' files on the server: one file per attachment, named by its id, in a folder of the plugin's in Pi's data
// folder. Their names, sizes and cards are rows of the store.

import { appendFile, mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { arr, type FacetHost, method, obj, type PiRoamPrincipal, str } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { boardPlugin } from "../plugin.ts";

export class FileBox {
	readonly #dir: string;

	constructor(dataDir: string) {
		this.#dir = join(dataDir, "kanbanestrator-files");
	}

	#path(id: string): string {
		if (!/^[A-Za-z0-9-]+$/.test(id)) throw new Error(`kanbanestrator: not a file id: ${id}`);
		return join(this.#dir, id);
	}

	/** Adds `data` to the end of file `id`, making it. */
	async append(id: string, data: Uint8Array): Promise<void> {
		await mkdir(this.#dir, { recursive: true, mode: 0o700 });
		await appendFile(this.#path(id), data, { mode: 0o600 });
	}

	/** At most `length` bytes from `offset`; `undefined`: the file is gone (a restored Pi doesn't bring it). */
	async read(id: string, offset: number, length: number): Promise<Uint8Array | undefined> {
		try {
			const handle = await open(this.#path(id), "r");
			try {
				const buffer = new Uint8Array(length);
				const { bytesRead } = await handle.read(buffer, 0, length, offset);
				return buffer.subarray(0, bytesRead);
			} finally {
				await handle.close();
			}
		} catch (error) {
			if (isFileMissing(error)) return undefined;
			throw error;
		}
	}

	async remove(ids: readonly string[]): Promise<void> {
		for (const id of ids) await rm(this.#path(id), { force: true });
	}
}

/** Whether `error` says a file isn't there. */
function isFileMissing(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Removing files from code that has only a call's context (a board's deletion). */
export const BoardFiles = boardPlugin.local("files-removal", {
	version: 1,
	params: {},
	members: { remove: method(obj({ files: arr(str()) })) },
});

export function serveFiles(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(BoardFiles, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		return {
			remove: async ({ files }) => {
				await new FileBox(runtime.value.dataDir).remove(files);
				return null;
			},
		};
	});
}
