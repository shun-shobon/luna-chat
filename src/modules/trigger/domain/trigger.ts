import type { JsonObject } from "../../../shared/json";
import type { SessionAddress } from "../../messaging/domain/session-address";
import { includesText, matchesTextPattern } from "./text-pattern";
import type { TriggerEvent, TriggerEventType } from "./trigger-event";

type TriggerTarget = SessionAddress | Readonly<{ kind: "new" }>;

export type FieldCondition =
	| Readonly<{ kind: "equals"; values: readonly string[] }>
	| Readonly<{ kind: "contains"; values: readonly string[] }>
	| Readonly<{ kind: "matches"; values: readonly string[] }>;

type FieldConditions = Readonly<Record<string, FieldCondition>>;

export type Trigger = Readonly<{
	id: string;
	on: string;
	where: FieldConditions;
	unless: FieldConditions | undefined;
	// undefined なら、イベントを受け付けた会話へ届ける。
	to: TriggerTarget | undefined;
	memo: string;
	cooldownSeconds: number;
	once: boolean;
	expiresAt: string | null;
	onExpire: string | null;
	// triggers.toml に書かれたままの内容。書き直されたかどうかの比較に使う。
	definition: JsonObject;
}>;

type TriggerStatus = "waiting" | "done" | "expired";

export type TriggerState = Readonly<{
	id: string;
	status: TriggerStatus;
	fires: number;
	lastFiredAt: string | null;
	lastFiredBySubject: Readonly<Record<string, string>>;
	definition: JsonObject;
}>;

export type TriggerSnapshot = Readonly<{
	loadedAt: string | null;
	error: string | null;
	triggers: readonly (Omit<TriggerState, "definition" | "lastFiredBySubject"> &
		Readonly<{
			on: string;
			problem: string | null;
			memo: string;
			expiresAt: string | null;
			definition: JsonObject;
		}>)[];
}>;

export function createTriggerState(trigger: Trigger): TriggerState {
	return {
		id: trigger.id,
		status: "waiting",
		fires: 0,
		lastFiredAt: null,
		lastFiredBySubject: {},
		definition: trigger.definition,
	};
}

// イベントの種類は sources.toml で増減するため、書き間違いの trigger だけを止め、他は動かし続ける。
export function findTriggerProblem(
	trigger: Trigger,
	eventTypes: readonly TriggerEventType[],
): string | null {
	const eventType = eventTypes.find(({ type }) => type === trigger.on);
	if (eventType === undefined) {
		const known = eventTypes.map(({ type }) => type).join(", ");
		return `unknown event type ${trigger.on}; use one of ${known}`;
	}
	const unknown = [...Object.keys(trigger.where), ...Object.keys(trigger.unless ?? {})].find(
		(field) => !eventType.fields.includes(field),
	);
	if (unknown === undefined) return null;
	return `unknown field ${unknown}; use one of ${eventType.fields.join(", ")}`;
}

export function isExpired(trigger: Trigger, now: Date): boolean {
	return trigger.expiresAt != null && now.getTime() >= Date.parse(trigger.expiresAt);
}

export function isCoolingDown(trigger: Trigger, firedAt: string | undefined, now: Date): boolean {
	return (
		firedAt !== undefined && now.getTime() - Date.parse(firedAt) < trigger.cooldownSeconds * 1000
	);
}

export function subjectOf(event: TriggerEvent): string {
	return event.event.subject ?? "";
}

export function matchesTrigger(
	input: Readonly<{ trigger: Trigger; state: TriggerState; event: TriggerEvent; now: Date }>,
): boolean {
	const { trigger, state, event, now } = input;
	return (
		trigger.on === event.event.type &&
		state.status === "waiting" &&
		!isExpired(trigger, now) &&
		(trigger.to !== undefined || event.receiver !== undefined) &&
		satisfies(trigger.where, event) &&
		(trigger.unless === undefined || !satisfies(trigger.unless, event)) &&
		!isCoolingDown(trigger, state.lastFiredBySubject[subjectOf(event)], now)
	);
}

function satisfies(conditions: FieldConditions, event: TriggerEvent): boolean {
	return Object.entries(conditions).every(([field, condition]) => {
		const value = event.fields[field];
		return value != null && condition.values.some((expected) => holds(condition, value, expected));
	});
}

function holds(condition: FieldCondition, value: string, expected: string): boolean {
	switch (condition.kind) {
		case "equals":
			return value === expected;
		case "contains":
			return includesText(value, expected);
		case "matches":
			return matchesTextPattern(expected, value);
		default: {
			const unexpected: never = condition;
			throw new Error(`Unexpected condition: ${JSON.stringify(unexpected)}.`);
		}
	}
}
