/**
 * 越界配额接到真实运行（Task 5）。
 *
 * `ScopeGuard` 只服务 `team-run` 的夹具路径；真实的图运行（`solo-run`）靠
 * 围栏让 Agent 自己拒绝，宿主在权限请求处判定越界并计数。这里验证那个计数
 * 真的会掐断一次尝试，而不是陪着成员一直试下去。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { runSoloAgent } from "../dist/app/solo-run.js";

const now = () => new Date().toISOString();

const agent = () => ({
  candidateId: "cand_quota",
  product: "Plain CLI",
  executable: process.execPath,
  argv: ["-e", "0"],
  transport: "command",
  version: "test",
  profile: "default",
  identityHash: "cand_quota",
  selectedAt: now(),
});

/**
 * 假端口：连发 N 条越界权限请求，每次都要宿主裁决。
 *
 * `deny` 计数用来确认宿主真的拒了；如果宿主不拒，成员会一路试下去。
 */
const requestingPort = (targets) => {
  const route = {
    projectId: "proj_quota",
    runId: "run_quota",
    revision: 1,
    nodeId: "impl",
    attemptId: "att_quota",
    sessionId: "sess_quota",
  };
  const session = {
    sessionId: "sess_quota",
    route,
    configId: "cfg_quota",
    connectionEpoch: 1,
    nativeSessionId: "native_quota",
    state: "running",
  };
  const receipt = { delivered: true, at: now() };
  const state = { denied: 0, decisions: [] };
  return {
    get denied() {
      return state.denied;
    },
    get decisions() {
      return state.decisions;
    },
    session,
    async probe() {
      return { configId: "cfg_quota", capabilities: {}, scope: null, remainingGaps: [] };
    },
    async start() {
      return session;
    },
    async send(_session, input) {
      if (input.kind === "decision") {
        state.decisions.push(input.decision);
        if (input.decision === "deny") state.denied += 1;
        return receipt;
      }
      // message 本身不产生事件：越界请求由 events() 依次给出。
      return receipt;
    },
    events() {
      let index = 0;
      return (async function* iterate() {
        while (index < targets.length) {
          const target = targets[index];
          index += 1;
          // 先让宿主的 send 决策走完再发下一条：每条请求都等一个裁决。
          await new Promise((resolve) => setTimeout(resolve, 30));
          yield {
            eventId: `e${index}`,
            channel: { kind: "attempt", route },
            time: now(),
            origin: "member",
            kind: "permission.request",
            payload: {
              requestRef: { ...route, kind: "permit", connectionEpoch: 1, nativeId: String(index) },
              toolCall: { title: `写入 ${target}`, rawInput: { filePath: target } },
            },
          };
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
      return { stopped: true, reason: null };
    },
    async collect() {
      return { status: "completed", finalText: "", entries: 0, pending: [] };
    },
  };
};

const withDir = async (body) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-quota-rt-"));
  try {
    const root = path.join(dir, "root");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "src.txt"), "x", "utf8");
    await body({ dir, root });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("an_attempt_stops_once_it_exceeds_the_denial_quota", () =>
  withDir(async ({ dir, root }) => {
    // 5 个不同目标，配额允许 2 次：第 3 次就该掐断。
    const targets = ["../a.txt", "../b.txt", "../c.txt", "../d.txt", "../e.txt"];
    const port = requestingPort(targets);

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
      timeoutMs: 10_000,
      scopeQuota: { maxDenials: 2, maxTargets: 2 },
    });

    assert.equal(result.status, "blocked");
    assert.match(result.reason, /exceeded the scope-denial quota/);
    // 掐断后不再继续拒绝剩下的请求——否则等于陪它试到底。
    assert.ok(result.denials <= 3, `should stop early, got ${result.denials} denials`);
    assert.ok(port.denied <= 3, `host should stop denying early, got ${port.denied}`);
  }));

test("an_attempt_within_the_quota_is_not_interrupted", () =>
  withDir(async ({ dir, root }) => {
    // 2 个不同目标、配额允许 8 次：不该被掐断。
    const port = requestingPort(["../a.txt", "../b.txt"]);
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
      timeoutMs: 10_000,
      scopeQuota: { maxDenials: 8, maxTargets: 8 },
    });
    assert.notEqual(result.reason?.includes("scope-denial quota"), true, result.reason);
    assert.equal(result.denials, 2);
  }));
