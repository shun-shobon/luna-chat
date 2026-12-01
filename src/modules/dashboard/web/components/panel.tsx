import type { ReactNode } from "react";

type PanelProps = Readonly<{
	title: string;
	count?: string | undefined;
	toolbar?: ReactNode;
	wide?: boolean;
	children: ReactNode;
}>;

export function Panel({ title, count, toolbar, wide = false, children }: PanelProps) {
	const className = wide ? "panel wide" : "panel";

	return (
		<section className={className}>
			<h2>
				{title}
				{count === undefined ? null : <span className="count">{count}</span>}
				{toolbar}
			</h2>
			{children}
		</section>
	);
}
