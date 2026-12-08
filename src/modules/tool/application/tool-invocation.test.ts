import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createRecordingLogger } from "../../observability/testing/recording-logger";
import type { ToolExecution, ToolOrigin } from "../domain/tool";
import { defineTool } from "../ports/tool-provider";
import type { ToolProvider } from "../ports/tool-provider";
import { createActivityTable } from "./activity-table";
import { invokeTool, releaseToolProviders, toToolParameters } from "./tool-invocation";

const origin: ToolOrigin = { kind: "event", eventId: "event-1", eventType: "test.v1" };
const activities = createActivityTable();

describe("invokeTool", () => {
	it("実行元とsignalを渡して実行し、結果をJSON文字列で返して記録する", async () => {
		const execute = vi.fn(async (input: { value: string }, _execution: ToolExecution) => ({
			echoed: input.value,
		}));
		const logger = createRecordingLogger();
		const signal = new AbortController().signal;
		const execution = { ownerId: "owner-1", origin, activities, signal };

		await expect(
			invokeTool(echoTool(execute), { value: "hi" }, execution, logger),
		).resolves.toEqual({
			text: JSON.stringify({ echoed: "hi" }),
			images: [],
			isError: false,
		});
		expect(execute).toHaveBeenCalledWith(
			{ value: "hi" },
			{ ownerId: "owner-1", origin, activities, signal },
		);
		expect(logger.entries).toContainEqual({
			level: "info",
			event: "tool.succeeded",
			context: {},
			details: { ownerId: "owner-1", target: { value: "hi" }, toolName: "echo" },
			payload: { input: { value: "hi" }, result: { echoed: "hi" } },
		});
	});

	it("不正な入力は実行せず、検証エラーをisErrorで返して記録する", async () => {
		const execute = vi.fn(async () => null);
		const logger = createRecordingLogger();

		const result = await invokeTool(
			echoTool(execute),
			{ value: "", extra: true },
			{ ownerId: "owner-1", origin, activities, signal: new AbortController().signal },
			logger,
		);

		expect(result.isError).toBe(true);
		expect(result.text).toContain("value");
		expect(result.text).toContain("extra");
		expect(execute).not.toHaveBeenCalled();
		expect(logger.entries).toContainEqual({
			level: "warn",
			event: "tool.failed",
			context: {},
			details: { error: result.text, ownerId: "owner-1", toolName: "echo" },
			payload: { input: { value: "", extra: true } },
		});
	});

	it.each([
		["Error", new Error("port failed"), "port failed"],
		["Error以外の値", "plain failure", "plain failure"],
	])("実行中の例外(%s)をisErrorのメッセージとして返す", async (_label, thrown, message) => {
		const logger = createRecordingLogger();
		const tool = echoTool(async () => {
			// oxlint-disable-next-line typescript/only-throw-error -- Error以外を投げる実装でもメッセージを返せるかを確かめる。
			throw thrown;
		});
		const execution = {
			ownerId: "owner-1",
			origin,
			activities,
			signal: new AbortController().signal,
		};

		await expect(invokeTool(tool, { value: "hi" }, execution, logger)).resolves.toEqual({
			text: message,
			images: [],
			isError: true,
		});
		expect(logger.entries).toContainEqual({
			level: "warn",
			event: "tool.failed",
			context: {},
			details: { error: message, ownerId: "owner-1", toolName: "echo" },
			payload: { input: { value: "hi" } },
		});
	});
});

describe("toToolParameters", () => {
	it("入力のスキーマを $schema を除いた JSON Schema にする", () => {
		expect(toToolParameters(echoTool(vi.fn()))).toEqual({
			type: "object",
			properties: { value: { type: "string", minLength: 1 } },
			required: ["value"],
			additionalProperties: false,
		});
	});
});

describe("releaseToolProviders", () => {
	it("releaseを全プロバイダーへ渡し、失敗したプロバイダーを記録して残りも解放する", async () => {
		const failure = new Error("release failed");
		const firstRelease = vi.fn(async () => {
			throw failure;
		});
		const secondRelease = vi.fn(async () => undefined);
		const first: ToolProvider = { definitions: [], release: firstRelease };
		const second: ToolProvider = { definitions: [], release: secondRelease };
		const logger = createRecordingLogger();

		await releaseToolProviders([first, second], "owner-1", logger);

		expect(firstRelease).toHaveBeenCalledWith("owner-1");
		expect(secondRelease).toHaveBeenCalledWith("owner-1");
		expect(logger.entries).toContainEqual({
			level: "warn",
			event: "tool.provider_release_failed",
			context: {},
			details: { error: failure, ownerId: "owner-1", providerIndex: 0 },
		});
	});
});

function echoTool(
	execute: (input: { value: string }, execution: ToolExecution) => Promise<unknown>,
) {
	return defineTool({
		name: "echo",
		description: "Echo the value.",
		inputSchema: z.strictObject({ value: z.string().min(1) }),
		parseInput: (input) => input,
		execute,
		describeTarget: (input) => ({ value: input.value }),
	});
}
