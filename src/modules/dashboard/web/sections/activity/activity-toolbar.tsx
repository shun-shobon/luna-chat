import type { ActivityFilter, LevelFilter } from "./activity-filter";

const LEVEL_OPTIONS = [
	{ value: "all", label: "すべて" },
	{ value: "warn", label: "警告以上" },
	{ value: "error", label: "エラーのみ" },
] as const satisfies readonly { value: LevelFilter; label: string }[];

function parseLevel(value: string): LevelFilter {
	const option = LEVEL_OPTIONS.find((candidate) => candidate.value === value);
	if (option === undefined) {
		throw new Error(`Unknown level filter: ${value}.`);
	}
	return option.value;
}

type ActivityToolbarProps = Readonly<{
	filter: ActivityFilter;
	sessionName: string | null;
	onLevelChange: (level: LevelFilter) => void;
	onTextChange: (text: string) => void;
	onClearSession: () => void;
}>;

export function ActivityToolbar(props: ActivityToolbarProps) {
	const { filter, sessionName } = props;

	return (
		<span className="toolbar">
			{sessionName == null ? null : (
				<span className="chip">
					{sessionName}
					<button type="button" aria-label="絞り込みを解除" onClick={props.onClearSession}>
						×
					</button>
				</span>
			)}

			<select
				aria-label="レベル"
				value={filter.level}
				onChange={(event) => {
					props.onLevelChange(parseLevel(event.target.value));
				}}
			>
				{LEVEL_OPTIONS.map((option) => (
					<option key={option.value} value={option.value}>
						{option.label}
					</option>
				))}
			</select>

			<input
				type="search"
				placeholder="絞り込み（本文・会話名・ID）"
				aria-label="絞り込み"
				value={filter.text}
				onChange={(event) => {
					props.onTextChange(event.target.value);
				}}
			/>
		</span>
	);
}
