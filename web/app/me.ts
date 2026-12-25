// Who reads, and the time, as several screens need them.

import { useMe } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";

/** The time, moving on every half minute, so "2 min" stays true. */
export function useNow(): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);
	return now;
}

/** The reader's id; `""` until it is known. */
export function useMyId(): string {
	const me = useMe();
	return me?.kind === "person" ? me.person : "";
}
