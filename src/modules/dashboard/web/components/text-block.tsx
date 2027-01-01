import type { ReactNode } from "react";

export function TextBlock({ children }: Readonly<{ children: ReactNode }>) {
	return <div className="block">{children}</div>;
}

export function CodeBlock({ text }: Readonly<{ text: string }>) {
	return <div className="block code">{text}</div>;
}

export function SubLabel({ children }: Readonly<{ children: ReactNode }>) {
	return <div className="sublabel">{children}</div>;
}
