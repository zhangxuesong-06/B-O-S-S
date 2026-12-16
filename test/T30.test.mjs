/**
 * macOS 平台适配与 POSIX 发现（前后端架构 Task 10）。
 *
 * 本机是 Windows：用注入的 env/home/fs 验证 macOS 目录约定、PlatformHost
 * 语义与发现器；**原生 macOS 执行（真实 forkpty、进程组信号、发现现场扫描）
 * 尚未实跑**，相关证据保持 pending。
 */

import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

import { createMacosHost } from "../dist/platform/macos.js";
import { posixDirs } from "../dist/platform/posix.js";
import { createPosixSources, discoverPosix } from "../dist/discovery/posix.js";
import { testTmpRoot } from "./tmp-root.mjs";

const now = () => "2026-12-16T12:30:00.000Z";
const tempDirs = [];
const makeTemp = async (prefix) => {
  const dir = await mkdtemp(path.join(testTmpRoot(), `${prefix}-`));
  tempDirs.push(dir);
  return dir;
};
after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

test("macos_dirs_use_application_support_and_tmpdir", () => {
  assert.deepEqual(posixDirs("darwin", {}, "/Users/alice"), {
    appData: "/Users/alice/Library/Application Support/BOSS",
    userData: "/Users/alice/Library/Application Support/BOSS",
    temp: "/tmp",
  });
  const withTmp = posixDirs("darwin", { TMPDIR: "/var/folders/zz/T" }, "/Users/alice");
  assert.equal(withTmp.temp, "/var/folders/zz/T");
  assert.equal(withTmp.appData, "/Users/alice/Library/Application Support/BOSS");
});

test("macos_host_reports_user_ipc_scope_and_files", async () => {
  const home = await makeTemp("t30-home");
  const host = createMacosHost({ env: {}, home, now });

  const user = await host.currentUser();
  assert.equal(typeof user.userId, "string");
  assert.ok(user.userId.length > 0);
  assert.equal(typeof user.accountName, "string");

  const ipc = await host.openIpc("boss");
  assert.equal(
    ipc.path,
    path.join(home, "Library", "Application Support", "BOSS", "boss.sock"),
  );
  assert.match(ipc.acl, /owner-only/);

  // 文件操作：写原子文件、读回、列目录；跨平台可用。
  const target = path.join(home, "Library", "Application Support", "BOSS", "state.json");
  const written = await host.files.writeAtomic(target, Buffer.from("{\"ok\":true}", "utf8"));
  assert.match(written.sha256, /^[0-9a-f]{64}$/);
  assert.equal(
    Buffer.from(await host.files.readFile(target)).toString("utf8"),
    "{\"ok\":true}",
  );
  const info = await host.files.stat(target);
  assert.equal(info.exists, true);
  assert.equal(info.isFile, true);
  assert.equal(await host.files.list(path.dirname(target)).then((items) => items.includes("state.json")), true);

  // macOS 的 sandbox-exec 写边界尚未实现：明确标为未验证并给出原因。
  const proof = await host.proveScope({ roots: [home], policy: "read-only" });
  assert.equal(proof.verified, false);
  assert.equal(proof.parentChildTested, false);
  assert.equal(proof.enforcedBy, "unverified:darwin");
  assert.ok(proof.unverifiedReasons.some((line) => line.includes("darwin")));
  assert.equal(proof.policy, "read-only");
});

test("macos_host_spawned_process_exposes_exit_code", async () => {
  const home = await makeTemp("t30-spawn");
  const host = createMacosHost({ env: {}, home, now });
  const child = await host.spawnManaged({
    executable: process.execPath,
    argv: ["-e", "process.exit(7)"],
    cwd: home,
  });
  assert.ok(child.pid > 0);
  const exit = await child.exited;
  assert.equal(exit.exitCode, 7);
});

const memoryFs = (files, dirs) => ({
  async stat(target) {
    if (files[target]) return { exists: true, isFile: true, isDirectory: false, executable: files[target].executable };
    if (dirs.includes(target)) return { exists: true, isFile: false, isDirectory: true };
    return { exists: false, isFile: false, isDirectory: false };
  },
  async readdir(dir) {
    if (!dirs.includes(dir)) throw new Error("ENOENT");
    return Object.keys(files)
      .filter((file) => path.posix.dirname(file) === dir)
      .map((file) => path.posix.basename(file));
  },
});

test("darwin_discovery_includes_homebrew_and_config_only_entries", async () => {
  const home = "/Users/alice";
  const dirs = [
    "/opt/homebrew/bin",
    "/Users/alice/.gemini/antigravity-cli",
    "/Users/alice/.cursor",
  ];
  const files = {
    "/opt/homebrew/bin/claude": { executable: true },
    "/opt/homebrew/bin/agy": { executable: true },
  };
  const sources = createPosixSources({
    platform: "darwin",
    env: { PATH: "/opt/homebrew/bin:/usr/bin" },
    home,
    fs: memoryFs(files, dirs),
  });
  assert.equal(sources.platform, "darwin");
  assert.ok(sources.extraDirs.some((item) => item.path === "/opt/homebrew/bin"));
  assert.ok(sources.configDirs.includes("/Users/alice/.gemini/antigravity-cli"));

  const candidates = await discoverPosix(sources);
  const byProduct = new Map(candidates.map((item) => [item.product, item]));
  assert.equal(byProduct.get("Claude Code").entrypoint, "/opt/homebrew/bin/claude");
  assert.equal(byProduct.get("Claude Code").entryState, "present");
  assert.equal(byProduct.get("Antigravity CLI").entrypoint, "/opt/homebrew/bin/agy");
  assert.equal(byProduct.get("Antigravity CLI").entryState, "present");
  // 配置目录存在但没有入口：unresolved；产品对得上规则。
  assert.equal(byProduct.get("Cursor CLI").entryState, "unresolved");
  assert.equal(byProduct.get("Cursor CLI").entrypoint, null);
  assert.ok(
    byProduct.get("Cursor CLI").sources[0].startsWith("config:"),
  );
});

test("native_macos_pty_evidence_is_pending_not_claimed", { skip: process.platform !== "darwin" }, () => {
  // 只有 macOS 目标机上运行真实测试；本机仅登记为待办，不宣称通过。
  assert.equal(process.platform, "darwin");
});
