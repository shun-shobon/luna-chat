// 分かれて届く出力を行に分ける。長すぎる行は、溜め込まずに次の改行まで捨てる。
export class LineSplitter {
	#buffer = "";
	#discarding = false;

	constructor(
		private readonly input: Readonly<{
			maxLength: number;
			onLine(line: string): void;
			onOversizedLine(): void;
		}>,
	) {}

	write(chunk: string): void {
		const parts = chunk.split("\n");
		const rest = parts.pop() ?? "";
		for (const part of parts) {
			this.#append(part);
			this.#endLine();
		}
		this.#append(rest);
	}

	// 最後の行は改行がなくても渡す。
	end(): void {
		this.#endLine();
	}

	#append(text: string): void {
		if (this.#discarding) return;
		if (this.#buffer.length + text.length <= this.input.maxLength) {
			this.#buffer += text;
			return;
		}
		this.#discarding = true;
		this.#buffer = "";
		this.input.onOversizedLine();
	}

	#endLine(): void {
		const line = this.#buffer.trim();
		this.#buffer = "";
		this.#discarding = false;
		if (line !== "") this.input.onLine(line);
	}
}
