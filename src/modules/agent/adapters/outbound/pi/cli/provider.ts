import type {
	Api,
	Model,
	Provider,
	SimpleStreamOptions,
	TranscriptContext,
} from "@earendil-works/pi-ai";

export type PrepareRequest = (
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions,
) => void;

export type CliProvider<TApi extends Api> = Readonly<{
	provider: Provider<TApi>;
	prepareRequest: PrepareRequest;
}>;
