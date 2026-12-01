import type { StatusLabel } from "../labels/status-labels";

type StatusBadgeProps = Readonly<{
	status: StatusLabel;
	// 実行中の状態で印を点滅させ、動いていることが一目で分かるようにする。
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

// 状態の表示で、作業中（busy）なら点滅させる。
export function PhaseBadge({ status }: Readonly<{ status: StatusLabel }>) {
	return <StatusBadge status={status} pulse={status.tone === "busy"} />;
}
