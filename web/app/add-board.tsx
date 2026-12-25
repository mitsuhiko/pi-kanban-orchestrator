// Adding a board, as Coding picks a project: the command menu on a page of the places that may have a board, found by
// typing, and "New project…", which makes the project (its name and folder) right here and gives it its board. One for
// the whole app (`useAddBoard`, its parts rendered by the app), so it goes on while the sidebar's drawer closes.

import { mayMake, Pi, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	AddThing,
	ErrorLine,
	useAction,
	useKindIcon,
	useLinks,
	useMakeIn,
	useRolePlaces,
	useWorkspace,
	ViewColumn2Icon,
} from "@earendil-works/pi-roam/v1/web";
import {
	CommandGroup,
	CommandItem,
	useCommandMenuQuery,
	useOpenCommandMenu,
} from "@earendil-works/pi-roam/v1/web/commands";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { BoardKind } from "../../contract.ts";
import { messages } from "../../messages.ts";
import styles from "../board.module.css";
import type { Boards } from "../boards.tsx";
import { useT } from "../card-state.ts";

export type AddBoard = {
	/** Asks which project, or for a new one. */
	readonly ask: () => void;
	/** Makes the board of a place and opens it. */
	readonly make: (workspace: WorkspaceId) => void;
	readonly pending: boolean;
};

export const AddBoardContext = createContext<AddBoard | undefined>(undefined);

export function useAdding(): AddBoard {
	const adding = useContext(AddBoardContext);
	if (adding === undefined) throw new Error("kanbanestrator: no AddBoardContext here");
	return adding;
}

/** The add sheet's start: the project's own make form. */
const NEW_PROJECT = { kind: Project.name } as const;

/** Adding a board at or below `root`: what the app's parts call, and what the app renders for it. */
export function useAddBoard(root: WorkspaceId, all: Boards): { readonly adding: AddBoard; readonly parts: ReactNode } {
	const t = useT();
	const menu = useOpenCommandMenu();
	const makeIn = useMakeIn();
	const links = useLinks();
	const action = useAction(undefined);
	const [project, setProject] = useState(false);
	// Global goes by an alias here; the make form's pickers want its own id.
	const top = useWorkspace(root, INFO);
	const place = top.kind === "ready" ? top.held.data.info.workspace : undefined;
	const show = (workspace: WorkspaceId, thing: ThingId) =>
		links.open({ kind: "thing", workspace, thing }, { kind: "piece", piece: [] });
	const make = (workspace: WorkspaceId) =>
		void action
			.run((ctx) => makeIn(workspace, BoardKind, { name: t("view"), input: {} }, ctx))
			.then((result) => {
				if (result.kind === "done") show(workspace, result.value.thing);
			});
	const pick = (workspace: WorkspaceId) => {
		const board = all.boards.find((each) => each.workspace === workspace);
		if (board === undefined) make(workspace);
		else show(workspace, board.thing);
	};
	const ask = () => {
		// Without the command menu there is still the way to a new project.
		if (menu === undefined) return setProject(true);
		menu({
			title: t("addBoard"),
			page: (
				<PlacesPage
					having={new Set(all.boards.map((board) => board.workspace))}
					onNewProject={() => setProject(true)}
					onPick={pick}
					root={root}
				/>
			),
		});
	};
	return {
		adding: { ask, make, pending: action.pending },
		parts: (
			<>
				{action.error === undefined ? null : (
					<div className={styles.appError}>
						<ErrorLine text={action.error} />
					</div>
				)}
				{project && place !== undefined ? (
					<AddThing
						onAdded={(added) => {
							setProject(false);
							if (added.kind === "workspace") make(added.workspace);
						}}
						onClose={() => setProject(false)}
						start={NEW_PROJECT}
						workspace={place}
					/>
				) : null}
			</>
		),
	};
}

const INFO = ["info"] as const;
const MAKES = ["makes"] as const;
/** Where a board may be made. */
const MAKES_BOARD = { makes: BoardKind } as const;

/** The places that may have a board, those without one first, then "New project…". */
function PlacesPage({
	root,
	having,
	onPick,
	onNewProject,
}: {
	readonly root: WorkspaceId;
	readonly having: ReadonlySet<WorkspaceId>;
	readonly onPick: (workspace: WorkspaceId) => void;
	readonly onNewProject: () => void;
}) {
	const t = useT();
	const query = useCommandMenuQuery();
	const iconOf = useKindIcon();
	const held = useRolePlaces(root, MAKES_BOARD);
	const top = useWorkspace(root, MAKES);
	const newProject = top.kind === "ready" && mayMake(top.held.data.makes, Project);
	const places = useMemo(
		() =>
			held.kind !== "ready"
				? []
				: held.rows
						// A session's board would hold cards nobody finds; Global has no folder to work in.
						.filter((row) => row.kind !== SessionWorkspace.name && row.kind !== Pi.name)
						.map((row) => {
							const path = row.path
								.slice(1, -1)
								.map((step) => step.name)
								.join(" › ");
							return { ...row, path, text: `${path} ${row.name}`.trim(), has: having.has(row.workspace) };
						})
						.sort((a, b) => Number(a.has) - Number(b.has) || a.text.localeCompare(b.text)),
		[held, having],
	);
	if (held.kind === "loading") return null;
	if (held.kind === "failed")
		return <CommandGroup title={messages.message("errorText", held.error)}>{null}</CommandGroup>;
	const matching = places
		.map((place) => ({ place, score: rankLabel(query, place.text) }))
		.filter(({ score }) => score > 0)
		.sort((a, b) => b.score - a.score)
		.map(({ place }) => place);
	return (
		<CommandGroup title={messages.message("whichProject")}>
			{matching.map((place) => (
				<CommandItem
					hint={place.has ? t("hasBoard") : place.path}
					icon={place.has ? ViewColumn2Icon : iconOf(place.kind)}
					key={place.workspace}
					onPick={() => onPick(place.workspace)}
					title={place.name}
				/>
			))}
			{newProject && rankLabel(query, t("newProject")) > 0 ? (
				<CommandItem icon={AddIcon} onPick={onNewProject} title={t("newProject")} />
			) : null}
		</CommandGroup>
	);
}
