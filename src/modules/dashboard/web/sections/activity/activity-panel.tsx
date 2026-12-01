import { useEffect, useRef, useState } from "react";

import type { ActivityRecord } from "../../api/snapshot-types";
import { EmptyState } from "../../components/empty-state";
import { Panel } from "../../components/panel";
import { sessionLabel } from "../../labels/session-label";
import { ActivityEntry } from "./activity-entry";
import { filterActivity } from "./activity-filter";
import type { LevelFilter } from "./activity-filter";
import { ActivityToolbar } from "./activity-toolbar";

// サーバーは最大500件を返すが、一度に描く量を抑えるため新しい方から200件だけ表示する。
const DISPLAY_LIMIT = 200;

type ActivityPanelProps = Readonly<{
	records: readonly ActivityRecord[];
	// 会話セッションのカードから選ばれたセッション。null なら絞り込まない。
	sessionKey: string | null;
	onSessionKeyChange: (sessionKey: string | null) => void;
}>;

export function ActivityPanel({ records, sessionKey, onSessionKeyChange }: ActivityPanelProps) {
	const [level, setLevel] = useState<LevelFilter>("all");
	const [text, setText] = useState("");
	const listRef = useRef<HTMLDivElement>(null);

	// 会話セッションのカードから絞り込んだときは、この一覧までスクロールする。
	useEffect(() => {
		if (sessionKey != null) {
			listRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
		}
	}, [sessionKey]);

	const filter = { level, text, sessionKey };
	const matched = filterActivity(records, filter);
	const visible = matched.slice(0, DISPLAY_LIMIT);
	const sessionName = sessionKey == null ? null : sessionLabel(sessionKey, null);

	const toolbar = (
		<ActivityToolbar
			filter={filter}
			sessionName={sessionName}
			onLevelChange={setLevel}
			onTextChange={setText}
			onClearSession={() => {
				onSessionKeyChange(null);
			}}
		/>
	);

	return (
		<Panel
			title="最近の出来事"
			count={`${String(matched.length)} / ${String(records.length)}件`}
			toolbar={toolbar}
			wide
		>
			<div ref={listRef}>
				{visible.length === 0 ? <EmptyState message="該当する出来事はありません" /> : null}
				{visible.map((record) => (
					<ActivityEntry key={record.seq} record={record} />
				))}
			</div>
		</Panel>
	);
}
