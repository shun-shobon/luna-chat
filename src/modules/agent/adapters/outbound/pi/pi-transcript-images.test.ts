import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";

import { createRecordingLogger } from "../../../../observability/testing/recording-logger";
import { hasImageBlock, TranscriptImageStore } from "./pi-transcript-images";

const DAY_MS = 86_400_000;
const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

describe("detach", () => {
	it("PNG を寸法を保った WebP にして、ハッシュの先頭2文字のディレクトリへ保存する", async () => {
		const { store, root } = await setup();
		const png = await createPhotoLikePng();
		const message = toolResult([{ type: "text", text: "見た" }, image(png, "image/png")]);

		const detached = await store.detach(message);

		const sha256 = sha256Of(png);
		expect(detached).toEqual(
			toolResult([
				{ type: "text", text: "見た" },
				{ type: "image_ref", sha256, mimeType: "image/webp" },
			]),
		);
		const saved = await readFile(path.join(root, sha256.slice(0, 2), `${sha256}.webp`));
		expect(saved.length).toBeLessThan(png.length);
		expect(await sharp(saved).metadata()).toMatchObject({ format: "webp", width: 64, height: 48 });
	});

	it("透過を残す", async () => {
		const { store, root } = await setup();
		const png = await createPhotoLikePng({ alpha: 0.5 });

		await store.detach(toolResult([image(png, "image/png")]));

		const sha256 = sha256Of(png);
		const saved = await readFile(path.join(root, sha256.slice(0, 2), `${sha256}.webp`));
		expect(await sharp(saved).metadata()).toMatchObject({ hasAlpha: true });
	});

	it.each([
		{ mimeType: "image/jpeg", extension: "jpg" },
		{ mimeType: "image/gif", extension: "gif" },
		{ mimeType: "image/webp", extension: "webp" },
	])("$mimeType は変換せずに保存する", async ({ mimeType, extension }) => {
		const { store, root } = await setup();
		const bytes = Buffer.from("変換しない画像");

		const detached = await store.detach(toolResult([image(bytes, mimeType)]));

		const sha256 = sha256Of(bytes);
		expect(detached).toEqual(toolResult([{ type: "image_ref", sha256, mimeType }]));
		expect(await readFile(path.join(root, sha256.slice(0, 2), `${sha256}.${extension}`))).toEqual(
			bytes,
		);
	});

	it("WebP にすると大きくなる PNG はそのまま保存する", async () => {
		const { store, root } = await setup();
		// 規則的な模様は PNG の方が小さく圧縮できる。
		const png = await createPng(
			{ width: 64, height: 48, channels: 3 },
			(_channel, index) => (index * index * 31) % 251,
		);

		const detached = await store.detach(toolResult([image(png, "image/png")]));

		const sha256 = sha256Of(png);
		expect(detached).toEqual(toolResult([{ type: "image_ref", sha256, mimeType: "image/png" }]));
		expect(await readFile(path.join(root, sha256.slice(0, 2), `${sha256}.png`))).toEqual(png);
	});

	it("変換に失敗した PNG は元のまま保存し、warn に残す", async () => {
		const { store, root, logger } = await setup();
		const broken = Buffer.from("PNG ではない");

		const detached = await store.detach(toolResult([image(broken, "image/png")]));

		const sha256 = sha256Of(broken);
		expect(detached).toEqual(toolResult([{ type: "image_ref", sha256, mimeType: "image/png" }]));
		expect(await readFile(path.join(root, sha256.slice(0, 2), `${sha256}.png`))).toEqual(broken);
		expect(logger.entries).toContainEqual({
			level: "warn",
			event: "agent.pi.transcript_image_encode_failed",
			context: {},
			details: expect.objectContaining({ sha256 }),
		});
	});

	it("対応していない形式の画像はメッセージに残す", async () => {
		const { store, root } = await setup();
		const message = toolResult([image(Buffer.from("bmp"), "image/bmp")]);

		await expect(store.detach(message)).resolves.toEqual(message);
		expect(await listBlobs(root)).toEqual([]);
	});

	it("同じ画像は1つだけ保存し、保存済みのファイルを書き直さない", async () => {
		const { store, root } = await setup();
		const png = await createPhotoLikePng();
		const message = toolResult([image(png, "image/png")]);
		const first = await store.detach(message);
		const [blob = ""] = await listBlobs(root);
		await writeFile(blob, "書き直されていない");

		const second = await store.detach(message);

		expect(second).toEqual(first);
		expect(await listBlobs(root)).toEqual([blob]);
		expect(await readFile(blob, "utf8")).toBe("書き直されていない");
	});
});

describe("attach", () => {
	it("参照を保存した画像に戻し、ほかのブロックは変えない", async () => {
		const { store } = await setup();
		const jpeg = Buffer.from("jpeg");
		const message = toolResult([{ type: "text", text: "見た" }, image(jpeg, "image/jpeg")]);

		await expect(store.attach(await store.detach(message))).resolves.toEqual(message);
	});

	it("参照先の画像がなければ例外にする", async () => {
		const { store } = await setup();
		const message = toolResult([
			{ type: "image_ref", sha256: "a".repeat(64), mimeType: "image/webp" },
		]);

		await expect(store.attach(message)).rejects.toThrow("ENOENT");
	});

	it("ハッシュの形をしていない参照は読みに行かない", async () => {
		const { store } = await setup();
		const message = toolResult([
			{ type: "image_ref", sha256: "../../secret", mimeType: "image/webp" },
		]);

		await expect(store.attach(message)).resolves.toEqual(message);
	});
});

