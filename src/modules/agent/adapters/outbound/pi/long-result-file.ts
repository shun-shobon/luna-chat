import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { AgentTool } from "../../../ports/outbound/agent-session-port";

const MAX_INLINE_CHARACTERS = 30_000;
const PREVIEW_CHARACTERS = 2_000;

export function saveLongResults(tool: AgentTool, directory: string): AgentTool {
	return {
		...tool,
		execute: async (value, signal) => {
			const result = await tool.execute(value, signal);
			if (result.isError) return result;
			return { ...result, text: await saveLongText(tool.name, result.text, directory) };
		},
	};
}

// 長ければ全文をファイルに保存し、場所と先頭だけを伝える文を返す。短ければそのまま返す。
export async function saveLongText(name: string, text: string, directory: string): Promise<string> {
	if (text.length <= MAX_INLINE_CHARACTERS) return text;
	const characters = Array.from(text).length;
	if (characters <= MAX_INLINE_CHARACTERS) return text;
	const { content, extension } = formatForFile(text);
	const filePath = path.join(directory, `${name}-${randomUUID()}.${extension}`);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	await writeFile(filePath, content);
	return [
		`Result too large (${String(characters)} characters). Full result saved to: ${filePath}`,
		"Read or search that file when you need the rest.",
		"",
		`Preview (first ${String(PREVIEW_CHARACTERS)} characters):`,
		previewText(content),
	].join("\n");
}

export function previewText(text: string): string {
	return Array.from(text).slice(0, PREVIEW_CHARACTERS).join("");
}

// 1行に詰まったJSONは read で行を指定しても rg で探しても扱いにくいため、字下げして保存する。
function formatForFile(text: string): Readonly<{ content: string; extension: "json" | "txt" }> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return { content: text, extension: "txt" };
	}
	return { content: `${JSON.stringify(parsed, null, 2)}\n`, extension: "json" };
}
