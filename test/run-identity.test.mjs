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
