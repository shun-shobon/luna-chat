import { Buffer } from "node:buffer";

// 文字列の < は UTF-16 のコード単位で比べ、サロゲートペアの文字の並びがコードポイント順とずれる。
// UTF-8 のバイト列の辞書順はコードポイント順と一致するため、それで比べる。
export function compareCodePoints(left: string, right: string): number {
	return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}
