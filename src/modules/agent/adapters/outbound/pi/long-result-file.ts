import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { AgentTool, AgentToolResult } from "../../../ports/outbound/agent-session-port";

const MAX_INLINE_CHARACTERS = 30_000;
const PREVIEW_CHARACTERS = 2_000;

export function saveLongResults(tool: AgentTool, directory: string): AgentTool {
	return {
		...tool,
		execute: async (value, signal) => {
			const result = await tool.execute(value, signal);
			if (result.isError || result.text.length <= MAX_INLINE_CHARACTERS) return result;
			const characters = Array.from(result.text).length;
			if (characters <= MAX_INLINE_CHARACTERS) return result;
			return await saveToFile(tool.name, result, characters, directory);
		},
	};
}

async function saveToFile(
	toolName: string,
	result: AgentToolResult,
	characters: number,
	directory: string,
): Promise<AgentToolResult> {
	const { content, extension } = formatForFile(result.text);
	const filePath = path.join(directory, `${toolName}-${randomUUID()}.${extension}`);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	await writeFile(filePath, content);
	const preview = Array.from(content).slice(0, PREVIEW_CHARACTERS).join("");
	return {
		text: [
			`Result too large (${String(characters)} characters). Full result saved to: ${filePath}`,
			"Read or search that file when you need the rest.",
			"",
			`Preview (first ${String(PREVIEW_CHARACTERS)} characters):`,
			preview,
		].join("\n"),
		images: result.images,
		isError: false,
	};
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
