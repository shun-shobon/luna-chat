// 作業エージェントは、選択肢の名前 X ごとに worker:X のプロファイルでセッションを開く。
export type ToolProfile = "conversation" | "event" | "worker" | `worker:${string}`;

// worker:X のセッションは、作業エージェント全体に向けた worker の登録も受け取る。
export function profileIncludes(session: ToolProfile, registered: ToolProfile): boolean {
	if (session === registered) return true;
	return registered === "worker" && session.startsWith("worker:");
}

// 2つの登録を同時に受け取るセッションがあるか。名前の重複をこの範囲で検出する。
export function profilesOverlap(
	left: readonly ToolProfile[],
	right: readonly ToolProfile[],
): boolean {
	return left.some((leftProfile) =>
		right.some(
			(rightProfile) =>
				profileIncludes(leftProfile, rightProfile) || profileIncludes(rightProfile, leftProfile),
		),
	);
}
