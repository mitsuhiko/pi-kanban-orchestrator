// The app's addresses.

import type { RequestId } from "@earendil-works/pi-roam/v1";
import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import type { CardId } from "../../contract.ts";

/** What the app shows at its address: the focus's main screen (with a card open), its settings, or the overview. */
export type AppRoute =
	| { readonly kind: "main" }
	| { readonly kind: "card"; readonly card: CardId }
	| { readonly kind: "changes"; readonly card: CardId }
	| { readonly kind: "settings" }
	/** The board with its orchestrator beside it. */
	| { readonly kind: "orchestrator" }
	| { readonly kind: "all" }
	| { readonly kind: "sessions" }
	| { readonly kind: "inbox"; readonly request?: RequestId };

export const MAIN: AppRoute = { kind: "main" };

export const appRoute: RouteShape<AppRoute> = {
	parse: (segments) => {
		const [first, second] = segments;
		if (first === "~card" && second !== undefined && segments.length === 2)
			return { value: { kind: "card", card: second }, inner: [] };
		if (first === "~changes" && second !== undefined && segments.length === 2)
			return { value: { kind: "changes", card: second }, inner: [] };
		if (first === "~settings" && segments.length === 1) return { value: { kind: "settings" }, inner: [] };
		if (first === "~orchestrator" && segments.length === 1) return { value: { kind: "orchestrator" }, inner: [] };
		if (first === "~all" && segments.length === 1) return { value: { kind: "all" }, inner: [] };
		if (first === "~sessions" && segments.length === 1) return { value: { kind: "sessions" }, inner: [] };
		if (first === "~inbox" && segments.length <= 2)
			return {
				value: second === undefined ? { kind: "inbox" } : { kind: "inbox", request: second as RequestId },
				inner: [],
			};
		return first?.startsWith("~") ? undefined : { value: MAIN, inner: segments };
	},
	format: (value) => {
		switch (value.kind) {
			case "main":
				return [];
			case "card":
				return ["~card", value.card];
			case "changes":
				return ["~changes", value.card];
			case "settings":
				return ["~settings"];
			case "orchestrator":
				return ["~orchestrator"];
			case "all":
				return ["~all"];
			case "sessions":
				return ["~sessions"];
			case "inbox":
				return value.request === undefined ? ["~inbox"] : ["~inbox", value.request];
		}
	},
};
