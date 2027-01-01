import { Clock, Remaining } from "./time-text";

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
