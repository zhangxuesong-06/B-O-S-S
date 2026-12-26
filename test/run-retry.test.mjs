import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { after } from "node:test";

import { testTmpRoot } from "./tmp-root.mjs";
import { createTask, confirmTask } from "../dist/cli/tasks.js";
import { configFor } from "../dist/app/solo-run.js";
import { loadProjectState, saveProjectState } from "../dist/cli/settings.js";
import { recordCapabilityEvidence } from "../dist/backend/capability-evidence.js";
import { createService } from "../dist/backend/service.js";

const now = () => new Date().toISOString();
const dirs = [];
after(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const waitFor = async (check, timeoutMs = 5000, label = "condition") => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${label}`);
};

const fakeAgent = () => ({
  candidateId: "cand_run_retry",
  product: "OpenCode",
  executable: process.execPath,
  argv: [],
  transport: "acp",
  version: "test",
  profile: "default",
  identityHash: "hash_run_retry",
  selectedAt: now(),
});

const seedCapabilities = async (state) => {
  const config = configFor(state.agent);
  const evidence = {
    state: "verified",
    source: "live",
    version: config.version,
    profile: config.profile,
    checkedAt: now(),
    identityHash: config.identityHash,
  };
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
      capabilities: { "permission.native": evidence },
    },
    state.agent.product,
  );
};

const prepared = async (label) => {
  const dir = await mkdtemp(path.join(testTmpRoot(), `boss-run-retry-${label}-`));
  dirs.push(dir);
  const root = path.join(dir, "project");
  const dataDir = path.join(dir, "data");
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "hello.txt"), "old\n", "utf8");
  const state = await loadProjectState(root, dataDir);
  const task = await createTask(state, "single-edit", "更新 hello.txt");
  await confirmTask(state, task.graphId, 1);
  state.agent = fakeAgent();
  await saveProjectState(state);
  await seedCapabilities(state);
  return { root, dataDir, state, graphId: task.graphId };
};

const finishingPort = () => {
  let started = false;
  let session = null;
  return {
    get started() {
      return started;
    },
    async probe(config) {
      return { configId: config.id, capabilities: {}, scope: null, remainingGaps: [] };
    },
    async start(context) {
      started = true;
      session = {
        sessionId: context.route.sessionId,
        route: { ...context.route },
        configId: context.config.id,
        connectionEpoch: 1,
        nativeSessionId: "native-finish",
        reportedModel: null,
        selectedModel: null,
        state: "running",
      };
      return session;
    },
    async send() {
      return { state: "delivered", request: null, deliveryId: "d1", sentAt: now() };
    },
    events() {
      return (async function* stream() {
        yield {
          eventId: "evt_finish_1",
          channel: { kind: "attempt", route: session.route },
          time: now(),
          origin: "member",
          kind: "message.delta",
          payload: { text: "done" },
        };
      })();
    },
    async cancel() {
      return { state: "delivered", request: null, deliveryId: null, sentAt: now() };
    },
    async stop() {
      return {
        state: "stopped",
        exitCode: 0,
        signal: null,
        descendantStops: [],
        evidence: ["test-stop"],
        stoppedAt: now(),
      };
    },
    async collect() {
      return {
        attemptId: session?.route.attemptId ?? "att",
        exitCode: 0,
        finalText: "done",
        artifacts: [],
        verification: [],
        completedAt: now(),
      };
    },
  };
};

const hangingPort = () => {
  let started = false;
  let stopped = false;
  let release = null;
  let session = null;
  return {
    get started() {
      return started;
    },
    get stopped() {
      return stopped;
    },
    async probe(config) {
      return { configId: config.id, capabilities: {}, scope: null, remainingGaps: [] };
    },
    async start(context) {
      started = true;
      session = {
        sessionId: context.route.sessionId,
        route: { ...context.route },
        configId: context.config.id,
        connectionEpoch: 1,
        nativeSessionId: "native-hang",
        reportedModel: null,
        selectedModel: null,
        state: "running",
      };
      return session;
    },
    async send() {
      return { state: "delivered", request: null, deliveryId: "d2", sentAt: now() };
    },
    events() {
      return (async function* stream() {
        yield {
          eventId: "evt_hang_1",
          channel: { kind: "attempt", route: session.route },
          time: now(),
          origin: "member",
          kind: "message.delta",
          payload: { text: "working" },
        };
        while (!stopped) {
          await new Promise((resolve) => {
            release = resolve;
          });
        }
      })();
    },
    async cancel() {
      return { state: "delivered", request: null, deliveryId: null, sentAt: now() };
    },
    async stop() {
      stopped = true;
      if (release) {
        const done = release;
        release = null;
        done();
      }
      return {
        state: "stopped",
        exitCode: null,
        signal: null,
        descendantStops: [],
        evidence: ["test-stop"],
        stoppedAt: now(),
      };
    },
    async collect() {
      return {
        attemptId: session?.route.attemptId ?? "att",
        exitCode: null,
        finalText: null,
        artifacts: [],
        verification: [],
        completedAt: now(),
      };
    },
  };
};

test("run_retry_starts_a_new_run_of_the_same_graph_and_keeps_old_run", async () => {
  const { root, dataDir, state, graphId } = await prepared("new-run");
  const firstPort = finishingPort();
  const service = createService({
    root,
    dataDir,
    runPortFactory: () => firstPort,
    now,
  });
  const started = await service.submit({
    commandId: "cmd_retry_src_start",
    type: "run.start",
    projectId: state.projectId,
    payload: { graphId, baseFrom: null },
  });
  assert.equal(started.status, "completed", started.detail ?? "");
  const sourceRunId = started.result.runId;
  await service.drain();
  const source = await service.snapshot({ runId: sourceRunId });
  assert.equal(source.run.status, "completed");

  const retried = await service.submit({
    commandId: "cmd_retry_run",
    type: "run.retry",
    projectId: state.projectId,
    payload: { runId: sourceRunId },
  });
  assert.equal(retried.status, "completed", retried.detail ?? "");
  assert.notEqual(retried.result.runId, sourceRunId);
  assert.equal(retried.result.sourceRunId, sourceRunId);
  assert.equal(retried.result.graphId, graphId);
  assert.equal(retried.result.revision, 1);
  const newRunId = retried.result.runId;
  await service.drain();
  const newRun = await service.snapshot({ runId: newRunId });
  assert.equal(newRun.run.status, "completed");
  const oldRun = await service.snapshot({ runId: sourceRunId });
  assert.equal(oldRun.run.status, "completed");
  assert.equal(oldRun.run.runId, sourceRunId);
});

test("run_retry_refuses_active_run_with_stable_code", async () => {
  const { root, dataDir, state, graphId } = await prepared("active-reject");
  const port = hangingPort();
  const service = createService({
    root,
    dataDir,
    runPortFactory: () => port,
    now,
  });
  const started = await service.submit({
    commandId: "cmd_retry_active_start",
    type: "run.start",
    projectId: state.projectId,
    payload: { graphId, baseFrom: null },
  });
  assert.equal(started.status, "completed", started.detail ?? "");
  const activeRunId = started.result.runId;
  await waitFor(() => port.started, 5000, "active run start");
  const refused = await service.submit({
    commandId: "cmd_retry_active",
    type: "run.retry",
    projectId: state.projectId,
    payload: { runId: activeRunId },
  });
  assert.equal(refused.status, "failed");
  assert.equal(refused.code, "ERR_RUN_STILL_RUNNING");
  assert.match(refused.detail, /still/);
  await service.submit({
    commandId: "cmd_retry_active_cancel",
    type: "run.cancel",
    projectId: state.projectId,
    payload: { runId: activeRunId },
  });
  await service.drain();
});
