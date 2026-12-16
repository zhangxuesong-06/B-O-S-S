/**
 * T25 内部验证包（未签名 ZIP）。
 *
 * 打包内容：`dist/`、`boss-host.exe`、`boss.cmd` 启动器、私有 Node 24、
 * MinGit、许可证与哈希清单。
 *
 * 第三方二进制来源：
 * - 私有 Node：默认取当前解释器（`process.execPath`），也可 `--node` 指定。
 * - MinGit：默认用 `vendor/mingit`（由 tools/fetch-mingit.mjs 下载并校验），
 *   也可 `--mingit` 指定目录。
 *
 * 任一项无法取得时，清单如实写 `missing` 并在 `warnings` 里说明，
 * 不假装已包含。
 *
 * 用法：
 *   node tools/package-internal.mjs [--out dist-package/boss-<version>.zip]
 *     [--node <node.exe>] [--mingit <dir>]
 */

import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { contractEvidence } from "./package-evidence.mjs";

const option = (name, fallback = undefined) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
};

const version = JSON.parse(await readFile("package.json", "utf8")).version;
const out = path.resolve(
  option("--out", path.join("dist-package", `boss-${version}-internal.zip`)),
);
// 默认用当前解释器作私有 Node，避免依赖调用方传参。
const nodeBinary = option("--node", process.execPath);
const minGitDir = option("--mingit", "vendor/mingit");
const stage = path.resolve(
  `.package-stage-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
);

const sha256File = async (file) =>
  createHash("sha256").update(await readFile(file)).digest("hex");

const walk = async (dir, base = dir) => {
  const entries = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) entries.push(...(await walk(full, base)));
    else entries.push(path.relative(base, full));
  }
  return entries;
};

await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });

// 0. 运行时资产预检：tsc 不复制 templates/*.json 与 schema *.sql，缺了包内
//    第一条 `task create` 就会报 `planning templates not found`。
execFileSync(process.execPath, ["tools/copy-assets.mjs", "--check"], {
  stdio: "inherit",
});

// 1. 编译产物与原生宿主。
await cp("dist", path.join(stage, "dist"), { recursive: true });
await cp("package.json", path.join(stage, "package.json"));
await cp("WORKLOG.md", path.join(stage, "WORKLOG.md"));
// 安装入口与说明：解压后双击根目录 Install.cmd，GUI 从 tools/ 取。
await cp("docs/INSTALL.md", path.join(stage, "INSTALL.md"));
await cp("installer/Install.cmd", path.join(stage, "Install.cmd"));
await mkdir(path.join(stage, "tools"), { recursive: true });
await cp("installer/install-gui.ps1", path.join(stage, "tools", "install-gui.ps1"));
await cp("installer/install.ps1", path.join(stage, "tools", "install.ps1"));
// T26 验收手册与机械自检随包，独立环境不用回开发机取文件。
await cp("docs/t26-runbook.md", path.join(stage, "T26-RUNBOOK.md"));
await cp("tools/t26-selfcheck.mjs", path.join(stage, "t26-selfcheck.mjs"));
await cp("tools/t26-evidence.mjs", path.join(stage, "t26-evidence.mjs"));
await cp(
  "test/fixtures/windows-acceptance.json",
  path.join(stage, "acceptance-template.json"),
);

const hostSource = [
  "native/win/host/build/boss-host.exe",
  "native/win/host/build/Release/boss-host.exe",
].find((candidate) => existsSync(candidate));
if (!hostSource) throw new Error("boss-host.exe not built; run the native build first");
await cp(hostSource, path.join(stage, "boss-host.exe"));

// ConPTY 终端宿主辅助进程（Task 7）：放在包根，dist/terminal/conpty.js 的
// 候选路径会在包根找到它。
const conptySource = [
  "native/win/conpty/build/boss-conpty.exe",
  "native/win/conpty/build/Release/boss-conpty.exe",
].find((candidate) => existsSync(candidate));
if (!conptySource) {
  throw new Error("boss-conpty.exe not built; run native/win/conpty/build.cmd");
}
await cp(conptySource, path.join(stage, "boss-conpty.exe"));

// 2. 启动器：用相对路径调用私有 Node。
await writeFile(
  path.join(stage, "boss.cmd"),
  [
    "@echo off",
    "setlocal",
    'set "BOSS_HOME=%~dp0"',
    'if exist "%BOSS_HOME%node\\node.exe" (',
    '  set "BOSS_NODE=%BOSS_HOME%node\\node.exe"',
    ") else (",
    "  set \"BOSS_NODE=node\"",
    ")",
    '"%BOSS_NODE%" "%BOSS_HOME%dist\\cli\\main.js" %*',
    "exit /b %errorlevel%",
    "",
  ].join("\r\n"),
  "utf8",
);

// 3. 私有 Node 与 MinGit：缺失时如实记录，不假装包含。
const optional = {};
const warnings = [];
if (nodeBinary && existsSync(nodeBinary)) {
  await mkdir(path.join(stage, "node"), { recursive: true });
  await cp(nodeBinary, path.join(stage, "node", "node.exe"));
  // Node 从自身目录加载 VC 运行库；根目录同时留一份，便于诊断。
  for (const dll of ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll"]) {
    const source = path.join("vendor", "vcruntime", dll);
    if (existsSync(source)) {
      await cp(source, path.join(stage, dll));
      await cp(source, path.join(stage, "node", dll));
    }
  }
  optional.node = "bundled";
} else {
  optional.node = "missing";
  warnings.push(`private node missing: ${nodeBinary ?? "(none)"}`);
}
if (minGitDir && existsSync(minGitDir)) {
  const gitExe = path.join(minGitDir, "cmd", "git.exe");
  if (!existsSync(gitExe)) {
    throw new Error(`MinGit directory has no cmd/git.exe: ${minGitDir}`);
  }
  await cp(minGitDir, path.join(stage, "mingit"), { recursive: true });
  optional.mingit = "bundled";
  optional.mingitVersion = execFileSync(gitExe, ["--version"], {
    encoding: "utf8",
  }).trim();
} else {
  optional.mingit = "missing";
  warnings.push(
    `MinGit missing: ${minGitDir ?? "(none)"}; run tools/fetch-mingit.mjs`,
  );
}

// 4. 许可证说明：只登记本仓库自身许可与第三方清单位置。
await writeFile(
  path.join(stage, "LICENSES.md"),
  [
    "# 许可证",
    "",
    "本包为未签名的内部验证包，不对外分发。",
    "",
    "- B-O-S-S 自身代码：内部使用，未授予再分发许可。",
    "- `node/`（如包含）：Node.js，MIT 及其依赖许可，见 Node 发行版 LICENSE。",
    "- `mingit/`（如包含）：MinGit（git-for-windows 精简发行版），GPL-2.0，见 `mingit/LICENSE.txt`。",
    "",
  ].join("\n"),
  "utf8",
);

// 5. 哈希清单：逐个文件 sha256 + 字节数。
// 契约版本与终端宿主版本一并写进清单：证据要锁定它属于哪一版协议（Task 9）。
const evidence = await contractEvidence(path.resolve("dist"));
const files = (await walk(stage)).sort();
const manifest = {
  name: "b-o-s-s",
  version,
  kind: "internal-verification",
  signed: false,
  createdAt: new Date().toISOString(),
  nodeVersion: process.version,
  ...evidence,
  optional,
  warnings,
  files: [],
};
for (const relative of files) {
  const full = path.join(stage, relative);
  manifest.files.push({
    path: relative.replace(/\\/g, "/"),
    bytes: (await stat(full)).size,
    sha256: await sha256File(full),
  });
}
await writeFile(
  path.join(stage, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  "utf8",
);

// 6. 压缩：优先 PowerShell Compress-Archive（Windows 自带）。
//    两个打包用例可能并行跑；先取一个简单文件锁，避免 PowerShell 同时
//    写 90 MB 压缩包时互相拖慢甚至失败。
const lock = path.resolve(".package.lock");
const lockWait = async (deadline) => {
  try {
    await writeFile(lock, String(process.pid), { flag: "wx" });
    return true;
  } catch {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 500));
    return lockWait(deadline);
  }
};
const locked = await lockWait(Date.now() + 5 * 60_000);
if (!locked) throw new Error(`package lock timeout: ${lock}`);
try {
  await mkdir(path.dirname(out), { recursive: true });
  await rm(out, { force: true });
  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Compress-Archive -Path '${stage}\\*' -DestinationPath '${out}' -Force`,
    ],
    { stdio: "inherit" },
  );
} finally {
  await rm(lock, { force: true });
}

const zipBytes = (await stat(out)).size;
await rm(stage, { recursive: true, force: true });

console.log(
  JSON.stringify(
    {
      out,
      bytes: zipBytes,
      files: manifest.files.length,
      contract: manifest.contract,
      terminalHost: manifest.terminalHost,
      optional,
      signed: false,
    },
    null,
    2,
  ),
);
