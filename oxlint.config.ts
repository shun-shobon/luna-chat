import { shun_shobon } from "@shun-shobon/oxlint-config";

export default shun_shobon(
	{},
	{
		rules: {
			// `x == null || !x.isY()` も指摘されるが、`!x?.isY()` は strict-boolean-expressions に、`!== true` は
			// no-unnecessary-boolean-literal-compare に違反し、`?? false` では型が絞り込まれないため、直せる書き方がない
			"typescript/prefer-optional-chain": "off",
		},
		overrides: [
			{
				// test.extend で作った it も、vitest の it と同じくテストのブロックとして扱う
				files: ["**/*.test.ts"],
				rules: {
					"vitest/no-standalone-expect": [
						"error",
						{ additionalTestBlockFunctions: ["it", "it.for"] },
					],
				},
			},
			{
				// tsconfig の対象外で型情報がなく、すべての値が error 型として扱われるため
				files: ["scripts/**/*.mjs", "src/**/fake-*.{cjs,mjs}"],
				rules: {
					"typescript/no-unsafe-argument": "off",
					"typescript/no-unsafe-assignment": "off",
					"typescript/no-unsafe-call": "off",
					"typescript/no-unsafe-member-access": "off",
					"typescript/no-unsafe-return": "off",
					"typescript/strict-boolean-expressions": "off",
				},
			},
			{
				// サーバー側の use で始まる関数（テストの準備など）はReactのHookではない。
				files: ["src/**/*.ts"],
				rules: {
					"react-hooks/rules-of-hooks": "off",
				},
			},
			{
				files: ["**/src/modules/*/application/**/*.ts"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: ["**/adapters/**"],
									message: "application層からadapters層へ直接依存しないこと。",
								},
								{
									group: ["**/application/**"],
									message: "他モジュールのapplication層へ直接依存しないこと。",
								},
							],
						},
					],
				},
			},
			{
				files: ["**/src/modules/*/ports/**/*.ts"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: ["**/adapters/**"],
									message: "ports層からadapters層へ直接依存しないこと。",
								},
								{
									group: ["**/inbound/**"],
									message: "ports層からinbound層へ直接依存しないこと。",
								},
								{
									group: ["**/application/**"],
									message: "ports層からapplication層へ直接依存しないこと。",
								},
							],
						},
					],
				},
			},
			{
				files: ["**/src/modules/*/domain/**/*.ts"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: ["**/adapters/**"],
									message: "domain層からadapters層へ直接依存しないこと。",
								},
								{
									group: ["**/inbound/**"],
									message: "domain層からinbound層へ直接依存しないこと。",
								},
								{
									group: ["**/application/**"],
									message: "domain層からapplication層へ直接依存しないこと。",
								},
								{
									group: ["**/ports/**"],
									message: "domain層からports層へ直接依存しないこと。",
								},
								{
									group: ["**/web/**"],
									message: "domain層からフロントエンドへ依存しないこと。",
								},
							],
						},
					],
				},
			},
			{
				// ダッシュボードのフロントエンドはブラウザで動き、サーバーとは domain 層の型とスキーマだけを共有する。
				files: ["**/src/modules/dashboard/web/**/*.{ts,tsx}"],
				rules: {
					"react-hooks/rules-of-hooks": "error",
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								{
									group: ["**/adapters/**", "**/application/**", "**/ports/**"],
									message:
										"フロントエンドからサーバー側のレイヤーへ依存しないこと。共有できるのはdomain層だけ。",
								},
								{
									regex: "^node:",
									message: "フロントエンドはブラウザで動くため、Node.jsのAPIを使わないこと。",
								},
							],
						},
					],
				},
			},
		],
	},
);
