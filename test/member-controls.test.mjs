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
  candidateId: "cand_member_ctrl",
  product: "OpenCode",
  executable: process.execPath,
  argv: [],
  transport: "acp",
  version: "test",
  profile: "default",
  identityHash: "hash_member_ctrl",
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
      capabilities: {
        "permission.native": evidence,
        "conversation.send": evidence,
      },
    },
    state.agent.product,
  );
};

const interactivePort = () => {
  let started = false;
  let stopped = false;
  let releaseEvent = null;
  const queue = [];
  const sent = [];
  let session = null;
  const receipt = () => ({
    state: "delivered",
    request: null,
    deliveryId: `delivery-${sent.length}`,
    sentAt: now(),
  });
  return {
    get started() {
      return started;
    },
    get stopped() {
      return stopped;
    },
    get sent() {
      return sent;
    },
    async probe(config) {
      return {
        configId: config.id,
        capabilities: {},
        scope: null,
        remainingGaps: [],
      };
    },
    async start(context) {
      started = true;
      session = {
        sessionId: context.route.sessionId,
        route: { ...context.route },
        configId: context.config.id,
        connectionEpoch: 1,
        nativeSessionId: "native-member",
        reportedModel: null,
        selectedModel: null,
        state: "running",
      };
      return session;
    },
    async send(_session, input) {
      sent.push({ kind: input.kind, text: input.text });
      return receipt();
    },
    events() {
      return (async function* stream() {
        yield {
          eventId: "evt_member_1",
          channel: { kind: "attempt", route: session.route },
          time: now(),
          origin: "member",
          kind: "message.delta",
          payload: { text: "working" },
        };
        while (!stopped) {
          const next = await new Promise((resolve) => {
            if (queue.length > 0) resolve(queue.shift());
            else releaseEvent = resolve;
          });
          if (!next || stopped) return;
          yield next;
        }
      })();
    },
    async cancel() {
      return receipt();
    },
    async stop() {
      stopped = true;
      if (releaseEvent) {
        const resolve = releaseEvent;
        releaseEvent = null;
        resolve(null);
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

test("member_controls_require_live_session_toggle_input_send_and_revoke", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-member-controls-"));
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

  const port = interactivePort();
  const service = createService({
    root,
    dataDir,
    runPortFactory: () => port,
    now,
  });
  const started = await service.submit({
    commandId: "cmd_member_start",
    type: "run.start",
    projectId: state.projectId,
    payload: { graphId: task.graphId, baseFrom: null },
  });
  assert.equal(started.status, "completed", started.detail ?? "");
  const runId = started.result.runId;
  await waitFor(() => port.started, 5000, "port start");
  let snapshot;
  await waitFor(async () => {
    snapshot = await service.snapshot({ runId });
    return snapshot.panes.some((pane) => pane.source === "structured");
  }, 5000, "initial structured pane");
  const pane = snapshot.panes.find((item) => item.source === "structured");
  assert.ok(pane);
  assert.equal(pane.inputEnabled, false);
  assert.ok(pane.capabilities.includes("send"));
  const target = {
    runId,
    nodeId: pane.nodeId,
    attemptId: pane.attemptId,
    paneId: pane.paneId,
  };

  const disabledSend = await service.submit({
    commandId: "cmd_member_send_disabled",
    type: "member.send",
    projectId: state.projectId,
    payload: { ...target, text: "should not deliver" },
  });
  assert.equal(disabledSend.status, "rejected");
  assert.equal(disabledSend.code, "ERR_MEMBER_INPUT_DISABLED");
  assert.equal(port.sent.length, 1, "only the initial prompt may have been sent");

  const enabled = await service.submit({
    commandId: "cmd_member_input_on",
    type: "member.input.enable",
    projectId: state.projectId,
    payload: { ...target, enabled: true },
  });
  assert.equal(enabled.status, "completed", enabled.detail ?? "");
  assert.equal(enabled.result.enabled, true);
  const afterEnable = await service.snapshot({ runId });
  assert.equal(afterEnable.panes.find((item) => item.paneId === pane.paneId).inputEnabled, true);
  assert.equal(afterEnable.sessions.find((item) => item.sessionId === pane.sessionId).inputEnabled, true);

  const sent = await service.submit({
    commandId: "cmd_member_send",
    type: "member.send",
    projectId: state.projectId,
    payload: { ...target, text: "补充要求" },
  });
  assert.equal(sent.status, "completed", sent.detail ?? "");
  assert.equal(sent.result.delivery.state, "delivered");
  assert.equal(port.sent.at(-1).text, "补充要求");
  assert.equal(port.sent.at(-1).kind, "message");

  const disabled = await service.submit({
    commandId: "cmd_member_input_off",
    type: "member.input.enable",
    projectId: state.projectId,
    payload: { ...target, enabled: false },
  });
  assert.equal(disabled.status, "completed", disabled.detail ?? "");
  assert.equal(disabled.result.enabled, false);
  const afterDisable = await service.snapshot({ runId });
  assert.equal(afterDisable.panes.find((item) => item.paneId === pane.paneId).inputEnabled, false);

  const reEnabled = await service.submit({
    commandId: "cmd_member_input_on_2",
    type: "member.input.enable",
    projectId: state.projectId,
    payload: { ...target, enabled: true },
  });
  assert.equal(reEnabled.status, "completed", reEnabled.detail ?? "");
  const revoked = await service.submit({
    commandId: "cmd_member_revoke",
    type: "member.revoke",
    projectId: state.projectId,
    payload: target,
  });
  assert.equal(revoked.status, "completed", revoked.detail ?? "");
  assert.equal(revoked.result.revoked, true);
  await service.drain();
  await waitFor(() => port.stopped, 5000, "port stop after revoke");
  const finished = await service.snapshot({ runId });
  assert.equal(finished.run.status, "blocked");
  assert.equal(
    finished.panes.find((item) => item.paneId === pane.paneId).inputEnabled,
    false,
  );

  const afterEnd = await service.submit({
    commandId: "cmd_member_input_after_end",
    type: "member.input.enable",
    projectId: state.projectId,
    payload: { ...target, enabled: true },
  });
  assert.equal(afterEnd.status, "failed");
  assert.match(afterEnd.detail, /no live member session/);
});
