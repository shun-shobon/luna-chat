import "./styles/base.css";
import "./styles/layout.css";
import "./styles/tabs.css";
import "./styles/card.css";
import "./styles/badge.css";
import "./styles/activity.css";
import "./styles/quota.css";
import "./styles/usage.css";
import "./styles/skills.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app";

const container = document.querySelector("#root");
if (container == null) {
	throw new Error("Dashboard root element is missing.");
}

createRoot(container).render(
	<StrictMode>
		<App />
	</StrictMode>,
);
