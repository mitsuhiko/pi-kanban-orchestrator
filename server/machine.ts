// Running programs on a board's machine: git and the commands people configured, through the machine's own environment.

import { type Context, invalid, type Reference, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { Things } from "@earendil-works/pi-roam/v1/server";
import { type MachineKeep, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import type { Run } from "./git.ts";

/** What is kept of a program's output: its start and its end, where the reasons are. */
const KEPT = 256 * 1024;

/** Nothing waits for a person, and git speaks the English its answers are read in. */
const ENV: Record<string, string> = {
	GIT_TERMINAL_PROMPT: "0",
	GIT_EDITOR: "true",
	GH_PROMPT_DISABLED: "1",
	LC_ALL: "C",
};

/** Programs on machine `machine` as the server reaches it in `workspace`, until `context` ends. */
export async function runOn(
	things: Reference<typeof Things>,
	keep: MachineKeep,
	workspace: WorkspaceId,
	machine: MachineId,
	context: Context,
): Promise<Run> {
	const host = await reachMachine(things, keep, workspace, machine, context);
	if (host === undefined)
		throw invalid("args", "kanbanestrator: the board's machine can't be reached here. Choose its folder again.");
	return async (command, { cwd, timeout, keep: kept = KEPT }) => {
		let out = "";
		let err = "";
		const result = await host.env.exec(
			command,
			{
				cwd,
				env: ENV,
				...(timeout === undefined ? {} : { timeout }),
				onOutput: (text, _context, info) => {
					if (info.stream === "stderr") err = `${err}${text}`.slice(-KEPT);
					else out = out.length > kept ? out : out + text;
				},
			},
			context,
		);
		context.abortSignal?.throwIfAborted();
		if (result.ok) return { code: result.value.exitCode, out, err };
		return {
			code: 127,
			out,
			err: `${err}\n${result.error.code === "timeout" ? "It took too long and was stopped." : result.error.message}`,
		};
	};
}
