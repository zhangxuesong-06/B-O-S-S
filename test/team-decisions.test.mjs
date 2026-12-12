/**
 * 团队运行能收到用户决定（2026-12-12）。
 *
 * `decideRun` / `answerRun` 改成按请求寻址后写的是 `permits` / `answers`
 * 两个映射，而 `waitForDecisions` 仍只读顶层 `permit` / `answer`——团队运行
 * 于是永远等不到决定：用户批了、文件里写进去了，运行却一直停在
 * `awaiting_user` 直到 180 秒超时。
 *
 * 这里真跑一次脚本化团队（`BOSS_TEAM_FAKE=1`），在运行挂起时用公开的
 * `decideRun` / `answerRun` 写决定，验证运行能继续。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const settings = {
  filePolicy: "auto",
  delegation: "auto",
  memberInput: false,
  concurrency: 2,
};

const confirmedGraph = () => ({
  graphId: "tg_team",
  revision: 1,
  objective: "实现 CSV 导出",
  workspace: { root: "", mode: "files" },
  constraints: {},
  routing: { mode: "auto", pool: "default" },
  delegation: { mode: "auto", minimumWorkers: 1, workerNodes: ["spec"], distinctOwners: [] },
  nodes: [
    {
      id: "spec",
      title: "约定",
      role: "analysis",
      instruction: "约定格式",
      inputs: [],
      outputs: [],
      requiredCapabilities: [],
      workspacePolicy: "files",
      permissionProfile: "standard",
      acceptance: ["格式已约定"],
      readScopes: ["."],
      writeScopes: [],
      approvalOperations: [],
      tempDir: "tmp/spec",
    },
  ],
  edges: [],
  finalAcceptance: { mode: "user", requiredEvidence: [] },
  state: "confirmed",
  hash: "h",
  blockers: [],
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a_team_run_receives_decisions_written_by_request_key", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-team-decide-"));
  const previous = process.env.BOSS_TEAM_FAKE;
  process.env.BOSS_TEAM_FAKE = "1";
  try {
    const root = path.join(dir, "proj");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
    const graph = confirmedGraph();
    graph.workspace.root = root;
    const state = {
      version: 1,
      projectId: "proj_team",
      root,
      dataDir: path.join(dir, "data"),
      settings,
      daemon: { instanceId: "d", createdAt: new Date().toISOString() },
      graphs: { tg_team: graph },
      runs: {},
    };

    const { runTask, decideRun, answerRun } = await import("../dist/cli/tasks.js");
    const running = runTask(state, "tg_team", {});

    // 等运行挂起、待决请求登记出来。
    let run = null;
    for (let index = 0; index < 200; index += 1) {
      await sleep(50);
      run = Object.values(state.runs)[0] ?? null;
      if (run && run.pendingRequests.length > 0) break;
    }
    assert.ok(run, "a run should be registered");
    assert.ok(run.pendingRequests.length > 0, "the run should be waiting for a decision");

    const permitRequest = run.pendingRequests.find((item) => item.request.kind === "permit");
    const askRequest = run.pendingRequests.find((item) => item.request.kind === "ask");
    assert.ok(permitRequest, "a permit request should be pending");
    assert.ok(askRequest, "an ask request should be pending");

    // 用公开入口按请求写决定——这正是 CLI 的做法。
    const permitReceipt = await decideRun(state, run.runId, "approve", permitRequest.request);
    assert.equal(permitReceipt.ok, true);

    // 写入方写的是按请求寻址的映射，不是顶层 `permit`——旧读取方只看顶层，
    // 所以永远等不到。这条断言把"两边形状"的差异钉在测试里。
    const written = JSON.parse(await readFile(permitReceipt.file, "utf8"));
    assert.equal(typeof written.permits, "object", "the writer keys decisions by request");
    assert.equal("permit" in written, false, "the writer no longer writes a flat permit");
    const answerReceipt = await answerRun(state, run.runId, "保留末尾换行", askRequest.request);
    assert.equal(answerReceipt.ok, true);
    // 回执要带决定文件路径：丢了它用户不知道答案写到哪。
    assert.equal(typeof answerReceipt.file, "string");

    const finished = await running;
    // 决定生效了：运行不再停在 awaiting_user。
    assert.notEqual(
      finished.status,
      "awaiting_user",
      `the run must consume the decision, not wait for the timeout: ${JSON.stringify(finished.pendingRequests)}`,
    );

    // 团队证据落进运行状态，再由读模型带进快照的 `run.team`。
    const persisted = state.runs[run.runId];
    assert.deepEqual(persisted.teamEvidence, {
      askToolAnswer: "保留末尾换行",
      userDecisionSource: "cli-user",
      executions: 1,
    });

    const { buildSnapshot } = await import("../dist/backend/read-model.js");
    const snapshot = buildSnapshot({
      state,
      runId: run.runId,
      view: null,
      configs: [],
      now: () => new Date().toISOString(),
    });
    assert.deepEqual(snapshot.run.team, persisted.teamEvidence);
  } finally {
    if (previous === undefined) delete process.env.BOSS_TEAM_FAKE;
    else process.env.BOSS_TEAM_FAKE = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
