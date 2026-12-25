// The way on from an empty screen.

import { Button } from "@earendil-works/elanor-react";
import { useT } from "../card-state.ts";
import { useAdding } from "./add-board.tsx";

/** The empty screens' way on. */
export function AddBoardButton() {
	const t = useT();
	const adding = useAdding();
	return (
		<Button disabled={adding.pending} hierarchy="primary" onClick={adding.ask}>
			{t("addBoard")}
		</Button>
	);
}
