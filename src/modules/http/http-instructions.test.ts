import { describe, expect, it } from "vitest";

import { HTTP_RESPONSE_INSTRUCTIONS } from "./http-instructions";

describe("HTTPの開発者指示", () => {
	it("固定の指示を保持する", () => {
		expect({ HTTP_RESPONSE_INSTRUCTIONS }).toMatchSnapshot();
	});
});
