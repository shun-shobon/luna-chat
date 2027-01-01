import { z } from "zod";

import { jsonObjectSchema } from "../../../shared/json";
import type { JsonObject } from "../../../shared/json";
import type { HomeAssistantServiceCall } from "../ports/home-assistant-api-port";

export const domainSchema = z.string().regex(/^[a-z0-9_]+$/u);
export const entityIdSchema = z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+$/u);

export const serviceCallSchema = z.strictObject({
	domain: domainSchema,
	service: domainSchema,
	entity_id: z.union([entityIdSchema, z.array(entityIdSchema).min(1)]).optional(),
	// jsonObjectSchema は自分を参照するJSON Schemaになり、Geminiがツールの定義ごと拒否する。値の検証は toServiceCall で行う。
	data: z.record(z.string(), z.unknown()).optional(),
});

type ServiceCallInput = z.infer<typeof serviceCallSchema>;

export function toServiceCall(
	input: ServiceCallInput,
	returnResponse: boolean,
): HomeAssistantServiceCall {
	const data: JsonObject = {
		...(input.data === undefined ? {} : jsonObjectSchema.parse(input.data)),
		...(input.entity_id === undefined ? {} : { entity_id: input.entity_id }),
	};
	return { domain: input.domain, service: input.service, data, returnResponse };
}
