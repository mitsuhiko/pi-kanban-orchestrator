// The plugin on the server: its store, its files, the board kind and the engine.
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveRequestTypes, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { serveBoards } from "./board-object.ts";
import { CardSessions, Review } from "./contract.ts";
import { serveEngine } from "./engine.ts";
import { serveFiles } from "./files.ts";
import { serveStore } from "./store.ts";
import { serveViewer } from "./viewer-route.ts";

export default defineFacet((host, self) => {
	serveStore(host);
	serveFiles(host);
	serveBoards(host);
	serveRequestTypes(self, [Review]);
	serveSelections(host, [CardSessions]);
	serveEngine(host);
	serveViewer(host);
});
