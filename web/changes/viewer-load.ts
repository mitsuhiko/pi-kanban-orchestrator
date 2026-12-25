// Gets the viewer when someone first looks at changes: a script of its own, as a plugin's page code can't load more.

import { VIEWER, type ViewerApi } from "../../viewer/api.ts";
import { VIEWER_PATH } from "../../viewer/path.ts";
import { VIEWER_VERSION } from "../../viewer/version.ts";

let loading: Promise<ViewerApi> | undefined;

/** The viewer; a failed load is tried again by the next look. */
export function loadViewer(): Promise<ViewerApi> {
	loading ??= new Promise<ViewerApi>((resolve, reject) => {
		const script = document.createElement("script");
		script.type = "module";
		script.src = `${VIEWER_PATH}/${VIEWER_VERSION}/viewer.js`;
		script.onload = () => {
			const api = (globalThis as unknown as Record<symbol, ViewerApi | undefined>)[Symbol.for(VIEWER)];
			if (api === undefined) reject(new Error("The viewer's script did nothing."));
			else resolve(api);
		};
		script.onerror = () => reject(new Error("The viewer's script didn't load."));
		document.head.append(script);
	}).catch((error: unknown) => {
		loading = undefined;
		throw error;
	});
	return loading;
}
