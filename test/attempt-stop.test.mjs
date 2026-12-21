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

test("late_stop_cannot_target_new_attempt", async () => {
  const { mkdtemp, mkdir, readFile, rm, writeFile } = await import("node:fs/promises");
  const { testTmpRoot } = await import("./tmp-root.mjs");
  const { createService } = await import("../dist/backend/service.js");
  const { EventStream } = await import("../dist/backend/event-stream.js");
  const { createTask, confirmTask } = await import("../dist/cli/tasks.js");
  const { loadProjectState, saveProjectState } = await import("../dist/cli/settings.js");
  const { configFor } = await import("../dist/app/solo-run.js");

  const nowIso = () => new Date().toISOString();
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-b5-late-stop-"));
  try {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    await mkdir(path.join(root, "src"), { recursive: true });
    await mkdir(path.join(root, "tests"), { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
    const entry = path.join(dir, "opencode.exe");
    await writeFile(entry, "fixture", "utf8");
    const member = {
      candidateId: "cand_b5_member",
      product: "OpenCode",
      executable: entry,
      argv: ["acp"],
      transport: "acp",
      version: "2.5.1",
      profile: "default",
      identityHash: "sha256:b5",
      selectedAt: nowIso(),
    };
    const lead = {
      ...member,
      candidateId: "cand_b5_lead",
      product: "DeepSeek Harness",
      identityHash: "sha256:b5-lead",
    };
    const state = await loadProjectState(root, dataDir);
    const task = await createTask(state, "change-and-verify", "实现并验证转换");
    await confirmTask(state, task.graphId);
    state.agent = member;
    state.leadAgent = lead;
    await saveProjectState(state);

    const implementRoutes = [];
    const contexts = new Map();
    const ports = [];
    const portFactory = () => {
      const queue = [];
      const waiters = [];
      let closed = false;
      let stopped = false;
      const push = (event) => {
        if (closed) return;
        const waiter = waiters.shift();
        if (waiter) waiter({ value: event, done: false });
        else queue.push(event);
      };
      const close = () => {
        closed = true;
        while (waiters.length > 0) waiters.shift()({ value: undefined, done: true });
      };
      let nodeId = "";
      let attemptId = "";
      let releaseSend = null;
      const port = {
        get stopped() {
          return stopped;
        },
        get nodeId() {
          return nodeId;
        },
        get attemptId() {
          return attemptId;
        },
        async probe() {
          return { configId: "cfg_x", capabilities: {}, scope: null, remainingGaps: [] };
        },
        async start(context) {
          nodeId = context.route.nodeId;
          attemptId = context.route.attemptId;
          contexts.set(context.route.sessionId, context);
          if (nodeId === "implement") {
            implementRoutes.push({ ...context.route });
          }
          return {
            sessionId: context.route.sessionId,
            route: context.route,
            configId: context.config.id,
            connectionEpoch: 1,
            nativeSessionId: null,
            state: "running",
          };
        },
        async send(session, input) {
          if (input.kind === "message") {
            const context = contexts.get(session.sessionId);
            const target = session.route.nodeId;
            if (target === "implement" && implementRoutes.length === 2) {
              // 第二次实现尝试停在这里，等待被正确尝试号停止。
              return await new Promise((resolve) => {
                releaseSend = resolve;
              });
            }
            setTimeout(async () => {
              if (target === "implement") {
                await mkdir(path.join(context.cwd, "src", "export"), { recursive: true });
                await writeFile(
                  path.join(context.cwd, "src", "export", "index.js"),
                  'export function convert(rows){return "bad";}\n',
                  "utf8",
                );
              } else if (target === "cases") {
                await mkdir(path.join(context.cwd, "tests"), { recursive: true });
                await writeFile(
                  path.join(context.cwd, "tests", "convert.test.cjs"),
                  [
                    'const assert = require("node:assert");',
                    'const { convert } = require("../src/export/index.js");',
                    'assert.equal(convert([["a","b"]]), "a,b");',
                    'console.log("ok");',
                    "",
                  ].join("\n"),
                  "utf8",
                );
              }
              push({
                eventId: `ev_${target}_${Date.now()}`,
                channel: { kind: "attempt", route: session.route },
                time: nowIso(),
                origin: "member",
                kind: "message.delta",
                payload: { text: `${target} done` },
              });
              close();
            }, 5);
          }
          return { state: "delivered", request: null, deliveryId: "d", sentAt: nowIso() };
        },
        events() {
          return {
            [Symbol.asyncIterator]() {
              return {
                next() {
                  if (queue.length > 0) return Promise.resolve({ value: queue.shift(), done: false });
                  if (closed) return Promise.resolve({ value: undefined, done: true });
                  return new Promise((resolve) => waiters.push(resolve));
                },
                return() {
                  close();
                  return Promise.resolve({ value: undefined, done: true });
                },
              };
            },
          };
        },
        async cancel() {
          return { state: "delivered", request: null, deliveryId: "d-cancel", sentAt: nowIso() };
        },
        async resume() {
          throw new Error("not resumable");
        },
        async stop() {
          stopped = true;
          if (releaseSend) {
            const release = releaseSend;
            releaseSend = null;
            release({ state: "delivered", request: null, deliveryId: "d", sentAt: nowIso() });
          }
          close();
          return {
            state: "stopped",
            exitCode: 0,
            signal: null,
            descendantStops: [],
            evidence: ["test"],
            stoppedAt: nowIso(),
          };
        },
        async collect(session) {
          return {
            attemptId: session.route.attemptId,
            exitCode: 0,
            finalText: "done",
            artifacts: [],
            verification: [],
            completedAt: nowIso(),
          };
        },
      };
      ports.push(port);
      return port;
    };

    const service = createService({
      root,
      dataDir,
      now: nowIso,
      events: new EventStream({ now: nowIso }),
      runPortFactory: portFactory,
      permissionProbe: async ({ agent: chosen }) => {
        const config = configFor(chosen);
        return {
          ok: true,
          evidence: {
            configId: config.id,
            source: "live",
            version: config.version,
            profile: config.profile,
            checkedAt: nowIso(),
            identityHash: config.identityHash,
            capabilities: {
              "permission.native": { state: "verified", detail: "test" },
            },
          },
        };
      },
      scopeProbe: async () => ({
        writableRoots: [],
        policy: "workspace-write",
        enforcedBy: "test",
        parentChildTested: false,
        evidence: ["test"],
        checkedAt: nowIso(),
        verified: false,
        unverifiedReasons: ["test"],
      }),
    });
    const projectId = (await service.snapshot()).projectId;
    const started = await service.submit({
      commandId: "b5_late_stop_start",
      type: "run.start",
      projectId,
      payload: { graphId: task.graphId, baseFrom: null },
    });
    assert.equal(started.status, "completed", started.detail ?? "");
    const runId = started.result.runId;

    let ready = false;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const second = ports.find(
        (port) => port.nodeId === "implement" && port.attemptId === implementRoutes[1]?.attemptId,
      );
      if (implementRoutes.length >= 2 && second && !second.stopped) {
        ready = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.ok(ready, "the second implementation attempt must start");
    const first = implementRoutes[0];
    const retry = implementRoutes[1];
    assert.notEqual(first.attemptId, retry.attemptId);
    assert.notEqual(first.sessionId, retry.sessionId);
    const retryPort = ports.find(
      (port) => port.nodeId === "implement" && port.attemptId === retry.attemptId,
    );
    assert.ok(retryPort);

    const snapshot = await service.snapshot({ runId });
    const implementNode = snapshot.nodes.find((node) => node.nodeId === "implement");
    assert.ok(implementNode?.attemptIds.includes(retry.attemptId));

    // 迟到/旧尝试号的停止必须被拒绝，不能落到新尝试的控制器上。
    try {
    const late = await service.submit({
      commandId: "b5_late_stop_old",
      type: "attempt.stop",
      projectId,
      payload: {
        runId,
        nodeId: "implement",
        attemptId: first.attemptId,
      },
    });
    assert.equal(late.status, "failed", late.detail ?? "");
    assert.equal(late.code, "ERR_ATTEMPT_STALE");
    assert.match(late.detail ?? "", /no longer current|late stop/i);
    assert.equal(retryPort.stopped, false, "late stop must not stop the new attempt");

    const correct = await service.submit({
      commandId: "b5_late_stop_new",
      type: "attempt.stop",
      projectId,
      payload: {
        runId,
        nodeId: "implement",
        attemptId: retry.attemptId,
        paneId: "pane_implement",
      },
    });
    assert.equal(correct.status, "completed", correct.detail ?? "");
    await service.drain();
    assert.equal(retryPort.stopped, true);
    } finally {
      // 任何断言失败都要让后台尝试收尾，不能把 240s 超时留给测试进程。
      if (!retryPort.stopped) {
        await service.submit({
          commandId: "b5_late_stop_cleanup",
          type: "attempt.stop",
          projectId,
          payload: {
            runId,
            nodeId: "implement",
            attemptId: retry.attemptId,
            paneId: "pane_implement",
          },
        }).catch(() => undefined);
      }
      await service.drain().catch(() => undefined);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
