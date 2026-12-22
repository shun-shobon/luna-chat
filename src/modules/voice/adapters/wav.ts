export type WavFormat = Readonly<{ channels: number; sampleRate: number; bits: number }>;

// 非圧縮PCMのWAVから形式とPCM部分を取り出す。
export function readPcmWav(wav: Buffer): Readonly<{ format: WavFormat; pcm: Buffer }> {
	if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
		throw new Error("not a WAV file");
	}
	let offset = 12;
	let format: WavFormat | undefined;
	while (offset + 8 <= wav.length) {
		const id = wav.toString("ascii", offset, offset + 4);
		const size = wav.readUInt32LE(offset + 4);
		const body = offset + 8;
		if (id === "fmt ") {
			format = {
				channels: wav.readUInt16LE(body + 2),
				sampleRate: wav.readUInt32LE(body + 4),
				bits: wav.readUInt16LE(body + 14),
			};
		} else if (id === "data") {
			if (format === undefined) throw new Error("WAV has no fmt chunk before its data");
			return { format, pcm: wav.subarray(body, Math.min(body + size, wav.length)) };
		}
		// チャンクは偶数バイト境界にそろえて並ぶ。
		offset = body + size + (size % 2);
	}
	throw new Error("WAV has no data chunk");
}

// 16bitモノラルを、左右に同じ値を並べたステレオにする。
export function monoToStereo(pcm: Buffer): Buffer {
	const stereo = Buffer.alloc(pcm.length * 2);
	for (let offset = 0; offset + 1 < pcm.length; offset += 2) {
		const sample = pcm.readInt16LE(offset);
		stereo.writeInt16LE(sample, offset * 2);
		stereo.writeInt16LE(sample, offset * 2 + 2);
	}
	return stereo;
}

// [-1, 1] のモノラルの音声を、16bitの非圧縮PCMのWAVにする。
export function encodeMonoWav(samples: Float32Array, sampleRate: number): Buffer<ArrayBuffer> {
	const dataSize = samples.length * 2;
	const wav = Buffer.alloc(44 + dataSize);
	wav.write("RIFF", 0, "ascii");
	wav.writeUInt32LE(36 + dataSize, 4);
	wav.write("WAVEfmt ", 8, "ascii");
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(sampleRate, 24);
	wav.writeUInt32LE(sampleRate * 2, 28);
	wav.writeUInt16LE(2, 32);
	wav.writeUInt16LE(16, 34);
	wav.write("data", 36, "ascii");
	wav.writeUInt32LE(dataSize, 40);
	for (const [index, sample] of samples.entries()) {
		const clamped = Math.max(-1, Math.min(1, sample));
		wav.writeInt16LE(Math.round(clamped * 32_767), 44 + index * 2);
	}
	return wav;
}
