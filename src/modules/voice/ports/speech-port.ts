export type VoicePcm = Readonly<{ pcm: Buffer }>;

export interface SpeechSynthesizerPort {
	synthesize(text: string): Promise<VoicePcm>;
}
