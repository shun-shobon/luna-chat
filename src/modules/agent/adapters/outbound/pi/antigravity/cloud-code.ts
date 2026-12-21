import {
	collapseSystemMessages,
	getCurrentTools,
	getInitialSystemMessage,
	getSystemMessageText,
} from "@earendil-works/pi-ai";
import type { Model, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import {
	convertMessages,
	convertTools,
	resolveGoogleFunctionCallingMode,
	supportsGoogleStrictToolSampling,
} from "@earendil-works/pi-ai/api/google-shared";
import { clampMaxTokensToContext } from "@earendil-works/pi-ai/api/simple-options";
import { z } from "zod";

import { API_ID, PROVIDER_ID } from "./model-catalog";
import type { AntigravitySelection } from "./model-catalog";

// agy 1.5.17 が Cloud Code Assist（v1internal）へ送る生成要求の種類。agent が本体の生成で、checkpoint は会話の題名などの補助。
export const cliRequestTypeSchema = z.object({ requestType: z.string().min(1) });

// 本体の生成要求の包み。中継が頼る項目だけを検証する（checkpoint には labels が無い）。
export const cliGenerationRequestSchema = z.object({
	project: z.string().min(1),
	requestId: z.string().min(1),
	model: z.string().min(1),
	userAgent: z.string().min(1),
	requestType: z.string().min(1),
	request: z.object({
		sessionId: z.string().min(1),
		labels: z.record(z.string(), z.string()),
	}),
});
export type CliGenerationRequest = z.infer<typeof cliGenerationRequestSchema>;

const functionCallSchema = z.object({
	name: z.string().min(1),
	args: z.record(z.string(), z.json()).optional(),
	id: z.string().optional(),
});

const partSchema = z.object({
	text: z.string().optional(),
	thought: z.boolean().optional(),
	thoughtSignature: z.string().optional(),
	functionCall: functionCallSchema.optional(),
});
export type ResponsePart = z.infer<typeof partSchema>;

const usageMetadataSchema = z.object({
	promptTokenCount: z.number().optional(),
	candidatesTokenCount: z.number().optional(),
	cachedContentTokenCount: z.number().optional(),
	thoughtsTokenCount: z.number().optional(),
	totalTokenCount: z.number().optional(),
});
export type UsageMetadata = z.infer<typeof usageMetadataSchema>;

// SSE の data: 1行ぶん。Gemini の GenerateContentResponse を response に包んでいる。
export const streamEnvelopeSchema = z.object({
	response: z.object({
		candidates: z
			.array(
				z.object({
					content: z
						.object({ role: z.string().optional(), parts: z.array(partSchema).optional() })
						.optional(),
					finishReason: z.string().optional(),
				}),
			)
			.optional(),
		usageMetadata: usageMetadataSchema.optional(),
		responseId: z.string().optional(),
		modelVersion: z.string().optional(),
	}),
});
export type StreamEnvelope = z.infer<typeof streamEnvelopeSchema>;

const errorBodySchema = z.object({
	error: z.object({
		code: z.number().optional(),
		message: z.string(),
		status: z.string().optional(),
	}),
});

export function upstreamErrorText(status: number, body: string): string {
	try {
		const parsed = errorBodySchema.safeParse(JSON.parse(body));
		if (parsed.success) {
			const { message, status: code } = parsed.data.error;
			return `Antigravity upstream HTTP ${status}${code === undefined ? "" : ` ${code}`}: ${message}`;
		}
	} catch {
		// JSON でない本文はそのまま見せる。
	}
	const text = body.trim();
	return `Antigravity upstream HTTP ${status}${text === "" ? "" : `: ${text.slice(0, 500)}`}`;
}

// agy に返す固定の応答。関数呼び出しを含まないので、agy はツールを実行せずにターンを終える。
export const SYNTHETIC_TEXT = "[luna relay]";
export const SYNTHETIC_STREAM = `data: ${JSON.stringify({
	response: {
		candidates: [
			{ content: { role: "model", parts: [{ text: SYNTHETIC_TEXT }] }, finishReason: "STOP" },
		],
		usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
	},
})}\n\n`;

export type GeminiRequest = Readonly<{
	contents: ReturnType<typeof convertMessages>;
	systemInstruction?: { role: "user"; parts: { text: string }[] };
	tools?: ReturnType<typeof convertTools>;
	toolConfig?: {
		functionCallingConfig: {
			mode: NonNullable<ReturnType<typeof resolveGoogleFunctionCallingMode>>;
		};
	};
	generationConfig: {
		maxOutputTokens: number;
		temperature?: number;
		thinkingConfig: { includeThoughts: true; thinkingLevel: AntigravitySelection["thinkingLevel"] };
	};
}>;

// pi-ai の Google の変換は API が google-generative-ai のモデルとメッセージだけを扱い、
// 同じ API・提供元・モデルの assistant メッセージに限って思考の署名を残す。
// このプロバイダの応答は中身が Gemini そのものなので、API の名前だけを読み替えて渡す。
function asGoogleModel(model: Model<typeof API_ID>): Model<"google-generative-ai"> {
	return { ...model, api: "google-generative-ai" };
}

function asGoogleContext(context: TranscriptContext): TranscriptContext {
	return {
		...context,
		messages: context.messages.map((message) =>
			message.role === "assistant" && message.api === API_ID && message.provider === PROVIDER_ID
				? { ...message, api: "google-generative-ai" }
				: message,
		),
	};
}

export function buildGeminiRequest(
	model: Model<typeof API_ID>,
	context: TranscriptContext,
	selection: AntigravitySelection,
	options: SimpleStreamOptions | undefined,
): GeminiRequest {
	const googleModel = asGoogleModel(model);
	const normalized = collapseSystemMessages(context);
	const contents = convertMessages(googleModel, asGoogleContext(context));
	const initialSystem = getInitialSystemMessage(normalized.messages);
	const systemText = initialSystem ? getSystemMessageText(initialSystem) : "";
	const currentTools = getCurrentTools(normalized.messages);
	const strict = supportsGoogleStrictToolSampling(googleModel);
	const mode =
		currentTools.length > 0
			? resolveGoogleFunctionCallingMode(currentTools, options?.toolChoice, strict)
			: undefined;
	const tools = convertTools(currentTools, false, strict);
	return {
		contents,
		...(systemText === ""
			? {}
			: { systemInstruction: { role: "user", parts: [{ text: systemText }] } }),
		...(tools === undefined ? {} : { tools }),
		...(mode === undefined ? {} : { toolConfig: { functionCallingConfig: { mode } } }),
		generationConfig: {
			maxOutputTokens: clampMaxTokensToContext(
				model,
				context,
				options?.maxTokens ?? model.maxTokens,
			),
			...(options?.temperature === undefined ? {} : { temperature: options.temperature }),
			thinkingConfig: { includeThoughts: true, thinkingLevel: selection.thinkingLevel },
		},
	};
}

// 元の要求からは、認証と Cloud Code Assist の会計に要る包みの項目だけを残す。
// 生成の中身（履歴・システムプロンプト・ツール・生成設定）は Luna のものだけにする。
export function buildUpstreamBody(cli: CliGenerationRequest, gemini: GeminiRequest): string {
	return JSON.stringify({
		project: cli.project,
		requestId: cli.requestId,
		model: cli.model,
		userAgent: cli.userAgent,
		requestType: cli.requestType,
		request: { ...gemini, sessionId: cli.request.sessionId, labels: cli.request.labels },
	});
}
