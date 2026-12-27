import { createHash } from "node:crypto";
import { createReadStream, rmSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";

import type { ImageContent } from "@earendil-works/pi-ai";
import sharp from "sharp";
import { z } from "zod";

import { writeFileAtomic } from "../../../../../shared/atomic-file";
import { hasErrorCode } from "../../../../../shared/error-code";
import type { LoggerPort } from "../../../../observability/ports/logger-port";

const WEBP_QUALITY = 80;

const storedMimeType = z.enum(["image/webp", "image/png", "image/jpeg", "image/gif"]);
type StoredMimeType = z.infer<typeof storedMimeType>;

const EXTENSIONS = {
	"image/webp": "webp",
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/gif": "gif",
} as const satisfies Record<StoredMimeType, string>;

const imageReferenceSchema = z.strictObject({
	type: z.literal("image_ref"),
	// 変換前の画像のハッシュ。同じ画像なら変換せずに保存済みと分かる。
	sha256: z.string().regex(/^[0-9a-f]{64}$/u),
	// 保存した画像の形式。
	mimeType: storedMimeType,
});
export type ImageReference = Readonly<z.infer<typeof imageReferenceSchema>>;

const imageBlockSchema = z.strictObject({
	type: z.literal("image"),
	data: z.string(),
	mimeType: z.string(),
});

const messageWithBlocksSchema = z.looseObject({ content: z.array(z.unknown()) });

const BLOB_NAME = /^(?<sha256>[0-9a-f]{64})\.(?:webp|png|jpg|gif)$/u;
const REFERENCED_SHA256 = /"sha256":"(?<sha256>[0-9a-f]{64})"/gu;

// 記録に載る画像を、記録とは別のファイルに1枚ずつ保存する。
export class TranscriptImageStore {
	readonly #root: string;
	readonly #logger: LoggerPort;

	constructor(input: { root: string; logger: LoggerPort }) {
		this.#root = input.root;
		this.#logger = input.logger;
	}

	// メッセージの画像を保存し、画像を参照に置き換えた写しを返す。
	async detach(message: unknown): Promise<unknown> {
		return await mapBlocks(message, async (block) => {
			const image = imageBlockSchema.safeParse(block);
			return image.success ? ((await this.#save(image.data)) ?? block) : block;
		});
	}

	// detach で置き換えた参照を、保存した画像に戻した写しを返す。
	async attach(message: unknown): Promise<unknown> {
		return await mapBlocks(message, async (block) => {
			const reference = imageReferenceSchema.safeParse(block);
			return reference.success ? await this.#load(reference.data) : block;
		});
	}

	// 期限より前から使われておらず、残っている記録からも参照されていない画像を消す。
	async prune(cutoffMs: number, transcriptPaths: readonly string[]): Promise<void> {
		const expired = await this.#findExpired(cutoffMs);
		if (expired.length === 0) {
			return;
		}

		const referenced = await readReferencedHashes(transcriptPaths);
		for (const blob of expired) {
			if (referenced.has(blob.sha256)) {
				continue;
			}
			// 記録を読んでいる間に同じ画像が使われていれば残す。確認と削除の間に #touch を挟ませないため、同期で行う。
			if (statSync(blob.filePath).mtimeMs < cutoffMs) {
				rmSync(blob.filePath);
			}
		}
	}

	async #save(image: ImageContent): Promise<ImageReference | undefined> {
		const mimeType = storedMimeType.safeParse(image.mimeType);
		if (!mimeType.success) {
			return undefined;
		}

		const bytes = Buffer.from(image.data, "base64");
		const sha256 = createHash("sha256").update(bytes).digest("hex");
		const saved = await this.#findSaved(sha256, mimeType.data);
		if (saved !== undefined) {
			return saved;
		}

		const encoded = await this.#encode(bytes, mimeType.data, sha256);
		const reference = { type: "image_ref", sha256, mimeType: encoded.mimeType } as const;
		const filePath = this.#filePath(reference);
		await mkdir(path.dirname(filePath), { recursive: true });
		await writeFileAtomic(filePath, encoded.bytes);
		return reference;
	}

	async #findSaved(sha256: string, mimeType: StoredMimeType): Promise<ImageReference | undefined> {
		const candidates: readonly StoredMimeType[] =
			mimeType === "image/png" ? ["image/webp", "image/png"] : [mimeType];
		for (const candidate of candidates) {
			const reference = { type: "image_ref", sha256, mimeType: candidate } as const;
			if (await this.#touch(this.#filePath(reference))) {
				return reference;
			}
		}
		return undefined;
	}

	// 使った時刻を残して prune に消されないようにする。ファイルがなければ false を返す。
	async #touch(filePath: string): Promise<boolean> {
		const now = new Date();
		try {
			await utimes(filePath, now, now);
			return true;
		} catch (error: unknown) {
			if (hasErrorCode(error, "ENOENT")) {
				return false;
			}
			throw error;
		}
	}

	// JPEG と WebP はすでに非可逆圧縮されていて、GIF はアニメーションが失われるため、PNG だけを変換する。
	async #encode(
		bytes: Buffer,
		mimeType: StoredMimeType,
		sha256: string,
	): Promise<Readonly<{ bytes: Buffer; mimeType: StoredMimeType }>> {
		if (mimeType !== "image/png") {
			return { bytes, mimeType };
		}
		try {
			const webp = await sharp(bytes).webp({ quality: WEBP_QUALITY }).toBuffer();
			return webp.length < bytes.length
				? { bytes: webp, mimeType: "image/webp" }
				: { bytes, mimeType };
		} catch (error: unknown) {
			this.#logger.warn("agent.pi.transcript_image_encode_failed", {
				error: error instanceof Error ? error.message : String(error),
				sha256,
			});
			return { bytes, mimeType };
		}
	}

	async #load(reference: ImageReference): Promise<ImageContent> {
		const bytes = await readFile(this.#filePath(reference));
		return { type: "image", data: bytes.toString("base64"), mimeType: reference.mimeType };
	}

	async #findExpired(cutoffMs: number): Promise<{ filePath: string; sha256: string }[]> {
		const expired: { filePath: string; sha256: string }[] = [];
		for (const filePath of await listFiles(this.#root)) {
			const sha256 = BLOB_NAME.exec(path.basename(filePath))?.groups?.["sha256"];
			if (sha256 !== undefined && (await stat(filePath)).mtimeMs < cutoffMs) {
				expired.push({ filePath, sha256 });
			}
		}
		return expired;
	}

	// 1つのディレクトリにファイルが集まらないよう、ハッシュの先頭2文字で256個に分ける。
	#filePath(reference: ImageReference): string {
		return path.join(
			this.#root,
			reference.sha256.slice(0, 2),
			`${reference.sha256}.${EXTENSIONS[reference.mimeType]}`,
		);
	}
}

