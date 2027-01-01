import type { Skill } from "../../api/snapshot-types";

const SESSION_LABELS = [
	["conversation", "会話"],
	["event", "イベント実行"],
	["worker", "作業エージェント"],
	["subagent", "サブエージェント"],
] as const satisfies ReadonlyArray<readonly [Skill["sessions"][number], string]>;

// 一覧に載せるセッションを絞っているskillだけに、その種類を示す。絞っていなければ null を返す。
export function sessionLimitLabel(sessions: Skill["sessions"]): string | null {
	const labels = SESSION_LABELS.filter(([session]) => sessions.includes(session)).map(
		([, label]) => label,
	);

	return labels.length === SESSION_LABELS.length ? null : `一覧は${labels.join("・")}のみ`;
}
