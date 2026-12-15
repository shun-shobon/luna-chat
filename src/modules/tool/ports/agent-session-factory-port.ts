import type {
	AgentRunResult,
	AgentSession,
	ModelSelection,
} from "../../agent/ports/outbound/agent-session-port";
import type { ToolOrigin } from "../domain/tool";

export type OpenedAgentSession = Readonly<{ ownerId: string; session: AgentSession }>;

// 実行の種類ごとにシステムプロンプト・ツール・モデルを組み立ててセッションを開く。組み立てはコンポジションルートが担う。
export type OpenAgentSession = (
	origin: ToolOrigin,
	model?: ModelSelection,
) => Promise<OpenedAgentSession>;

// 閉じたセッションを記録から同じIDで開き直す。システムプロンプトとツールは今のものを組み立て直す。記録がなければ undefined。
export type RestoreAgentSession = (
	origin: ToolOrigin,
	sessionId: string,
	model?: ModelSelection,
) => Promise<OpenedAgentSession | undefined>;

export function describeRunFailure(
	result: Exclude<AgentRunResult, { status: "completed" }>,
): string {
	return result.status === "aborted"
		? "Agent run was aborted"
		: `${result.reason}: ${result.message}`;
}