export function hasImageBlock(message: unknown): boolean {
	const parsed = messageWithBlocksSchema.safeParse(message);
	return (
		parsed.success && parsed.data.content.some((block) => imageBlockSchema.safeParse(block).success)
	);
}

async function mapBlocks(
	message: unknown,
	convert: (block: unknown) => Promise<unknown>,
): Promise<unknown> {
	const parsed = messageWithBlocksSchema.safeParse(message);
	if (!parsed.success) {
		return message;
	}
	const content: unknown[] = [];
	for (const block of parsed.data.content) {
		content.push(await convert(block));
	}
	return { ...parsed.data, content };
}

async function readReferencedHashes(transcriptPaths: readonly string[]): Promise<Set<string>> {
	const hashes = new Set<string>();
	for (const transcriptPath of transcriptPaths) {
		const lines = createInterface({ input: createReadStream(transcriptPath, "utf8") });
		for await (const line of lines) {
			for (const match of line.matchAll(REFERENCED_SHA256)) {
				const sha256 = match.groups?.["sha256"];
				if (sha256 !== undefined) {
					hashes.add(sha256);
				}
			}
		}
	}
	return hashes;
}

async function listFiles(root: string): Promise<string[]> {
	try {
		const entries = await readdir(root, { recursive: true, withFileTypes: true });
		return entries
			.filter((entry) => entry.isFile())
			.map((entry) => path.join(entry.parentPath, entry.name));
	} catch (error: unknown) {
		if (hasErrorCode(error, "ENOENT")) {
			return [];
		}
		throw error;
	}
}
