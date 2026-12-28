import type { ActivityRecord, ConversationNames } from "../../api/snapshot-types";
import { MonoLine } from "../../components/card";
import { CodeBlock, SubLabel } from "../../components/text-block";
import { Clock } from "../../components/time-text";
import { formatJsonText } from "../../format/text";
import { logEventLabel } from "../../labels/log-labels";
import { contextSummary } from "./activity-filter";
import { logSnippet } from "./log-snippet";

function hasContext(record: ActivityRecord): boolean {
	return Object.keys(record.context).length > 0;
}

type ActivityEntryProps = Readonly<{ record: ActivityRecord; names: ConversationNames }>;

// 1件の出来事。閉じているときは要約を、開くと文脈・詳細・本文の全文を見せる。
export function ActivityEntry({ record, names }: ActivityEntryProps) {
	return (
		<details className="log">
			<summary>
				<span className="log-time">
					<Clock at={record.timestamp} />
				</span>
				<span className={`log-dot level-${record.level}`} />
				<div className="log-what">
					<div>
						<span className="log-name">{logEventLabel(record.event)}</span>
						<span className="log-context">{contextSummary(record, names)}</span>
					</div>
					<div className="log-snippet">{logSnippet(record)}</div>
				</div>
			</summary>

			<div className="details-body">
				<MonoLine>{`${record.event} · ${record.timestamp}`}</MonoLine>

				{hasContext(record) ? <CodeBlock text={JSON.stringify(record.context, null, 2)} /> : null}

				{record.details == null ? null : (
					<>
						<SubLabel>詳細</SubLabel>
						<CodeBlock text={formatJsonText(record.details)} />
					</>
				)}

				{record.payload == null ? null : (
					<>
						<SubLabel>本文</SubLabel>
						<CodeBlock text={formatJsonText(record.payload)} />
					</>
				)}
			</div>
		</details>
	);
}
