import assert from "node:assert/strict";
import test from "node:test";

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { runWorkflow } from "../dist/app/workflow.js";
import { runCsvThreeRounds } from "./scenarios/csv-project.mjs";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

test("csv_three_rounds", async () => {
  const result = await runCsvThreeRounds();
  const actual = {
    csvFixtureBytesMatch: result.csvFixtureBytesMatch,
    duplicateAppliedArtifacts: result.duplicateAppliedArtifacts,
    originalIndexPreserved: result.originalIndexPreserved,
    lastSmallTaskWorkers: result.lastSmallTaskWorkers,
  };
  assert.deepEqual(actual, {
    csvFixtureBytesMatch: true,
    duplicateAppliedArtifacts: 0,
    originalIndexPreserved: true,
    lastSmallTaskWorkers: 0,
  });
  console.log(
    resultLine(
      "csv_three_rounds",
      {
        csvFixtureBytesMatch: true,
        duplicateAppliedArtifacts: 0,
        originalIndexPreserved: true,
        lastSmallTaskWorkers: 0,
      },
      actual,
      {
        format: result.format,
        applied: result.applied,
        reapplied: result.reapplied,
        smallChange: result.smallChange,
        root: result.root,
      },
    ),
  );
});

test("approval_gates_delivery", async () => {
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t24-approval")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t24-approval-"));
  await mkdir(root, { recursive: true });
  const target = path.join(root, "out.txt");
  const plan = {
    runId: "run_approval",
    nodeId: "verify",
    attemptId: "att_approval",
    format: "plain",
    artifacts: [
      { targetPath: target, data: "approved", source: "implement.patch" },
      { targetPath: path.join(root, "extra.txt"), data: "extra", source: "cases.test-patch" },
    ],
  };
  const bindings = (approval) => ({
    root,
    storageDir: path.join(root, "artifacts"),
    journalDir: path.join(root, "journal"),
    testOnly: true,
    approval,
  });

  // 未决定：不写任何文件。
  const undecided = await runWorkflow(plan, bindings(undefined));
  const undecidedExists = await readFile(target, "utf8").then(
    () => true,
    () => false,
  );
  // 拒绝：不写任何文件。
  const rejected = await runWorkflow(plan, bindings(false));
  const rejectedExists = await readFile(target, "utf8").then(
    () => true,
    () => false,
  );
  // 只选实现产物：只应用所选。
  const selected = await runWorkflow(plan, {
    ...bindings(undefined),
    selectedSources: ["implement.patch"],
  });
  const selectedWritten = await readFile(target, "utf8");
  const extraExists = await readFile(path.join(root, "extra.txt"), "utf8").then(
    () => true,
    () => false,
  );

  const actual = {
    undecidedWrites: undecided.applied.operations.length,
    rejectedWrites: rejected.applied.operations.length,
    selectedWrites: selected.applied.operations.length,
    selectedText: selectedWritten,
    extraWritten: extraExists,
  };
  assert.deepEqual(actual, {
    undecidedWrites: 0,
    rejectedWrites: 0,
    selectedWrites: 1,
    selectedText: "approved",
    extraWritten: false,
  });
  console.log(
    resultLine("approval_gates_delivery", actual, actual, {
      undecidedExists,
      rejectedExists,
      selectedStatus: selected.applied.status,
    }),
  );
});

import {
  runFailedAcceptanceFallback,
  runLiteratureFolderScenario,
  runTsvThreeRounds,
} from "./scenarios/t24-extra.mjs";

test("tsv_three_rounds", async () => {
  const result = await runTsvThreeRounds();
  const actual = {
    tsvBytesMatch: result.tsvBytesMatch,
    duplicateAppliedArtifacts: result.duplicateAppliedArtifacts,
    originalIndexPreserved: result.originalIndexPreserved,
  };
  assert.deepEqual(actual, {
    tsvBytesMatch: true,
    duplicateAppliedArtifacts: 0,
    originalIndexPreserved: true,
  });
  console.log(resultLine("tsv_three_rounds", actual, actual, { root: result.root }));
});

