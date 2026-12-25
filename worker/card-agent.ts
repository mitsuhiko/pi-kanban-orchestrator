// The session's side of `CardAgent`: puts the board's words and pictures in front of the agent.

import {
	allow,
	type Context,
	constant,
	deny,
	type FacetHost,
	type PiRoamPrincipal,
	Question,
	SessionRequests,
	SessionRequestWrites,
	until,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId } from "@earendil-works/pi-roam/v1/harness";
import type { MentionTypeName } from "@earendil-works/pi-roam/v1/mentions";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { BoardKind } from "../contract.ts";
import { CardAgent } from "../own.ts";
import { boardPlugin } from "../plugin.ts";
import { downloaded, PICTURE_MAX, PICTURES } from "./access.ts";

/** How long a new session may take to get its model, and how often to look. */
const MODEL_MS = 15_000;

const MODEL_LOOK_MS = 100;

/**
 * Waits until the session's agent has its model: a session made a moment ago may be ready before its providers' models
 * arrived, and a message placed then fails with `no_model`. One that gets none goes on, so the failure is said.
 */
async function modelled(open: OpenHarness, settings: SettingsNow, ctx: Context): Promise<void> {
	if (settings?.known !== true || settings.model === null) return;
	const conversation = await open.durable.conversation(conversationId(settings.main), ctx);
	const end = Date.now() + MODEL_MS;
	while (conversation !== undefined && (await conversation.agent(ctx)).model === undefined && Date.now() < end)
		await new Promise((resolve) => setTimeout(resolve, MODEL_LOOK_MS));
}

/** The mention a picture in a message is placed as. */
const PICTURE = boardPlugin.id("picture") as unknown as MentionTypeName;

export function serveCardAgent(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		CardAgent,
		({ session }, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const runtime = self.registry(WorkerRuntime);
			const settings = self.registry(SessionSettings);
			return {
				say: async ({ board: id, author, text, pictures, requestId }, ctx) => {
					const open = (await until(harness, (value) => value !== undefined, ctx))!;
					await open.ready(ctx);
					await modelled(open, settings.value, ctx);
					await open.submit(
						undefined,
						{
							text,
							requestId,
							author,
							whenBusy: "steer",
							mentions: async (_deadline, context) => ({
								text,
								mentions: await runtime.value.host.root(async (root) => {
									const shown = [];
									if (pictures.length > 0) {
										const target = await root.get(BoardKind.contract, { workspace: session, thing: id });
										for (const picture of pictures.slice(0, PICTURES)) {
											// One that can't be read is still named in the text.
											const got = await downloaded(target, picture.id, PICTURE_MAX, root).catch(
												() => undefined,
											);
											if (got?.data === undefined) continue;
											shown.push({
												mention: {
													type: PICTURE,
													subject: { file: picture.id },
													label: picture.name,
													at: 0,
													end: 0,
													outcome: "expanded" as const,
												},
												content: [
													{ type: "text" as const, text: `Attachment ${picture.name}:` },
													{
														type: "image" as const,
														data: got.data.toString("base64"),
														mimeType: picture.mime,
													},
												],
											});
										}
									}
									return shown;
								}, context),
							}),
						},
						ctx,
					);
					return null;
				},
				asking: (_args, ctx) =>
					runtime.value.host.root(async (root) => {
						const requests = await root.get(SessionRequests, { session });
						return (await requests.page({ closed: false, limit: 1 }, root)).rows.length > 0;
					}, ctx),
				dropQuestions: (_args, ctx) =>
					runtime.value.host.root(async (root) => {
						const { rows } = await (await root.get(SessionRequests, { session })).page(
							{ closed: false, limit: 100 },
							root,
						);
						const writes = await root.get(SessionRequestWrites, { session });
						for (const row of rows)
							if (row.type === Question.name) await writes.withdraw({ request: row.request }, root);
						return null;
					}, ctx),
				withdraw: ({ request }, ctx) =>
					runtime.value.host.root(async (root) => {
						await (await root.get(SessionRequestWrites, { session })).withdraw({ request }, root);
						return null;
					}, ctx),
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "server" ? allow({}) : deny("kanbanestrator: the server only")),
		},
	);
}

type SettingsNow =
	| { readonly known: true; readonly main: ConversationKey; readonly model: unknown }
	| { readonly known: false }
	| undefined
	| null;
