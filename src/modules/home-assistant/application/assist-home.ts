import { jsonObjectSchema } from "../../../shared/json";
import type { AssistHomeState } from "../domain/assist-request";
import { formatHome } from "../domain/home-overview";
import type { HomeAssistantState } from "../domain/state-change";
import type {
	HomeAssistantRegistryPort,
	HomeAssistantRestPort,
} from "../ports/home-assistant-api-port";

// 途中で止める相手がいない読み取り。長さは接続側の時間切れで抑える。
const NEVER_ABORTED = new AbortController().signal;

// HAで「音声アシスタントに公開」したエンティティを、声で使う家の一覧として読む。
export class AssistHome {
	constructor(
		private readonly ports: Readonly<{
			rest: Pick<HomeAssistantRestPort, "listServices" | "listStates">;
			registry: Pick<HomeAssistantRegistryPort, "entityPlacements" | "exposedEntityIds">;
		}>,
	) {}

	async describe(): Promise<string> {
		const [states, placements, services] = await Promise.all([
			this.#exposedStates(),
			this.ports.registry.entityPlacements(),
			this.ports.rest.listServices(NEVER_ABORTED),
		]);
		return formatHome(states, placements, services);
	}

	async states(): Promise<readonly AssistHomeState[]> {
		const states = await this.#exposedStates();
		return states.map((state) => ({
			entity_id: state.entityId,
			state: state.state,
			attributes: jsonObjectSchema.parse(state.attributes),
		}));
	}

	async #exposedStates(): Promise<readonly HomeAssistantState[]> {
		const [states, exposed] = await Promise.all([
			this.ports.rest.listStates(NEVER_ABORTED),
			this.ports.registry.exposedEntityIds(),
		]);
		return states.filter((state) => exposed.has(state.entityId));
	}
}
