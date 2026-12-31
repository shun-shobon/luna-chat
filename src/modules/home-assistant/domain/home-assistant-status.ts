export type HomeAssistantConnectionPhase = "connecting" | "connected" | "waiting_retry";

export type HomeAssistantConnectionStatus = Readonly<{
	phase: HomeAssistantConnectionPhase;
	phaseSince: string;
	nextRetryAt: string | null;
	lastError: Readonly<{ message: string; at: string }> | null;
}>;

export type HomeAssistantStatus = Readonly<{ connection: HomeAssistantConnectionStatus }>;
