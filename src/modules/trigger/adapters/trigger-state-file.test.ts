import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, onTestFinished } from "vitest";
import { ZodError } from "zod";

import type { TriggerStateRecord } from "../ports/trigger-storage-port";
import { TriggerStateFile } from "./trigger-state-file";

it("状態を書き出し、調べ直すproblemを除いて読み戻し、壊れた内容は拒否する", async () => {
	const directory = await mkdtemp(join(tmpdir(), "luna-trigger-state-"));
	onTestFinished(async () => await rm(directory, { recursive: true, force: true }));
	const path = join(directory, "state", "triggers.json");
	const file = new TriggerStateFile(path);
	const record: TriggerStateRecord = {
		loadedAt: "2026-12-31T00:00:00.000Z",
		error: null,
		triggers: [
			{
				id: "a",
				status: "done",
				fires: 1,
				lastFiredAt: "2026-12-31T00:00:00.000Z",
				lastFiredBySubject: { "person.owner": "2026-12-31T00:00:00.000Z" },
				definition: { id: "a", where: { x: ["1"] } },
				problem: "unknown event type",
			},
		],
	};

	await expect(file.load()).resolves.toBeUndefined();
	await file.save(record);
	const { problem: _problem, ...state } = record.triggers[0] ?? {};
	await expect(file.load()).resolves.toEqual([state]);

	await writeFile(path, JSON.stringify({ ...record, triggers: [{ id: "a" }] }));
	await expect(file.load()).rejects.toThrow(ZodError);
});
