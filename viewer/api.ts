// What the review page and the viewer it loads say to each other. Types and one name: both sides import this file, and
// share nothing else.

/** The viewer's name on the page: `globalThis[Symbol.for(VIEWER)]` once its script ran. */
export const VIEWER = "mitsuhiko.kanbanestrator.viewer";

/** Lines of one side of a file: `old` as it was, `new` as it is. */
export type Lines = {
	readonly path: string;
	readonly side: "old" | "new";
	readonly line: number;
	readonly endLine: number;
};

/** A file as the viewer shows it. The same object again changes nothing. */
export type ViewerItem = {
	readonly path: string;
	readonly previous: string;
	/** What the texts are of: the same id is the same text. */
	readonly oldId: string;
	readonly newId: string;
	readonly oldText: string;
	readonly newText: string;
	readonly collapsed: boolean;
	/** Places below a line that the page fills: `slot(key)`. */
	readonly marks: readonly { readonly key: string; readonly side: "old" | "new"; readonly line: number }[];
};

/** `split`: both sides beside each other; `wrap`: long lines go on below instead of off the side. */
export type ViewerLayout = { readonly split: boolean; readonly wrap: boolean };

export type ViewerOptions = {
	readonly layout: ViewerLayout;
	readonly commentable: boolean;
	/** The page's element for `key`: a mark's, or `before:<path>` and `after:<path>` in a file's header. */
	readonly slot: (key: string) => HTMLElement;
	readonly onComment: (lines: Lines) => void;
};

export type Viewer = {
	readonly setItems: (items: readonly ViewerItem[]) => void;
	readonly setLayout: (layout: ViewerLayout) => void;
	readonly clearSelection: () => void;
	readonly show: (path: string, at?: { readonly side: "old" | "new"; readonly line: number }) => void;
	readonly destroy: () => void;
};

export type ViewerApi = { readonly create: (root: HTMLElement, options: ViewerOptions) => Viewer };
