// The plugin's own contract between its server and its part in a card's session: put words and pictures in front of the
// agent, and say what the agent asked. Only the server holds it.

import { arr, bool, method, obj, type RequestId, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { BoardId } from "./contract.ts";
import { boardPlugin } from "./plugin.ts";

/** A picture to put in a message: its file on the board. */
export const Picture = obj({ id: str(), name: str(), mime: str() });

export const CardAgent = boardPlugin.remote("card-agent", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		/** Places a message by `author`; one with the same `requestId` is placed once. */
		say: method(obj({ board: BoardId, author: str(), text: str(), pictures: arr(Picture), requestId: str() })),
		/** Whether a request of this session is open. */
		asking: method(obj({}), bool()),
		withdraw: method(obj({ request: str<RequestId>() })),
	},
});