test("failed_acceptance_fallback", async () => {
  const result = await runFailedAcceptanceFallback();
  const actual = {
    unapprovedWrites: result.unapprovedWrites,
    worktreeUnchanged: result.worktreeUnchanged,
    indexUnchanged: result.indexUnchanged,
    contentUnchanged: result.contentUnchanged,
  };
  assert.deepEqual(actual, {
    unapprovedWrites: 0,
    worktreeUnchanged: true,
    indexUnchanged: true,
    contentUnchanged: true,
  });
  console.log(
    resultLine("failed_acceptance_fallback", actual, actual, { root: result.root }),
  );
});

test("literature_folder_delivery", async () => {
  const result = await runLiteratureFolderScenario();
  const actual = {
    summaryMatch: result.summaryMatch,
    indexMatch: result.indexMatch,
    duplicateAppliedArtifacts: result.duplicateAppliedArtifacts,
    applied: result.applied,
  };
  assert.deepEqual(actual, {
    summaryMatch: true,
    indexMatch: true,
    duplicateAppliedArtifacts: 0,
    applied: 2,
  });
  console.log(
    resultLine("literature_folder_delivery", actual, actual, { root: result.root }),
  );
});

test("paused_attempt_cannot_deliver", async () => {
  // T19/T21 联动：产出产物的尝试被宿主暂停时，交付必须为 0 次写入，
  // 即使产物内容完整、用户已批准。
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t24-paused")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t24-paused-"));
  await mkdir(root, { recursive: true });
  const target = path.join(root, "out.txt");
  const plan = {
    runId: "run_paused",
    nodeId: "verify",
    attemptId: "att_paused",
    format: "plain",
    artifacts: [
      { targetPath: target, data: "should-not-write", source: "implement.patch" },
    ],
  };
  const bindings = (extra) => ({
    root,
    storageDir: path.join(root, "artifacts"),
    journalDir: path.join(root, "journal"),
    testOnly: true,
    approval: true,
    attemptId: "att_paused",
    ...extra,
  });

  const paused = await runWorkflow(plan, bindings({ pausedAttempts: ["att_paused"] }));
  const pausedExists = await readFile(target, "utf8").then(
    () => true,
    () => false,
  );
  const resumed = await runWorkflow(plan, bindings({ pausedAttempts: [] }));
  const resumedText = await readFile(target, "utf8").then(
    (text) => text,
    () => null,
  );

  const actual = {
    pausedBlocked: paused.blockedByPause === true,
    pausedWrites: paused.applied.operations.length,
    pausedStatus: paused.applied.status,
    pausedTargetExists: pausedExists,
    resumedWrites: resumed.applied.operations.length,
    resumedText,
  };
  assert.deepEqual(actual, {
    pausedBlocked: true,
    pausedWrites: 0,
    pausedStatus: "blocked",
    pausedTargetExists: false,
    resumedWrites: 1,
    resumedText: "should-not-write",
  });
  console.log(resultLine("paused_attempt_cannot_deliver", actual, actual, { root }));
});

// ---- 多节点真实路径的零模型回归：组合、宿主测试、失败退回 ----

