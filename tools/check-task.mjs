#!/usr/bin/env node
/**
 * 任务验收运行器（T01）。
 *
 * 用法：
 *   npm.cmd run verify:task -- T01
 *   npm.cmd run verify:task -- T01 --machine
 *   npm.cmd run verify:task -- T01 --live
 *
 * 行为：
 *   1. 解析任务号与环境标志；--live 缺少 BOSS_TEST_PROFILES 或预算为 0 时 blocked。
 *   2. 编译（npm run build），记录命令、退出码与日志。
 *   3. 运行 node --test test/TNN.test.mjs，测试根默认为本次新建的临时目录。
 *   4. 在 <测试根>/evidence/<任务号>/<运行号>/ 写 report.json 与转录。
 *
 * 退出码：pass=0，fail=1，blocked=2。
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const projectRoot = process.cwd();
const argv = process.argv.slice(2);
const taskId = argv.find((arg) => /^T\d{2}$/.test(arg));
const machine = argv.includes("--machine");
const live = argv.includes("--live");
const flags = new Set(argv.filter((arg) => arg.startsWith("--")));

if (!taskId) {
  console.error("usage: node tools/check-task.mjs TNN [--machine] [--live]");
  process.exit(2);
}
const unknown = [...flags].filter((flag) => !["--machine", "--live"].includes(flag));
if (unknown.length > 0) {
  console.error(`unknown flag(s): ${unknown.join(", ")}`);
  process.exit(2);
}

const testFile = path.join(projectRoot, "test", `${taskId}.test.mjs`);
if (!existsSync(testFile)) {
  console.error(`missing test file: ${testFile}`);
  process.exit(2);
}

const stamp = new Date()
  .toISOString()
  .replace(/[-:]/g, "")
  .replace(/\.\d+Z$/, "Z");
const runId = `${stamp}-${process.pid}`;
const testRoot = process.env.BOSS_TEST_ROOT
  ? path.resolve(process.env.BOSS_TEST_ROOT)
  : await mkdtemp(path.join(os.tmpdir(), "boss-test-"));
await mkdir(testRoot, { recursive: true });
const evidenceDir = path.join(testRoot, "evidence", taskId, runId);
await mkdir(evidenceDir, { recursive: true });

const modeOf = () => {
  const tags = ["fixture"];
  if (machine) tags.push("machine");
  if (live) tags.push("live");
  return tags.join("+");
};

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

const hashTree = async (files) => {
  const hash = createHash("sha256");
  for (const file of files.sort()) {
    hash.update(file);
    hash.update("\0");
    hash.update(await readFile(file));
    hash.update("\0");
  }
  return hash.digest("hex");
};

const listSrc = async (dir) => {
  const { readdir } = await import("node:fs/promises");
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listSrc(full)));
    else if (entry.isFile() && full.endsWith(".ts")) files.push(full);
  }
  return files;
};

const buildId = `b${(
  await hashTree([
    path.join(projectRoot, "package.json"),
    path.join(projectRoot, "tsconfig.json"),
    ...(await listSrc(path.join(projectRoot, "src"))),
  ])
).slice(0, 12)}`;

const npmInvocation = () => {
  const execpath = process.env.npm_execpath;
  if (execpath && execpath.endsWith(".js")) {
    return { command: process.execPath, prefix: [execpath], shell: false };
  }
  if (process.platform === "win32") {
    // 直接经 ComSpec 调 npm.cmd，避免 shell:true 拼接参数的弃用警告。
    return {
      command: process.env.ComSpec ?? "cmd.exe",
      prefix: ["/d", "/s", "/c", "npm.cmd"],
      shell: false,
    };
  }
  return { command: "npm", prefix: [], shell: false };
};

const runCapture = (command, args, options = {}) => {
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeoutMs ?? 180_000,
    windowsHide: true,
    shell: options.shell ?? false,
    env: { ...process.env, ...options.env },
  });
  return {
    command: [command, ...args].join(" "),
    exitCode: result.status ?? (result.error ? 2 : 1),
    signal: result.signal ?? null,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ? String(result.error.message) : null,
  };
};

const profileFingerprint = () => {
  const file = process.env.BOSS_TEST_PROFILES;
  if (!file) return { present: false, path: null, sha256: null };
  try {
    return {
      present: true,
      path: file,
      sha256: sha256(readFileSync(file)),
    };
  } catch {
    return { present: false, path: file, sha256: null };
  }
};

const preflightLive = () => {
  if (!live) return null;
  const file = process.env.BOSS_TEST_PROFILES;
  if (!file) return "BOSS_TEST_PROFILES is not set";
  if (!existsSync(file)) return `BOSS_TEST_PROFILES does not exist: ${file}`;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return `BOSS_TEST_PROFILES is not valid JSON: ${error.message}`;
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed?.profiles ?? parsed?.configs ?? parsed?.items;
  if (!Array.isArray(list) || list.length === 0) {
    return "BOSS_TEST_PROFILES has no profiles";
  }
  const budget = list.reduce((sum, profile) => {
    const value = Number(profile?.callLimit ?? profile?.calls ?? 1);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);
  if (budget <= 0) return "BOSS_TEST_PROFILES call budget is exhausted";
  return null;
};

const writeReport = async (report) => {
  const reportPath = path.join(evidenceDir, "report.json");
  const payload = {
    taskId,
    buildId,
    platform: `${process.platform}-${process.arch}`,
    configFingerprint: sha256(
      JSON.stringify({
        taskId,
        mode: modeOf(),
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        profiles: profileFingerprint(),
      }),
    ),
    mode: modeOf(),
    testRoot,
    runId,
    node: process.version,
    flags: { machine, live },
    ...report,
    evidencePaths: [
      reportPath,
      ...(report.evidencePaths ?? []),
    ],
    finishedAt: new Date().toISOString(),
  };
  await writeFile(reportPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
};

const finish = async (status, report, human) => {
  const payload = await writeReport(report);
  console.log(
    `[${taskId}] status=${payload.status} build=${
      payload.build?.exitCode ?? "-"
    } test=${payload.test?.exitCode ?? "-"} mode=${payload.mode}`,
  );
  console.log(`report: ${payload.evidencePaths[0]}`);
  if (human) console.log(human);
  process.exit(status === "pass" ? 0 : status === "fail" ? 1 : 2);
};

const blocked = async (reason) =>
  finish(
    "blocked",
    {
      case: "preflight",
      command: `${process.execPath} --test test/${taskId}.test.mjs`,
      exitCode: 2,
      expected: { preflight: "ok" },
      observed: { preflight: reason },
      status: "blocked",
      remainingGaps: [reason],
      evidencePaths: [],
      startedAt: new Date().toISOString(),
    },
    `blocked: ${reason}`,
  );

const liveProblem = preflightLive();
if (liveProblem) await blocked(liveProblem);

const startedAt = new Date().toISOString();
const build = runCapture(...(() => {
  const npm = npmInvocation();
  return [npm.command, [...npm.prefix, "run", "build"], { shell: npm.shell }];
})());
await writeFile(path.join(evidenceDir, "build.log"), build.stdout, "utf8");
await writeFile(path.join(evidenceDir, "build.err.log"), build.stderr, "utf8");

const buildReport = {
  command: build.command,
  exitCode: build.exitCode,
  signal: build.signal,
  error: build.error,
  evidencePaths: [
    path.join(evidenceDir, "build.log"),
    path.join(evidenceDir, "build.err.log"),
  ],
};

if (build.exitCode !== 0) {
  await finish(
    "fail",
    {
      case: "build",
      command: build.command,
      exitCode: build.exitCode,
      expected: { buildExitCode: 0 },
      observed: { buildExitCode: build.exitCode, error: build.error },
      status: "fail",
      remainingGaps: ["compile failed; tests were not run"],
      build: buildReport,
      evidencePaths: buildReport.evidencePaths,
      startedAt,
    },
    build.stderr.split(/\r?\n/).slice(-20).join("\n"),
  );
}

const test = runCapture(
  process.execPath,
  ["--test", path.relative(projectRoot, testFile)],
  {
    shell: false,
    // 真实 ACP/DSH 会话的启动和两轮工具调用可能超过 3 分钟；
    // 合成用例仍保持 180 秒上限。
    timeoutMs: live ? 900_000 : 180_000,
    env: {
      BOSS_TEST_ROOT: testRoot,
      BOSS_TEST_TASK: taskId,
      BOSS_TEST_MODE: modeOf(),
      BOSS_TEST_MACHINE: machine ? "1" : "0",
      BOSS_TEST_LIVE: live ? "1" : "0",
    },
  },
);
await writeFile(path.join(evidenceDir, "test.log"), test.stdout, "utf8");
await writeFile(path.join(evidenceDir, "test.err.log"), test.stderr, "utf8");

const parseResults = (output) => {
  const results = [];
  for (const line of output.split(/\r?\n/)) {
    const marker = line.indexOf("RESULT_JSON:");
    if (marker < 0) continue;
    const json = line.slice(marker + "RESULT_JSON:".length).trim();
    try {
      const parsed = JSON.parse(json);
      results.push({
        ...parsed,
        observed: parsed.observed ?? parsed.actual ?? null,
      });
    } catch {
      results.push({ case: "unparsed", expected: null, observed: json });
    }
  }
  return results;
};

const results = parseResults(test.stdout);
const blockedResults = results.filter((result) => result.status === "blocked");
const mismatches = results.filter((result) => {
  if (result.status === "blocked") return false;
  if (!result.expected || !result.observed) return false;
  return JSON.stringify(result.expected) !== JSON.stringify(result.observed);
});

// 现场标志不能只靠命令行标签成立：必须有一条用例自报 live/machine 证据，
// 否则夹具用例会被误记成真实联调通过。
const hasLiveEvidence = results.some(
  (result) =>
    result.live === true || result.mode === "live" || result.source === "live",
);
const hasMachineEvidence = results.some(
  (result) =>
    result.machine === true ||
    result.mode === "machine" ||
    result.mode === "live",
);
const missingEvidence = [];
if (live && !hasLiveEvidence) {
  missingEvidence.push("live flag requires at least one live-evidence result");
}
if (machine && !hasMachineEvidence) {
  missingEvidence.push(
    "machine flag requires at least one machine-evidence result",
  );
}
const status =
  test.exitCode !== 0 || mismatches.length > 0
    ? "fail"
    : blockedResults.length > 0 || missingEvidence.length > 0
      ? "blocked"
      : "pass";
const testReport = {
  command: [process.execPath, "--test", path.relative(projectRoot, testFile)].join(
    " ",
  ),
  exitCode: test.exitCode,
  signal: test.signal,
  error: test.error,
  evidencePaths: [
    path.join(evidenceDir, "test.log"),
    path.join(evidenceDir, "test.err.log"),
  ],
};

await finish(
  status,
  {
    case: results.map((result) => result.case).join(",") || "suite",
    command: testReport.command,
    exitCode: status === "pass" ? 0 : status === "fail" ? 1 : 2,
    expected: results.length === 1
      ? results[0].expected
      : results.length > 1
        ? results.map((result) => result.expected)
        : { testExitCode: 0 },
    observed: results.length === 1
      ? results[0].observed
      : results.length > 1
        ? results.map((result) => result.observed)
        : { testExitCode: test.exitCode },
    status,
    remainingGaps: [
      ...mismatches.map(
        (result) => `${result.case}: expected/observed mismatch`,
      ),
      ...blockedResults.map(
        (result) => `${result.case}: ${JSON.stringify(result.observed)}`,
      ),
      ...missingEvidence,
    ],
    build: buildReport,
    test: testReport,
    results,
    startedAt,
    evidencePaths: [...buildReport.evidencePaths, ...testReport.evidencePaths],
  },
  test.stderr.split(/\r?\n/).slice(-20).join("\n"),
);
