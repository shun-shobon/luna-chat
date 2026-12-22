import type { ReactNode } from "react";

type KpiTileProps = Readonly<{
	label: string;
	value: ReactNode;
	sub?: ReactNode;
}>;

export function KpiTile({ label, value, sub }: KpiTileProps) {
	return (
		<div className="kpi">
			<div className="kpi-label">{label}</div>
			<div className="kpi-value">{value}</div>
			<div className="kpi-sub">{sub}</div>
		</div>
	);
}