const graphFakePort = (options = {}) => {
  const sessions = new Map();
  let attempt = 0;
  const pushQueue = () => {
    const state = { queue: [], waiters: [], closed: false };
    return state;
  };
  return {
    async probe() {
      return { configId: "cfg_graph", capabilities: {}, scope: null, remainingGaps: [] };
    },
    async start(context) {
      if (options.startThrows) throw new Error(options.startThrows);
      const session = {
        sessionId: context.route.sessionId,
        route: context.route,
        configId: context.config.id,
        connectionEpoch: 1,
        nativeSessionId: `native_${context.route.nodeId}`,
        state: "running",
      };
      sessions.set(session.sessionId, { session, context, ...pushQueue() });
      return session;
    },
    async send(session, input) {
      const state = sessions.get(session.sessionId);
      if (!state) throw new Error("unknown session");
      if (input.kind !== "message") {
        return { state: "delivered", request: input.request ?? null, deliveryId: "d", sentAt: new Date().toISOString() };
      }
      const text = input.text;
      const { cwd } = state.context;
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const nodeId = session.route.nodeId;
      setTimeout(async () => {
        try {
          if (nodeId === "spec") {
            // 只读节点不写文件。
          } else if (nodeId === "implement") {
            attempt += 1;
            const good = attempt > 1;
            await fs.mkdir(path.join(cwd, "src", "export"), { recursive: true });
            await fs.writeFile(
              path.join(cwd, "src", "export", "index.js"),
              good
                ? "export function exportCsv(rows){return rows.map(r=>r.join(',')).join(String.fromCharCode(10));}\n"
                : "export function exportText(rows){return rows.join(',');}\n",
              "utf8",
            );
          } else if (nodeId === "cases") {
            await fs.mkdir(path.join(cwd, "tests"), { recursive: true });
            await fs.writeFile(
              path.join(cwd, "tests", "csv.test.cjs"),
              options.casesTest ??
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
          if (options.extraFiles?.[nodeId]) {
            for (const [relative, content] of Object.entries(
              options.extraFiles[nodeId],
            )) {
              const target = path.join(cwd, relative);
              await fs.mkdir(path.dirname(target), { recursive: true });
              await fs.writeFile(target, content, "utf8");
            }
          }
          const payload = { text: `${nodeId} done` };
          state.queue.push({
            eventId: `e_${nodeId}_${Date.now()}`,
            channel: { kind: "attempt", route: session.route },
            time: new Date().toISOString(),
            origin: "member",
            kind: "message.delta",
            payload,
          });
          while (state.waiters.length > 0) {
            const waiter = state.waiters.shift();
            const item = state.queue.shift();
            if (item) waiter({ value: item, done: false });
            else waiter({ value: undefined, done: true });
          }
        } catch (error) {
          console.log("fake error", String(error));
        }
      }, options.delayMs ?? 1);
      return { state: "delivered", request: null, deliveryId: "d", sentAt: new Date().toISOString() };
    },
    events(session) {
      const state = sessions.get(session.sessionId);
      return {
        [Symbol.asyncIterator]() {
          return {
            next() {
              if (state.queue.length > 0) {
                return Promise.resolve({ value: state.queue.shift(), done: false });
              }
              return new Promise((resolve) => state.waiters.push(resolve));
            },
          };
        },
      };
    },
    async cancel() {
      return { state: "delivered", request: null, deliveryId: "d", sentAt: new Date().toISOString() };
    },
    async resume(_context, _ref) {
      throw new Error("no resume");
    },
    async stop(session) {
      const state = sessions.get(session.sessionId);
      if (state) {
        for (const waiter of state.waiters.splice(0)) {
          waiter({ value: undefined, done: true });
        }
        sessions.delete(session.sessionId);
      }
      return { state: "stopped", exitCode: 0, signal: null, descendantStops: [], evidence: [], stoppedAt: new Date().toISOString() };
    },
    async collect(session) {
      return { attemptId: session.route.attemptId, exitCode: 0, finalText: "done", artifacts: [], verification: [], completedAt: new Date().toISOString() };
    },
  };
};

test("graph_team_composes_and_retries_failed_tests", async () => {
  const { mkdtemp, mkdir, readFile, writeFile } = await import("node:fs/promises");
  const { runGraphTeam } = await import("../dist/app/graph-team.js");
  const { ACCEPTANCE_SCENARIOS } = await import("../dist/app/acceptance.js");
  void ACCEPTANCE_SCENARIOS;

  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "t24-graph")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t24-graph-"));
  const project = path.join(root, "project");
  const runRoot = path.join(root, "run");
  await mkdir(path.join(project, "src"), { recursive: true });
  await mkdir(path.join(project, "tests"), { recursive: true });
  await writeFile(path.join(project, "src", "keep.js"), "export const keep = 1;\n", "utf8");
  await mkdir(runRoot, { recursive: true });

  const fakePortFactory = (() => {
    const single = graphFakePort();
    return () => single;
  })();
  const agent = {
    candidateId: "cand_test",
    product: "OpenCode",
    executable: process.execPath,
    argv: ["-e", "0"],
    transport: "acp",
    version: "test",
    profile: "default",
    identityHash: "cand_test",
    selectedAt: new Date().toISOString(),
  };
  const result = await runGraphTeam({
    root: project,
    runRoot,
    graph: {
      graphId: "tg_graph",
      revision: 1,
      objective: "实现 CSV",
      nodes: [
        { id: "spec", role: "analysis", instruction: "约定" },
        { id: "implement", role: "implementation", instruction: "实现" },
        { id: "cases", role: "test-author", instruction: "用例" },
      ],
    },
    lead: { ...agent, product: "DeepSeek Harness", candidateId: "cand_lead" },
    member: agent,
    decideFile: path.join(runRoot, "decisions.json"),
    decide: async () => "approve",
    // 同一个假端口实例：实现节点重跑时共享 attempt 计数，第二次才写对。
    portFactory: fakePortFactory,
    timeoutMs: 10_000,
  });

  const implementationAttempts = result.nodes.filter((n) => n.nodeId === "implement").length;
  const delivered = await readFile(path.join(runRoot, "verify", "src", "export", "index.js"), "utf8");
  const actual = {
    status: result.status,
    implementationAttempts,
    firstTestFailed: result.verification.attempts >= 2,
    exitCode: result.verification.exitCode,
    previewFiles: (result.preview?.items ?? []).map((item) => item.relativePath).sort(),
    deliveredHasExportCsv: /export function exportCsv/.test(delivered),
    userProjectUntouched: (await readFile(path.join(project, "src", "keep.js"), "utf8")) === "export const keep = 1;\n",
  };
  assert.deepEqual(actual, {
    status: "completed",
    implementationAttempts: 2,
    firstTestFailed: true,
    exitCode: 0,
    previewFiles: ["src/export/index.js", "tests/csv.test.cjs"],
    deliveredHasExportCsv: true,
    userProjectUntouched: true,
  });
  console.log(resultLine("graph_team_composes_and_retries_failed_tests", actual, actual, {
    verification: result.verification,
  }));
});

const runGraphWith = async (options) => {
  const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
  const { runGraphTeam } = await import("../dist/app/graph-team.js");
  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), `t24-graph-${options.name}`)
    : await mkdtemp(path.join(os.tmpdir(), `boss-t24-graph-${options.name}-`));
  const project = path.join(root, "project");
  const runRoot = path.join(root, "run");
  await mkdir(path.join(project, "src", "export"), { recursive: true });
  await mkdir(path.join(project, "tests"), { recursive: true });
  await writeFile(path.join(project, "src", "keep.js"), "export const keep = 1;\n", "utf8");
  await mkdir(runRoot, { recursive: true });
  const agent = {
    candidateId: "cand_test",
    product: "OpenCode",
    executable: process.execPath,
    argv: ["-e", "0"],
    transport: "acp",
    version: "test",
    profile: "default",
    identityHash: "cand_test",
    selectedAt: new Date().toISOString(),
  };
  const single = graphFakePort(options.fake ?? {});
  const result = await runGraphTeam({
    root: project,
    runRoot,
    graph: {
      graphId: "tg_graph",
      revision: 1,
      objective: "实现 CSV",
      nodes: [
        { id: "spec", role: "analysis", instruction: "约定", writeScopes: [] },
        {
          id: "implement",
          role: "implementation",
          instruction: "实现",
          writeScopes: options.implementScopes ?? ["src/export"],
        },
        {
          id: "cases",
          role: "test-author",
          instruction: "用例",
          writeScopes: ["tests"],
        },
      ],
    },
    lead: { ...agent, product: "DeepSeek Harness", candidateId: "cand_lead" },
    member: agent,
    decideFile: path.join(runRoot, "decisions.json"),
    decide: async () => "approve",
    portFactory: () => single,
    timeoutMs: 10_000,
  });
  return { root, project, runRoot, result };
};

