// The plugin on the page: the app, the board as a view of its own (in Coding and anywhere else), the review form on
// request cards and in the Inbox, and the tile on Home.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button } from "@earendil-works/elanor-react";
import { defineFacet, PI_WORKSPACE, Translations } from "@earendil-works/pi-roam/v1";
import {
	appView,
	homePath,
	type RequestFormProps,
	requestForm,
	type ThingSettingsProps,
	type ThingViewProps,
	thingPage,
	useLinks,
	useWorkspace,
	ViewColumn2Icon,
} from "@earendil-works/pi-roam/v1/web";
import { type HomeTileProps, homePart, type PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { useLayoutEffect, useState } from "react";
import { BoardApp, BoardKind, BoardView, Review } from "./contract.ts";
import { messages } from "./messages.ts";
import { boardPlugin } from "./plugin.ts";
import { BoardsApp } from "./web/app/app.tsx";
import { Board } from "./web/app/board-page.tsx";
import { type AppRoute, appRoute } from "./web/app/route.ts";
import { BoardMake, BoardSettings } from "./web/board/settings.tsx";
import styles from "./web/board.module.css";
import { BOARD_READ } from "./web/board-hold.ts";
import { useT } from "./web/card-state.ts";

export default defineFacet((_host, self) => {
	appView(self, {
		id: BoardApp,
		title: messages.message("app"),
		icon: ViewColumn2Icon,
		component: BoardsApp,
		route: appRoute,
		settingsPiece: { kind: "settings" },
	});
	thingPage(self, BoardKind, {
		title: messages.message("kindTitle"),
		icon: ViewColumn2Icon,
		views: [
			{
				id: BoardView,
				title: messages.message("view"),
				area: "main",
				component: BoardInView,
				route: appRoute,
				read: BOARD_READ,
			},
		],
		make: { component: BoardMake },
		settings: { component: SettingsPart, read: BOARD_READ },
	});
	requestForm(self, Review, ReviewForm);
	homePart(self, { slot: "tile", part: boardPlugin.id("app"), component: BoardTile });
	self.contribute(Translations, messages.translations);
});

function BoardInView({ workspace, thing, held, route }: ThingViewProps<typeof BoardKind, typeof BOARD_READ, AppRoute>) {
	const place = useWorkspace(workspace, ["info"]);
	const name = place.kind === "ready" ? place.held.data.info.name : "";
	return <Board held={held} name={name} route={route} thing={thing} workspace={workspace} />;
}

function SettingsPart({ workspace, held }: ThingSettingsProps<typeof BoardKind, typeof BOARD_READ>) {
	return <BoardSettings held={held} workspace={workspace} />;
}

type ReviewProps = RequestFormProps<
	{ board: string; card: string; number: number; title: string; summary: string },
	{ land: true } | { land: false; text: string }
>;

/** A review where Roam shows requests: land it, say what to change, or go and look at the card. */
function ReviewForm({ input, workspace, canAnswer, pending, answer }: ReviewProps) {
	const t = useT();
	const links = useLinks();
	const [text, setText] = useState<string>();
	const off = !canAnswer || pending;
	return (
		<div className={styles.needs} data-tone="information">
			<div className={styles.words}>
				<Markdown text={input.summary} />
			</div>
			{text === undefined ? null : (
				<textarea
					aria-label={t("whatChanges")}
					className={styles.field}
					onChange={(event) => setText(event.target.value)}
					placeholder={t("whatChanges")}
					rows={3}
					value={text}
				/>
			)}
			<div className={styles.buttons}>
				{text === undefined ? (
					<>
						<Button disabled={off} hierarchy="primary" onClick={() => void answer({ land: true })}>
							{t("landIt")}
						</Button>
						<Button disabled={off} hierarchy="secondary" onClick={() => setText("")}>
							{t("requestChanges")}
						</Button>
					</>
				) : (
					<>
						<Button
							disabled={off || text.trim() === ""}
							hierarchy="primary"
							onClick={() => void answer({ land: false, text: text.trim() })}
						>
							{t("sendChanges")}
						</Button>
						<Button hierarchy="tertiary" onClick={() => setText(undefined)}>
							{t("cancel")}
						</Button>
					</>
				)}
				<a
					className={styles.link}
					href={links.href(
						{ kind: "thing", workspace, thing: input.board as never },
						{ kind: "app", app: BoardApp, piece: ["~changes", input.card] },
					)}
				>
					{t("seeChanges")}
				</a>
				<a
					className={styles.link}
					href={links.href(
						{ kind: "thing", workspace, thing: input.board as never },
						{ kind: "app", app: BoardApp, piece: ["~card", input.card] },
					)}
				>
					{t("card")} #{input.number}
				</a>
			</div>
		</div>
	);
}

/** Three columns of different heights. */
const GLYPH: PixelGlyph = {
	columns: 5,
	cells: [
		[0, 0, "coral"],
		[1, 0, "coral"],
		[2, 0, "coral"],
		[3, 0, "coral"],
		[0, 2, "yellow"],
		[1, 2, "yellow"],
		[0, 4, "blue"],
		[1, 4, "blue"],
		[2, 4, "cyan"],
	],
};

/** Home's tile, for whoever is present at Pi: the app shows what they may see. */
function BoardTile({ onTile }: HomeTileProps) {
	const title = useT()("app");
	const here = useWorkspace(PI_WORKSPACE, ["info"]).kind === "ready";
	useLayoutEffect(() => {
		onTile(here ? { title, glyph: GLYPH, path: homePath([], BoardApp) } : null);
	}, [onTile, here, title]);
	return null;
}
