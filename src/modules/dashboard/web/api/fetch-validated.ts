import type { z } from "zod";

// 3秒ごとに取得するため、応答しない取得はこの時間で打ち切って失敗として表示し、次の取得に進む。
const REQUEST_TIMEOUT_MS = 10_000;

export class DashboardApiError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "DashboardApiError";
	}
}

async function readJsonBody(response: Response): Promise<unknown> {
	try {
		const body: unknown = await response.json();
		return body;
	} catch (error: unknown) {
		throw new DashboardApiError("Response is not JSON.", { cause: error });
	}
}

// API の応答は外部入力として扱い、スキーマで検証してから返す。
export async function fetchValidated<TSchema extends z.ZodType>(
	path: string,
	schema: TSchema,
	signal: AbortSignal,
): Promise<z.infer<TSchema>> {
	const response = await fetch(path, {
		cache: "no-store",
		signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
	});

	if (!response.ok) {
		throw new DashboardApiError(`HTTP ${String(response.status)}`);
	}

	const body = await readJsonBody(response);
	const result = schema.safeParse(body);

	if (!result.success) {
		throw new DashboardApiError("Invalid response.", { cause: result.error });
	}

	return result.data;
}
