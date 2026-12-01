import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";

import { createDashboardQueryClient } from "./api/query-client";
import { DashboardPage } from "./dashboard-page";

export function App() {
	const [queryClient] = useState(createDashboardQueryClient);

	return (
		<QueryClientProvider client={queryClient}>
			<DashboardPage />
		</QueryClientProvider>
	);
}
