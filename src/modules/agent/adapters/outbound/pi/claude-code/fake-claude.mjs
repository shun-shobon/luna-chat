#!/usr/bin/env node
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

await import(pathToFileURL(join(dirname(process.argv[1]), "claude-body.mjs")).href);
