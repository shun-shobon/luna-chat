import type { BreakdownField } from "./usage-breakdown";

const OPTIONS = [
	{ field: "token", label: "トークン種別" },
	{ field: "kind", label: "セッション種類" },
	{ field: "model", label: "モデル" },
] as const satisfies readonly { field: BreakdownField; label: string }[];

type UsageBreakdownSwitchProps = Readonly<{
	field: BreakdownField;
	onChange: (field: BreakdownField) => void;
}>;

export function UsageBreakdownSwitch({ field, onChange }: UsageBreakdownSwitchProps) {
	return (
		<fieldset className="usage-breakdown">
			<legend>内訳</legend>
			{OPTIONS.map((option) => (
				<button
					key={option.field}
					type="button"
					aria-pressed={option.field === field}
					onClick={() => {
						onChange(option.field);
					}}
				>
					{option.label}
				</button>
			))}
		</fieldset>
	);
}
