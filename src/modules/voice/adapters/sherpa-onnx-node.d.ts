// sherpa-onnx-node は型定義を同梱しないため、使う範囲だけを宣言する。
declare module "sherpa-onnx-node" {
	type VadConfig = Readonly<{
		sileroVad: Readonly<{
			model: string;
			threshold: number;
			minSilenceDuration: number;
			minSpeechDuration: number;
			maxSpeechDuration: number;
			windowSize: number;
		}>;
		sampleRate: number;
		numThreads: number;
		provider: "cpu";
		debug: number;
	}>;

	class Vad {
		constructor(config: VadConfig, bufferSizeInSeconds: number);
		acceptWaveform(samples: Float32Array): void;
		isEmpty(): boolean;
		isDetected(): boolean;
		front(enableExternalBuffer: boolean): unknown;
		pop(): void;
		flush(): void;
		reset(): void;
	}

	const sherpa: Readonly<{ Vad: typeof Vad }>;
	export default sherpa;
	export type { Vad };
}
