import { Clock, Remaining } from "./time-text";

// 次回の発火を「あと◯分（12:34:56）」の形で見せる。
export function NextFire({ at }: Readonly<{ at: string }>) {
	return (
		<span>
			次回{" "}
			<b>
				<Remaining until={at} />
			</b>
			（<Clock at={at} />）
		</span>
	);
}
