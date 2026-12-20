/**
 * 运行标识回归（2026-12-09）。
 *
 * 团队运行与多节点图运行曾把请求引用写成固定标识（`run_scripted_team`、
 * `run_real_team`，或图运行里的节点名），而 `runTask` 会把它们原样写进
 * `project.json` 的待决请求。前端按快照校验 `request.runId` 是否等于当前
 * 运行时，这类引用永远对不上，用户也就无法为它发出决定命令。
 *
 * 这里钉住两点：调用方给出的真实标识必须一路到达请求引用；没有给出时
 * 保留旧的固定值，独立场景（`test/scenarios/live-team.mjs`）不受影响。
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runScriptedTeam } from "../dist/app/team-run.js";
import { runSoloAgent } from "../dist/app/solo-run.js";

const now = () => new Date().toISOString();

const selectedAgent = () => ({
  candidateId: "cand_identity",
  product: "TestAgent",
  executable: process.execPath,
  argv: ["-e", "0"],
  transport: "acp",
  version: "1.0",
  profile: "default",
  identityHash: "cand_identity",
  selectedAt: now(),
});

/**
 * 假端口：把 start() 收到的路由记下来，随后像真实适配器那样用同一路由
 * 发出一条原生许可请求，再结束事件流。
 */
const identityPort = (captured, sessionOverrides = {}) => {
  let emitted = false;
  return {
    async probe() {
      return { configId: "cfg_identity", capabilities: {} };
    },
    async start(context) {
      captured.push(context.route);
      return {
        sessionId: context.route.sessionId,
        route: context.route,
        configId: "cfg_identity",
        connectionEpoch: 1,
        nativeSessionId: null,
        state: "running",
        ...sessionOverrides,
      };
    },
    async send(_session, input) {
      return {
        state: "delivered",
        request: input.request ?? null,
        deliveryId: `delivery_${input.kind}`,
        sentAt: now(),
      };
    },
    async *events(session) {
      if (emitted) return;
      emitted = true;
      yield {
        eventId: "ev_identity",
        channel: { kind: "attempt", route: session.route },
        time: now(),
        origin: "member",
        kind: "permission.request",
        payload: {
          requestRef: {
            ...session.route,
            kind: "permit",
            connectionEpoch: 1,
            nativeId: "7",
          },
          toolCall: { title: "写入实现", rawInput: { path: "src/impl.js" } },
        },
      };
    },
    async cancel() {
      return { state: "unsupported", request: null, deliveryId: null, sentAt: now() };
    },
    async resume() {
      throw new Error("not resumable");
    },
    async stop() {
      return {
        state: "stopped",
        exitCode: 0,
        signal: null,
        descendantStops: [],
        evidence: ["fake port"],
        stoppedAt: now(),
      };
    },
    async collect(session) {
      return {
        attemptId: session.route.attemptId,
        exitCode: 0,
        finalText: "ok",
        artifacts: [],
        verification: [],
        completedAt: now(),
      };
    },
  };
};

test("scripted_team_persists_the_real_project_and_run_identity", async () => {
  const pendingSeen = [];
  const result = await runScriptedTeam({
    projectId: "proj_real",
    runId: "run_real_123",
    decide: async () => ({ permit: "approve", answer: "好", source: "test" }),
    onPending: (pending) => pendingSeen.push(pending),
  });

  assert.equal(result.aTurnResolved, true);
  const pending = pendingSeen[0];
  assert.ok(pending, "onPending must fire");
  for (const ref of [pending.ask.ref, pending.permit.ref]) {
    assert.equal(ref.projectId, "proj_real");
    assert.equal(ref.runId, "run_real_123");
  }
});

test("scripted_team_keeps_its_fixture_identity_when_the_caller_omits_one", async () => {
  const pendingSeen = [];
  await runScriptedTeam({
    decide: async () => ({ permit: "deny", answer: "不", source: "test" }),
    onPending: (pending) => pendingSeen.push(pending),
  });
  const ref = pendingSeen[0].permit.ref;
  // 独立场景与夹具一直依赖这两个值；缺省时不得改变。
  assert.equal(ref.projectId, "proj_scripted_team");
  assert.equal(ref.runId, "run_scripted_team");
});

