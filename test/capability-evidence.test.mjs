/**
 * 能力证据（P0-2）：持久化、按身份重评估、createService 默认加载，以及受控
 * 许可往返探测（一次性拒绝）。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { testTmpRoot } from "./tmp-root.mjs";
import { configFor } from "../dist/app/solo-run.js";
import {
  capabilityEvidencePath,
  loadCapabilityAssessments,
  recordCapabilityEvidence,
} from "../dist/backend/capability-evidence.js";
import { probePermissionNative } from "../dist/app/capability-probe.js";
import { createService } from "../dist/backend/service.js";
import { saveProjectState } from "../dist/cli/settings.js";
import { requestKey } from "../dist/core/validate.js";

const now = () => "2026-12-15T10:00:00.000Z";

const agent = (overrides = {}) => ({
  candidateId: "cand_x",
  product: "OpenCode",
  executable: process.execPath,
  argv: [],
  transport: "acp",
  version: "2.5.1",
  profile: "default",
  identityHash: "sha256:abc",
  selectedAt: now(),
  ...overrides,
});

const evidenceFor = (config) => ({
  configId: config.id,
  source: "live",
  version: config.version,
  profile: config.profile,
  checkedAt: now(),
  identityHash: config.identityHash,
  capabilities: {
    "permission.native": { state: "verified", detail: "test round trip" },
  },
});

test("capability_evidence_is_persisted_and_reassessed_against_the_config_identity", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-cap-"));
  try {
    const dataDir = path.join(dir, "data");
    const selected = agent();
    const config = configFor(selected);
    const assessment = await recordCapabilityEvidence(
      dataDir,
      config,
      evidenceFor(config),
      "OpenCode",
    );
    assert.equal(assessment.capabilities["permission.native"].state, "verified");
    const parsed = JSON.parse(await readFile(capabilityEvidencePath(dataDir), "utf8"));
    assert.equal(parsed.version, 1);
    assert.equal(parsed.records[config.id].version, "2.5.1");

    const stateFor = (current) => ({ agent: current, leadAgent: null, dataDir });
    const loaded = await loadCapabilityAssessments(stateFor(selected));
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].capabilities["permission.native"].state, "verified");

    // 同路径换了可执行文件（指纹变）→ 重评估降级 unknown，不能沿用旧证据。
    const replaced = await loadCapabilityAssessments(
      stateFor(agent({ identityHash: "sha256:different" })),
    );
    assert.equal(replaced[0].capabilities["permission.native"].state, "unknown");

    // 版本变化同理。
    const upgraded = await loadCapabilityAssessments(
      stateFor(agent({ version: "2.6.0" })),
    );
    assert.equal(upgraded[0].capabilities["permission.native"].state, "unknown");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("create_service_loads_persisted_evidence_by_default", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-cap-svc-"));
  try {
    const root = path.join(dir, "proj");
    await mkdir(root, { recursive: true });
    const dataDir = path.join(dir, "data");
    const selected = agent();
    await saveProjectState({
      version: 1,
      projectId: "proj_t",
      root,
      dataDir,
      settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
      daemon: { instanceId: "d", createdAt: now() },
      graphs: {},
      runs: {},
      agent: selected,
    });
    const config = configFor(selected);
    await recordCapabilityEvidence(dataDir, config, evidenceFor(config), "OpenCode");

    const service = createService({ root, dataDir });
    const snapshot = await service.snapshot();
    const found = snapshot.configs.find((item) => item.configId === config.id);
    assert.ok(found, "the stored policy evidence must reach snapshot.configs");
    assert.equal(found.capabilities["permission.native"].state, "verified");
    service.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const fakePermissionPort = ({ emitRequest = true } = {}) => {
  const sent = [];
  const queue = [];
  let waiter = null;
  const push = (value) => {
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve({ value, done: false });
    } else {
      queue.push(value);
    }
  };
  const close = () => {
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve({ value: undefined, done: true });
    }
  };
  const route = {
    projectId: "proj_probe",
    runId: "run_probe",
    revision: 1,
    nodeId: "probe",
    attemptId: "att_probe_1",
    sessionId: "sess_probe_1",
  };
  const session = { sessionId: "sess_probe_1", route, connectionEpoch: 1, state: "running", nativeSessionId: "n1" };
  const port = {
    sent,
    async probe() {
      return { configId: "cfg_probe", capabilities: {} };
    },
    async start() {
      return session;
    },
    async send(_session, input) {
      sent.push(input);
      if (input.kind === "message" && emitRequest) {
        const request = { ...route, kind: "permit", connectionEpoch: 1, nativeId: "41" };
        setTimeout(() => {
          push({
            eventId: "e1",
            channel: { kind: "attempt", route },
            time: now(),
            kind: "permission.request",
            payload: {
              requestRef: request,
              toolCall: { title: "修改 probe.txt" },
              options: [
                { optionId: "allow_always", kind: "allow_always" },
                { optionId: "allow_once", kind: "allow_once" },
                { optionId: "reject_always", kind: "reject_always" },
                { optionId: "reject_once", kind: "reject_once" },
              ],
            },
          });
        }, 5);
      }
      if (input.kind === "decision") setTimeout(close, 5);
      return {
        state: "delivered",
        request: input.kind === "decision" ? input.request : null,
        deliveryId: "d1",
        sentAt: now(),
      };
    },
    events() {
      return {
        [Symbol.asyncIterator]() {
          return {
            next() {
              if (queue.length > 0) return Promise.resolve({ value: queue.shift(), done: false });
              return new Promise((resolve) => {
                waiter = resolve;
              });
            },
            return() {
              return Promise.resolve({ value: undefined, done: true });
            },
          };
        },
      };
    },
    async cancel() {
      return { state: "delivered", request: null, deliveryId: "d2", sentAt: now() };
    },
    async resume() {
      return session;
    },
    async stop() {
      close();
      return {
        state: "stopped",
        exitCode: 0,
        signal: null,
        descendantStops: [],
        evidence: ["fake"],
        stoppedAt: now(),
      };
    },
    async collect() {
      return { attemptId: "att_probe_1", exitCode: 0, finalText: "", artifacts: [], verification: [], completedAt: now() };
    },
  };
  return port;
};

test("a_controlled_permission_round_trip_yields_verified_evidence_and_denies_once", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-cap-probe-"));
  try {
    const port = fakePermissionPort();
    const result = await probePermissionNative({
      agent: agent(),
      dataDir: dir,
      portFactory: () => port,
      now,
      timeoutMs: 2_000,
    });
    assert.equal(result.ok, true, result.reason ?? "");
    assert.equal(result.evidence.source, "live");
    assert.equal(result.evidence.capabilities["permission.native"].state, "verified");
    const decision = port.sent.find((input) => input.kind === "decision");
    assert.ok(decision, "the probe must send a decision back to the native call");
    assert.equal(decision.decision, "deny");
    assert.equal(decision.request.nativeId, "41");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a_probe_that_sees_no_permission_request_fails_honestly", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-cap-probe2-"));
  try {
    const port = fakePermissionPort({ emitRequest: false });
    const result = await probePermissionNative({
      agent: agent(),
      dataDir: dir,
      portFactory: () => port,
      now,
      timeoutMs: 300,
    });
    assert.equal(result.ok, false);
    assert.match(result.reason ?? "", /no native permission request/);
    assert.equal(result.evidence, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


// ---------------------------------------------------------------------------
// B2：团队冷启动的许可预检（同一配置第二岗位命中缓存；失败立即拒绝且零待决）
// ---------------------------------------------------------------------------

const teamAgents = () => ({
  member: agent({
    candidateId: "cand_team_member",
    product: "OpenCode",
    version: "2.5.1",
    profile: "default",
    identityHash: "sha256:member-team",
  }),
  lead: agent({
    candidateId: "cand_team_lead",
    product: "DeepSeek Harness",
    version: "0.2.2",
    profile: "default",
    identityHash: "sha256:lead-team",
  }),
});

const permissionEvidenceFor = (config) => ({
  configId: config.id,
  source: "live",
  version: config.version,
  profile: config.profile,
  checkedAt: now(),
  identityHash: config.identityHash,
  capabilities: {
    "permission.native": { state: "verified", detail: "test permission round trip" },
  },
});

/** 团队运行用受控端口：spec/cases 正常结束，implement 发出一次文件许可请求。 */
const teamPortFactory = ({ emitPermission = true } = {}) => {
  const stats = {
    sent: [],
    decisions: new Map(),
    permissionRequests: [],
  };
  const factory = () => {
    const queue = [];
    const waiters = [];
    let closed = false;
    const push = (event) => {
      if (closed) return;
      const waiter = waiters.shift();
      if (waiter) waiter({ value: event, done: false });
      else queue.push(event);
    };
    const close = () => {
      closed = true;
      while (waiters.length > 0) {
        waiters.shift()({ value: undefined, done: true });
      }
    };
    const port = {
      async probe() {
        return { configId: "cfg_team", capabilities: {}, scope: null, remainingGaps: [] };
      },
      async start(context) {
        const nodeId = context.route.nodeId;
        if (nodeId === "implement") {
          await mkdir(path.join(context.cwd, "src", "export"), { recursive: true });
          await writeFile(
            path.join(context.cwd, "src", "export", "result.js"),
            "export const value = 1;\n",
            "utf8",
          );
        }
        if (nodeId === "cases") {
          await mkdir(path.join(context.cwd, "tests"), { recursive: true });
          await writeFile(
            path.join(context.cwd, "tests", "team.test.cjs"),
            'console.log("team test ok");\n',
            "utf8",
          );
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
        stats.sent.push({ nodeId: session.route.nodeId, ...input });
        if (input.kind === "message") {
          const nodeId = session.route.nodeId;
          if (nodeId === "implement" && emitPermission) {
            const request = {
              ...session.route,
              kind: "permit",
              connectionEpoch: 1,
              nativeId: "perm-impl",
            };
            stats.permissionRequests.push(request);
            setTimeout(() => {
              push({
                eventId: `ev-${request.nativeId}`,
                channel: { kind: "attempt", route: session.route },
                time: now(),
                origin: "member",
                kind: "permission.request",
                payload: {
                  requestRef: request,
                  toolCall: {
                    title: "逻辑写入 src/export/result.js",
                    rawInput: { filePath: "src/export/result.js" },
                  },
                },
              });
            }, 5);
          } else {
            setTimeout(close, 5);
          }
        } else if (input.kind === "decision") {
          const key = requestKey(input.request);
          stats.decisions.set(key, (stats.decisions.get(key) ?? 0) + 1);
          setTimeout(() => {
            push({
              eventId: "ev-decision-ack",
              channel: { kind: "attempt", route: session.route },
              time: now(),
              origin: "member",
              kind: "message.delta",
              payload: { text: input.decision === "approve" ? "已确认" : "已拒绝" },
            });
            close();
          }, 5);
        }
        return {
          state: "delivered",
          request: input.kind === "decision" ? input.request : null,
          deliveryId: "d-team",
          sentAt: now(),
        };
      },
      events() {
        return {
          [Symbol.asyncIterator]() {
            return {
              next() {
                if (queue.length > 0) {
                  return Promise.resolve({ value: queue.shift(), done: false });
                }
                if (closed) return Promise.resolve({ value: undefined, done: true });
                return new Promise((resolve) => {
                  waiters.push(resolve);
                });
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
        return { state: "delivered", request: null, deliveryId: "d-cancel", sentAt: now() };
      },
      async resume() {
        throw new Error("not resumable");
      },
      async stop() {
        close();
        return {
          state: "stopped",
          exitCode: 0,
          signal: null,
          descendantStops: [],
          evidence: ["test"],
          stoppedAt: now(),
        };
      },
      async collect() {
        return {
          attemptId: "att",
          exitCode: 0,
          finalText: "done",
          artifacts: [],
          verification: [],
          completedAt: now(),
        };
      },
    };
    return port;
  };
  return { factory, stats };
};

const teamTestState = async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-b2-team-"));
  const root = path.join(dir, "project");
  const dataDir = path.join(dir, "data");
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
  const { loadProjectState, saveProjectState } = await import("../dist/cli/settings.js");
  const { createTask, confirmTask } = await import("../dist/cli/tasks.js");
  const state = await loadProjectState(root, dataDir);
  const task = await createTask(state, "change-and-verify", "实现 CSV 导出并验证");
  await confirmTask(state, task.graphId);
  const agents = teamAgents();
  state.agent = agents.member;
  state.leadAgent = agents.lead;
  await saveProjectState(state);
  return { dir, root, dataDir, state, graphId: task.graphId };
};

test("team_first_write_probes_before_permission", async () => {
  const { dir, dataDir, state, graphId } = await teamTestState();
  try {
    const { runTask, preflightPermissionCapability } = await import("../dist/cli/tasks.js");
    const { recordSoloPermit } = await import("../dist/app/solo-run.js");
    const { readRunView, buildSnapshot } = await import("../dist/backend/read-model.js");
    const { loadCapabilityAssessments } = await import("../dist/backend/capability-evidence.js");
    const { requestKey } = await import("../dist/core/validate.js");

    const { factory, stats } = teamPortFactory({ emitPermission: true });
    let probes = 0;
    let midRunWriterCaps = null;
    let runIdSeen = null;
    const handled = new Set();

    const result = await runTask(state, graphId, {
      portFactory: factory,
      scopeProbe: async () => ({
        writableRoots: [],
        policy: "workspace-write",
        enforcedBy: "test",
        parentChildTested: false,
        evidence: ["test scope probe did not run"],
        checkedAt: now(),
        verified: false,
        unverifiedReasons: ["test"],
      }),
      permissionProbe: async (options) => {
        probes += 1;
        const config = configFor(options.agent);
        return { ok: true, evidence: permissionEvidenceFor(config) };
      },
      onStarted: (run) => {
        runIdSeen = run.runId;
      },
      onPending: async (pending) => {
        if (!runIdSeen) return;
        const decisionFile = path.join(dataDir, "runs", runIdSeen, "decisions.json");
        // 在许可等待期间看一次快照：writer 窗格必须已经拿到 approve 能力。
        if (midRunWriterCaps === null && pending.length > 0) {
          await new Promise((resolve) => setTimeout(resolve, 80));
          const run = state.runs[runIdSeen];
          const view = await readRunView(run);
          const configs = await loadCapabilityAssessments(state);
          const snapshot = buildSnapshot({
            state,
            runId: runIdSeen,
            view: view ?? null,
            configs,
          });
          const writer = snapshot.panes.find((pane) => pane.paneId === "pane_implement");
          midRunWriterCaps = writer?.capabilities ?? null;
        }
        for (const item of pending) {
          const key = requestKey(item.request);
          if (handled.has(key)) continue;
          handled.add(key);
          await recordSoloPermit(decisionFile, key, "approve");
        }
      },
    });

    assert.equal(result.status, "completed", result.reason ?? "");
    // 冷启动只有第一个写岗位做一次受控许可往返；同一精确配置的第二岗位
    //（cases）命中证据缓存（也验证了模型身份一致时不会重复探测）。
    assert.equal(probes, 1, `expected exactly one permission probe, got ${probes}`);
    assert.ok(
      Array.isArray(midRunWriterCaps) && midRunWriterCaps.includes("approve"),
      `writer pane must offer approve while waiting, got ${JSON.stringify(midRunWriterCaps)}`,
    );
    assert.equal(stats.permissionRequests.length, 1, "one native permission request expected");
    const key = requestKey(stats.permissionRequests[0]);
    assert.equal(stats.decisions.get(key), 1, "the decision must be delivered once");

    // 换版本、profile 或入口指纹后必须重新核实（旧证据不得继承）。
    const probeForIdentity = async (overrides) => {
      const changed = { ...state.agent, ...overrides, selectedAt: now() };
      let calls = 0;
      const answer = await preflightPermissionCapability(
        { ...state, agent: changed },
        changed,
        { readOnly: false, allowFileApproval: true, approvalOperations: [] },
        {
          dataDir,
          permissionProbe: async (options) => {
            calls += 1;
            const config = configFor(options.agent);
            return { ok: true, evidence: permissionEvidenceFor(config) };
          },
        },
      );
      return { calls, verified: answer.permissionCapabilityVerified };
    };
    // 同一身份再问一次：不再探测。
    assert.deepEqual(
      await probeForIdentity({}),
      { calls: 0, verified: true },
      "same identity must reuse cached evidence",
    );
    // 版本变了、profile 变了、指纹变了：各自重新探测一次。
    for (const change of [{ version: "2.6.0" }, { profile: "other" }, { identityHash: "sha256:new-fp" }]) {
      const first = await probeForIdentity(change);
      assert.equal(first.verified, true);
      assert.equal(first.calls, 1, `identity change ${JSON.stringify(change)} must re-probe`);
      const second = await probeForIdentity(change);
      assert.deepEqual(second, { calls: 0, verified: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("team_probe_failure_blocks_immediately_with_no_pending_requests", async () => {
  const { dir, state, graphId, dataDir } = await teamTestState();
  try {
    const { runTask } = await import("../dist/cli/tasks.js");
    const { factory, stats } = teamPortFactory({ emitPermission: true });
    const startedAt = Date.now();
    const result = await runTask(state, graphId, {
      portFactory: factory,
      scopeProbe: async () => ({
        writableRoots: [],
        policy: "workspace-write",
        enforcedBy: "test",
        parentChildTested: false,
        evidence: ["test"],
        checkedAt: now(),
        verified: false,
        unverifiedReasons: ["test"],
      }),
      permissionProbe: async () => ({
        ok: false,
        reason: "no native permission request observed",
      }),
    });
    const elapsed = Date.now() - startedAt;
    assert.notEqual(result.status, "completed");
    assert.match(result.reason ?? "", /permission\.native capability is not verified/);
    assert.match(result.reason ?? "", /no native permission request observed/);
    const run = Object.values(state.runs)[0];
    assert.ok(run, "the run should be recorded");
    assert.deepEqual(run.pendingRequests, [], "a failed probe must leave no pending requests");
    // 立即拒绝而非等待 180/240 秒。
    assert.ok(elapsed < 8_000, `probe failure must fail fast, took ${elapsed}ms`);
    const decisions = stats.sent.filter((item) => item.kind === "decision");
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].decision, "deny");
    // 没有批准任何决定。
    assert.equal(
      stats.sent.some((item) => item.kind === "decision" && item.decision === "approve"),
      false,
    );
    const evidence = JSON.parse((await readFile(capabilityEvidencePath(dataDir), "utf8").catch(() => "{}")));
    assert.deepEqual(evidence.records ?? {}, {}, "failed probe must not persist verified evidence");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
