import { tabHref, TABS } from "./tab";
import type { TabId } from "./tab";

type TabNavProps = Readonly<{
	current: TabId;
	// 名前の横に件数を出すタブ。0件なら出さない。
	counts: Readonly<Partial<Record<TabId, number>>>;
}>;

export function TabNav({ current, counts }: TabNavProps) {
	return (
		<nav className="tabs" aria-label="表示の切り替え">
			{TABS.map((tab) => {
				const count = counts[tab.id] ?? 0;

				return (
					<a
						key={tab.id}
						className="tab"
						href={tabHref(tab.id)}
						aria-current={tab.id === current ? "page" : undefined}
					>
						{tab.label}
						{count === 0 ? null : <span className="tab-count">{count}</span>}
					</a>
				);
			})}
		</nav>
	);
}
