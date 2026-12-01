import type { ReactNode } from "react";

// 改行をそのまま見せる本文の枠。Discordの本文なども通常のテキストとして入れる。
export function TextBlock({ children }: Readonly<{ children: ReactNode }>) {
	return <div className="block">{children}</div>;
}

export function CodeBlock({ text }: Readonly<{ text: string }>) {
	return <div className="block code">{text}</div>;
}

export function SubLabel({ children }: Readonly<{ children: ReactNode }>) {
	return <div className="sublabel">{children}</div>;
}