describe("prune", () => {
	const now = Date.now();
	const cutoffMs = now - 7 * DAY_MS;
	const old = new Date(now - 8 * DAY_MS);

	it("期限を過ぎて参照もない画像だけを消す", async () => {
		const { store, root } = await setup();
		const referenced = await saveJpeg(store, "参照あり");
		const recent = await saveJpeg(store, "最近使った");
		const unused = await saveJpeg(store, "参照なし");
		const pathOf = (sha256: string) => path.join(root, sha256.slice(0, 2), `${sha256}.jpg`);
		await utimes(pathOf(referenced.sha256), old, old);
		await utimes(pathOf(unused.sha256), old, old);
		const transcript = path.join(root, "session.jsonl");
		await writeFile(
			transcript,
			`{"type":"session_open"}\n${JSON.stringify({ type: "message", message: toolResult([referenced]) })}\n`,
		);

		await store.prune(cutoffMs, [transcript]);

		expect(await listBlobs(root)).toEqual(
			[pathOf(referenced.sha256), pathOf(recent.sha256)].toSorted(),
		);
	});

	it("もう一度使った画像は期限を数え直す", async () => {
		const { store, root } = await setup();
		await saveJpeg(store, "また使う");
		const [blob = ""] = await listBlobs(root);
		await utimes(blob, old, old);
		await saveJpeg(store, "また使う");

		await store.prune(cutoffMs, []);

		expect(await listBlobs(root)).toEqual([blob]);
	});

	it("保存先と無関係なファイルは消さず、保存先がなければ何もしない", async () => {
		const { store, root } = await setup();
		await expect(store.prune(cutoffMs, [])).resolves.toBeUndefined();
		const other = path.join(root, "ab", "README.md");
		await mkdir(path.dirname(other), { recursive: true });
		await writeFile(other, "");
		await utimes(other, old, old);

		await store.prune(cutoffMs, []);

		expect(await listBlobs(root)).toEqual([other]);
	});
});

describe("hasImageBlock", () => {
	it("画像のブロックを持つメッセージだけ true にする", () => {
		expect(hasImageBlock(toolResult([image(Buffer.from("a"), "image/png")]))).toBe(true);
		expect(hasImageBlock(toolResult([{ type: "text", text: "a" }]))).toBe(false);
		expect(hasImageBlock({ role: "user", content: "a" })).toBe(false);
		expect(hasImageBlock(undefined)).toBe(false);
	});
});

async function setup() {
	const directory = await mkdtemp(path.join(tmpdir(), "pi-transcript-images-"));
	temporaryDirectories.push(directory);
	const root = path.join(directory, "blobs");
	const logger = createRecordingLogger();
	return { store: new TranscriptImageStore({ root, logger }), root, logger };
}

function toolResult(content: readonly unknown[]) {
	return { role: "toolResult", toolCallId: "call-1", content };
}

function image(bytes: Buffer, mimeType: string) {
	return { type: "image", data: bytes.toString("base64"), mimeType };
}

function sha256Of(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
}

async function saveJpeg(store: TranscriptImageStore, content: string) {
	const bytes = Buffer.from(content);
	await store.detach(toolResult([image(bytes, "image/jpeg")]));
	return { type: "image_ref", sha256: sha256Of(bytes), mimeType: "image/jpeg" };
}

// 規則的な模様だと PNG の方が小さくなるため、画素ごとに不規則な色にする。
async function createPhotoLikePng(options: { alpha?: number } = {}): Promise<Buffer> {
	const channels = options.alpha === undefined ? 3 : 4;
	let seed = 1;
	return await createPng({ width: 64, height: 48, channels }, (channel) => {
		seed = (seed * 48_271) % 2_147_483_647;
		return channel === 3 ? 255 * (options.alpha ?? 1) : seed % 256;
	});
}

async function createPng(
	size: { width: number; height: number; channels: 3 | 4 },
	valueOf: (channel: number, index: number) => number,
): Promise<Buffer> {
	const pixels = Buffer.alloc(size.width * size.height * size.channels);
	for (let index = 0; index < pixels.length; index += 1) {
		pixels[index] = valueOf(index % size.channels, index);
	}
	return await sharp(pixels, { raw: size }).png().toBuffer();
}

async function listBlobs(root: string): Promise<string[]> {
	try {
		const entries = await readdir(root, { recursive: true, withFileTypes: true });
		return entries
			.filter((entry) => entry.isFile() && !entry.name.endsWith(".jsonl"))
			.map((entry) => path.join(entry.parentPath, entry.name))
			.toSorted();
	} catch {
		// 1枚も保存していなければディレクトリもない。
		return [];
	}
}
