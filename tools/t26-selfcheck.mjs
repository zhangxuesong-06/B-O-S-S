#!/usr/bin/env node
/**
 * T26 机械自检（随包附带，不能替代附录 A 的真实场景证据）。
 *
 * 检查：清单哈希、包内 Node/MinGit、任务模板、Agent 发现、应用数据位置。
 * 用法（在包根）：
 *   node t26-selfcheck.mjs [--zip <zip>] [--project <empty dir>]
 */

import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(name);
  return index >= 0 && index + 1 < argv.length ? argv[index + 1] : fallback;
};

const packageRoot = path.dirname(path.resolve(process.argv[1]));
const zipPath = path.resolve(option("--zip", path.join(packageRoot, "..", "boss-0.1.0-internal.zip")));
const project =
  option("--project") ??
  (await mkdtemp(path.join(os.tmpdir(), "boss-t26-probe-")));
await mkdir(project, { recursive: true });

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const checks = [];
const add = (name, pass, detail) => checks.push({ name, pass, detail });

// 1. 清单与文件哈希（只检查包内文件，清单本身除外）。
const manifestPath = path.join(packageRoot, "manifest.json");
if (existsSync(manifestPath)) {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  let mismatched = [];
  for (const entry of manifest.files) {
    const file = path.join(packageRoot, entry.path);
    try {
      const data = await readFile(file);
      if (data.length !== entry.bytes || sha256(data) !== entry.sha256) {
        mismatched.push(entry.path);
      }
    } catch {
      mismatched.push(entry.path);
    }
  }
  add("manifest_hashes", mismatched.length === 0, {
    files: manifest.files.length,
    mismatched,
    signed: manifest.signed,
  });
} else {
  add("manifest_hashes", false, "manifest.json missing");
}

// 1b. 契约版本（Task 9）：清单里记的版本必须与包内代码一致——否则"这份
//     证据属于哪一版协议"就是一句没核对过的话。
try {
  const manifest = existsSync(manifestPath)
    ? JSON.parse(await readFile(manifestPath, "utf8"))
    : null;
  const contracts = await import(
    pathToFileURL(path.join(packageRoot, "dist", "core", "contracts.js")).href
  );
  const declared = manifest?.contract?.backendVersion ?? null;
  add("contract_version", declared === contracts.BACKEND_CONTRACT_VERSION, {
    manifest: manifest?.contract ?? null,
    code: contracts.BACKEND_CONTRACT_VERSION,
    terminalHost: manifest?.terminalHost ?? null,
  });
} catch (error) {
  add("contract_version", false, { error: String(error) });
}

// 2. 包内 Node 与 MinGit。
const nodeExe = path.join(packageRoot, "node", "node.exe");
add(
  "private_node",
  existsSync(nodeExe) &&
    execFileSync(nodeExe, ["--version"], { encoding: "utf8" }).trim() ===
      process.version,
  { path: nodeExe, version: process.version },
);
const gitExe = path.join(packageRoot, "mingit", "cmd", "git.exe");
add(
  "bundled_git",
  existsSync(gitExe) &&
    execFileSync(gitExe, ["--version"], { encoding: "utf8" }).includes("git version"),
  { path: gitExe },
);

// 3. 模板与 Agent 发现（真实入口）。
const boss = path.join(packageRoot, "boss.cmd");
/**
 * 调包内启动器。
 *
 * 手册要求解压到**带空格的路径**，而把 boss.cmd 当作独立参数交给
 * `cmd /c` 时，cmd 会在第一个空格处截断（本机实测：
 * `'E:\...\Boss' 不是内部或外部命令`，task_templates / agent_discovery 全红）。
 * 用 `cmd /d /s /c "<整条命令>"` 并打开 windowsVerbatimArguments：/s 会
 * 剥掉最外层引号，所以整条命令再套一层引号，boss.cmd 自己也加引号。
 */
const quoteForCmd = (value) =>
  /^[A-Za-z0-9_.:\\/=\-]+$/.test(value)
    ? value
    : `"${value.replaceAll('"', '""')}"`;
const runBoss = (args) =>
  spawnSync(
    "cmd",
    ["/d", "/s", "/c", `""${boss}" ${args.map(quoteForCmd).join(" ")}"`],
    {
      cwd: project,
      encoding: "utf8",
      timeout: 180_000,
      windowsHide: true,
      windowsVerbatimArguments: true,
      env: {
        ...process.env,
        BOSS_DATA_DIR: "",
        LOCALAPPDATA: path.join(project, "..", `selfcheck-appdata-${process.pid}`),
      },
    },
  );
const created = runBoss([
  "task",
  "create",
  "--template",
  "single-edit",
  "--goal",
  "自检",
  "--json",
]);
let graphOk = false;
try {
  graphOk = JSON.parse(created.stdout.trim()).ok === true;
} catch {
  graphOk = false;
}
add("task_templates", graphOk, {
  exitCode: created.status,
  stderr: created.stderr.slice(0, 400),
});

const listed = runBoss(["agent", "list", "--json"]);
let launchable = 0;
try {
  const parsed = JSON.parse(listed.stdout.trim());
  launchable = parsed.agents.filter((agent) => agent.launchable).length;
} catch {
  launchable = 0;
}
add("agent_discovery", listed.status === 0 && launchable > 0, {
  launchable,
  exitCode: listed.status,
});

// 4. 应用数据不落在项目里。
const projectEntries = await readdir(project);
add("project_dir_clean", !projectEntries.includes(".boss"), {
  entries: projectEntries,
});

const report = {
  generatedAt: new Date().toISOString(),
  packageRoot,
  zipPath,
  zipSha256: existsSync(zipPath) ? sha256(await readFile(zipPath)) : null,
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  checks,
  passed: checks.every((check) => check.pass),
  note: "机械自检不是附录 A 的真实场景证据；发布判定仍以 release audit 的 live 证据为准。",
};
const out = path.join(packageRoot, "selfcheck-report.json");
await writeFile(out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify({ passed: report.passed, out, checks }, null, 2));
process.exit(report.passed ? 0 : 1);
