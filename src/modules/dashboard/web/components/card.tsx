import type { ReactNode } from "react";

export function CardList({ children }: Readonly<{ children: ReactNode }>) {
	return <div className="list">{children}</div>;
}

export function CardGrid({ children }: Readonly<{ children: ReactNode }>) {
	return <div className="grid">{children}</div>;
}

export function Card({ children }: Readonly<{ children: ReactNode }>) {
	return <div className="card">{children}</div>;
}

export function CardTop({ title, children }: Readonly<{ title: string; children?: ReactNode }>) {
	return (
		<div className="card-top">
			<span className="card-title">{title}</span>
			{children}
		</div>
	);
}

export function Facts({ children }: Readonly<{ children: ReactNode }>) {
	return <div className="facts">{children}</div>;
}

export function Fact({ label, children }: Readonly<{ label: string; children: ReactNode }>) {
	return (
		<span>
			{label} <b>{children}</b>
		</span>
	);
}

export function MonoLine({ children }: Readonly<{ children: ReactNode }>) {
	return <div className="mono">{children}</div>;
}
