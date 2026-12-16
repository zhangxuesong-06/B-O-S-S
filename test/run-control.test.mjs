/**
 * 运行级控制：单节点运行的停止（attempt.stop / run.cancel）与许可等待可中止。
 *
 * 背景：此前只有多节点图运行登记了 AbortController；单节点 `runSelectedAgent`
 * 不登记也不传 abort，stop 按钮/`run.cancel` 对单节点运行无效；许可等待
 * `waitForSoloDecision` 也不听中止，按停止要等满 180 秒。这里钉住两条。
 */

import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { testTmpRoot } from "./tmp-root.mjs";

import { createTask, confirmTask, runTask } from "../dist/cli/tasks.js";
import { configFor, waitForSoloDecision } from "../dist/app/solo-run.js";
import { loadProjectState, saveProjectState } from "../dist/cli/settings.js";
import { recordCapabilityEvidence } from "../dist/backend/capability-evidence.js";
import { createService } from "../dist/backend/service.js";
import { EventStream } from "../dist/backend/event-stream.js";
import { BACKEND_CONTRACT_VERSION } from "../dist/core/contracts.js";

const now = () => new Date().toISOString();
const tempDirs = [];
const makeTemp = async (prefix) => {
  const dir = await mkdtemp(path.join(testTmpRoot(), `boss-${prefix}-`));
  tempDirs.push(dir);
  return dir;
};
after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const fakeAgent = () => ({
  candidateId: "cand_ctrl",
  product: "OpenCode",
  executable: process.execPath,
  argv: [],
  transport: "acp",
  version: "test",
  profile: "default",
  identityHash: "hash_ctrl",
  selectedAt: now(),
});

const seedPermissionCapability = async (state) => {
  const config = configFor(state.agent);
  await recordCapabilityEvidence(
    state.dataDir,
    config,
    {
      configId: config.id,
      source: "live",
      version: config.version,
      profile: config.profile,
      checkedAt: now(),
      identityHash: config.identityHash,
      capabilities: {
        "permission.native": {
          state: "verified",
          source: "live",
          version: config.version,
          profile: config.profile,
          checkedAt: now(),
        },
      },
    },
    state.agent.product,
  );
};

const preparedState = async () => {
  const dir = await makeTemp("run-control");
  const root = path.join(dir, "project");
  const dataDir = path.join(dir, "data");
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "hello.txt"), "old\n", "utf8");
  const state = await loadProjectState(root, dataDir);
  const task = await createTask(state, "single-edit", "在 hello.txt 写入新内容");
  const confirmed = await confirmTask(state, task.graphId);
  state.agent = fakeAgent();
  await saveProjectState(state);
  await seedPermissionCapability(state);
  return { dir, root, dataDir, state, graphId: task.graphId, revision: confirmed.revision };
};

