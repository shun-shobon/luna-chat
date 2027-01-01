import { existsSync } from "node:fs";

import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import { describe, expect } from "vitest";
import { z } from "zod";

import { waitFor } from "../../../../../../shared/testing/wait-for";
import { prepareAntigravity } from "./agy-cli";
import { antigravitySelection } from "./model-catalog";
import {
	SESSION_METHODS,
	TEXT_REPLY,
	acpMethods,
	contextOf,
	firstTurn,
	hydrogen,
	it,
	launch,
	launches,
	neon,
	processAlive,
	run,
	upstreamBody,
	writeAgyFile,
} from "./stream-testing";
import { respondSse } from "./testing";

describe.concurrent("streamAntigravity の常駐する agy", () => {
	it("同じ条件の次の要求は起動済みの agy で、initialize を繰り返さずに新しいセッションを使う", async ({
		setup,
	}) => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		const first = await run(env);
		const second = await run(env);

		expect(first.message.stopReason).toBe("stop");
		expect(second.message.stopReason).toBe("stop");
		expect(await launches(env.agy)).toHaveLength(1);
		expect(await acpMethods(env.agy)).toEqual([
			"initialize",
			...SESSION_METHODS,
			...SESSION_METHODS,
		]);
		expect(
			env.upstream.generations().map((request) => upstreamBody(request).request["labels"]),
		).toEqual([
			{ cascade_id: "fake-session-1", model_enum: "MODEL_PLACEHOLDER_FAKE" },
			{ cascade_id: "fake-session-2", model_enum: "MODEL_PLACEHOLDER_FAKE" },
		]);
		expect(second.message.diagnostics).toEqual([
			expect.objectContaining({ details: { checkpoints: 1, duplicateGenerations: 0 } }),
		]);
	});

	it("先に用意した agy で最初の要求を受け、起動も initialize も繰り返さない", async ({ setup }) => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		await prepareAntigravity({
			dataDir: env.agy.dataDir,
			upstream: env.upstream.url,
			pool: env.pool,
			env: env.agy.env,
			timeoutMs: 10_000,
			selection: antigravitySelection(hydrogen.id, "high"),
		});
		await waitFor(async () => {
			expect(await acpMethods(env.agy)).toEqual(["initialize"]);
		});
		const { message } = await run(env);

		expect(message.stopReason).toBe("stop");
		expect(await launches(env.agy)).toHaveLength(1);
		expect(await acpMethods(env.agy)).toEqual(["initialize", ...SESSION_METHODS]);
	});

	it("agy が session/close を示したときだけ、要求の終わりにセッションを閉じる", async ({
		setup,
	}) => {
		const env = await setup(
			(_, response) => {
				respondSse(response, TEXT_REPLY);
			},
			["session-close"],
		);

		await run(env);
		await run(env);

		const closes = (await env.agy.readRecord("acp-in.jsonl")).filter(
			(entry) => z.object({ method: z.literal("session/close") }).safeParse(entry).success,
		);
		expect(closes).toEqual([
			expect.objectContaining({ params: { sessionId: "fake-session-1" } }),
			expect.objectContaining({ params: { sessionId: "fake-session-2" } }),
		]);
		expect(await acpMethods(env.agy)).toEqual([
			"initialize",
			...SESSION_METHODS,
			"session/close",
			...SESSION_METHODS,
			"session/close",
		]);
	});

	it("上流の生成が終わっても、agy が session/prompt に答えるまで次のセッションを始めない", async ({
		setup,
	}) => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});
		await env.agy.setScenario(["hold-prompt"]);
		let firstDone = false;
		const first = run(env).then((result) => {
			firstDone = true;
			return result;
		});
		await waitFor(async () => {
			expect(await env.agy.readRecord("held-prompts.jsonl")).toHaveLength(1);
			expect(env.upstream.generations()).toHaveLength(1);
		});

		const second = run(env);
		// 起きないことの確認なので、上流の SSE を読み終えるのに十分な時間だけ待つ。
		await new Promise((resolve) => {
			setTimeout(resolve, 300);
		});

		expect(firstDone).toBe(false);
		expect((await acpMethods(env.agy)).filter((method) => method === "session/new")).toHaveLength(
			1,
		);
		await env.agy.setScenario([]);
		await env.agy.releasePrompt();
		expect((await first).message.stopReason).toBe("stop");
		expect((await second).message.stopReason).toBe("stop");
		expect(await acpMethods(env.agy)).toEqual([
			"initialize",
			...SESSION_METHODS,
			...SESSION_METHODS,
		]);
		expect(await launches(env.agy)).toHaveLength(1);
	});

	it("同時の要求は同じ agy で1つずつ通し、それぞれの応答を自分の要求へ返す", async ({ setup }) => {
		const env = await setup((request, response) => {
			const text = JSON.stringify(upstreamBody(request).request["contents"]);
			const answer = text.includes("first question") ? "first answer" : "second answer";
			setTimeout(
				() => {
					respondSse(response, [
						{
							candidates: [
								{ content: { role: "model", parts: [{ text: answer }] }, finishReason: "STOP" },
							],
						},
					]);
				},
				answer === "first answer" ? 300 : 0,
			);
		});

		const [first, second] = await Promise.all([
			run(env, {}, contextOf([{ role: "user", content: "first question", timestamp: 0 }])),
			run(env, {}, contextOf([{ role: "user", content: "second question", timestamp: 0 }])),
		]);

		expect(first.message.content).toEqual([{ type: "text", text: "first answer" }]);
		expect(second.message.content).toEqual([{ type: "text", text: "second answer" }]);
		expect(await launches(env.agy)).toHaveLength(1);
		expect(await acpMethods(env.agy)).toEqual([
			"initialize",
			...SESSION_METHODS,
			...SESSION_METHODS,
		]);
	});

	it("順番を待っている要求の中断は、その要求だけを終えて使用中の agy を止めない", async ({
		setup,
	}) => {
		const env = await setup((_, response) => {
			setTimeout(() => {
				respondSse(response, TEXT_REPLY);
			}, 400);
		});
		const controller = new AbortController();

		const active = run(env);
		await waitFor(() => {
			expect(env.upstream.generations()).toHaveLength(1);
		});
		const waiting = run(env, { signal: controller.signal });
		setTimeout(() => {
			controller.abort();
		}, 100);

		expect((await waiting).message.stopReason).toBe("aborted");
		expect((await active).message.stopReason).toBe("stop");
		expect((await run(env)).message.stopReason).toBe("stop");
		expect(await launches(env.agy)).toHaveLength(1);
		expect(env.upstream.generations()).toHaveLength(2);
	});

	it.for([
		{
			name: "要求中の中断",
			scenario: ["hang"],
			options: (): SimpleStreamOptions => ({ signal: AbortSignal.timeout(300) }),
			stopReason: "aborted",
			error: "",
		},
		{
			name: "時間切れ",
			scenario: ["hang"],
			options: (): SimpleStreamOptions => ({ timeoutMs: 300 }),
			stopReason: "error",
			error: "Antigravity request timed out after 300 ms without progress",
		},
		{
			name: "agy の終了",
			scenario: ["exit"],
			options: (): SimpleStreamOptions => ({}),
			stopReason: "error",
			error: "Antigravity CLI exited (3)",
		},
		{
			name: "agy の違反",
			scenario: ["permission"],
			options: (): SimpleStreamOptions => ({}),
			stopReason: "error",
			error: "requested session/request_permission",
		},
	])(
		"$name のあとは agy を片付け、次の要求で起動し直す",
		async ({ scenario, options, stopReason, error }, { setup }) => {
			const env = await setup((_, response) => {
				respondSse(response, TEXT_REPLY);
			});
			await run(env);
			const resident = await launch(env.agy);
			await env.agy.setScenario(scenario);

			const failed = await run(env, options());

			expect(failed.message.stopReason).toBe(stopReason);
			expect(failed.message.errorMessage).toContain(error);
			expect(processAlive(resident.pid)).toBe(false);
			expect(existsSync(resident.cwd)).toBe(false);
			await env.agy.setScenario([]);
			expect((await run(env)).message.stopReason).toBe("stop");
			expect(await launches(env.agy)).toHaveLength(2);
		},
	);

	it("待機中に agy が終わったら片付け、次の要求で起動し直す", async ({ setup }) => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});
		await run(env);
		const resident = await launch(env.agy);

		process.kill(resident.pid, "SIGKILL");
		await waitFor(() => {
			expect(existsSync(resident.cwd)).toBe(false);
		});
		const { message } = await run(env);

		expect(message.stopReason).toBe("stop");
		expect(await launches(env.agy)).toHaveLength(2);
	});

	it("遅れて届いた前のセッションの生成は今の要求へ流さずに失敗にする", async ({ setup }) => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});
		await run(env);
		await env.agy.setScenario(["late-previous"]);

		const { message } = await run(env);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("belongs to another session");
		expect(env.upstream.generations()).toHaveLength(1);
		expect(processAlive((await launch(env.agy)).pid)).toBe(false);
	});

	it("生成の始まった後に届いた別のセッションの生成は、重複と数えずに失敗にする", async ({
		setup,
	}) => {
		const env = await setup(
			(_, response) => {
				setTimeout(() => {
					respondSse(response, TEXT_REPLY);
				}, 300);
			},
			["duplicate-other-session"],
		);

		const { message } = await run(env);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("belongs to another session");
	});

	it("使い回す agy でも経路の設定の変更を見逃さず、そのプロセスを捨てる", async ({ setup }) => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});
		await run(env);
		const resident = await launch(env.agy);
		await writeAgyFile(
			env.agy,
			["antigravity-cli", "settings.json"],
			JSON.stringify({ modelProvider: "gemini" }),
		);

		const { message } = await run(env);

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toContain("modelProvider in");
		expect(env.upstream.generations()).toHaveLength(1);
		expect(processAlive(resident.pid)).toBe(false);
		expect(await launches(env.agy)).toHaveLength(1);
	});

	it("モデルや環境変数の違う要求は別の agy を使う", async ({ setup }) => {
		const env = await setup((_, response) => {
			respondSse(response, TEXT_REPLY);
		});

		await run(env);
		await run(env, {}, firstTurn, neon);
		await run(env, { env: { LUNA_AGY_TEST_FLAG: "1" } });
		await run(env);

		expect(await launches(env.agy)).toHaveLength(3);
		expect(env.upstream.generations().map((request) => upstreamBody(request).model)).toEqual([
			"gemini-4-hydrogen-high",
			"gemini-4-neon-high",
			"gemini-4-hydrogen-high",
			"gemini-4-hydrogen-high",
		]);
	});

	it("待機が期限を過ぎたら agy を止めて作業ディレクトリを消す", async ({ setup }) => {
		const env = await setup(
			(_, response) => {
				respondSse(response, TEXT_REPLY);
			},
			[],
			200,
		);

		await run(env);
		const resident = await launch(env.agy);

		await waitFor(() => {
			expect(processAlive(resident.pid)).toBe(false);
			expect(existsSync(resident.cwd)).toBe(false);
		});
	});
});
