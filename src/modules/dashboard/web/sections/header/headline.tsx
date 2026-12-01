import type { Snapshot } from "../../api/snapshot-types";
import { Remaining } from "../../components/time-text";
import { describeCurrentActivity } from "./headline-text";

export function Headline({ snapshot }: Readonly<{ snapshot: Snapshot }>) {
	const nextHeartbeat = snapshot.automation.heartbeat.nextFireAt;

	return (
		<div className="headline">
			{describeCurrentActivity(snapshot)}
			{nextHeartbeat == null ? null : (
				<span className="sublabel">
					{"　次のハートビートは "}
					<Remaining until={nextHeartbeat} />
				</span>
			)}
		</div>
	);
}

// 最初のスナップショットが届くまでの表示。
export function PendingHeadline({ error }: Readonly<{ error: Error | null }>) {
	if (error == null) {
		return <div className="headline">状態を読み込んでいます…</div>;
	}

	return <div className="headline">{`状態を取得できません: ${error.message}`}</div>;
}
