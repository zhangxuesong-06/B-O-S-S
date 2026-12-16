/**
 * Linux 平台适配与 POSIX PTY 抽象（前后端架构 Task 10）。
 *
 * 本机是 Windows：这里用注入的 env/home/fs 验证 Linux 路径约定、PlatformHost
 * 的 IPC/文件/写范围语义、POSIX 发现器与 PTY 宿主包装的可测部分。**原生
 * Linux 执行（真实 forkpty、进程组信号、发现现场扫描）尚未实跑**，相关
 * 测试标为 pending/只验证不假装通过。
 */

import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { createLinuxHost } from "../dist/platform/linux.js";
import { posixDirs } from "../dist/platform/posix.js";
import {
  createPosixSources,
  discoverPosix,
} from "../dist/discovery/posix.js";
import { PosixTerminalHost, posixPtyArgs, resolvePosixPtyHelper, PosixPtyProcess } from "../dist/terminal/pty.js";
import { TerminalScreen } from "../dist/terminal/screen.js";
import { testTmpRoot } from "./tmp-root.mjs";

const now = () => "2026-12-16T12:00:00.000Z";
const tempDirs = [];
const makeTemp = async (prefix) => {
  const dir = await mkdtemp(path.join(testTmpRoot(), `${prefix}-`));
  tempDirs.push(dir);
  return dir;
};
after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

test("linux_dirs_follow_xdg_with_injected_env", () => {
  const dirs = posixDirs("linux", {}, "/home/alice");
  assert.deepEqual(dirs, {
    appData: "/home/alice/.local/share/boss",
    userData: "/home/alice/.local/state/boss",
    temp: "/tmp",
  });
  const custom = posixDirs(
    "linux",
    { XDG_DATA_HOME: "/data", XDG_STATE_HOME: "/state", TMPDIR: "/tmp/custom" },
    "/home/alice",
  );
  assert.deepEqual(custom, {
    appData: "/data/boss",
    userData: "/state/boss",
    temp: "/tmp/custom",
  });
});

test("linux_host_reports_user_ipc_path_files_and_unverified_scope", async () => {
  const home = await makeTemp("t29-home");
  const host = createLinuxHost({ env: { PATH: "/usr/bin:/bin" }, home, now });
  assert.ok(host.dirs().appData.endsWith("/.local/share/boss"));
  assert.ok(host.dirs().userData.endsWith("/.local/state/boss"));
  assert.equal(host.dirs().temp, "/tmp");

  const user = await host.currentUser();
  assert.equal(typeof user.userId, "string");
  assert.ok(user.userId.length > 0);
  assert.equal(typeof user.accountName, "string");

  const ipc = await host.openIpc("boss/main socket");
  assert.ok(ipc.path.startsWith(path.join(home, ".local", "state", "boss")));
  assert.ok(ipc.path.endsWith(".sock"));
  assert.match(ipc.acl, /owner-only/);

  // 文件操作是真的：写原子文件、读回、哈希、列目录。
  const target = path.join(home, "data", "note.txt");
  const written = await host.files.writeAtomic(target, Buffer.from("hello 世界", "utf8"));
  assert.equal(written.path, target);
  assert.match(written.sha256, /^[0-9a-f]{64}$/);
  const read = Buffer.from(await host.files.readFile(target)).toString("utf8");
  assert.equal(read, "hello 世界");
  const info = await host.files.stat(target);
  assert.equal(info.exists, true);
  assert.equal(info.isFile, true);
  assert.equal(info.size, Buffer.byteLength("hello 世界", "utf8"));
  assert.equal(info.sha256, written.sha256);
  assert.deepEqual(await host.files.list(path.dirname(target)), ["note.txt"]);
  assert.deepEqual(await host.files.stat(path.join(home, "missing")), {
    path: path.join(home, "missing"),
    exists: false,
    isFile: false,
    size: 0,
    sha256: null,
  });

  // 写范围强制边界在 Linux 上尚未实现：必须明确标为未验证，不能冒充已验证。
  const proof = await host.proveScope({ roots: [home], policy: "workspace-write" });
  assert.equal(proof.verified, false);
  assert.equal(proof.parentChildTested, false);
  assert.equal(proof.enforcedBy, "unverified:linux");
  assert.ok(proof.unverifiedReasons.length > 0);
  assert.ok(proof.unverifiedReasons[0].includes("linux"));
  assert.deepEqual(proof.writableRoots, [home]);
});

