// A board's settings: its folder, how cards land, what runs around that, and its columns. Each change is written as it is
// made; a text once its field is left. Also the form that makes a board.

import { uuidv7, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import {
	CloseSmallIcon,
	ErrorLine,
	type MakeProps,
	RowList,
	useAction,
	useMakeState,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { LocationPicker } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ReactNode, useId, useState } from "react";
import { ABANDONED, AT_ONCE_MAX, type BoardInput, type Config, STAGES, type Status } from "../../contract.ts";
import { messages } from "../../messages.ts";
import styles from "../board.module.css";
import type { BoardHeld } from "../board-hold.ts";
import { useT } from "../card-state.ts";

export function BoardMake({ workspace, onState, blocked }: MakeProps<BoardInput>) {
	const t = useT();
	const [location, setLocation] = useState<Location | null>(null);
	// A board without a folder is a board too: its cards get sessions and no worktrees.
	useMakeState(onState, () => ({ kind: "ready", input: location === null ? {} : { location } }), [location]);
	return (
		<div inert={blocked}>
			<RowList>
				<ValueRow
					control={
						<LocationPicker
							empty={messages.message("chooseFolder")}
							look="row"
							onChange={setLocation}
							value={location}
							workspace={workspace}
						/>
					}
					label={t("folder")}
				/>
			</RowList>
			<p className={styles.quiet}>{t("folderHelp")}</p>
		</div>
	);
}

export function BoardSettings({ workspace, held }: { workspace: WorkspaceId; held: BoardHeld }) {
	const t = useT();
	const action = useAction(held);
	const { config, location, statuses } = held.data.info;
	const edit = held.can.settings;
	const off = edit === undefined;
	const set = (change: Partial<Config>) => {
		if (edit !== undefined) void action.overlap((ctx) => edit.configure({ config: { ...config, ...change } }, ctx));
	};
	const setStatuses = (next: readonly Status[]) => {
		if (edit !== undefined) void action.overlap((ctx) => edit.configure({ statuses: [...next] }, ctx));
	};
	const choice = <K extends "shape" | "publish">(key: K, label: string, values: readonly Config[K][]) => (
		<Row label={label}>
			{(id) => (
				<select
					className={styles.select}
					disabled={off}
					id={id}
					onChange={(event) => set({ [key]: event.target.value } as Partial<Config>)}
					value={config[key]}
				>
					{values.map((value) => (
						<option key={value} value={value}>
							{t(`${key}_${value}` as "shape_squash")}
						</option>
					))}
				</select>
			)}
		</Row>
	);
	const check = (key: "paused" | "agentsLand" | "archiveSessions", label: string, help?: string) => (
		<Row help={help} label={label}>
			{(id) => (
				<input
					checked={config[key]}
					disabled={off}
					id={id}
					onChange={(event) => set({ [key]: event.target.checked })}
					type="checkbox"
				/>
			)}
		</Row>
	);
	return (
		<div className={styles.settings} data-kanban-settings="">
			<ErrorLine text={action.error} />
			<section className={styles.block}>
				<h3>{t("guide")}</h3>
				<p className={styles.quiet}>{t("guideHelp")}</p>
				<Text
					disabled={off}
					label={t("guide")}
					lines
					onDone={(guide) => {
						if (edit !== undefined) void action.overlap((ctx) => edit.setGuide({ guide }, ctx));
					}}
					value={held.data.orchestrator.guide}
				/>
			</section>
			<Row help={t("folderHelp")} label={t("folder")}>
				{() => (
					<LocationPicker
						empty={messages.message("chooseFolder")}
						look="row"
						{...(edit === undefined
							? {}
							: {
									onChange: (picked: Location | null) => {
										if (picked !== null)
											void action.overlap((ctx) => edit.configure({ location: picked }, ctx));
									},
								})}
						value={location}
						workspace={workspace}
					/>
				)}
			</Row>
			<Row help={t("atOnceHelp")} label={t("atOnce")}>
				{(id) => (
					<Text
						disabled={off}
						id={id}
						onDone={(text) => {
							const atOnce = Math.min(AT_ONCE_MAX, Math.max(1, Math.round(Number(text))));
							if (edit !== undefined && Number.isFinite(atOnce))
								void action.overlap((ctx) => edit.setAtOnce({ atOnce }, ctx));
						}}
						value={String(held.data.atOnce)}
					/>
				)}
			</Row>
			{check("paused", t("pause"), t("pauseHelp"))}
			<Row label={t("base")}>
				{(id) => (
					<Text
						disabled={off}
						id={id}
						onDone={(base) => set({ base: base.trim() })}
						placeholder={t("baseDefault")}
						value={config.base}
					/>
				)}
			</Row>
			{choice("shape", t("shape"), ["squash", "merge", "rebase"])}
			{choice("publish", t("publish"), ["local", "push", "pr"])}
			{check("agentsLand", t("agentsLand"), t("agentsLandHelp"))}
			{check("archiveSessions", t("archiveSessions"))}
			<Row help={t("checksHelp")} label={t("checks")}>
				{(id) => (
					<Text
						disabled={off}
						id={id}
						lines
						onDone={(text) => set({ checks: linesOf(text) })}
						value={config.checks.join("\n")}
					/>
				)}
			</Row>
			<Row help={t("setupHelp")} label={t("setup")}>
				{(id) => (
					<Text
						disabled={off}
						id={id}
						lines
						onDone={(text) => set({ setup: linesOf(text) })}
						value={config.setup.join("\n")}
					/>
				)}
			</Row>
			<Row help={t("worktreesHelp")} label={t("worktrees")}>
				{(id) => (
					<Text
						disabled={off}
						id={id}
						onDone={(text) => set({ worktrees: text.trim() || ".worktrees" })}
						value={config.worktrees}
					/>
				)}
			</Row>
			<section className={styles.block}>
				<h3>{t("columns")}</h3>
				<p className={styles.quiet}>{t("columnsHelp")}</p>
				{STAGES.map((stage) => {
					const mine = statuses.filter((status) => status.stage === stage);
					const columns = mine.filter((status) => status.id !== ABANDONED).length;
					return (
						<div className={styles.stage} key={stage}>
							<span>
								<span className={styles.stageDot} data-stage={stage} /> {t(`stage_${stage}`)}
							</span>
							<div>
								{mine.map((status) => (
									<span className={styles.columnName} key={status.id}>
										<Text
											disabled={off}
											label={t("columnName")}
											onDone={(name) => {
												if (name.trim() !== "")
													setStatuses(
														statuses.map((each) =>
															each.id === status.id ? { ...each, name: name.trim().slice(0, 60) } : each,
														),
													);
											}}
											value={status.name}
										/>
										{off || status.id === ABANDONED || columns === 1 ? null : (
											<button
												aria-label={t("removeFile", status.name)}
												className={styles.iconButton}
												onClick={() => setStatuses(statuses.filter((each) => each.id !== status.id))}
												type="button"
											>
												<CloseSmallIcon />
											</button>
										)}
									</span>
								))}
								{off ? null : (
									<button
										className={styles.textButton}
										onClick={() =>
											setStatuses([...statuses, { id: uuidv7(), name: t(`stage_${stage}`), stage }])
										}
										type="button"
									>
										{t("addColumn")}
									</button>
								)}
							</div>
						</div>
					);
				})}
			</section>
		</div>
	);
}

function linesOf(text: string): string[] {
	return text.split("\n").flatMap((line) => (line.trim() === "" ? [] : [line.trim()]));
}

function Row({
	label,
	help,
	children,
}: {
	label: string;
	help?: string | undefined;
	children: (id: string) => ReactNode;
}) {
	const id = useId();
	return (
		<div className={styles.row}>
			<div>
				<label htmlFor={id}>{label}</label>
				{help === undefined ? null : <p className={styles.quiet}>{help}</p>}
			</div>
			<div>{children(id)}</div>
		</div>
	);
}

/** A field written once it is left; Escape takes the change back. */
function Text({
	value,
	onDone,
	lines,
	label,
	...rest
}: {
	value: string;
	onDone: (text: string) => void;
	lines?: boolean;
	label?: string;
	id?: string;
	disabled: boolean;
	placeholder?: string;
}) {
	const [text, setText] = useState<string>();
	const props = {
		...rest,
		...(label === undefined ? {} : { "aria-label": label }),
		className: styles.field,
		value: text ?? value,
		onBlur: () => {
			if (text !== undefined && text !== value) onDone(text);
			setText(undefined);
		},
	};
	return lines ? (
		<textarea
			{...props}
			onChange={(event) => setText(event.target.value)}
			rows={Math.max(2, (text ?? value).split("\n").length)}
		/>
	) : (
		<input
			{...props}
			onChange={(event) => setText(event.target.value)}
			onKeyDown={(event) => {
				if (event.key === "Enter") event.currentTarget.blur();
				if (event.key === "Escape") setText(undefined);
			}}
		/>
	);
}