test("out_of_scope_writes_block_the_node", async () => {
  const { root, result } = await runGraphWith({
    name: "scope",
    implementScopes: ["src/export"],
    fake: {
      extraFiles: {
        implement: { "tests/cheat.test.cjs": "console.log('cheat');\n" },
      },
    },
  });
  const actual = {
    status: result.status,
    reason: /implement failed: blocked/.test(result.reason ?? ""),
    hasPreview: result.preview !== null,
    nodes: result.nodes.map((node) => `${node.nodeId}:${node.status}`),
  };
  console.log(JSON.stringify({status: result.status, reason: result.reason, nodes: result.nodes, previewHead: result.preview?.items?.map(i=>i.relativePath)}));
  assert.deepEqual(actual, {
    status: "failed",
    reason: true,
    hasPreview: false,
    nodes: ["spec:completed", "implement:blocked"],
  });
  void root;
  console.log(resultLine("out_of_scope_writes_block_the_node", actual, actual));
});

test("host_tests_use_only_the_test_members_files", async () => {
  const { root, result } = await runGraphWith({
    name: "independent",
    implementScopes: ["src/export", "tests"],
    fake: {
      extraFiles: {
        // 实现成员也写了一份“会失败”的测试：宿主不应拿它当验收依据。
        implement: {
          "tests/impl-only.test.cjs":
            "console.error('implementer test should not gate acceptance');\nprocess.exit(1);\n",
        },
      },
    },
  });
  const actual = {
    status: result.status,
    exitCode: result.verification.exitCode,
    command: result.verification.command,
    ranImplementersTest: (result.verification.command ?? "").includes("impl-only"),
    previewHasTest: (result.preview?.items ?? []).some(
      (item) => item.relativePath === "tests/csv.test.cjs",
    ),
  };
  assert.deepEqual(actual, {
    status: "completed",
    exitCode: 0,
    command: `node tests${path.sep}csv.test.cjs`,
    ranImplementersTest: false,
    previewHasTest: true,
  });
  void root;
  console.log(resultLine("host_tests_use_only_the_test_members_files", actual, actual));
});

