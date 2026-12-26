// What draws diffs on the review page: Pierre's `CodeView`, built ahead (`npm run viewer`) into `dist/` and loaded by
// the page when someone first looks at changes, so no other page pays for it. A plugin's own page script can't load code
// later, so this is a script of its own: it speaks to the page through one object (`ViewerApi`), and shares no module
// with it but types.

import elanor from "@earendil-works/elanor-code-themes/shiki";
import { CodeView, type CodeViewDiffItem, parseDiffFromFile, registerCustomTheme } from "@pierre/diffs";
import { VIEWER, type ViewerApi, type ViewerItem, type ViewerLayout, type ViewerOptions } from "./api.ts";

type Mark = { readonly key: string };
type Item = CodeViewDiffItem<Mark>;

// The code colors of every other code in Pi: design tokens, light and dark alike.
// Two names for one theme: the
// library picks its own colors (added, removed) by a theme's type.
for (const type of ["light", "dark"] as const)
	registerCustomTheme(
		`elanor-${type}`,
		async () =>
			({ ...elanor, name: `elanor-${type}`, type, bg: "var(--semantic-color-background-surface)" }) as never,
	);

/**
 * Sets the styles the library writes as markup. The page's CSP refuses `style` attributes and `<style>` elements, but
 * not the same through the CSSOM: the build renames the attribute (`data-s`) and the element's tag, so nothing is
 * refused, and this sets them before anything paints.
 */
function styled(root: ShadowRoot): void {
	const sheets = new Map<Element, CSSStyleSheet>();
	const one = (element: Element) => {
		if (element.localName === "kb-style") {
			let sheet = sheets.get(element);
			if (sheet === undefined) {
				sheet = new CSSStyleSheet();
				sheets.set(element, sheet);
				root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
			}
			sheet.replaceSync(element.textContent ?? "");
			return;
		}
		const style = element.getAttribute("data-s");
		if (style === null) return;
		(element as HTMLElement).style.cssText += style;
		element.removeAttribute("data-s");
	};
	const all = (node: Node) => {
		if (node instanceof Element) one(node);
		if (node instanceof Element || node instanceof DocumentFragment)
			for (const each of node.querySelectorAll("[data-s], kb-style")) one(each);
		else if (node.parentElement?.localName === "kb-style") one(node.parentElement);
	};
	all(root);
	new MutationObserver((changes) => {
		for (const { target, addedNodes } of changes) {
			if (target instanceof Element && target.localName === "kb-style") one(target);
			for (const node of addedNodes) all(node);
		}
	}).observe(root, { childList: true, subtree: true, characterData: true });
}

const api: ViewerApi = {
	create: (root: HTMLElement, options: ViewerOptions) => {
		const seen = new WeakSet<ShadowRoot>();
		const shadows = new MutationObserver((changes) => {
			for (const { addedNodes } of changes)
				for (const node of addedNodes) {
					if (!(node instanceof Element)) continue;
					for (const each of [node, ...node.querySelectorAll("diffs-container")]) {
						const shadow = each.shadowRoot;
						if (shadow === null || seen.has(shadow)) continue;
						seen.add(shadow);
						styled(shadow);
					}
				}
		});
		shadows.observe(root, { childList: true, subtree: true });

		const side = (named: string | undefined) => (named === "deletions" ? ("old" as const) : ("new" as const));
		// Without a pointer to hover with there is no button beside a line: a tap on the line itself comments on it.
		const tap = options.commentable && matchMedia("(hover: none)").matches;
		const hover = options.commentable && !tap;
		const settings = ({ split, wrap }: ViewerLayout) => ({
			theme: { light: "elanor-light", dark: "elanor-dark" } as never,
			themeType: "system" as const,
			diffStyle: split ? ("split" as const) : ("unified" as const),
			overflow: wrap ? ("wrap" as const) : ("scroll" as const),
			lineDiffType: "word" as const,
			stickyHeaders: true,
			expansionLineCount: 20,
			enableLineSelection: hover,
			enableGutterUtility: hover,
			...(hover
				? {
						onGutterUtilityClick: (range: Range_, context: { item: { id: string } }) =>
							comment(range, context.item.id),
					}
				: {}),
			...(tap
				? {
						onLineClick: (
							line: { lineNumber: number; annotationSide?: string },
							context: { item: { id: string } },
						) =>
							comment(
								{ start: line.lineNumber, end: line.lineNumber, side: line.annotationSide },
								context.item.id,
							),
					}
				: {}),
			renderAnnotation: (annotation: { metadata?: Mark }) =>
				annotation.metadata === undefined ? undefined : options.slot(annotation.metadata.key),
			renderHeaderPrefix: (...args: unknown[]) => options.slot(`before:${itemOf(args)}`),
			renderHeaderMetadata: (...args: unknown[]) => options.slot(`after:${itemOf(args)}`),
		});
		type Range_ = { start: number; end: number; side?: string | undefined; endSide?: string };
		const itemOf = (args: readonly unknown[]) => (args.at(-1) as { item: { id: string } }).item.id;
		const comment = (range: Range_, path: string) => {
			// A selection over both sides is about its end's side.
			const at = side(range.endSide ?? range.side);
			const one = range.side === undefined || range.endSide === undefined || range.side === range.endSide;
			options.onComment({
				path,
				side: at,
				line: one ? Math.min(range.start, range.end) : range.end,
				endLine: one ? Math.max(range.start, range.end) : range.end,
			});
		};
		const view = new CodeView<Mark>(settings(options.layout) as never);
		view.setup(root);
		const made = new Map<string, { from: ViewerItem; item: Item }>();
		const build = (from: ViewerItem): Item => {
			const before = made.get(from.path);
			if (before?.from === from) return before.item;
			const same =
				before !== undefined && before.from.oldText === from.oldText && before.from.newText === from.newText;
			const item: Item = {
				id: from.path,
				type: "diff",
				version: (before?.item.version ?? 0) + 1,
				collapsed: from.collapsed,
				annotations: from.marks.map(({ key, side: at, line }) => ({
					side: at === "old" ? "deletions" : "additions",
					lineNumber: line,
					metadata: { key },
				})),
				fileDiff: same
					? before.item.fileDiff
					: parseDiffFromFile(
							{
								name: from.previous || from.path,
								contents: from.oldText,
								cacheKey: `${from.path}:${from.oldId}`,
							},
							{ name: from.path, contents: from.newText, cacheKey: `${from.path}:${from.newId}` },
						),
			};
			made.set(from.path, { from, item });
			return item;
		};
		return {
			setItems: (items) => {
				const list = items.map(build);
				const kept = new Set(items.map((item) => item.path));
				for (const path of made.keys()) if (!kept.has(path)) made.delete(path);
				view.setItems(list);
				view.render();
			},
			setLayout: (layout) => {
				view.setOptions(settings(layout) as never);
				view.render();
			},
			clearSelection: () => view.clearSelectedLines(),
			show: (path, line) =>
				view.scrollTo(
					line === undefined
						? { type: "item", id: path, align: "start" }
						: {
								type: "line",
								id: path,
								lineNumber: line.line,
								side: line.side === "old" ? "deletions" : "additions",
								align: "center",
							},
				),
			destroy: () => {
				shadows.disconnect();
				view.cleanUp();
			},
		};
	},
};

(globalThis as unknown as Record<symbol, ViewerApi>)[Symbol.for(VIEWER)] = api;