/** 永不结束的端口：只有中止/停止能让运行收尾。 */
const hangingPort = () => {
  let stopped = false;
  let started = false;
  let releaseEvents = null;
  const eventsQueue = [];
  const session = {
    sessionId: "sess_impl",
    route: {
      projectId: "proj",
      runId: "run",
      revision: 1,
      nodeId: "edit",
      attemptId: "att_edit_1",
      sessionId: "sess_edit_1",
    },
    configId: "cfg_cand_ctrl",
    connectionEpoch: 1,
    nativeSessionId: "native",
    state: "running",
  };
  const receipt = { delivered: true, at: now() };
  return {
    get stopped() {
      return stopped;
    },
    get started() {
      return started;
    },
    session,
    push(event) {
      if (releaseEvents) {
        const resolve = releaseEvents;
        releaseEvents = null;
        resolve({ value: event, done: false });
      } else {
        eventsQueue.push(event);
      }
    },
    async probe() {
      return { configId: session.configId, capabilities: {}, scope: null, remainingGaps: [] };
    },
    async start() {
      started = true;
      return session;
    },
    async send() {
      return receipt;
    },
    events() {
      return (async function* stream() {
        while (!stopped) {
          if (eventsQueue.length > 0) {
            yield eventsQueue.shift();
            continue;
          }
          const next = await new Promise((resolve) => {
            releaseEvents = resolve;
          });
          yield next.value;
        }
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
      if (releaseEvents) {
        const resolve = releaseEvents;
        releaseEvents = null;
        resolve({ value: undefined, done: true });
      }
      return {
        state: "stopped",
        exitCode: null,
        signal: null,
        descendantStops: [],
        evidence: ["test-port-stop"],
        stoppedAt: now(),
      };
    },
    async collect() {
      return { status: "completed", finalText: "", entries: 0, pending: [] };
    },
  };
};

const waitFor = async (check, timeoutMs = 5000, label = "condition") => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${label}`);
};

test("waitForSoloDecision_aborts_without_waiting_for_the_timeout", async () => {
  const dir = await makeTemp("decision-abort");
  const file = path.join(dir, "decisions.json");
  await writeFile(file, JSON.stringify({ permits: {}, answers: {}, permitQueue: [] }), "utf8");
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  const startedAt = Date.now();
  await assert.rejects(
    Promise.race([
      waitForSoloDecision(file, 60_000, "request-key", controller.signal),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("did not abort within 2s")), 2000),
      ),
    ]),
    (error) => error.name === "AbortError",
  );
  assert.ok(Date.now() - startedAt < 2_000);
});

test("a_single_node_run_registers_its_abort_controller_and_stops_promptly", async () => {
  const { state, graphId } = await preparedState();
  const port = hangingPort();
  let registered = null;
  let cleared = false;
  const running = runTask(state, graphId, {
    portFactory: () => port,
    permissionProbe: async () => ({ ok: true, reason: "seeded" }),
    onAbort: (nodeId, controller) => {
      if (nodeId !== "edit") return;
      if (controller) registered = controller;
      else cleared = true;
    },
  });
  await waitFor(() => registered !== null && port.started, 5000, "solo run to register abort controller");
  const startedAt = Date.now();
  registered.abort();
  const result = await running;
  const elapsed = Date.now() - startedAt;
  assert.equal(result.status, "blocked");
  assert.equal(port.stopped, true);
  assert.equal(cleared, true);
  // 立刻收尾（不是等满 180s 决定等待或 240s timeout）。
  assert.ok(elapsed < 5_000, `stop should be prompt, took ${elapsed}ms`);
});

test("stopping_during_a_pending_permission_decision_aborts_the_wait", async () => {
  const { state, graphId } = await preparedState();
  const port = hangingPort();
  let controller = null;
  let pendingSeen = false;
  const running = runTask(state, graphId, {
    portFactory: () => port,
    permissionProbe: async () => ({ ok: true, reason: "seeded" }),
    onPending: (pending) => {
      if (pending.length > 0) pendingSeen = true;
    },
    onAbort: (nodeId, c) => {
      if (nodeId === "edit" && c) controller = c;
    },
  });
  await waitFor(() => controller !== null && port.started, 5000, "solo run start");
  const session = port.session;
  port.push({
    kind: "permission.request",
    origin: "member",
    time: now(),
    channel: {
      kind: "attempt",
      route: {
        projectId: session.route.projectId,
        runId: session.route.runId,
        revision: 1,
        nodeId: "edit",
        attemptId: "att_edit_1",
        sessionId: "sess_edit_1",
      },
    },
    payload: {
      requestRef: {
        projectId: session.route.projectId,
        runId: session.route.runId,
        revision: 1,
        nodeId: "edit",
        attemptId: "att_edit_1",
        sessionId: "sess_edit_1",
        kind: "permit",
        connectionEpoch: 1,
        nativeId: "perm-1",
      },
      toolCall: { title: "edit hello.txt", rawInput: { filePath: "hello.txt" } },
    },
  });
  await waitFor(() => pendingSeen, 5000, "pending permission request");
  const startedAt = Date.now();
  controller.abort();
  const result = await running;
  const elapsed = Date.now() - startedAt;
  assert.equal(result.status, "blocked");
  assert.equal(port.stopped, true);
  assert.ok(elapsed < 5_000, `abort during decision wait took ${elapsed}ms`);
  assert.deepEqual(result.pendingRequests, []);
});

test("service_run_cancel_aborts_all_attempts_of_a_single_node_run", async () => {
  const { root, dataDir, state, graphId } = await preparedState();
  const port = hangingPort();
  const events = new EventStream({ now });
  const service = createService({
    root,
    dataDir,
    events,
    runPortFactory: () => port,
    now,
  });
  const projectId = state.projectId;
  const started = await service.submit({
    commandId: "cmd_run_cancel_start",
    type: "run.start",
    projectId,
    payload: { graphId, baseFrom: null },
  });
  assert.equal(started.status, "completed", started.detail ?? "");
  const runId = started.result.runId;
  await waitFor(() => port.started, 5000, "fake port to start");

  const cancelled = await service.submit({
    commandId: "cmd_run_cancel_1",
    type: "run.cancel",
    projectId,
    payload: { runId },
  });
  assert.equal(cancelled.status, "completed", cancelled.detail ?? "");
  assert.deepEqual(cancelled.result, { runId, stopped: 1 });
  await service.drain();
  assert.equal(port.stopped, true);

  const snapshot = await service.snapshot({ runId });
  assert.equal(snapshot.run.status, "blocked");
  assert.equal(snapshot.run.reason, "stopped by user");
  // 已结束的运行再取消：如实失败，不假装又停了一次。
  const again = await service.submit({
    commandId: "cmd_run_cancel_2",
    type: "run.cancel",
    projectId,
    payload: { runId },
  });
  assert.equal(again.status, "failed");
  assert.match(again.detail, /no running attempt for run/);
});
