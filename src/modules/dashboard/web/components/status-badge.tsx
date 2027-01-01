import type { StatusLabel } from "../labels/status-labels";

type StatusBadgeProps = Readonly<{
	status: StatusLabel;
	pulse?: boolean;
	title?: string | undefined;
}>;

export function StatusBadge({ status, pulse = false, title }: StatusBadgeProps) {
	const className = pulse ? `badge tone-${status.tone} pulse` : `badge tone-${status.tone}`;

	return (
		<span className={className} title={title}>
			{status.label}
		</span>
	);
}

export function PhaseBadge({ status }: Readonly<{ status: StatusLabel }>) {
	return <StatusBadge status={status} pulse={status.tone === "busy"} />;
}
