/**
 * 终端宿主与原生 TUI 窗格（前后端架构 Task 7）。
 *
 * 覆盖面：
 * - 屏幕解析：Unicode 分片、ANSI 颜色忽略、备用屏幕、光标/擦除、滚动、尺寸；
 * - 宿主语义（假进程，确定性）：只读浏览零输入字节、租约独占/按会话隔离、
 *   输入审计（目标/操作者/字节数/时间）、释放、分离/重连、进程退出与停止证据、
 *   人工接管只标状态不合成 RequestRef；
 * - 真实 ConPTY（Windows，本机编译的 boss-conpty.exe）：启动真实控制台程序，
 *   捕获 Unicode/颜色/备用屏幕/窗口尺寸变化/退出，输入只到被接管的会话；
 * - 与读模型/服务/事件流对接：终端窗格与结构化窗格同屏、快照过契约校验、
 *   terminal.* 命令走校验与派发并发出合法事件。
 */

import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TerminalScreen } from "../dist/terminal/screen.js";
import {
  ConPtyTerminalHost,
  TERMINAL_HOST_VERSION,
  detectUnparsedPrompt,
} from "../dist/terminal/host.js";
import { resolveConptyHelper } from "../dist/terminal/conpty.js";
import { buildSnapshot } from "../dist/backend/read-model.js";
import { assertBackendEvent, assertBackendSnapshot } from "../dist/backend/contracts.js";
import { EventStream } from "../dist/backend/event-stream.js";
import { BackendService } from "../dist/backend/service.js";
import { testTmpRoot } from "./tmp-root.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sample = path.join(here, "fixtures", "tui-sample.mjs");
const resizeScript = path.join(here, "fixtures", "tui-resize.ps1");

const now = () => "2026-12-16T10:00:00.000Z";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tempDirs = [];
const makeTemp = async (prefix) => {
  const dir = await mkdtemp(path.join(testTmpRoot(), `${prefix}-`));
  tempDirs.push(dir);
  return dir;
};
after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const waitFor = async (fn, timeoutMs = 8000, label = "condition") => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(50);
  }
};

