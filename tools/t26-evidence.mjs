#!/usr/bin/env node
/**
 * T26 证据记录（随包附带）。
 *
 * 用法（在包根，测试根默认当前目录）：
 *   node t26-evidence.mjs --id 12 --status pass --note "越界写入 0 次…" \
 *     --zip ..\boss-0.1.0-internal.zip [--root <测试根>] [--replay] [--test-only]
 *
 * 每条证据写入 <测试根>\T26\<id>\report.json。默认 live: true；
 * --replay 或 --test-only 会如实标为不可用的证据来源。
 *
 * 架构验收行（Task 9）用字符串 id，写入 <测试根>\ARCH\<id>\report.json：
 *   node t26-evidence.mjs --id snapshot-reload --status pass --zip ... [--root ...]
 * 可用 id：snapshot-reload、command-authorization、
 * structured-and-terminal-panes、manual-takeover。
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(name);
  return index >= 0 && index + 1 < argv.length ? argv[index + 1] : fallback;
};

const ARCHITECTURE_IDS = [
  "snapshot-reload",
  "command-authorization",
  "structured-and-terminal-panes",
  "manual-takeover",
];
const idArg = option("--id", "0");
const numericId = Number(idArg);
const numeric =
  /^\d+$/.test(idArg) &&
  Number.isInteger(numericId) &&
  numericId >= 1 &&
  numericId <= 16;
const architecture = ARCHITECTURE_IDS.includes(idArg);
if (!numeric && !architecture) {
  console.error(
    `usage: node t26-evidence.mjs --id <1-16|${ARCHITECTURE_IDS.join("|")}> --status pass|fail|blocked --zip <zip> [--note text]`,
  );
  process.exit(2);
}
const status = option("--status", "blocked");
if (!["pass", "fail", "blocked"].includes(status)) {
  console.error(`invalid --status: ${status}`);
  process.exit(2);
}
const zip = option("--zip");
if (!zip || !existsSync(zip)) {
  console.error("--zip <boss zip> is required");
  process.exit(2);
}
const root = path.resolve(option("--root", process.cwd()));
const buildHash = createHash("sha256").update(await readFile(zip)).digest("hex");
const replay = argv.includes("--replay");
const testOnly = argv.includes("--test-only");

const report = {
  live: !replay && !testOnly,
  status,
  buildHash,
  testOnly,
  ...(replay ? { mode: "replay" } : {}),
  recordedAt: new Date().toISOString(),
  note: option("--note", ""),
};
const dir = numeric
  ? path.join(root, "T26", String(numericId))
  : path.join(root, "ARCH", idArg);
await mkdir(dir, { recursive: true });
const out = path.join(dir, "report.json");
await writeFile(out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify({ out, ...report }, null, 2));
