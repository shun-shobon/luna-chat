import { defineConfig } from "vitest/config";

// vite.config.ts はフロントエンドのビルド用で root をフロントエンドのディレクトリに変えるため、
// テストはそれを読まずにリポジトリ全体を対象にする。
export default defineConfig({});
