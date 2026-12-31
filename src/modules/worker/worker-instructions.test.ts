import { expect, it } from "vitest";

import {
	SESSION_MESSAGING_INSTRUCTIONS,
	UNREACHABLE_SESSION_INSTRUCTIONS,
	WORKER_INSTRUCTIONS,
} from "./worker-instructions";

it("会話・イベント実行と作業エージェントの固定指示を保つ", () => {
	expect({
		SESSION_MESSAGING_INSTRUCTIONS,
		UNREACHABLE_SESSION_INSTRUCTIONS,
		WORKER_INSTRUCTIONS,
	}).toMatchSnapshot();
});
