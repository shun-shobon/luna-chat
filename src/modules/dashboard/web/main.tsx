import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

const container = document.querySelector("#root");
if (container == null) {
	throw new Error("Dashboard root element is missing.");
}

createRoot(container).render(
	<StrictMode>
		<h1>Luna</h1>
	</StrictMode>,
);
