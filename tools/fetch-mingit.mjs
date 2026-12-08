/**
 * 下载并校验官方 MinGit（git-for-windows 精简发行版）。
 *
 * T25 内部验证包需要自带 Git，才能在“无系统 Git”的机器上工作。
 * 本脚本只在 `vendor/mingit` 缺失或版本不符时下载；下载后校验
 * 固定 sha256，不匹配就拒绝使用。
 *
 * 用法：
 *   node tools/fetch-mingit.mjs [--force]
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const MINGIT = {
  version: "2.56.1.windows.2",
  asset: "MinGit-2.56.1.2-64-bit.zip",
  url:
    "https://github.com/git-for-windows/git/releases/download/" +
    "v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip",
  // 本机首次下载时记录的哈希；更换版本时必须同步更新。
  sha256: "e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28",
  bytes: 52686313,
};

const force = process.argv.includes("--force");
const vendor = path.resolve("vendor");
const downloadDir = path.join(vendor, "mingit-download");
const installDir = path.join(vendor, "mingit");
const zipPath = path.join(downloadDir, MINGIT.asset);
const stampPath = path.join(installDir, ".source.json");

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

const currentGood = async () => {
  if (force) return false;
  if (!existsSync(path.join(installDir, "cmd", "git.exe"))) return false;
  if (!existsSync(stampPath)) return false;
  try {
    const stamp = JSON.parse(await readFile(stampPath, "utf8"));
    return stamp.version === MINGIT.version && stamp.sha256 === MINGIT.sha256;
  } catch {
    return false;
  }
};

if (await currentGood()) {
  const version = execFileSync(path.join(installDir, "cmd", "git.exe"), [
    "--version",
  ]).toString().trim();
  console.log(JSON.stringify({ state: "present", version, dir: installDir }));
  process.exit(0);
}

await mkdir(downloadDir, { recursive: true });
let downloaded = false;
if (!existsSync(zipPath) || (await stat(zipPath)).size !== MINGIT.bytes) {
  // Git Bash 的 ssl-no-revoke 用于绕过脱机的吊销检查。
  execFileSync(
    "curl",
    ["-sS", "--ssl-no-revoke", "-L", "--retry", "3", "-o", zipPath, MINGIT.url],
    { stdio: "inherit" },
  );
  downloaded = true;
}

const buffer = await readFile(zipPath);
const digest = sha256(buffer);
if (digest !== MINGIT.sha256) {
  throw new Error(
    `MinGit hash mismatch: expected ${MINGIT.sha256}, got ${digest}. ` +
      "Refusing to bundle an unverified archive.",
  );
}

await rm(installDir, { recursive: true, force: true });
await mkdir(installDir, { recursive: true });
// 用 PowerShell 解压：Windows 自带，不依赖第三方工具。
execFileSync("powershell", [
  "-NoProfile",
  "-Command",
  `Expand-Archive -Path '${zipPath}' -DestinationPath '${installDir}' -Force`,
]);
await writeFile(
  stampPath,
  `${JSON.stringify({ ...MINGIT, downloadedAt: new Date().toISOString() }, null, 2)}\n`,
  "utf8",
);

const version = execFileSync(path.join(installDir, "cmd", "git.exe"), [
  "--version",
]).toString().trim();
console.log(
  JSON.stringify(
    { state: downloaded ? "downloaded" : "verified", version, dir: installDir, sha256: digest },
    null,
    2,
  ),
);