test("solo_run_uses_the_run_identity_given_by_its_caller", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "boss-identity-root-"));
  const runRoot = await mkdtemp(path.join(os.tmpdir(), "boss-identity-run-"));
  await writeFile(path.join(root, "note.txt"), "keep\n", "utf8");
  await mkdir(path.join(root, "src"), { recursive: true });

  const captured = [];
  const pendingSeen = [];
  const result = await runSoloAgent({
    root,
    runRoot,
    agent: selectedAgent(),
    goal: "验证标识",
    instruction: "写一个文件",
    nodeId: "implement",
    role: "implementation",
    projectId: "proj_real",
    runId: "run_solo_real",
    // 逐请求授权：文件操作许可需要节点策略允许（allowFileApproval）。
    allowFileApproval: true,
    decide: async () => "approve",
    onPending: (pending) => pendingSeen.push(...pending),
    portFactory: () => identityPort(captured),
    timeoutMs: 10_000,
  });

  assert.equal(result.status, "completed");
  assert.equal(captured.length, 1);
  // 图运行的运行目录名是节点名；真实 runId 必须来自调用方。
  assert.equal(captured[0].runId, "run_solo_real");
  assert.equal(captured[0].projectId, "proj_real");
  assert.ok(pendingSeen.length >= 1, "the permission request must reach onPending");
  assert.equal(pendingSeen[0].request.runId, "run_solo_real");
  assert.equal(pendingSeen[0].request.projectId, "proj_real");
});

test("solo_run_keeps_the_legacy_identity_when_the_caller_omits_one", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "boss-identity-root-"));
  const runRoot = await mkdtemp(path.join(os.tmpdir(), "boss-identity-run-"));
  await writeFile(path.join(root, "note.txt"), "keep\n", "utf8");

  const captured = [];
  await runSoloAgent({
    root,
    runRoot,
    agent: selectedAgent(),
    goal: "验证缺省",
    instruction: "不写",
    nodeId: "edit",
    role: "implementation",
    decide: async () => "deny",
    portFactory: () => identityPort(captured),
    timeoutMs: 10_000,
  });

  assert.equal(captured[0].projectId, "proj_solo");
  assert.equal(captured[0].runId, path.basename(runRoot));
});

