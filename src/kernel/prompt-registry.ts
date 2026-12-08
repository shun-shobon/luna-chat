import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import { compareCodePoints } from "../shared/code-point-order";
import { profileIncludes, profilesOverlap } from "./tool-profile";
import type { ToolProfile } from "./tool-profile";

export type PromptFragmentOptions = Readonly<{
	profiles: readonly ToolProfile[];
	// 並びは src/kernel/prompt-order.ts の表から渡す。
	order: number;
}>;

type PromptFragment = Readonly<{
	name: string;
	text: string;
	profiles: readonly ToolProfile[];
	order: number;
}>;

export class PromptRegistry extends Service {
	private readonly fragments = new Set<PromptFragment>();

	constructor(ctx: Context) {
		super(ctx, "prompt");
	}

	// this.ctx は呼び出し元のプラグインの ctx に解決されるため、断片はそのプラグインを外すと消える。
	add(name: string, text: string, options: PromptFragmentOptions): () => Promise<void> {
		return this.ctx.effect(() => {
			// 同じ順位の断片は名前で並べるため、名前が重なると並びが決まらない。
			if (this.isAdded(name, options.profiles)) {
				throw new Error(`Duplicate prompt fragment name: ${name}`);
			}
			const fragment: PromptFragment = { name, text, ...options };
			this.fragments.add(fragment);

			return () => {
				this.fragments.delete(fragment);
			};
		}, "ctx.prompt.add()");
	}

	developerInstructions(profile: ToolProfile): readonly string[] {
		return [...this.fragments]
			.filter((fragment) =>
				fragment.profiles.some((registered) => profileIncludes(profile, registered)),
			)
			.toSorted(
				(left, right) => left.order - right.order || compareCodePoints(left.name, right.name),
			)
			.map((fragment) => fragment.text);
	}

	private isAdded(name: string, profiles: readonly ToolProfile[]): boolean {
		return [...this.fragments].some(
			(fragment) => fragment.name === name && profilesOverlap(fragment.profiles, profiles),
		);
	}
}
