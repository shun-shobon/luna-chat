import { useSyncExternalStore } from "react";

import { tabFromHash, tabHref } from "./tab";
import type { TabId } from "./tab";

function subscribe(listener: () => void): () => void {
	window.addEventListener("hashchange", listener);
	return () => {
		window.removeEventListener("hashchange", listener);
	};
}

function readTab(): TabId {
	return tabFromHash(window.location.hash);
}

// 開いているタブはURLに持たせ、再読み込みや「戻る」の後も同じタブを見せる。
export function useTab(): TabId {
	return useSyncExternalStore(subscribe, readTab);
}

export function openTab(tab: TabId): void {
	window.location.hash = tabHref(tab);
}
