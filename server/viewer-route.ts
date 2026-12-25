// Serves the viewer's files (`viewer/dist/`) to the page, and lets the page run scripts from their address, and no other.

import { readdir, readFile } from "node:fs/promises";
import { pluginFile } from "@earendil-works/chord/plugins";
import { contribute, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { boardPlugin } from "../plugin.ts";
import { VIEWER_PATH } from "../viewer/path.ts";

export function serveViewer(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, boardPlugin.id("viewer"), (self) => {
		const folder = pluginFile("viewer/dist");
		const names = readdir(folder).then((all) => new Set(all.filter((name) => name.endsWith(".js"))));
		names.catch(() => undefined);
		self.contribute(Http, {
			scripts: [`${VIEWER_PATH}/`],
			routes: {
				// `version` changes with every build, so a file at its address never does.
				// Public: a script's request carries no sign-in here, and the files are library code, the same for everyone.
				[`GET ${VIEWER_PATH}/:version/:name`]: {
					public: true,
					handler: async ({ params }) => {
						const name = params.name ?? "";
						// Only what the build made: a name from outside never becomes a path.
						if (!(await names).has(name)) return { kind: "error", status: 404 };
						const data = await readFile(`${folder}/${name}`);
						return {
							kind: "bytes",
							mime: "text/javascript",
							size: data.length,
							read: async (offset, length) => data.subarray(offset, offset + length),
							headers: { "Cache-Control": "private, max-age=31536000, immutable" },
						};
					},
				},
			},
		});
	});
}
