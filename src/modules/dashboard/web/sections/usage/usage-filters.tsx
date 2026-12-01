import type { FieldSelection, SelectionOption } from "./usage-filter";
import { optionKeyOf } from "./usage-filter";

type SelectionSelectProps = Readonly<{
	label: string;
	options: readonly SelectionOption[];
	selection: FieldSelection;
	onChange: (selection: FieldSelection) => void;
}>;

function SelectionSelect({ label, options, selection, onChange }: SelectionSelectProps) {
	const handleChange = (key: string) => {
		const option = options.find((candidate) => candidate.key === key);
		if (option === undefined) {
			throw new Error(`Unknown usage filter option: ${key}.`);
		}
		onChange(option.selection);
	};

	return (
		<label>
			{label}{" "}
			<select
				value={optionKeyOf(selection)}
				onChange={(event) => {
					handleChange(event.target.value);
				}}
			>
				{options.map((option) => (
					<option key={option.key} value={option.key}>
						{option.label}
					</option>
				))}
			</select>
		</label>
	);
}

type UsageFiltersProps = Readonly<{
	modelOptions: readonly SelectionOption[];
	kindOptions: readonly SelectionOption[];
	model: FieldSelection;
	kind: FieldSelection;
	onModelChange: (selection: FieldSelection) => void;
	onKindChange: (selection: FieldSelection) => void;
}>;

export function UsageFilters(props: UsageFiltersProps) {
	return (
		<div className="usage-filters">
			<SelectionSelect
				label="モデル"
				options={props.modelOptions}
				selection={props.model}
				onChange={props.onModelChange}
			/>
			<SelectionSelect
				label="セッション種類"
				options={props.kindOptions}
				selection={props.kind}
				onChange={props.onKindChange}
			/>
		</div>
	);
}
