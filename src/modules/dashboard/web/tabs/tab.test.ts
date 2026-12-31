import { describe, expect, it } from "vitest";

import { TABS, tabFromHash, tabHref } from "./tab";

describe("tabFromHash", () => {
	it.each(TABS.map((tab) => tab.id))("%s のリンクから同じタブを開く", (id) => {
		expect(tabFromHash(tabHref(id))).toBe(id);
	});

	it.each(["", "#", "#unknown", "workers"])("%j なら概要を開く", (hash) => {
		expect(tabFromHash(hash)).toBe("overview");
	});
});
