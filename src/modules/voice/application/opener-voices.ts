import type { LoggerPort } from "../../observability/ports/logger-port";
import { OPENER_LINES } from "../domain/opener";
import type { Opener } from "../domain/opener";
import type { SpeechSynthesizerPort, VoicePcm } from "../ports/speech-port";

export type OpenerVoice = Readonly<{ text: string; audio: VoicePcm }>;

// ひとことの声を先に合成しておき、返事が決まった時に待たずに出せるようにする。
export class OpenerVoices {
	readonly #voices = new Map<Opener, OpenerVoice>();

	constructor(
		private readonly dependencies: Readonly<{
			synthesizer: SpeechSynthesizerPort;
			// TTS が読み方のタグを読むか。
			tags: boolean;
			logger: LoggerPort;
		}>,
	) {}

	async prepare(): Promise<void> {
		for (const opener of ["un", "hee", "uun", "sokka"] as const) {
			if (this.#voices.has(opener)) continue;
			const { text, tag } = OPENER_LINES[opener];
			try {
				const audio = await this.dependencies.synthesizer.synthesize(
					this.dependencies.tags ? tag + text : text,
				);
				this.#voices.set(opener, { text, audio });
			} catch (error: unknown) {
				this.dependencies.logger.error("voice.opener.synthesis_failed", { opener, error });
			}
		}
	}

	// まだ合成できていなければ undefined。
	get(opener: Opener): OpenerVoice | undefined {
		return this.#voices.get(opener);
	}
}
