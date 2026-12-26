// The viewer's box: loads it, hands it the files, and draws the page's parts into the places it gives.

import { ErrorLine } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Lines, Viewer, ViewerItem } from "../../viewer/api.ts";
import styles from "../board.module.css";
import { useT } from "../card-state.ts";
import own from "./changes.module.css";
import { loadViewer } from "./viewer-load.ts";

/** The viewer's box: loads it, hands it the files, and draws the page's parts into the places it gives. */
export function Viewed({
	items,
	split,
	wrap,
	commentable,
	onComment,
	slot,
	viewer,
}: {
	items: readonly ViewerItem[];
	split: boolean;
	wrap: boolean;
	commentable: boolean;
	onComment: (lines: Lines) => void;
	slot: (key: string) => React.ReactNode;
	viewer: React.RefObject<Viewer | undefined>;
}) {
	const t = useT();
	const root = useRef<HTMLDivElement>(null);
	const [ready, setReady] = useState<Viewer>();
	const [failed, setFailed] = useState(false);
	const slots = useRef(new Map<string, HTMLElement>());
	const [keys, setKeys] = useState<readonly string[]>([]);
	const latest = useRef(onComment);
	useLayoutEffect(() => {
		latest.current = onComment;
	});
	const slotOf = useCallback((key: string) => {
		let element = slots.current.get(key);
		if (element === undefined) {
			element = document.createElement("div");
			element.dataset.slot = key;
			slots.current.set(key, element);
			// Asked for while the viewer draws: React draws into it right after.
			queueMicrotask(() => setKeys([...slots.current.keys()]));
		}
		return element;
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the layout changes on the viewer that is there.
	useEffect(() => {
		let made: Viewer | undefined;
		let gone = false;
		loadViewer().then(
			(api) => {
				if (gone || root.current === null) return;
				made = api.create(root.current, {
					layout: { split, wrap },
					commentable,
					slot: slotOf,
					onComment: (lines) => latest.current(lines),
				});
				viewer.current = made;
				setReady(made);
			},
			() => setFailed(true),
		);
		return () => {
			gone = true;
			made?.destroy();
			viewer.current = undefined;
			setReady(undefined);
		};
	}, [commentable, slotOf, viewer]);
	useLayoutEffect(() => ready?.setLayout({ split, wrap }), [ready, split, wrap]);
	const drawn = useRef<readonly ViewerItem[]>([]);
	useLayoutEffect(() => {
		if (ready === undefined) return;
		const before = drawn.current;
		if (before.length === items.length && items.every((item, index) => item === before[index])) return;
		drawn.current = items;
		ready.setItems(items);
	}, [ready, items]);
	// A new viewer has nothing yet.
	useLayoutEffect(() => {
		if (ready === undefined) drawn.current = [];
	}, [ready]);
	return (
		<div className={own.changesView} data-ready={ready === undefined ? undefined : ""}>
			{failed ? <ErrorLine text={t("viewerFailed")} /> : null}
			{ready === undefined && !failed ? <p className={styles.empty}>{t("loadingViewer")}</p> : null}
			<div className={own.changesScroll} ref={root} />
			{keys.map((key) => createPortal(slot(key), slots.current.get(key)!, key))}
		</div>
	);
}
