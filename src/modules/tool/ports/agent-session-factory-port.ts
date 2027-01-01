import type {
	AgentRunResult,
	AgentSession,
	ModelSelection,
} from "../../agent/ports/outbound/agent-session-port";
import type { ToolOrigin } from "../domain/tool";

export type OpenedAgentSession = Readonly<{ ownerId: string; session: AgentSession }>;

export type OpenAgentSession = (
	origin: ToolOrigin,
	model?: ModelSelection,
) => Promise<OpenedAgentSession>;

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