test("panes_are_live_before_the_run_finishes", async () => {
  const { mkdtemp, mkdir, readFile, writeFile } = await import("node:fs/promises");
  const { runGraphTeam } = await import("../dist/app/graph-team.js");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "t24-live-panes")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t24-live-panes-"));
  const project = path.join(root, "project");
  const runRoot = path.join(root, "run");
  await mkdir(path.join(project, "src", "export"), { recursive: true });
  await mkdir(path.join(project, "tests"), { recursive: true });
  await writeFile(
    path.join(project, "src", "keep.js"),
    "export const keep = 1;\n",
    "utf8",
  );
  await mkdir(runRoot, { recursive: true });
  const agent = {
    candidateId: "cand_test",
    product: "OpenCode",
    executable: process.execPath,
    argv: ["-e", "0"],
    transport: "acp",
    version: "test",
    profile: "default",
    identityHash: "cand_test",
    selectedAt: new Date().toISOString(),
  };
  const single = graphFakePort({ delayMs: 1200 });
  const pending = runGraphTeam({
    root: project,
    runRoot,
    graph: {
      graphId: "tg_graph",
      revision: 1,
      objective: "实现 CSV",
      nodes: [
        { id: "spec", role: "analysis", instruction: "约定", writeScopes: [] },
        { id: "implement", role: "implementation", instruction: "实现", writeScopes: ["src/export"] },
        { id: "cases", role: "test-author", instruction: "用例", writeScopes: ["tests"] },
      ],
    },
    lead: { ...agent, product: "DeepSeek Harness", candidateId: "cand_lead" },
    member: agent,
    decideFile: path.join(runRoot, "decisions.json"),
    decide: async () => "approve",
    portFactory: () => single,
    timeoutMs: 20_000,
  });
  // 等第一个成员开始输出后再读，此时整个任务尚未结束。
  let mid = null;
  for (let i = 0; i < 40; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    try {
      const view = JSON.parse(await readFile(path.join(runRoot, "view.json"), "utf8"));
      if (view.panes.length === 3 && view.panes.some((pane) => pane.entries.length > 0)) {
        mid = view;
        break;
      }
    } catch {
      // 文件尚未写出。
    }
  }
  const result = await pending;
  const done = JSON.parse(await readFile(path.join(runRoot, "view.json"), "utf8"));
  const actual = {
    hasThreePanesMidRun: mid?.panes.length === 3,
    hasEntriesMidRun: Boolean(mid?.panes.some((pane) => pane.entries.length > 0)),
    hasThreePanesAtEnd: done.panes.length === 3,
    completed: result.status === "completed",
  };
  assert.deepEqual(actual, {
    hasThreePanesMidRun: true,
    hasEntriesMidRun: true,
    hasThreePanesAtEnd: true,
    completed: true,
  });
  console.log(resultLine("panes_are_live_before_the_run_finishes", actual, actual));
});

