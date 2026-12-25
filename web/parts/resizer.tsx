// The line between a side column and the rest, dragged to change the column's width. The column takes its width from a
// custom property of the box both are in, so dragging draws no component anew; the width is kept when the drag ends.

import { useNarrowViewport, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { type CSSProperties, useRef } from "react";
import styles from "../board.module.css";
import { useT } from "../card-state.ts";
import { Widths } from "../slots.ts";

const COLUMNS = {
	rail: { property: "--rail", side: "before", min: 160, max: 480 },
	files: { property: "--files", side: "before", min: 180, max: 640 },
	panel: { property: "--panel", side: "after", min: 320, max: 1600 },
} as const;
type Column = keyof typeof COLUMNS;

/** What the box around `column` and its `Resizer` takes as `style`; none on a phone, where columns fill it. */
export function useColumn(column: Column): CSSProperties | undefined {
	const [width] = usePageSlot(Widths, column);
	const narrow = useNarrowViewport();
	return width === 0 || narrow ? undefined : ({ [COLUMNS[column].property]: `${width}px` } as CSSProperties);
}

/** Goes right beside its column. Arrow keys move it too; a double click gives the first width back. */
export function Resizer({ column }: { column: Column }) {
	const t = useT();
	const [width, setWidth] = usePageSlot(Widths, column);
	const drag = useRef<{ readonly x: number; readonly width: number; now: number }>(undefined);
	const { property, side, min, max } = COLUMNS[column];
	const direction = side === "before" ? 1 : -1;
	/** The column as drawn: what the stylesheet allows, which may be less than what was asked. */
	const drawn = (line: HTMLElement) => {
		const beside = side === "before" ? line.previousElementSibling : line.nextElementSibling;
		return Math.round(beside?.getBoundingClientRect().width ?? 0);
	};
	const show = (line: HTMLElement, to: number) => {
		const next = Math.round(Math.min(max, Math.max(min, to)));
		line.parentElement?.style.setProperty(property, `${next}px`);
		return next;
	};
	const finish = (line: HTMLElement) => {
		const moved = drag.current;
		drag.current = undefined;
		// A press alone changes nothing.
		if (moved !== undefined && moved.now !== moved.width) setWidth(show(line, drawn(line)));
	};
	return (
		// biome-ignore lint/a11y/useSemanticElements: a separator people move is a control; `hr` is none.
		<div
			aria-label={t("resize")}
			aria-orientation="vertical"
			aria-valuemax={max}
			aria-valuemin={min}
			aria-valuenow={width === 0 ? undefined : width}
			className={styles.resizer}
			data-resizer={column}
			onDoubleClick={(event) => {
				event.currentTarget.parentElement?.style.removeProperty(property);
				setWidth(0);
			}}
			onKeyDown={(event) => {
				if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
				event.preventDefault();
				const step = (event.key === "ArrowRight" ? 16 : -16) * direction;
				show(event.currentTarget, drawn(event.currentTarget) + step);
				setWidth(drawn(event.currentTarget));
			}}
			onLostPointerCapture={(event) => finish(event.currentTarget)}
			onPointerDown={(event) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				const from = drawn(event.currentTarget);
				drag.current = { x: event.clientX, width: from, now: from };
			}}
			onPointerMove={(event) => {
				const from = drag.current;
				if (from === undefined) return;
				from.now = show(event.currentTarget, from.width + (event.clientX - from.x) * direction);
			}}
			role="separator"
			tabIndex={0}
			title={t("resizeHelp")}
		/>
	);
}
