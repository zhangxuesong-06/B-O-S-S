/**
 * 只停止一个成员的尝试（Task 2 的 attempt.stop）。
 *
 * 用户动作：运行里有两个成员，用户只停其中一个。中止必须是"这一次尝试
 * 收尾"，不是"整次运行失败"——所以状态是 blocked + "stopped by user"，
 * 而且要在按下后立刻生效，不能等满一个安静窗口。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { runSoloAgent } from "../dist/app/solo-run.js";

const now = () => new Date().toISOString();

const agent = () => ({
  candidateId: "cand_stop",
  product: "OpenCode",
  executable: process.execPath,
  argv: ["-e", "0"],
  transport: "acp",
  version: "test",
  profile: "default",
  identityHash: "cand_stop",
  selectedAt: now(),
});

/** 永不结束的事件流：只有中止能让循环退出。 */
const hangingPort = () => {
  const route = {
    projectId: "proj_stop",
    runId: "run_stop",
    revision: 1,
    nodeId: "impl",
    attemptId: "att_impl",
    sessionId: "sess_impl",
  };
  const session = {
    sessionId: "sess_impl",
    route,
    configId: "cfg_stop",
    connectionEpoch: 1,
    nativeSessionId: "native_impl",
    state: "running",
  };
  const receipt = { delivered: true, at: now() };
  let stopped = false;
  return {
    get stopped() {
      return stopped;
    },
    session,
    async probe() {
      return { configId: "cfg_stop", capabilities: {}, scope: null, remainingGaps: [] };
    },
    async start() {
      return session;
    },
    async send() {
      return receipt;
    },
    events() {
      return (async function* never() {
        await new Promise(() => {});
      })();
    },
    async cancel() {
      return receipt;
    },
    async resume() {
      return session;
    },
    async stop() {
      stopped = true;
      return { stopped: true, reason: null };
    },
    async collect() {
      return { status: "completed", finalText: "", entries: 0, pending: [] };
    },
  };
};

const withDir = async (body) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-stop-"));
  try {
    const root = path.join(dir, "root");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "a.txt"), "x", "utf8");
    await body({ dir, root });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("stopping_an_attempt_ends_it_promptly_as_stopped_not_failed", async () => {
  await withDir(async ({ dir, root }) => {
    const port = hangingPort();
    const controller = new AbortController();
    // 300ms 后按下停止；若中止不生效，这次尝试会一直挂到 timeoutMs。
    setTimeout(() => controller.abort(), 300);

    const startedAt = Date.now();
    const result = await runSoloAgent({
      root,
      runRoot: path.join(dir, "run"),
      agent: agent(),
      goal: "改一处",
      instruction: "改一处",
      nodeId: "impl",
      role: "worker",
      decide: async () => "approve",
      portFactory: () => port,
      timeoutMs: 30_000,
      abort: controller.signal,
    });
    const elapsed = Date.now() - startedAt;

    // 状态是 blocked 而不是 failed：用户主动停，不是成员出错。
    assert.equal(result.status, "blocked");
    assert.equal(result.reason, "stopped by user");
    // 立刻生效，不等满安静窗口（1.5 秒）也不等 timeoutMs（30 秒）。
    assert.ok(elapsed < 2_000, `stop should be prompt, took ${elapsed}ms`);
    // 会话确实被关掉了，不是只改了状态字段。
    assert.equal(port.stopped, true, "the session must actually be stopped");
  });
});

test("an_attempt_that_is_not_stopped_completes_normally", async () => {
  // 反向：没有中止信号时，行为不变。否则"停止"会被误触发。
  await withDir(async ({ dir, root }) => {
    const port = hangingPort();
    const controller = new AbortController();
    // 不 abort；靠 timeoutMs 收尾。
    const result = await runSoloAgent({
      root,
      runRoot: path.join(dir, "run"),
      agent: agent(),
      goal: "改一处",
      instruction: "改一处",
      nodeId: "impl",
      role: "worker",
      decide: async () => "approve",
      portFactory: () => port,
      timeoutMs: 1_200,
      abort: controller.signal,
    });
    // 不是 blocked：没有用户中止，就不该报"已停止"。
    assert.notEqual(result.reason, "stopped by user");
  });
});
