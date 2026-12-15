import { configDefaults, defineConfig } from "vitest/config";

// vi.mock の差し替えは、それを読み込んだモジュールごとワーカーに残る。差し替えるファイルだけをファイルごとに分離して走らせる。
const MOCKING_TESTS = "src/**/*.integration.test.ts";

export default defineConfig({
	test: {
		projects: [
			{
				extends: true,
				test: {
					name: "unit",
					isolate: false,
					exclude: [...configDefaults.exclude, MOCKING_TESTS],
				},
			},
			{
				extends: true,
				test: {
					name: "integration",
					include: [MOCKING_TESTS],
				},
			},
		],
	},
});
