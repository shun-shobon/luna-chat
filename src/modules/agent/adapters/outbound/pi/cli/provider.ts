import type {
	Api,
	Model,
	Provider,
	SimpleStreamOptions,
	TranscriptContext,
} from "@earendil-works/pi-ai";

// 次に context の続きを送る前に済ませられる用意を頼む。送る時と同じ options を渡す。
// 失敗しても次のリクエストが用意なしで始まり、同じ失敗を報告するため、ここでは知らせない。
export type PrepareRequest = (
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions,
) => void;

// CLIの子プロセスを通してモデルを使う提供元。起動を待たせないよう、リクエストより先に用意できる。
export type CliProvider<TApi extends Api> = Readonly<{
	provider: Provider<TApi>;
	prepareRequest: PrepareRequest;
}>;