const rejectsWithCode = async (promise, code) => {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.message}`);
    return true;
  });
};

/* ================================================================== */
/* 屏幕解析                                                            */
/* ================================================================== */

test("screen_parses_split_unicode_and_ignores_ansi_colors", () => {
  const screen = new TerminalScreen(20, 4);
  const bytes = Buffer.from("\u001b[1;32m中文✓\u001b[0m\r\nsecond", "utf8");
  // 2 字节一片：多字节字符（中/✓）一定被切开，StringDecoder 负责拼接。
  for (let offset = 0; offset < bytes.length; offset += 2) {
    screen.feed(bytes.subarray(offset, offset + 2));
  }
  const snap = screen.snapshot();
  assert.equal(snap.lines[0], "中文✓");
  assert.equal(snap.lines[1], "second");
  assert.equal(snap.alternateScreen, false);
  assert.equal(snap.columns, 20);
  assert.equal(snap.rows, 4);
});

test("screen_handles_cursor_motion_erase_scroll_and_tabs", () => {
  const screen = new TerminalScreen(20, 3);
  screen.feed("hello\u001b[2D\u001b[K");
  assert.equal(screen.snapshot().lines[0], "hel");
  screen.feed("\u001b[2;3HX");
  assert.equal(screen.snapshot().lines[1], "  X");
  screen.feed("\u001b[1;1H\tY");
  assert.equal(screen.snapshot().lines[0], "hel     Y");

  // 满屏后的换行滚动：最上面一行被顶出。
  const rolling = new TerminalScreen(10, 3);
  rolling.feed("a\r\nb\r\nc\r\nd");
  assert.deepEqual(rolling.snapshot().lines, ["b", "c", "d"]);
});

test("screen_keeps_alternate_screen_separate_and_restores_main", () => {
  const screen = new TerminalScreen(20, 5);
  screen.feed("main text");
  screen.feed("\u001b[?1049h\u001b[2J\u001b[Halt ✓");
  let snap = screen.snapshot();
  assert.equal(snap.alternateScreen, true);
  assert.equal(snap.lines[0], "alt ✓");

  screen.feed("\u001b[?1049l");
  snap = screen.snapshot();
  assert.equal(snap.alternateScreen, false);
  assert.equal(snap.lines[0], "main text");

  // OSC 标题序列（BEL 与 ST 两种结尾）不进入文本。
  screen.feed("\u001b]0;window title\u0007\u001b]1;t\u001b\\ok");
  assert.equal(screen.snapshot().lines[0], "main textok");

  // 尺寸变化保留已有内容，行列数更新。
  screen.resize(30, 8);
  snap = screen.snapshot();
  assert.equal(snap.columns, 30);
  assert.equal(snap.rows, 8);
  assert.equal(snap.lines[0], "main textok");
});

/* ================================================================== */
/* 宿主语义（假进程）                                                  */
/* ================================================================== */

const makeFake = (columns = 40, rows = 10) => {
  const screen = new TerminalScreen(columns, rows);
  const state = { inputs: [], resizes: [], stopCalls: 0 };
  let exited = false;
  let exit = { code: null, signal: null };
  const process = {
    screen,
    get exited() {
      return exited;
    },
    get exit() {
      return exit;
    },
    writeInput(data) {
      if (exited) return 0;
      const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
      state.inputs.push(Buffer.from(bytes));
      return bytes.length;
    },
    resize(cols, rws) {
      state.resizes.push([cols, rws]);
      screen.resize(cols, rws);
    },
    async stop() {
      state.stopCalls += 1;
      if (exited) {
        return {
          exitCode: exit.code,
          signal: exit.signal,
          exitedBeforeStop: true,
          evidence: [`conpty:exited-before-stop:${exit.code ?? "null"}`],
          stderr: "",
        };
      }
      exited = true;
      exit = { code: 1, signal: null };
      return {
        exitCode: 1,
        signal: null,
        exitedBeforeStop: false,
        evidence: ["stop-request-sent", "conpty:stopped:1"],
        stderr: "",
      };
    },
  };
  return {
    process,
    state,
    feed(text) {
      screen.feed(text);
    },
    finish(code = 0) {
      if (!exited) {
        exited = true;
        exit = { code, signal: null };
      }
    },
  };
};

const fakeHost = () => {
  const fakes = [];
  const host = new ConPtyTerminalHost({
    now,
    spawn: (options) => {
      const fake = makeFake(options.columns, options.rows);
      fakes.push(fake);
      return fake.process;
    },
  });
  return { host, fakes };
};

const route = (overrides = {}) => ({
  projectId: "proj_1",
  runId: "run_1",
  revision: 1,
  nodeId: "tui",
  attemptId: "att_tui_1",
  sessionId: "sess_tui_1",
  ...overrides,
});

const spec = (overrides = {}) => {
  const sessionId = overrides.sessionId ?? "sess_tui_1";
  const nodeId = overrides.nodeId ?? "tui";
  return {
    sessionId,
    route: route({ sessionId, nodeId, ...(overrides.route ?? {}) }),
    configId: "cfg_tui",
    product: "Tui Sample",
    role: "writer",
    executable: "fake.exe",
    argv: [],
    cwd: "C:\\work",
    columns: 40,
    rows: 10,
    ...overrides,
  };
};

test("read_only_browsing_produces_zero_input_bytes", async () => {
  const { host, fakes } = fakeHost();
  await host.create(spec());
  const fake = fakes[0];
  fake.feed("hello ✓");

  // 观察：读屏、取会话/窗格/租约/审计/停止报告，都不向进程写入任何字节。
  const screen = await host.readScreen("sess_tui_1");
  assert.equal(screen.lines[0], "hello ✓");
  assert.equal(host.sessions()[0].attachState, "observe");
  assert.equal(host.panes()[0].attach, "observing");
  assert.equal(host.panes()[0].manualTakeover, false);
  assert.deepEqual(host.leases(), []);
  assert.deepEqual(host.inputLog(), []);
  assert.deepEqual(host.stopReports(), []);

  const browsing = await host.readScreen("sess_tui_1");
  assert.equal(browsing.columns, 40);
  assert.equal(fake.state.inputs.length, 0);
  assert.equal(host.inputLog().length, 0);
});

test("input_requires_own_takeover_lease_and_is_audited", async () => {
  const { host, fakes } = fakeHost();
  await host.create(spec());
  const fake = fakes[0];

  // 没有租约：拒绝，且没有字节到达进程。
  await rejectsWithCode(host.writeInput("sess_tui_1", "ls\r", "alice"), "ERR_TAKEOVER_REQUIRED");
  assert.equal(fake.state.inputs.length, 0);

  const { session, lease } = await host.takeover("sess_tui_1", "alice");
  assert.equal(session.attachState, "takeover");
  assert.equal(session.leasedBy, "alice");
  assert.equal(lease.owner, "alice");
  assert.equal(lease.releasedAt, null);

  // 别人不能写，也不能抢租约。
  await rejectsWithCode(host.writeInput("sess_tui_1", "x", "bob"), "ERR_TAKEOVER_NOT_OWNER");
  await rejectsWithCode(host.takeover("sess_tui_1", "bob"), "ERR_TAKEOVER_NOT_OWNER");
  assert.equal(fake.state.inputs.length, 0);

  // 持有者写入：字节数/操作者/时间逐项记录。
  const record = await host.writeInput("sess_tui_1", "ls\r", "alice");
  assert.equal(record.sessionId, "sess_tui_1");
  assert.equal(record.operator, "alice");
  assert.equal(record.bytes, 3);
  assert.equal(record.written, 3);
  assert.equal(record.at, now());
  assert.equal(fake.state.inputs.length, 1);
  assert.equal(fake.state.inputs[0].toString("utf8"), "ls\r");
  assert.deepEqual(host.inputLog(), [record]);

  // 释放：租约保留在历史里并带 releasedAt；之后不能再写。
  const released = await host.release("sess_tui_1", "alice");
  assert.equal(released.lease.releasedAt, now());
  assert.equal(released.session.leasedBy, null);
  await rejectsWithCode(host.writeInput("sess_tui_1", "x", "alice"), "ERR_TAKEOVER_REQUIRED");
  assert.equal(host.leases().length, 1);
  assert.notEqual(host.leases()[0].releasedAt, null);

  // 另一个客户端现在可以接管。
  await host.takeover("sess_tui_1", "bob");
  await rejectsWithCode(host.writeInput("sess_tui_1", "x", "alice"), "ERR_TAKEOVER_NOT_OWNER");
  await host.writeInput("sess_tui_1", "ok", "bob");
  assert.equal(host.inputLog().length, 2);
  assert.equal(host.inputLog()[1].operator, "bob");
});

test("a_lease_only_authorizes_its_own_session", async () => {
  const { host, fakes } = fakeHost();
  await host.create(spec({ sessionId: "sess_a", nodeId: "a" }));
  await host.create(spec({ sessionId: "sess_b", nodeId: "b" }));
  const [fakeA, fakeB] = fakes;

  await host.takeover("sess_a", "alice");
  await rejectsWithCode(host.writeInput("sess_b", "nope", "alice"), "ERR_TAKEOVER_REQUIRED");
  await host.writeInput("sess_a", "only-a", "alice");

  assert.equal(fakeA.state.inputs.length, 1);
  assert.equal(fakeB.state.inputs.length, 0);
  assert.equal(host.inputLog().length, 1);
  assert.equal(host.inputLog()[0].sessionId, "sess_a");
});

test("detach_hides_the_screen_keeps_the_process_and_reattaches", async () => {
  const { host, fakes } = fakeHost();
  await host.create(spec());
  const fake = fakes[0];
  fake.feed("before detach");
  await host.takeover("sess_tui_1", "alice");

  const detached = await host.detach("sess_tui_1");
  assert.equal(detached.leasedBy, null);
  // 分离释放租约、隐藏会话，但进程还活着。
  assert.deepEqual(host.sessions(), []);
  assert.equal(host.leases()[0].releasedAt, now());
  const pane = host.panes()[0];
  assert.equal(pane.attach, "detached");
  assert.equal(pane.screen, null);
  assert.equal(pane.leasedBy, null);
  assert.equal(fake.state.stopCalls, 0);
  assert.equal(fake.process.exited, false);
  assert.equal(await host.readScreen("sess_tui_1"), null);
  await rejectsWithCode(host.writeInput("sess_tui_1", "x", "alice"), "ERR_TERMINAL_DETACHED");
  assert.equal(fake.state.inputs.length, 0);

  // 重连：同一进程与屏幕内容都还在。
  const reattached = await host.attach("sess_tui_1");
  assert.equal(reattached.leasedBy, null);
  assert.equal(host.sessions().length, 1);
  assert.equal(host.sessions()[0].attachState, "observe");
  assert.equal((await host.readScreen("sess_tui_1")).lines[0], "before detach");

  // 重连后需要重新接管才能再写。
  await rejectsWithCode(host.writeInput("sess_tui_1", "x", "alice"), "ERR_TAKEOVER_REQUIRED");
  await host.takeover("sess_tui_1", "alice");
  await host.writeInput("sess_tui_1", "again", "alice");
  assert.equal(fake.state.inputs.length, 1);

  // 停止：报告带退出码与证据；会话与窗格不再挂着活会话。
  const report = await host.stop("sess_tui_1");
  assert.equal(report.sessionId, "sess_tui_1");
  assert.equal(report.exitCode, 1);
  assert.equal(report.exited, false);
  assert.ok(report.evidence.includes("stop-request-sent"));
  assert.deepEqual(host.sessions(), []);
  assert.equal(host.panes()[0].attach, "detached");
  assert.equal(host.panes()[0].alive, false);
  assert.equal(host.stopReports().length, 1);
  // 停止释放了未释放的租约。
  assert.ok(host.leases().every((lease) => lease.releasedAt !== null));
  // 幂等：再次 stop 返回同一份报告，不重复杀进程。
  const again = await host.stop("sess_tui_1");
  assert.deepEqual(again, report);
  assert.equal(fake.state.stopCalls, 1);
});

test("natural_process_exit_is_recorded_as_stop_evidence", async () => {
  const { host, fakes } = fakeHost();
  await host.create(spec());
  const fake = fakes[0];
  fake.feed("final output");
  fake.finish(0);

  // 自然退出：最后屏幕仍可读，窗口还挂在 observing；停止报告已记录 exited=true。
  assert.equal((await host.readScreen("sess_tui_1")).lines[0], "final output");
  const reports = host.stopReports();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].exited, true);
  assert.equal(reports[0].exitCode, 0);
  assert.ok(reports[0].evidence.includes("conpty:exited-before-stop:0"));
  assert.equal(host.panes()[0].alive, false);

  // 已退出的会话不能再接管或写入。
  await rejectsWithCode(host.takeover("sess_tui_1", "alice"), "ERR_TERMINAL_EXITED");
  await rejectsWithCode(host.writeInput("sess_tui_1", "x", "alice"), "ERR_TERMINAL_EXITED");
  assert.equal(fake.state.inputs.length, 0);

  // 停止返回同一份自然退出报告，并隐藏会话。
  const report = await host.stop("sess_tui_1");
  assert.equal(report.exited, true);
  assert.equal(report.exitCode, 0);
  assert.deepEqual(host.sessions(), []);
  assert.equal(host.panes()[0].attach, "detached");
  // 退出后不能重新接入一个已经结束的会话。
  await rejectsWithCode(host.attach("sess_tui_1"), "ERR_TERMINAL_EXITED");
});

test("resize_is_allowed_for_an_observer_and_updates_the_screen", async () => {
  const { host, fakes } = fakeHost();
  await host.create(spec());
  const fake = fakes[0];
  const resized = await host.resize("sess_tui_1", 80, 24);
  assert.equal(resized.columns, 80);
  assert.equal(resized.rows, 24);
  assert.deepEqual(fake.state.resizes, [[80, 24]]);
  const screen = await host.readScreen("sess_tui_1");
  assert.equal(screen.columns, 80);
  assert.equal(screen.rows, 24);
  // 调整尺寸不需要租约，也没有产生输入字节。
  assert.equal(host.leases().length, 0);
  assert.equal(fake.state.inputs.length, 0);
});

test("an_unparsed_prompt_is_manual_takeover_not_a_request", async () => {
  const { host, fakes } = fakeHost();
  await host.create(spec());
  const fake = fakes[0];
  fake.feed("Do you want to allow this command? [y/N] ");
  assert.equal(detectUnparsedPrompt(await host.readScreen("sess_tui_1")), true);

  let pane = host.panes()[0];
  assert.equal(pane.attachState, "manual-takeover");
  assert.equal(pane.manualTakeover, true);
  assert.equal(pane.leasedBy, null);
  assert.equal(host.sessions()[0].attachState, "manual-takeover");
  // 宿主只有会话/窗格/输入审计/停止报告，没有请求或条目——不会合成 RequestRef。
  assert.equal(typeof host.requestRefs, "undefined");
  assert.deepEqual(host.inputLog(), []);

  // 用户仍可显式接管它：租约持有者能写，manualTakeover 状态在提示仍可见时保留。
  const { session } = await host.takeover("sess_tui_1", "alice");
  assert.equal(session.leasedBy, "alice");
  pane = host.panes()[0];
  assert.equal(pane.attach, "taken-over");
  assert.equal(pane.leasedBy, "alice");
  assert.equal(pane.manualTakeover, true);
  await host.writeInput("sess_tui_1", "y", "alice");
  assert.equal(fake.state.inputs.length, 1);

  // 普通日志里出现 permission 一词不构成提示。
  assert.equal(
    detectUnparsedPrompt({ columns: 20, rows: 1, lines: ["permission tests passed"], alternateScreen: false }),
    false,
  );
  assert.equal(
    detectUnparsedPrompt({ columns: 20, rows: 1, lines: ["all good"], alternateScreen: false }),
    false,
  );
});

/* ================================================================== */
/* 真实 ConPTY                                                         */
/* ================================================================== */

const realConpty =
  process.platform === "win32" && resolveConptyHelper() !== null;

const realRoute = (sessionId, nodeId = "tui") =>
  route({ sessionId, nodeId, attemptId: `att_${nodeId}_1` });

const realSpec = (sessionId, argv, extra = {}) => ({
  sessionId,
  route: realRoute(sessionId, extra.nodeId ?? "tui"),
  configId: "cfg_tui",
  product: "Tui Sample",
  role: "writer",
  executable: process.execPath,
  argv,
  cwd: here,
  columns: 40,
  rows: 10,
  ...extra,
});

test("real_conpty_tui_is_observed_without_sending_input_and_appears_in_snapshot", { skip: !realConpty }, async () => {
  const dir = await makeTemp("t28-read");
  const recordFile = path.join(dir, "input.txt");
  const host = new ConPtyTerminalHost({ now });
  try {
    await host.create(realSpec("sess_read", [sample, "read", recordFile]));
    const screen = await waitFor(async () => {
      const current = await host.readScreen("sess_read");
      return current && current.lines.some((line) => line.includes("READY-✓")) ? current : null;
    }, 10000, "READY-✓ on the terminal screen");

    // Unicode 正常显示，没有被 ANSI/编码切坏。
    assert.equal(screen.lines[0], "READY-✓");
    assert.equal(host.panes()[0].attach, "observing");
    assert.equal(host.panes()[0].manualTakeover, false);
    // 只读浏览：进程一个输入字节都没收到，宿主审计为空。
    assert.equal(await readFile(recordFile, "utf8"), "");
    assert.deepEqual(host.inputLog(), []);

    // 观测中的真实 TUI 出现在快照的终端窗格里，并与结构化窗格同屏。
    const snapshot = assertBackendSnapshot(
      buildSnapshot({
        state: snapshotState(),
        runId: "run_1",
        view: structuredView(),
        configs: snapshotConfigs(),
        terminalHost: host,
        now,
        revision: 1,
      }),
    );
    const terminalPane = snapshot.panes.find((pane) => pane.paneId === "pane_tui");
    assert.ok(terminalPane, "terminal pane must be in the snapshot");
    assert.equal(terminalPane.source, "terminal");
    assert.equal(terminalPane.attach, "observing");
    assert.equal(terminalPane.manualTakeover, false);
    assert.ok(terminalPane.screen.lines.some((line) => line.includes("READY-✓")));
    assert.equal(terminalPane.capabilities.includes("takeover"), true);
    for (const forbidden of ["send", "approve", "answer"]) {
      assert.equal(terminalPane.capabilities.includes(forbidden), false);
    }
    assert.equal(snapshot.terminals.length, 1);
    assert.equal(snapshot.terminals[0].sessionId, "sess_read");
    assert.equal(snapshot.sessions.some((session) => session.sessionId === "sess_read"), true);
    // 结构化窗格仍在。
    assert.equal(snapshot.panes.some((pane) => pane.paneId === "pane_impl"), true);

    const report = await host.stop("sess_read");
    assert.equal(report.exited, false);
    assert.ok(report.evidence.length > 0);
  } finally {
    await host.stop("sess_read").catch(() => undefined);
  }
});

test("real_conpty_input_reaches_only_the_taken_over_session", { skip: !realConpty }, async () => {
  const dir = await makeTemp("t28-input");
  const recordA = path.join(dir, "a.txt");
  const recordB = path.join(dir, "b.txt");
  const host = new ConPtyTerminalHost({ now });
  try {
    await host.create(realSpec("sess_a", [sample, "read", recordA], { nodeId: "a" }));
    await host.create(realSpec("sess_b", [sample, "read", recordB], { nodeId: "b" }));
    await waitFor(async () => {
      const a = await host.readScreen("sess_a");
      const b = await host.readScreen("sess_b");
      return a?.lines.some((l) => l.includes("READY")) && b?.lines.some((l) => l.includes("READY"));
    }, 12000, "both samples ready");

    await host.takeover("sess_a", "alice");
    // 没有租约的另一个会话仍然写不进去。
    await rejectsWithCode(host.writeInput("sess_b", "nope\r", "alice"), "ERR_TAKEOVER_REQUIRED");
    const record = await host.writeInput("sess_a", "hello 世界\r", "alice");
    assert.equal(record.operator, "alice");
    assert.equal(record.sessionId, "sess_a");
    assert.equal(record.bytes, Buffer.byteLength("hello 世界\r", "utf8"));
    assert.equal(record.written, record.bytes);

    await waitFor(async () => (await readFile(recordA, "utf8")).includes("hello"), 5000, "input on A");
    assert.equal((await readFile(recordB, "utf8")).includes("hello"), false);
    assert.equal(host.inputLog().length, 1);
    assert.equal(host.inputLog()[0].sessionId, "sess_a");
    assert.equal(host.inputLog()[0].operator, "alice");
    assert.ok(!Number.isNaN(Date.parse(host.inputLog()[0].at)));

    // 释放后输入被拒。
    await host.release("sess_a", "alice");
    await rejectsWithCode(host.writeInput("sess_a", "after\r", "alice"), "ERR_TAKEOVER_REQUIRED");
  } finally {
    await host.stop("sess_a").catch(() => undefined);
    await host.stop("sess_b").catch(() => undefined);
  }
});

test("real_conpty_captures_unicode_ansi_alternate_screen_and_exit", { skip: !realConpty }, async () => {
  const host = new ConPtyTerminalHost({ now });
  try {
    await host.create(realSpec("sess_screen", [sample, "screen"]));
    const screen = await waitFor(async () => {
      const current = await host.readScreen("sess_screen");
      return current && current.alternateScreen && current.lines.some((l) => l.includes("选项一 ✓"))
        ? current
        : null;
    }, 10000, "alternate screen content");
    assert.equal(screen.alternateScreen, true);
    assert.ok(screen.lines.some((line) => line.includes("BOSS TUI")));
    assert.ok(screen.lines.some((line) => line.includes("选项一 ✓")));
    // SGR 颜色序列被忽略：文本里不残留转义片段。
    assert.equal(screen.lines.join("\n").includes("\u001b"), false);

    await host.takeover("sess_screen", "alice");
    await host.writeInput("sess_screen", "q\r", "alice");
    // 进程自行退出：停止报告 exited=true 且退出码为 0。
    const report = await waitFor(async () => {
      const reports = host.stopReports();
      return reports.length === 1 && reports[0].exited ? reports[0] : null;
    }, 8000, "natural exit report");
    assert.equal(report.exitCode, 0);
    assert.equal(host.panes()[0].alive, false);
    // 最后屏幕仍可读。
    assert.ok((await host.readScreen("sess_screen")).lines.some((l) => l.includes("选项一 ✓")));
  } finally {
    await host.stop("sess_screen").catch(() => undefined);
  }
});

test("real_conpty_resize_reaches_the_child_and_the_screen_buffer", { skip: !realConpty }, async () => {
  const host = new ConPtyTerminalHost({ now });
  try {
    await host.create({
      sessionId: "sess_resize",
      route: realRoute("sess_resize"),
      configId: "cfg_tui",
      product: "PowerShell",
      role: "writer",
      executable: "powershell.exe",
      argv: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", resizeScript],
      cwd: here,
      columns: 40,
      rows: 10,
    });
    await waitFor(async () => {
      const current = await host.readScreen("sess_resize");
      return current && current.lines.some((line) => line.includes("SIZE=40x10"));
    }, 12000, "initial console size");

    const session = await host.resize("sess_resize", 100, 30);
    assert.equal(session.columns, 100);
    assert.equal(session.rows, 30);
    const resized = await waitFor(async () => {
      const current = await host.readScreen("sess_resize");
      return current && current.lines.some((line) => line.includes("SIZE=100x30")) ? current : null;
    }, 10000, "child to observe SIZE=100x30");
    assert.equal(resized.columns, 100);
    assert.equal(resized.rows, 30);
  } finally {
    await host.stop("sess_resize").catch(() => undefined);
  }
});

test("real_conpty_manual_takeover_prompt_stays_out_of_requests_and_out_of_approval_caps", { skip: !realConpty }, async () => {
  const host = new ConPtyTerminalHost({ now });
  try {
    await host.create(realSpec("sess_prompt", [sample, "prompt"]));
    await waitFor(async () => {
      const current = await host.readScreen("sess_prompt");
      return current && current.lines.some((l) => l.includes("Do you want to allow"));
    }, 10000, "prompt on screen");

    const snapshot = assertBackendSnapshot(
      buildSnapshot({
        state: snapshotState(),
        runId: "run_1",
        view: structuredView(),
        configs: snapshotConfigs(),
        terminalHost: host,
        now,
        revision: 1,
      }),
    );
    const pane = snapshot.panes.find((item) => item.paneId === "pane_tui");
    assert.equal(pane.manualTakeover, true);
    assert.equal(pane.attach, "observing");
    assert.equal(pane.operator, null);
    assert.deepEqual(pane.pendingApprovals, []);
    assert.deepEqual(pane.entries, []);
    assert.deepEqual(snapshot.requests, []);
    for (const forbidden of ["approve", "answer", "send"]) {
      assert.equal(pane.capabilities.includes(forbidden), false);
    }
    assert.equal(snapshot.terminals[0].attachState, "manual-takeover");

    // 接管后可以输入；“y” 让样例退出。
    await host.takeover("sess_prompt", "alice");
    await host.writeInput("sess_prompt", "y\r", "alice");
    await waitFor(async () => {
      const current = await host.readScreen("sess_prompt");
      return current && current.lines.some((l) => l.includes("ALLOWED"));
    }, 8000, "ALLOWED after manual takeover input");
  } finally {
    await host.stop("sess_prompt").catch(() => undefined);
  }
});

/* ================================================================== */
/* 服务/读模型/事件对接（假进程，确定性）                               */
/* ================================================================== */

function snapshotGraph() {
  const node = (id, title, role, writeScopes) => ({
    id,
    title,
    role,
    instruction: `做 ${title}`,
    inputs: [],
    outputs: [],
    requiredCapabilities: [],
    workspacePolicy: "worktree",
    permissionProfile: "standard",
    acceptance: ["完成"],
    readScopes: ["."],
    writeScopes,
    approvalOperations: [],
    tempDir: `tmp/${id}`,
  });
  return {
    graphId: "tg_1",
    revision: 1,
    objective: "结构化与终端窗格同屏",
    state: "confirmed",
    hash: "hash_1",
    workspace: { root: "D:\\w", mode: "git" },
    constraints: {},
    routing: { mode: "auto", pool: "default" },
    delegation: { mode: "auto", minimumWorkers: 1, workerNodes: ["impl", "tui"], distinctOwners: [] },
    nodes: [
      node("impl", "实现", "worker", ["src"]),
      node("tui", "终端文档", "writer", ["src"]),
    ],
    edges: [{ from: "impl", to: "tui", kind: "depends_on" }],
    finalAcceptance: { mode: "user", requiredEvidence: [] },
    blockers: [],
  };
}

const binding = (nodeId, paneId, configId, attemptId, sessionId) => ({
  nodeId,
  paneId,
  configId,
  attemptId,
  sessionId,
  permissionProfile: "workspace-write",
  readOnly: false,
  allowMemberInput: nodeId === "impl",
  allowAnswer: nodeId === "impl",
  allowFileApproval: false,
  approvalOperations: [],
  readScopes: ["."],
  writeScopes: ["src"],
});

function snapshotState() {
  return {
    version: 1,
    projectId: "proj_1",
    root: "D:\\w",
    dataDir: "D:\\d",
    settings: { filePolicy: "git", delegation: "required", memberInput: true, concurrency: 3 },
    daemon: { instanceId: "daemon_1", createdAt: now() },
    graphs: { tg_1: snapshotGraph() },
    runs: {
      run_1: {
        runId: "run_1",
        graphId: "tg_1",
        revision: 1,
        status: "running",
        pendingRequests: [],
        createdAt: "2026-12-09T09:00:00.000Z",
        mode: "live",
        viewPath: "D:\\d\\runs\\run_1\\view.json",
        bindings: {
          impl: binding("impl", "pane_impl", "cfg_member", "att_impl_1", "sess_impl_1"),
          tui: binding("tui", "pane_tui", "cfg_tui", "att_tui_1", "sess_tui_1"),
        },
      },
    },
    agent: {
      candidateId: "cand_member",
      product: "Fake",
      executable: "fake.exe",
      argv: [],
      transport: "acp",
      version: "1.0.0",
      profile: "default",
      identityHash: "h_member",
      selectedAt: now(),
      requestedModel: null,
    },
    leadAgent: null,
  };
}

function structuredView() {
  return {
    panes: [
      {
        id: "pane_impl",
        role: "worker",
        product: "Fake",
        nodeId: "impl",
        status: "running",
        entries: [],
        lastProgressAt: null,
        pendingApprovals: [],
        inputEnabled: false,
        canSend: false,
        scrollOffset: 0,
        search: "",
        expanded: false,
      },
    ],
    activePaneId: "pane_impl",
    focus: "transcript",
    revision: 1,
  };
}

const snapshotConfigs = () => [
  { configId: "cfg_member", capabilities: {} },
  { configId: "cfg_tui", capabilities: {} },
];

test("service_terminal_commands_dispatch_update_snapshot_and_emit_valid_events", async () => {
  const { host, fakes } = fakeHost();
  await host.create(spec());
  const fake = fakes[0];
  fake.feed("READY");

  const state = snapshotState();
  const view = structuredView();
  const configs = snapshotConfigs();
  let revision = 0;
  let saves = 0;
  let eventCounter = 0;
  const events = new EventStream({
    now,
    eventId: () => `evt_${++eventCounter}`,
  });
  const service = new BackendService({
    root: "D:\\w",
    now,
    events,
    terminalHost: host,
    loadState: async () => state,
    saveState: async () => {
      saves += 1;
    },
    snapshot: async (query) =>
      buildSnapshot({
        state,
        runId: query?.runId ?? "run_1",
        view,
        configs,
        terminalHost: host,
        now,
        revision: ++revision,
      }),
  });
  let commandCounter = 0;
  const send = (type, payload, extra = {}) =>
    service.submit({
      commandId: `cmd_${++commandCounter}`,
      type,
      projectId: "proj_1",
      payload,
      ...extra,
    });
  const validEvents = () => {
    const { events: all } = events.readAfter(0);
    for (const event of all) {
      assert.doesNotThrow(() => assertBackendEvent(event), `event ${event.kind} must validate`);
    }
    return all;
  };

  // 初始快照：终端窗格 + 结构化窗格同屏，契约接受。
  const initial = assertBackendSnapshot(await service.snapshot());
  const initialTerminal = initial.panes.find((pane) => pane.paneId === "pane_tui");
  assert.equal(initialTerminal.source, "terminal");
  assert.equal(initialTerminal.attach, "observing");
  assert.equal(initialTerminal.operator, null);
  assert.equal(initialTerminal.screen.lines[0], "READY");
  assert.equal(initial.terminals.length, 1);
  assert.deepEqual(initial.leases, []);
  assert.equal(initial.sessions.some((session) => session.sessionId === "sess_tui_1"), true);

  // 未接管时输入被契约拒绝（没有租约）。
  const rejectedEarly = await send(
    "terminal.input",
    { runId: "run_1", paneId: "pane_tui", operator: "client_alice", data: "x" },
    { client: "client_alice" },
  );
  assert.equal(rejectedEarly.status, "rejected");
  assert.equal(rejectedEarly.code, "ERR_TAKEOVER_REQUIRED");

  // 接管：回执完成，快照与事件同步。
  const takeover = await send(
    "terminal.takeover",
    { runId: "run_1", paneId: "pane_tui", operator: "client_alice" },
    { client: "client_alice" },
  );
  assert.equal(takeover.status, "completed", takeover.detail ?? "");
  assert.equal(takeover.result.operator, "client_alice");
  const afterTakeover = assertBackendSnapshot(await service.snapshot());
  const takenPane = afterTakeover.panes.find((pane) => pane.paneId === "pane_tui");
  assert.equal(takenPane.attach, "taken-over");
  assert.equal(takenPane.operator, "client_alice");
  assert.equal(afterTakeover.terminals[0].leasedBy, "client_alice");
  assert.equal(afterTakeover.leases.length, 1);
  assert.equal(afterTakeover.leases[0].owner, "client_alice");
  assert.equal(afterTakeover.leases[0].releasedAt, null);
  let allEvents = validEvents();
  assert.ok(
    allEvents.some(
      (event) => event.kind === "terminal.takeover" && event.source === "terminal" && event.payload.operator === "client_alice",
    ),
  );

  // 错误客户端写入被拒；持有者写入完成并被审计。
  const wrong = await send(
    "terminal.input",
    { runId: "run_1", paneId: "pane_tui", operator: "client_bob", data: "nope" },
    { client: "client_bob" },
  );
  assert.equal(wrong.status, "rejected");
  assert.equal(wrong.code, "ERR_TAKEOVER_NOT_OWNER");
  const input = await send(
    "terminal.input",
    { runId: "run_1", paneId: "pane_tui", operator: "client_alice", data: "abc\r" },
    { client: "client_alice" },
  );
  assert.equal(input.status, "completed", input.detail ?? "");
  assert.equal(input.result.written, 4);
  assert.equal(fake.state.inputs.length, 1);
  assert.equal(host.inputLog().length, 1);
  assert.equal(host.inputLog()[0].operator, "client_alice");
  assert.equal(host.inputLog()[0].bytes, 4);
  // `pane.input` 在契约/前端里是结构化窗格的成员输入开关（payload.enabled），
  // 终端输入审计走宿主 inputLog 与回执 result，不能发这个事件去误触发开关。
  assert.equal(
    validEvents().some((event) => event.kind === "pane.input"),
    false,
    "terminal input must not emit pane.input",
  );

  // 观察者（不带客户端身份）也能调整尺寸；事件里带新屏幕。
  const resize = await send("terminal.resize", {
    runId: "run_1",
    paneId: "pane_tui",
    columns: 60,
    rows: 20,
  });
  assert.equal(resize.status, "completed", resize.detail ?? "");
  const afterResize = assertBackendSnapshot(await service.snapshot());
  const resizedPane = afterResize.panes.find((pane) => pane.paneId === "pane_tui");
  assert.equal(resizedPane.screen.columns, 60);
  assert.equal(resizedPane.screen.rows, 20);
  assert.equal(afterResize.terminals[0].columns, 60);
  allEvents = validEvents();
  const screenEvent = allEvents.find((event) => event.kind === "pane.screen" && event.payload.paneId === "pane_tui");
  assert.ok(screenEvent);
  // 新字段沿事件 payload 原样到前端（不是只到快照）。
  assert.equal(screenEvent.payload.screen.cursor.row, resizedPane.screen.cursor.row);
  assert.equal(screenEvent.payload.screen.cursor.visible, resizedPane.screen.cursor.visible);
  assert.equal(resizedPane.screen.cursor.visible, true);

  // 释放：别人的释放被拒，持有者的释放完成；租约保留并带 releasedAt。
  const wrongRelease = await send(
    "terminal.release",
    { runId: "run_1", paneId: "pane_tui", operator: "client_bob" },
    { client: "client_bob" },
  );
  assert.equal(wrongRelease.status, "rejected");
  assert.equal(wrongRelease.code, "ERR_TAKEOVER_NOT_OWNER");
  const release = await send(
    "terminal.release",
    { runId: "run_1", paneId: "pane_tui", operator: "client_alice" },
    { client: "client_alice" },
  );
  assert.equal(release.status, "completed", release.detail ?? "");
  const afterRelease = assertBackendSnapshot(await service.snapshot());
  const releasedPane = afterRelease.panes.find((pane) => pane.paneId === "pane_tui");
  assert.equal(releasedPane.attach, "observing");
  assert.equal(releasedPane.operator, null);
  assert.equal(afterRelease.terminals[0].leasedBy, null);
  assert.equal(afterRelease.leases.length, 1);
  assert.notEqual(afterRelease.leases[0].releasedAt, null);
  assert.ok(validEvents().some((event) => event.kind === "terminal.released"));

  // 分离：快照里终端窗格 detached、无屏幕、无终端会话与租约。
  const detach = await send("terminal.detach", { runId: "run_1", paneId: "pane_tui" });
  assert.equal(detach.status, "completed", detach.detail ?? "");
  const afterDetach = assertBackendSnapshot(await service.snapshot());
  const detachedPane = afterDetach.panes.find((pane) => pane.paneId === "pane_tui");
  assert.equal(detachedPane.attach, "detached");
  assert.equal(detachedPane.screen, null);
  assert.equal(detachedPane.operator, null);
  assert.equal(detachedPane.manualTakeover, false);
  assert.deepEqual(afterDetach.terminals, []);
  assert.deepEqual(afterDetach.leases, []);
  assert.equal(afterDetach.sessions.some((session) => session.sessionId === "sess_tui_1"), false);
  // 结构化窗格不受影响。
  assert.equal(afterDetach.panes.some((pane) => pane.paneId === "pane_impl"), true);
  assert.ok(validEvents().some((event) => event.kind === "terminal.detached"));

  // 分离状态下输入被拒（没有活着的终端会话）。
  const inputDetached = await send(
    "terminal.input",
    { runId: "run_1", paneId: "pane_tui", operator: "client_alice", data: "x" },
    { client: "client_alice" },
  );
  assert.equal(inputDetached.status, "rejected");
  assert.equal(inputDetached.code, "ERR_UNKNOWN_SESSION");

  // 重新接入：屏幕回来，仍是只读观察。
  const attach = await send("terminal.attach", { runId: "run_1", paneId: "pane_tui" });
  assert.equal(attach.status, "completed", attach.detail ?? "");
  const afterAttach = assertBackendSnapshot(await service.snapshot());
  const attachedPane = afterAttach.panes.find((pane) => pane.paneId === "pane_tui");
  assert.equal(attachedPane.attach, "observing");
  assert.ok(attachedPane.screen.lines[0].startsWith("READY"));
  assert.equal(afterAttach.terminals.length, 1);
  assert.equal(afterAttach.leases.length, 1);
  assert.notEqual(afterAttach.leases[0].releasedAt, null);

  // 终端命令不改项目状态（不会覆盖后台运行正在写的那份）。
  assert.equal(saves, 0);

  // 停止宿主会话后快照仍自洽。
  await host.stop("sess_tui_1");
  const afterStop = assertBackendSnapshot(await service.snapshot());
  const stoppedPane = afterStop.panes.find((pane) => pane.paneId === "pane_tui");
  assert.equal(stoppedPane.attach, "detached");
  assert.deepEqual(afterStop.terminals, []);
});

test("without_a_terminal_host_terminal_commands_fail_with_a_clear_code", async () => {
  // 注入了带终端窗格的快照、但服务没有终端宿主：命令合法却执行不了，
  // 回执 failed + ERR_TERMINAL_UNAVAILABLE，不伪装完成。
  const { host, fakes } = fakeHost();
  await host.create(spec());
  fakes[0].feed("READY");
  const state = snapshotState();
  const view = structuredView();
  const configs = snapshotConfigs();
  const service = new BackendService({
    root: "D:\\w",
    now,
    loadState: async () => state,
    saveState: async () => undefined,
    snapshot: async () =>
      buildSnapshot({ state, runId: "run_1", view, configs, terminalHost: host, now, revision: 1 }),
  });
  const receipt = await service.submit({
    commandId: "cmd_no_host",
    type: "terminal.takeover",
    projectId: "proj_1",
    client: "client_alice",
    payload: { runId: "run_1", paneId: "pane_tui", operator: "client_alice" },
  });
  assert.equal(receipt.status, "failed");
  assert.equal(receipt.code, "ERR_TERMINAL_UNAVAILABLE");
});

test("terminal_session_metadata_leases_and_input_audit_survive_restart_and_are_reconciled", async () => {
  const dir = await makeTemp("t28-persist");
  const statePath = path.join(dir, "terminals.json");
  const first = new ConPtyTerminalHost({
    now: () => "2026-12-16T10:00:00.000Z",
    statePath,
    spawn: (options) => makeFake(options.columns, options.rows).process,
  });
  await first.create(spec());
  await first.takeover("sess_tui_1", "alice");
  await first.writeInput("sess_tui_1", "abc", "alice");
  await first.resize("sess_tui_1", 80, 24);
  assert.equal(first.inputLog().length, 1);
  assert.equal(
    JSON.parse(await readFile(statePath, "utf8")).sessions[0].status,
    "running",
  );

  // “重启”：新宿主从同一文件装载；上一进程的会话按 interrupted 对账，
  // 生效租约补 releasedAt，输入审计原样保留。
  let spawnedAfterRestart = 0;
  const second = new ConPtyTerminalHost({
    now: () => "2026-12-16T11:00:00.000Z",
    statePath,
    spawn: (options) => {
      spawnedAfterRestart += 1;
      return makeFake(options.columns, options.rows).process;
    },
  });
  assert.equal(spawnedAfterRestart, 0);
  assert.deepEqual(second.sessions(), []);
  const restoredPane = second.panes()[0];
  assert.equal(restoredPane.sessionId, "sess_tui_1");
  assert.equal(restoredPane.attach, "detached");
  assert.equal(restoredPane.screen, null);
  assert.equal(restoredPane.alive, false);
  assert.equal(restoredPane.columns, 80);
  assert.equal(restoredPane.rows, 24);
  assert.equal(second.inputLog().length, 1);
  assert.equal(second.inputLog()[0].operator, "alice");
  assert.equal(second.inputLog()[0].bytes, 3);
  assert.equal(second.inputLog()[0].sessionId, "sess_tui_1");
  assert.equal(second.leases().length, 1);
  assert.equal(second.leases()[0].owner, "alice");
  assert.equal(second.leases()[0].releasedAt, "2026-12-16T11:00:00.000Z");
  assert.deepEqual(second.activeLeases(), []);
  const reports = second.stopReports();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].sessionId, "sess_tui_1");
  assert.equal(reports[0].exited, true);
  assert.ok(reports[0].evidence.includes("restart-reconciled:owner-process-gone"));

  // 已经结束的会话不能重新接入、接管或写入。
  await rejectsWithCode(second.attach("sess_tui_1"), "ERR_TERMINAL_EXITED");
  await rejectsWithCode(second.takeover("sess_tui_1", "bob"), "ERR_TERMINAL_DETACHED");
  await rejectsWithCode(
    second.writeInput("sess_tui_1", "x", "alice"),
    "ERR_TERMINAL_DETACHED",
  );

  // 对账结果已写回磁盘：running → interrupted，租约已释放。
  const stored = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(stored.sessions[0].status, "interrupted");
  assert.equal(stored.leases[0].releasedAt, "2026-12-16T11:00:00.000Z");

  // 再次装载不会把 interrupted 再改一次时间戳。
  const third = new ConPtyTerminalHost({
    now: () => "2026-12-16T12:00:00.000Z",
    statePath,
  });
  assert.equal(third.stopReports().length, 1);
  assert.equal(third.stopReports()[0].stoppedAt, "2026-12-16T11:00:00.000Z");
  assert.equal(third.inputLog().length, 1);
  assert.equal(third.leases().length, 1);
  assert.equal(third.leases()[0].releasedAt, "2026-12-16T11:00:00.000Z");

  // 重启后的快照仍自洽：终端窗格 detached、没有终端会话与生效租约。
  const snapshot = assertBackendSnapshot(
    buildSnapshot({
      state: snapshotState(),
      runId: "run_1",
      view: structuredView(),
      configs: snapshotConfigs(),
      terminalHost: third,
      now,
      revision: 1,
    }),
  );
  const pane = snapshot.panes.find((item) => item.paneId === "pane_tui");
  assert.equal(pane.attach, "detached");
  assert.equal(pane.screen, null);
  assert.deepEqual(snapshot.terminals, []);
  assert.deepEqual(snapshot.leases, []);
});

test("terminal_host_version_is_declared_for_package_evidence", () => {
  assert.equal(typeof TERMINAL_HOST_VERSION, "string");
  assert.match(TERMINAL_HOST_VERSION, /^\d+\.\d+\.\d+/);
});

test("rich_screen_fields_survive_snapshot_contract_and_ragged_cells_are_accepted", async () => {
  const { host, fakes } = fakeHost();
  await host.create(spec());
  fakes[0].feed("\u001b[1;38;2;10;20;30m中\u001b[0m\u001b[?25l");
  const raw = buildSnapshot({
    state: snapshotState(),
    runId: "run_1",
    view: structuredView(),
    configs: snapshotConfigs(),
    terminalHost: host,
    now,
    revision: 1,
  });
  const snapshot = assertBackendSnapshot(raw);
  const pane = snapshot.panes.find((item) => item.paneId === "pane_tui");
  assert.equal(pane.screen.lines[0], "中");
  assert.deepEqual(pane.screen.cursor, { row: 0, col: 2, visible: false });
  assert.equal(pane.screen.cells[0][0].text, "中");
  assert.equal(pane.screen.cells[0][0].width, 2);
  assert.equal(pane.screen.cells[0][0].fg, "#0a141e");
  assert.equal(pane.screen.cells[0][0].bold, true);
  assert.equal(pane.screen.cells[0][1].text, "");
  assert.deepEqual(pane.screen.cells[1], []);

  // 行数少于 rows、行内短于 columns、光标暂时越出画面都不得整份拒帧。
  const ragged = JSON.parse(JSON.stringify(raw));
  const raggedScreen = ragged.panes.find((item) => item.paneId === "pane_tui").screen;
  raggedScreen.cells.pop();
  raggedScreen.cells[0].pop();
  raggedScreen.cursor = { row: 50, col: 99, visible: true };
  const raggedSnapshot = assertBackendSnapshot(ragged);
  const raggedPane = raggedSnapshot.panes.find((item) => item.paneId === "pane_tui");
  assert.equal(raggedPane.screen.cells.length, 9);
  assert.equal(raggedPane.screen.cells[0].length, 1);
  assert.deepEqual(raggedPane.screen.cursor, { row: 50, col: 99, visible: true });

  const badWidth = JSON.parse(JSON.stringify(raw));
  badWidth.panes.find((item) => item.paneId === "pane_tui").screen.cells[0][0].width = 3;
  assert.throws(
    () => assertBackendSnapshot(badWidth),
    (error) => error.code === "ERR_RANGE",
  );
  const negativeCursor = JSON.parse(JSON.stringify(raw));
  negativeCursor.panes.find((item) => item.paneId === "pane_tui").screen.cursor.col = -1;
  assert.throws(
    () => assertBackendSnapshot(negativeCursor),
    (error) => error.code === "ERR_RANGE",
  );
  const tooLong = JSON.parse(JSON.stringify(raw));
  tooLong.panes.find((item) => item.paneId === "pane_tui").screen.cells[0] =
    Array.from({ length: 41 }, () => ({ text: " " }));
  assert.throws(
    () => assertBackendSnapshot(tooLong),
    (error) => error.code === "ERR_RANGE",
  );
});