test("failed_member_start_marks_the_run_failed", async () => {
  const { result } = await runGraphWith({
    name: "startfail",
    fake: { startThrows: "ENOTCONN: pipe closed before initialize" },
  });
  const actual = {
    status: result.status,
    reasonShown: /ENOTCONN|failed to start/.test(result.reason ?? ""),
    nodeStatus: result.nodes.map((node) => `${node.nodeId}:${node.status}`),
    // 窗格状态也必须是真实的：`view.json` 会被别的进程读到，折叠成 done
    // 等于把"失败显示成完成"写进产物。
    paneStatus: result.view.panes.map((pane) => `${pane.id}:${pane.status}`),
  };
  assert.deepEqual(actual, {
    status: "failed",
    reasonShown: true,
    nodeStatus: ["spec:failed"],
    // 失败节点的窗格必须是 failed，不能是 done——`view.json` 是磁盘上的
    // 事实，会被别的进程读到，折叠等于把"失败显示成完成"写进产物。
    paneStatus: ["pane_spec:failed", "pane_implement:waiting", "pane_cases:waiting"],
  });
  console.log(resultLine("failed_member_start_marks_the_run_failed", actual, actual));
});

test("non_csv_paths_follow_confirmed_graph", async () => {
  const { mkdtemp, mkdir, readFile, rm, writeFile } = await import("node:fs/promises");
  const { testTmpRoot } = await import("./tmp-root.mjs");
  const { runGraphTeam } = await import("../dist/app/graph-team.js");
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-b7-noncsv-"));
  try {
    const project = path.join(dir, "project");
    await mkdir(path.join(project, "lib"), { recursive: true });
    await writeFile(path.join(project, "readme.md"), "# demo\n", "utf8");
    const runRoot = path.join(dir, "run");
    await mkdir(runRoot, { recursive: true });
    const agent = {
      candidateId: "cand_non_csv",
      product: "OpenCode",
      executable: process.execPath,
      argv: ["-e", "0"],
      transport: "acp",
      version: "test",
      profile: "default",
      identityHash: "hash_non_csv",
      selectedAt: new Date().toISOString(),
    };
    const captured = [];
    const portFactory = () => {
      const queue = [];
      const waiters = [];
      let closed = false;
      const contexts = new Map();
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
          return { configId: "cfg_x", capabilities: {}, scope: null, remainingGaps: [] };
        },
        async start(context) {
          captured.push(context.route);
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
            const context = contexts.get(session.sessionId);
            const id = session.route.nodeId;
            setTimeout(async () => {
              if (id === "build") {
                await mkdir(path.join(context.cwd, "lib"), { recursive: true });
                await writeFile(
                  path.join(context.cwd, "lib", "convert.js"),
                  "export function convert(value) { return String(value).toUpperCase(); }\n",
                  "utf8",
                );
              } else if (id === "checks") {
                await mkdir(path.join(context.cwd, "checks"), { recursive: true });
                await writeFile(
                  path.join(context.cwd, "checks", "convert.test.cjs"),
                  [
                    'const assert = require("node:assert");',
                    "const fs = require('node:fs');",
                    "const vm = require('node:vm');",
                    'const source = fs.readFileSync("lib/convert.js", "utf8").replace("export function", "function");',
                    "const sandbox = { String };",
                    "vm.runInNewContext(source + '; this.convert = convert;', sandbox);",
                    'assert.equal(sandbox.convert("ab"), "AB");',
                    'console.log("ok");',
                    "",
                  ].join("\n"),
                  "utf8",
                );
              }
              push({
                eventId: `ev_${id}_${Date.now()}`,
                channel: { kind: "attempt", route: session.route },
                time: new Date().toISOString(),
                origin: "member",
                kind: "message.delta",
                payload: { text: `${id} done` },
              });
              close();
            }, 5);
          }
          return { state: "delivered", request: null, deliveryId: "d", sentAt: new Date().toISOString() };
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
          return { state: "delivered", request: null, deliveryId: "d", sentAt: new Date().toISOString() };
        },
        async resume() {
          throw new Error("not resumable");
        },
        async stop() {
          close();
          return { state: "stopped", exitCode: 0, signal: null, descendantStops: [], evidence: [], stoppedAt: new Date().toISOString() };
        },
        async collect(session) {
          return { attemptId: session.route.attemptId, exitCode: 0, finalText: "done", artifacts: [], verification: [], completedAt: new Date().toISOString() };
        },
      };
    };
    const result = await runGraphTeam({
      root: project,
      runRoot,
      graph: {
        graphId: "tg_non_csv",
        revision: 1,
        objective: "为 lib 增加转换函数并独立验收",
        hash: "hash_non_csv",
        state: "confirmed",
        nodes: [
          { id: "design", role: "analysis", instruction: "约定转换规则", readScopes: ["lib/"], writeScopes: [], tempDir: "tmp/design" },
          { id: "build", role: "implementation", instruction: "实现 lib/convert.js", readScopes: ["lib/"], writeScopes: ["lib/"], tempDir: "tmp/build" },
          { id: "checks", role: "test-author", instruction: "编写 checks/convert.test.cjs", readScopes: ["lib/", "checks/"], writeScopes: ["checks/"], tempDir: "tmp/checks" },
          { id: "accept", role: "verification", instruction: "宿主验收", readScopes: ["lib/", "checks/"], writeScopes: [], tempDir: "tmp/accept" },
        ],
        edges: [
          { from: "design", to: "build", kind: "depends_on" },
          { from: "design", to: "checks", kind: "depends_on" },
          { from: "build", to: "accept", kind: "depends_on" },
          { from: "checks", to: "accept", kind: "depends_on" },
        ],
      },
      lead: { ...agent, product: "DeepSeek Harness", candidateId: "cand_non_csv_lead" },
      member: agent,
      decideFile: path.join(runRoot, "decisions.json"),
      projectId: "proj_non_csv",
      runId: "run_non_csv",
      portFactory,
      scopeProbe: async () => ({
        writableRoots: [],
        policy: "workspace-write",
        enforcedBy: "test",
        parentChildTested: false,
        evidence: ["test"],
        checkedAt: new Date().toISOString(),
        verified: false,
        unverifiedReasons: ["test"],
      }),
      timeoutMs: 15_000,
    });
    assert.equal(result.status, "completed", result.reason ?? "");
    assert.deepEqual(captured.map((route) => route.nodeId).sort(), ["build", "checks", "design"]);
    const changed = (result.preview?.items ?? []).map((item) => item.relativePath).sort();
    assert.deepEqual(changed, ["checks/convert.test.cjs", "lib/convert.js"]);
    assert.equal(
      await readFile(path.join(runRoot, "verify", "lib", "convert.js"), "utf8"),
      "export function convert(value) { return String(value).toUpperCase(); }\n",
    );
    await assert.rejects(() => readFile(path.join(runRoot, "verify", "src", "export", ""), "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