test("revision_two_and_retry_get_new_routes", async () => {
  const { mkdtemp, mkdir, rm, writeFile } = await import("node:fs/promises");
  const { testTmpRoot } = await import("./tmp-root.mjs");
  const { runGraphTeam } = await import("../dist/app/graph-team.js");
  const { attemptRouteFor } = await import("../dist/app/graph-team.js");

  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-b5-identity-"));
  try {
    const project = path.join(dir, "project");
    await mkdir(path.join(project, "src"), { recursive: true });
    await writeFile(path.join(project, "readme.md"), "# demo\n", "utf8");
    const agent = () => selectedAgent();

    const runRevision = async (revision, { failFirst = false } = {}) => {
      const captured = [];
      let implementAttempts = 0;
      const contexts = new Map();
      const portFactory = () => {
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
          while (waiters.length > 0) waiters.shift()({ value: undefined, done: true });
        };
        return {
          async probe() {
            return { configId: "cfg_identity", capabilities: {}, scope: null, remainingGaps: [] };
          },
          async start(context) {
            captured.push({
              nodeId: context.route.nodeId,
              route: context.route,
              plan: context.plan,
              permissionProfile: context.permissionProfile,
              cwd: context.cwd,
            });
            contexts.set(context.route.sessionId, context);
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
              setTimeout(async () => {
                const context = contexts.get(session.sessionId);
                const { cwd } = context;
                const nodeId = session.route.nodeId;
                if (nodeId === "implement") {
                  implementAttempts += 1;
                  const good = !failFirst || implementAttempts > 1;
                  await mkdir(path.join(cwd, "src", "export"), { recursive: true });
                  await writeFile(
                    path.join(cwd, "src", "export", "index.js"),
                    good
                      ? 'export function exportCsv(rows){return rows.map(r=>r.join(",")).join("\\n");}\n'
                      : 'export function exportCsv(rows){return "bad";}\n',
                    "utf8",
                  );
                } else if (nodeId === "cases") {
                  await mkdir(path.join(cwd, "tests"), { recursive: true });
                  await writeFile(
                    path.join(cwd, "tests", "csv.test.cjs"),
                    [
                      'const assert = require("node:assert");',
                      'const { exportCsv } = require("../src/export/index.js");',
                      'assert.equal(exportCsv([["a","b"]]), "a,b");',
                      'console.log("ok");',
                      "",
                    ].join("\n"),
                    "utf8",
                  );
                }
                push({
                  eventId: `e_${nodeId}_${Date.now()}`,
                  channel: { kind: "attempt", route: session.route },
                  time: now(),
                  origin: "member",
                  kind: "message.delta",
                  payload: { text: `${nodeId} done` },
                });
                close();
              }, 5);
            }
            return {
              state: "delivered",
              request: null,
              deliveryId: "d-identity",
              sentAt: now(),
            };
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
          async collect(session) {
            return {
              attemptId: session.route.attemptId,
              exitCode: 0,
              finalText: "done",
              artifacts: [],
              verification: [],
              completedAt: now(),
            };
          },
        };
      };

      const runRoot = path.join(dir, `run_${revision}_${failFirst ? "retry" : "plain"}`);
      await mkdir(runRoot, { recursive: true });
      const graph = {
        graphId: "tg_identity",
        revision,
        objective: "实现 CSV 导出",
        hash: `hash_rev${revision}`,
        state: "confirmed",
        nodes: [
          { id: "spec", role: "analysis", instruction: "约定格式" },
          { id: "implement", role: "implementation", instruction: "实现导出" },
          { id: "cases", role: "test-author", instruction: "写测试" },
        ],
        edges: [],
      };
      const result = await runGraphTeam({
        root: project,
        runRoot,
        graph,
        lead: { ...agent(), product: "DeepSeek Harness", candidateId: "cand_identity_lead" },
        member: agent(),
        decideFile: path.join(runRoot, "decisions.json"),
        projectId: "proj_identity",
        runId: `run_identity_${revision}`,
        portFactory,
        timeoutMs: 10_000,
      });
      return { result, captured };
    };

    const rev1 = await runRevision(1);
    assert.equal(rev1.result.status, "completed", rev1.result.reason ?? "");
    const rev1Implement = rev1.captured.find((item) => item.nodeId === "implement");
    assert.ok(rev1Implement);
    assert.equal(rev1Implement.route.attemptId, "att_implement_1");
    assert.equal(rev1Implement.route.sessionId, "sess_implement_1");
    assert.equal(rev1Implement.route.revision, 1);
    assert.equal(rev1Implement.plan.graphId, "tg_identity");
    assert.equal(rev1Implement.plan.revision, 1);
    assert.equal(rev1Implement.plan.hash, "hash_rev1");
    assert.equal(rev1Implement.permissionProfile, "workspace-write");

    const rev2 = await runRevision(2, { failFirst: true });
    assert.equal(rev2.result.status, "completed", rev2.result.reason ?? "");
    const rev2Implements = rev2.captured.filter((item) => item.nodeId === "implement");
    assert.equal(rev2Implements.length, 2, "the failed test must retry the implementation node");
    const [first, retry] = rev2Implements;
    assert.notEqual(first.route.attemptId, retry.route.attemptId);
    assert.notEqual(first.route.sessionId, retry.route.sessionId);
    assert.equal(first.route.attemptId, "att_implement_2");
    assert.equal(first.route.sessionId, "sess_implement_2");
    assert.equal(first.route.revision, 2);
    assert.equal(first.plan.revision, 2);
    assert.equal(first.plan.hash, "hash_rev2");
    assert.notEqual(first.route.attemptId, rev1Implement.route.attemptId);
    assert.notEqual(first.route.sessionId, rev1Implement.route.sessionId);
    assert.notEqual(first.cwd, retry.cwd ?? "");
    assert.notEqual(retry.route.attemptId, rev1Implement.route.attemptId);
    // 公式与共享分配器一致：重试 ordinal=2 换一组新身份。
    assert.deepEqual(
      attemptRouteFor(2, "implement", 2),
      { attemptId: retry.route.attemptId, sessionId: retry.route.sessionId },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
