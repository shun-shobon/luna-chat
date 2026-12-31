export const TABS = [
	{ id: "overview", label: "概要" },
	{ id: "workers", label: "作業" },
	{ id: "automation", label: "予定" },
	{ id: "skills", label: "スキル" },
	{ id: "usage", label: "使用量" },
	{ id: "activity", label: "出来事" },
	{ id: "environment", label: "環境" },
] as const;

export type TabId = (typeof TABS)[number]["id"];

export function tabHref(tab: TabId): string {
	return `#${tab}`;
}

// URLの # から開くタブを決める。# がない、または知らない名前なら概要を開く。
export function tabFromHash(hash: string): TabId {
	const tab = TABS.find((candidate) => tabHref(candidate.id) === hash);
	return tab?.id ?? "overview";
}
