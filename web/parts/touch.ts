// What a finger needs that a mouse does not.

import { type RefObject, type TouchEvent, useEffect, useLayoutEffect, useRef } from "react";

/** Whether fingers do the pointing: Enter is a new line there, and nothing takes the focus (and half the screen) unasked. */
export const byTouch = (): boolean => matchMedia("(hover: none) and (pointer: coarse)").matches;

const places = new Map<string, number>();

/** Keeps how far `box` is scrolled under `key`, so coming back finds the same place. */
export function useKeptScroll(box: RefObject<HTMLElement | null>, key: string): void {
	useLayoutEffect(() => {
		if (box.current !== null) box.current.scrollTop = places.get(key) ?? 0;
	}, [box, key]);
	useEffect(() => {
		const element = box.current;
		if (element === null) return;
		const keep = () => places.set(key, element.scrollTop);
		element.addEventListener("scroll", keep, { passive: true });
		return () => element.removeEventListener("scroll", keep);
	}, [box, key]);
}

/** The system's own swipe back starts this near the edge. */
const EDGE = 24;
const FAR = 56;

/** Calls `go` with 1 for a swipe to the next, -1 for one back. */
export function useSwipe(go: (by: 1 | -1) => void) {
	const from = useRef<{ readonly x: number; readonly y: number }>(undefined);
	return {
		onTouchStart: (event: TouchEvent) => {
			const touch = event.touches[0];
			const taken =
				event.target instanceof Element && event.target.closest("textarea, input, [role=tablist]") !== null;
			from.current =
				touch === undefined ||
				taken ||
				event.touches.length > 1 ||
				touch.clientX < EDGE ||
				touch.clientX > innerWidth - EDGE
					? undefined
					: { x: touch.clientX, y: touch.clientY };
		},
		onTouchCancel: () => {
			from.current = undefined;
		},
		onTouchEnd: (event: TouchEvent) => {
			const [start, end] = [from.current, event.changedTouches[0]];
			from.current = undefined;
			if (start === undefined || end === undefined) return;
			const [x, y] = [end.clientX - start.x, end.clientY - start.y];
			if (Math.abs(x) > FAR && Math.abs(x) > 2 * Math.abs(y)) go(x < 0 ? 1 : -1);
		},
	};
}
