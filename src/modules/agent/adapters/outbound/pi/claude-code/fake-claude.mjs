#!/usr/bin/env node
// テストごとの偽物の本体を、起動されたリンクと同じディレクトリから読む。
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

await import(pathToFileURL(join(dirname(process.argv[1]), "claude-body.mjs")).href);