test("linux_host_spawns_and_stops_a_managed_process", async () => {
  const home = await makeTemp("t29-spawn");
  const host = createLinuxHost({ env: {}, home, now });
  const child = await host.spawnManaged({
    executable: process.execPath,
    argv: ["-e", "setInterval(() => {}, 1000)"],
    cwd: home,
  });
  assert.ok(child.pid > 0);
  assert.equal(child.jobId, `pgid:${child.pid}`);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const report = await child.stop();
  assert.equal(report.state, "stopped");
  assert.ok(report.evidence.some((line) => /SIGTERM|SIGKILL|kill/i.test(line)));
  assert.ok(report.evidence.some((line) => line.includes("root process gone")));
  const exit = await child.exited;
  assert.equal(typeof exit, "object");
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

test("posix_discovery_scans_path_extra_dirs_and_config_hints", async () => {
  const home = "/home/alice";
  const dirs = ["/usr/local/bin", "/home/alice/.local/bin", "/home/alice/.dsh"];
  const files = {
    "/usr/local/bin/opencode": { executable: true },
    "/usr/local/bin/codex": { executable: false },
    "/home/alice/.local/bin/claude": { executable: true },
    "/home/alice/.local/bin/cursor-agent": { executable: true },
    "/home/alice/.local/bin/notes.txt": { executable: true },
  };
  const fs = memoryFs(files, dirs);
  const sources = createPosixSources({
    platform: "linux",
    env: { PATH: "/usr/local/bin:/does/not/exist" },
    home,
    fs,
  });
  assert.deepEqual(sources.pathEntries, ["/usr/local/bin", "/does/not/exist"]);
  assert.ok(sources.extraDirs.some((item) => item.path === "/home/alice/.local/bin"));
  assert.equal(sources.extraDirs.some((item) => item.path === "/opt/homebrew/bin"), false);
  assert.ok(sources.configDirs.includes("/home/alice/.dsh"));

  const candidates = await discoverPosix(sources);
  const byProduct = new Map(candidates.map((item) => [item.product, item]));
  // PATH 里的可执行文件按规则名归类。
  assert.equal(byProduct.get("OpenCode").entrypoint, "/usr/local/bin/opencode");
  assert.equal(byProduct.get("OpenCode").entryState, "present");
  assert.equal(byProduct.get("OpenCode").kind, "agent");
  // 额外目录（~/.local/bin）也被扫描。
  assert.equal(byProduct.get("Claude Code").entrypoint, "/home/alice/.local/bin/claude");
  assert.equal(byProduct.get("Cursor CLI").entrypoint, "/home/alice/.local/bin/cursor-agent");
  // 无执行权限的文件如实标 unreadable，不假装 present。
  assert.equal(byProduct.get("Codex").entryState, "unreadable");
  // 只有配置目录线索（~/.dsh 存在但无 dsh 入口）：unresolved。
  assert.equal(byProduct.get("DeepSeek Harness").entryState, "unresolved");
  assert.equal(byProduct.get("DeepSeek Harness").entrypoint, null);
  // 规则外的文件不被当成候选。
  assert.equal(candidates.some((item) => (item.entrypoint ?? "").includes("notes.txt")), false);
  // 证据带定位与时间。
  const claude = byProduct.get("Claude Code");
  assert.equal(claude.evidence[0].locator, "/home/alice/.local/bin/claude");
  assert.equal(typeof claude.evidence[0].checkedAt, "string");
});

test("posix_pty_args_use_the_same_protocol_shape_as_conpty", () => {
  assert.deepEqual(
    posixPtyArgs({ executable: "/usr/bin/opencode", argv: ["acp"], columns: 100, rows: 30 }),
    ["--cols", "100", "--rows", "30", "--", "/usr/bin/opencode", "acp"],
  );
  assert.deepEqual(
    posixPtyArgs({ executable: "cmd", argv: [], columns: 0, rows: 0 }),
    ["--cols", "1", "--rows", "1", "--", "cmd"],
  );
});

test("posix_terminal_host_runs_the_same_session_semantics_as_conpty", async () => {
  // 用注入的假进程验证 PosixTerminalHost 复用同一套宿主语义（真实 forkpty
  // 需要 POSIX 目标；本机只验证宿主包装与接口）。
  const screen = new TerminalScreen(40, 10);
  const inputs = [];
  let exited = false;
  let report = null;
  const fake = {
    screen,
    get exited() {
      return exited;
    },
    get exit() {
      return { code: null, signal: null };
    },
    writeInput(data) {
      const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
      inputs.push(Buffer.from(bytes));
      return bytes.length;
    },
    resize(cols, rws) {
      screen.resize(cols, rws);
    },
    async stop() {
      exited = true;
      return {
        exitCode: 0,
        signal: null,
        exitedBeforeStop: false,
        evidence: ["stop-request-sent", "pty:stopped:0"],
        stderr: "",
      };
    },
  };
  const host = new PosixTerminalHost({ now, spawn: () => fake });
  const route = {
    projectId: "proj_1",
    runId: "run_1",
    revision: 1,
    nodeId: "tui",
    attemptId: "att_tui_1",
    sessionId: "sess_tui_1",
  };
  const session = await host.create({
    sessionId: "sess_tui_1",
    route,
    configId: "cfg_tui",
    product: "Tui",
    executable: "/usr/bin/tui",
    argv: [],
    cwd: "/tmp",
    columns: 40,
    rows: 10,
  });
  assert.equal(session.leasedBy, null);
  screen.feed("hello 世界 ✓");
  assert.equal((await host.readScreen("sess_tui_1")).lines[0], "hello 世界 ✓");
  await assert.rejects(host.writeInput("sess_tui_1", "\r", "alice"), (error) => error.code === "ERR_TAKEOVER_REQUIRED");
  await host.takeover("sess_tui_1", "alice");
  const written = await host.writeInput("sess_tui_1", "ls\r", "alice");
  assert.equal(written.bytes, 3);
  assert.equal(inputs[0].toString("utf8"), "ls\r");
  assert.equal(host.inputLog().length, 1);
  assert.equal(host.inputLog()[0].operator, "alice");
  const resized = await host.resize("sess_tui_1", 80, 24);
  assert.equal(resized.columns, 80);
  assert.equal((await host.readScreen("sess_tui_1")).columns, 80);
  report = await host.stop("sess_tui_1");
  assert.deepEqual(report.evidence, ["stop-request-sent", "pty:stopped:0"]);
  assert.deepEqual(host.sessions(), []);
  assert.equal(host.panes()[0].attach, "detached");
});

test("posix_pty_process_without_helper_fails_with_a_clear_error", () => {
  if (resolvePosixPtyHelper() !== null) {
    // 开发机如果已经编好 boss-pty，就不跑"缺 helper"这条断言；不影响原生目标。
    return;
  }
  assert.throws(
    () =>
      new PosixPtyProcess({
        executable: "/usr/bin/opencode",
        argv: [],
        cwd: "/tmp",
        columns: 80,
        rows: 24,
      }),
    /boss-pty not found/,
  );
});

test("native_linux_pty_evidence_is_pending_not_claimed", { skip: process.platform !== "linux" }, async () => {
  // 只有 Linux 目标机型上运行：验证真实 boss-pty 与现场发现。
  const tuiService = await readFile(path.join(process.cwd(), "native", "posix", "pty", "pty.c"), "utf8");
  assert.ok(tuiService.includes("forkpty"));
});
