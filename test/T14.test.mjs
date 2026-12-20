import assert from "node:assert/strict";
import {
  execFileSync,
  execSync,
  spawn,
  spawnSync,
} from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const cli = path.resolve("dist/cli/main.js");
const root = process.env.BOSS_TEST_ROOT
  ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "project with spaces")
  : path.join(os.tmpdir(), `boss t14 ${process.pid}`);
const dataDir = path.join(root, "boss data");
await mkdir(root, { recursive: true });
await mkdir(dataDir, { recursive: true });

const env = { ...process.env, BOSS_DATA_DIR: dataDir };
const run = (args) => {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim());
};

const runRaw = (args, extraEnv = {}) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    env: { ...env, ...extraEnv },
    encoding: "utf8",
    timeout: 120_000,
    windowsHide: true,
  });

const runWithShell = (shell, command) => {
  const stdout =
    shell === "cmd"
      ? execSync(command, {
          cwd: root,
          env,
          encoding: "utf8",
          timeout: 60_000,
          windowsHide: true,
        })
      : execFileSync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", command],
          {
            cwd: root,
            env,
            encoding: "utf8",
            timeout: 60_000,
            windowsHide: true,
          },
        );
  return JSON.parse(stdout.replace(/^\uFEFF/, "").trim());
};

test("resume_same_project", async () => {
  const created = run([
    "task",
    "create",
    "--template",
    "single-edit",
    "--goal",
    "修正一个错字",
    "--json",
  ]);
  const graphId = created.task.graphId;
  assert.equal(created.task.nodeCount, 1);
  assert.equal(created.daemonCount, 1);

  const shown = run(["task", "show", graphId, "--json"]);
  assert.equal(shown.task.graphId, graphId);
  const validated = run(["task", "validate", graphId, "--json"]);
  assert.equal(validated.ok, true);
  const confirmed = run(["task", "confirm", graphId, "--json"]);
  assert.equal(confirmed.plan.graphId, graphId);
  assert.equal(confirmed.plan.hash.length, 64);

  const started = run(["task", "run", graphId, "--json"]);
  const runId = started.run.runId;
  // 起始行不能断言待办数量：run.start 后台化后，起始行来自 run.started 事件，
  // 那时第一个 Agent 进程还没起，待批请求必然为空。要看待办得读快照。
  assert.ok(Array.isArray(started.run.pendingRequests));
  assert.equal(started.run.pendingRequests.length, 0);

  // 关界面后 watch：同一 runId、待答仍在、后台没有重复。
  const watched = run(["run", "watch", runId, "--json"]);
  const sameRunAfterWatch = watched.run.runId === runId;
  const daemonCount = watched.run.daemonCount;
  const pendingRequestRestored = watched.run.pendingRequests.length > 0;

  assert.equal(sameRunAfterWatch, true);
  assert.equal(daemonCount, 1);
  assert.equal(pendingRequestRestored, true);

  // PowerShell 与 CMD 的 JSON 模式解析出相同字段。
  const cmdOutput = runWithShell(
    "cmd",
    `"${process.execPath}" "${cli}" task show ${graphId} --json`,
  );
  const psOutput = runWithShell(
    "powershell",
    `& "${process.execPath}" "${cli}" task show ${graphId} --json`,
  );
  assert.equal(cmdOutput.task.graphId, graphId);
  assert.equal(psOutput.task.graphId, graphId);
  assert.equal(cmdOutput.task.state, psOutput.task.state);
  assert.equal(cmdOutput.task.nodeCount, psOutput.task.nodeCount);

  const actual = {
    sameRunAfterWatch,
    daemonCount,
    pendingRequestRestored,
  };
  assert.deepEqual(actual, {
    sameRunAfterWatch: true,
    daemonCount: 1,
    pendingRequestRestored: true,
  });
  console.log(
    resultLine(
      "resume_same_project",
      {
        sameRunAfterWatch: true,
        daemonCount: 1,
        pendingRequestRestored: true,
      },
      actual,
      {
        root,
        graphId,
        runId,
        pending: watched.run.pendingRequests[0]?.text,
        shells: {
          cmd: cmdOutput.task.state,
          powershell: psOutput.task.state,
        },
      },
    ),
  );
});

test("team_cli_user_decision", async () => {
  const created = run([
    "task",
    "create",
    "--template",
    "single-edit",
    "--goal",
    "验证团队 CLI 的用户决定",
    "--json",
  ]);
  const graphId = created.task.graphId;
  run(["task", "confirm", graphId, "--json"]);

  const child = spawn(
    process.execPath,
    [cli, "task", "run", graphId, "--json"],
    {
      cwd: root,
      env: { ...env, BOSS_TEAM_FAKE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  const firstLine = await new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(
      () => reject(new Error("team run did not announce a run id")),
      20_000,
    );
    child.stdout.on("data", (chunk) => {
      buffer += String(chunk);
      const index = buffer.indexOf("\n");
      if (index >= 0) {
        clearTimeout(timer);
        resolve(buffer.slice(0, index));
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`team run exited early: ${code}`));
    });
  });
  const started = JSON.parse(firstLine);
  const runId = started.run.runId;

  let watched;
  for (let index = 0; index < 100; index += 1) {
    watched = run(["run", "watch", runId, "--json"]);
    if (watched.run.pendingRequests.length === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(watched.run.pendingRequests.length, 2);
  assert.equal(watched.run.status, "awaiting_user");
  assert.equal(watched.run.team, null);

  run(["run", "decide", runId, "approve", "--json"]);
  run(["run", "answer", runId, "--text", "保留末尾换行", "--json"]);

  const exitCode = await new Promise((resolve) => {
    child.once("exit", (code) => resolve(code));
  });
  assert.equal(exitCode, 0);

  const completed = run(["run", "watch", runId, "--json"]);
  assert.equal(completed.run.status, "completed");
  assert.equal(completed.run.pendingRequests.length, 0);
  assert.equal(completed.run.team.askToolAnswer, "保留末尾换行");
  assert.equal(completed.run.team.userDecisionSource, "cli-user");
  assert.equal(completed.run.team.executions, 1);

  console.log(
    resultLine(
      "team_cli_user_decision",
      {
        pendingBeforeDecision: 2,
        statusBeforeDecision: "awaiting_user",
        statusAfterDecision: "completed",
        executions: 1,
      },
      {
        pendingBeforeDecision: 2,
        statusBeforeDecision: "awaiting_user",
        statusAfterDecision: completed.run.status,
        executions: completed.run.team.executions,
      },
      {
        runId,
        askToolAnswer: completed.run.team.askToolAnswer,
        userDecisionSource: completed.run.team.userDecisionSource,
      },
    ),
  );
});

test("live_run_failure_and_blocked", async () => {
  const failureProfiles = path.join(dataDir, "live-failure-profiles.json");
  const blockedProfiles = path.join(dataDir, "live-blocked-profiles.json");
  await writeFile(
    failureProfiles,
    JSON.stringify({
      profiles: [
        {
          id: "opencode-invalid",
          configId: "cfg_opencode_invalid",
          product: "OpenCode",
          executable: "C:/no-such/opencode-cli.exe",
          argv: ["acp"],
          roles: ["lead"],
          allowedRoots: [root],
          callLimit: 2,
          consumed: 0,
          timeoutMs: 5_000,
          requestedModel: null,
          version: "test",
        },
        {
          id: "dsh-invalid",
          configId: "cfg_dsh_invalid",
          product: "DeepSeek Harness",
          executable: "C:/no-such/dsh.exe",
          argv: ["--profile", "acp"],
          roles: ["lead"],
          allowedRoots: [root],
          callLimit: 1,
          consumed: 0,
          timeoutMs: 5_000,
          requestedModel: null,
          version: "test",
        },
      ],
    }),
    "utf8",
  );
  await writeFile(
    blockedProfiles,
    JSON.stringify({
      profiles: [
        {
          id: "opencode-blocked",
          configId: "cfg_opencode_blocked",
          product: "OpenCode",
          executable: "C:/no-such/opencode-cli.exe",
          argv: ["acp"],
          roles: ["lead"],
          allowedRoots: [root],
          callLimit: 1,
          consumed: 1,
          timeoutMs: 5_000,
          requestedModel: null,
          version: "test",
        },
        {
          id: "dsh-blocked",
          configId: "cfg_dsh_blocked",
          product: "DeepSeek Harness",
          executable: "C:/no-such/dsh.exe",
          argv: ["--profile", "acp"],
          roles: ["lead"],
          allowedRoots: [root],
          callLimit: 1,
          consumed: 1,
          timeoutMs: 5_000,
          requestedModel: null,
          version: "test",
        },
      ],
    }),
    "utf8",
  );

  const createGraph = () => {
    const created = run([
      "task",
      "create",
      "--template",
      "single-edit",
      "--goal",
      "验证 live 失败状态",
      "--json",
    ]);
    run(["task", "confirm", created.task.graphId, "--json"]);
    return created.task.graphId;
  };
  const firstJson = (text) => JSON.parse(text.trim().split(/\r?\n/)[0]);
  const failedGraph = createGraph();
  const failed = runRaw(["task", "run", failedGraph, "--json"], {
    BOSS_TEAM_LIVE: "1",
    BOSS_TEST_PROFILES: failureProfiles,
  });
  assert.equal(failed.status, 1);
  const failedRunId = firstJson(failed.stdout).run.runId;
  const failedWatch = run(["run", "watch", failedRunId, "--json"]);
  const failureReasonShown =
    failedWatch.run.status === "failed" &&
    typeof failedWatch.run.reason === "string" &&
    failedWatch.run.reason.length > 0;
  const sourceClean = !existsSync(path.join(root, "opencode.json"));

  const blockedGraph = createGraph();
  const blocked = runRaw(["task", "run", blockedGraph, "--json"], {
    BOSS_TEAM_LIVE: "1",
    BOSS_TEST_PROFILES: blockedProfiles,
  });
  assert.equal(blocked.status, 1);
  const blockedRunId = firstJson(blocked.stdout).run.runId;
  const blockedWatch = run(["run", "watch", blockedRunId, "--json"]);
  const blockedReasonShown =
    blockedWatch.run.status === "blocked" &&
    typeof blockedWatch.run.reason === "string" &&
    blockedWatch.run.reason.length > 0;

  const actual = {
    failureStatus: failedWatch.run.status,
    failureReasonShown,
    sourceClean,
    blockedStatus: blockedWatch.run.status,
    blockedReasonShown,
  };
  assert.deepEqual(actual, {
    failureStatus: "failed",
    failureReasonShown: true,
    sourceClean: true,
    blockedStatus: "blocked",
    blockedReasonShown: true,
  });
  console.log(
    resultLine("live_run_failure_and_blocked", actual, actual, {
      failedRunId,
      failedReason: failedWatch.run.reason,
      blockedRunId,
      blockedReason: blockedWatch.run.reason,
      externalRoot: path.join(path.dirname(root), ".boss-runs"),
    }),
  );
});

// ---- 选定 Agent 后的真实会话路径（零模型：注入端口） ----

const fakePort = (script) => {
  const listeners = [];
  let queueResolve = null;
  const queue = [];
  const push = (event) => {
    if (queueResolve) {
      // 直接交给正在等待的读取者；不要同时留在队列里，否则同一个事件
      // 会被读两次。
      const resolve = queueResolve;
      queueResolve = null;
      resolve({ value: event, done: false });
      return;
    }
    queue.push(event);
  };
  const closeQueue = () => {
    if (queueResolve) {
      const resolve = queueResolve;
      queueResolve = null;
      resolve({ value: undefined, done: true });
    }
  };
  const route = {
    projectId: "proj_t14_solo",
    runId: "run_t14_solo",
    revision: 1,
    nodeId: "edit",
    attemptId: "att_solo",
    sessionId: "sess_solo",
  };
  const session = {
    sessionId: "sess_solo",
    route,
    configId: "cfg_solo",
    connectionEpoch: 1,
    nativeSessionId: "native_solo",
    state: "running",
  };
  return {
    session,
    sent: [],
    async probe() {
      return { configId: "cfg_solo", capabilities: {}, scope: null, remainingGaps: [] };
    },
    async start() {
      return session;
    },
    async send(_session, input) {
      this.sent.push(input);
      if (input.kind === "message") {
        // 先回两段正文，再发一个权限请求，最后结束回合。
        setTimeout(() => {
          push({
            eventId: "e1",
            channel: { kind: "attempt", route },
            time: new Date().toISOString(),
            origin: "member",
            kind: "message.delta",
            payload: { text: "先读文件，" },
          });
          push({
            eventId: "e2",
            channel: { kind: "attempt", route },
            time: new Date().toISOString(),
            origin: "member",
            kind: "message.delta",
            payload: { text: "再改错字。" },
          });
          push({
            eventId: "e3",
            channel: { kind: "attempt", route },
            time: new Date().toISOString(),
            origin: "member",
            kind: "permission.request",
            payload: {
              requestRef: {
                ...route,
                kind: "permit",
                connectionEpoch: 1,
                nativeId: "41",
              },
              options: [
                { optionId: "once", kind: "allow_once" },
                { optionId: "reject", kind: "reject_once" },
              ],
              // 文件许可必须带上可解析的目标路径；没有 toolCall 参数的请求
              // 现在按"无法解析目标"直接拒绝，不会再交给用户审批。
              toolCall: {
                title: "修改 readme.md",
                rawInput: { filePath: "readme.md" },
              },
            },
          });
        }, 10);
      } else if (input.kind === "decision") {
        setTimeout(() => {
          push({
            eventId: "e4",
            channel: { kind: "attempt", route },
            time: new Date().toISOString(),
            origin: "member",
            kind: "message.delta",
            payload: { text: `已${input.decision === "approve" ? "应用" : "拒绝"}。` },
          });
          closeQueue();
        }, 5);
      }
      return {
        state: "delivered",
        request: input.kind === "decision" ? input.request : null,
        deliveryId: "d1",
        sentAt: new Date().toISOString(),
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
              return new Promise((resolve) => {
                queueResolve = resolve;
              });
            },
          };
        },
      };
    },
    async cancel() {
      return { state: "delivered", request: null, deliveryId: "d2", sentAt: new Date().toISOString() };
    },
    async resume() {
      return session;
    },
    async stop() {
      closeQueue();
      return {
        state: "stopped",
        exitCode: 0,
        signal: null,
        descendantStops: [],
        evidence: ["fake"],
        stoppedAt: new Date().toISOString(),
      };
    },
    async collect() {
      return {
        attemptId: "att_solo",
        exitCode: 0,
        finalText: "先读文件，再改错字。已应用。",
        artifacts: [],
        verification: [],
        completedAt: new Date().toISOString(),
      };
    },
  };
};

test("selected_agent_runs_a_real_session", async () => {
  const { runSoloAgent, renderSoloView, saveSoloView } = await import(
    "../dist/app/solo-run.js"
  );
  const { readFile, mkdtemp, mkdir, writeFile } = await import("node:fs/promises");

  const soloRoot = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "t14-solo")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t14-solo-"));
  const project = path.join(soloRoot, "project");
  const runRoot = path.join(soloRoot, "run");
  await mkdir(project, { recursive: true });
  await mkdir(runRoot, { recursive: true });
  await writeFile(path.join(project, "readme.md"), "# demo\n", "utf8");

  const fake = fakePort();
  const pendingSeen = [];
  const result = await runSoloAgent({
    root: project,
    runRoot,
    agent: {
      candidateId: "cand_test",
      product: "OpenCode",
      executable: process.execPath,
      argv: ["-e", "0"],
      transport: "acp",
      version: "test",
      profile: "default",
      identityHash: "cand_test",
      selectedAt: new Date().toISOString(),
    },
    goal: "修正一个错字",
    instruction: "只改 readme 里的错字",
    nodeId: "edit",
    role: "lead",
    // 逐请求授权：文件操作许可需要节点策略允许（allowFileApproval）。
    allowFileApproval: true,
    portFactory: () => fake,
    decide: async () => "approve",
    onPending: async (pending) => {
      pendingSeen.push(...pending);
    },
    timeoutMs: 10_000,
  });

  const lines = renderSoloView(result.view);
  await saveSoloView(runRoot, result.view);
  const saved = JSON.parse(await readFile(path.join(runRoot, "view.json"), "utf8"));
  const fenced = JSON.parse(
    await readFile(path.join(result.workspace, "opencode.json"), "utf8"),
  );
  const fenceEffect = (action) =>
    [...fenced.permissions].reverse().find((rule) => rule.action === action)?.effect;

  const actual = {
    status: result.status,
    finalText: result.finalText,
    pendingSeen: pendingSeen.length,
    decisionSent: fake.sent.filter((input) => input.kind === "decision").length,
    shellDenied: fenceEffect("shell") === "deny",
    externalDenied: fenceEffect("external_directory") === "deny",
    paneRendered: lines.some((line) => line.includes("再改错字")),
    savedPanes: saved.panes.length,
  };
  assert.deepEqual(actual, {
    status: "completed",
    finalText: "先读文件，再改错字。已应用。",
    pendingSeen: 1,
    decisionSent: 1,
    shellDenied: true,
    externalDenied: true,
    paneRendered: true,
    savedPanes: 1,
  });
  console.log(resultLine("selected_agent_runs_a_real_session", actual, actual, {
    workspace: result.workspace,
    lines: lines.slice(0, 6),
  }));
});

test("delivery_waits_for_approval_and_rechecks_user_files", async () => {
  const { previewSoloChanges, applySoloChanges } = await import(
    "../dist/workspace/solo-delivery.js"
  );
  const { mkdtemp, mkdir, readFile, writeFile, rm } = await import("node:fs/promises");

  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(BOSS_TEST_ROOT), "t14-deliver")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t14-deliver-"));
  const base = path.join(root, "base");
  const work = path.join(root, "work");
  const user = path.join(root, "user");
  for (const dir of [base, work, user]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(base, "readme.md"), "早己\n", "utf8");
  await writeFile(path.join(user, "readme.md"), "早己\n", "utf8");
  await writeFile(path.join(base, "keep.txt"), "same\n", "utf8");
  await writeFile(path.join(user, "keep.txt"), "same\n", "utf8");
  await writeFile(path.join(work, "readme.md"), "早已\n", "utf8");
  await writeFile(path.join(work, "keep.txt"), "same\n", "utf8");
  await writeFile(path.join(work, "new.txt"), "new file\n", "utf8");

  // 1) 未批准：一个字节都不写。
  const preview = await previewSoloChanges({ baseRoot: base, workspace: work, userRoot: user });
  assert.equal(preview.items.length, 2);
  const denied = await applySoloChanges(
    preview,
    { approvedPaths: [] },
    { runId: "run_deliver", journalDir: path.join(root, "journal"), fenceEvidence: ["fence:test"] },
  );
  assert.equal(denied.operations.length, 0);
  assert.equal(await readFile(path.join(user, "readme.md"), "utf8"), "早己\n");
  assert.equal(existsSync(path.join(user, "new.txt")), false);

  // 2) 只批准一个文件：只写那一个。
  const partial = await applySoloChanges(
    preview,
    { approvedPaths: ["readme.md"] },
    { runId: "run_deliver", journalDir: path.join(root, "journal"), fenceEvidence: ["fence:test"] },
  );
  assert.equal(partial.operations.length, 1);
  assert.equal(await readFile(path.join(user, "readme.md"), "utf8"), "早已\n");
  assert.equal(existsSync(path.join(user, "new.txt")), false);

  // 3) 用户运行期间改过同一文件：报冲突、不覆盖。
  await writeFile(path.join(user, "new.txt"), "user edit\n", "utf8");
  const conflict = await applySoloChanges(
    preview,
    { approvedPaths: ["new.txt"] },
    { runId: "run_deliver", journalDir: path.join(root, "journal"), fenceEvidence: ["fence:test"] },
  );
  assert.equal(conflict.status, "conflict");
  assert.equal(await readFile(path.join(user, "new.txt"), "utf8"), "user edit\n");

  // 4) 没有围栏证据：拒绝交付。
  const blocked = await applySoloChanges(
    preview,
    { approvedPaths: ["new.txt"] },
    { runId: "run_deliver", journalDir: path.join(root, "journal"), fenceEvidence: [] },
  );
  assert.equal(blocked.status, "blocked");
  assert.equal(await readFile(path.join(user, "new.txt"), "utf8"), "user edit\n");

  const actual = {
    undecidedWrites: denied.operations.length,
    approvedWrites: partial.operations.length,
    userEditPreserved: (await readFile(path.join(user, "new.txt"), "utf8")) === "user edit\n",
    withoutFenceBlocked: blocked.status === "blocked",
    readmeDelivered: (await readFile(path.join(user, "readme.md"), "utf8")) === "早已\n",
  };
  assert.deepEqual(actual, {
    undecidedWrites: 0,
    approvedWrites: 1,
    userEditPreserved: true,
    withoutFenceBlocked: true,
    readmeDelivered: true,
  });
  console.log(resultLine("delivery_waits_for_approval_and_rechecks_user_files", actual, actual));
});
test("deliver_run_refuses_unfinished_or_denied", async () => {
  const { deliverRun } = await import("../dist/cli/tasks.js");
  const { mkdtemp, mkdir, readFile, writeFile } = await import("node:fs/promises");

  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "t14-deliver-run")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t14-deliver-run-"));
  const project = path.join(root, "project");
  const base = path.join(root, "base");
  const work = path.join(root, "work");
  for (const dir of [project, base, work]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(project, "readme.md"), "早己\n", "utf8");
  await writeFile(path.join(base, "readme.md"), "早己\n", "utf8");
  await writeFile(path.join(work, "readme.md"), "早已\n", "utf8");

  const { previewSoloChanges } = await import("../dist/workspace/solo-delivery.js");
  const preview = await previewSoloChanges({
    baseRoot: base,
    workspace: work,
    userRoot: project,
  });
  const previewFile = path.join(root, "preview.json");
  await writeFile(previewFile, JSON.stringify(preview), "utf8");

  const state = {
    version: 1,
    projectId: "proj_t14_deliver",
    root: project,
    dataDir: path.join(root, "data"),
    settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
    daemon: { instanceId: "d", createdAt: new Date().toISOString() },
    graphs: {},
    runs: {
      run_done: {
        runId: "run_done",
        graphId: "g",
        revision: 1,
        status: "completed",
        pendingRequests: [],
        createdAt: new Date().toISOString(),
        fenceEvidence: ["fence:test"],
        delivery: { previewPath: previewFile, pending: 1, deletions: 0, status: "pending" },
      },
      run_failed: {
        runId: "run_failed",
        graphId: "g",
        revision: 1,
        status: "failed",
        pendingRequests: [],
        createdAt: new Date().toISOString(),
        fenceEvidence: ["fence:test"],
        delivery: { previewPath: previewFile, pending: 0, deletions: 0, status: "blocked" },
      },
    },
  };
  // 状态会被 deliverRun 落盘，先准备数据目录。
  await mkdir(state.dataDir, { recursive: true });

  // 未完成运行：拒绝交付。
  await assert.rejects(
    deliverRun(state, "run_failed", { decision: "approve" }),
    /cannot be delivered/,
  );

  // 拒绝交付：不写。
  const denied = await deliverRun(state, "run_done", { decision: "deny" });
  assert.equal(denied.delivery.status, "denied");
  assert.equal(await readFile(path.join(project, "readme.md"), "utf8"), "早己\n");

  // 批准：写回并记录 applied。
  const applied = await deliverRun(state, "run_done", { decision: "approve" });
  const written = await readFile(path.join(project, "readme.md"), "utf8");

  const actual = {
    unfinishedRefused: true,
    denyWroteNothing: denied.operations.length === 0,
    approvedStatus: applied.delivery.status,
    appliedOperations: applied.operations.filter((op) => op.status === "applied").length,
    fileUpdated: written === "早已\n",
  };
  assert.deepEqual(actual, {
    unfinishedRefused: true,
    denyWroteNothing: true,
    approvedStatus: "applied",
    appliedOperations: 1,
    fileUpdated: true,
  });
  console.log(resultLine("deliver_run_refuses_unfinished_or_denied", actual, actual));
});
test("host_injected_fence_is_never_delivered", async () => {
  const { previewSoloChanges } = await import("../dist/workspace/solo-delivery.js");
  const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");

  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "t14-fence-skip")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t14-fence-skip-"));
  const base = path.join(root, "base");
  const work = path.join(root, "work");
  const user = path.join(root, "user");
  for (const dir of [base, work, user]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(base, "readme.md"), "早己\n", "utf8");
  await writeFile(path.join(user, "readme.md"), "早己\n", "utf8");
  await writeFile(path.join(work, "readme.md"), "早已\n", "utf8");
  // 宿主在尝试副本里补的围栏配置，不能当成成员产物写回。
  await writeFile(
    path.join(work, "opencode.json"),
    JSON.stringify({ permissions: [{ action: "shell", effect: "deny" }] }),
    "utf8",
  );

  const preview = await previewSoloChanges({
    baseRoot: base,
    workspace: work,
    userRoot: user,
  });
  const actual = {
    items: preview.items.map((item) => item.relativePath),
    skipped: preview.skippedHostFiles,
    fenceNotDeliverable: !preview.items.some(
      (item) => item.relativePath === "opencode.json",
    ),
  };
  assert.deepEqual(actual, {
    items: ["readme.md"],
    skipped: ["opencode.json"],
    fenceNotDeliverable: true,
  });
  console.log(resultLine("host_injected_fence_is_never_delivered", actual, actual));
});
test("project_dir_has_no_app_data", async () => {
  const { mkdtemp, mkdir, readdir } = await import("node:fs/promises");
  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "t14-clean")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t14-clean-"));
  await mkdir(root, { recursive: true });

  const result = spawnSync(
    process.execPath,
    [cli, "task", "create", "--template", "single-edit", "--goal", "空目录", "--json"],
    {
      cwd: root,
      // 不设 BOSS_DATA_DIR：走默认应用数据目录。
      env: { ...process.env, BOSS_DATA_DIR: "" },
      encoding: "utf8",
      timeout: 60_000,
      windowsHide: true,
    },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const entries = await readdir(root);

  const actual = {
    created: JSON.parse(result.stdout).ok === true,
    projectDirEmpty: entries.length === 0,
  };
  assert.deepEqual(actual, { created: true, projectDirEmpty: true });
  console.log(resultLine("project_dir_has_no_app_data", actual, actual, { entries }));
});
test("machine_first_task_from_empty_dir", async (t) => {
  if (process.env.BOSS_TEST_MACHINE !== "1") {
    t.skip("machine flag not set; run with --machine");
    return;
  }
  const { mkdtemp, mkdir } = await import("node:fs/promises");
  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "t14-machine")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t14-machine-"));
  await mkdir(root, { recursive: true });
  const envMachine = {
    ...process.env,
    BOSS_DATA_DIR: path.join(root, "data"),
    LOCALAPPDATA: `${root}-appdata`,
  };

  const list = spawnSync(process.execPath, [cli, "agent", "list", "--json"], {
    cwd: root,
    env: envMachine,
    encoding: "utf8",
    timeout: 180_000,
    windowsHide: true,
  });
  const agents = JSON.parse(list.stdout.trim());
  const launchable = agents.agents.filter((agent) => agent.launchable);

  const created = spawnSync(
    process.execPath,
    [cli, "task", "create", "--template", "single-edit", "--goal", "现场首任务", "--json"],
    { cwd: root, env: envMachine, encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  const task = JSON.parse(created.stdout.trim());

  const actual = {
    discoveryRan: list.status === 0 && Array.isArray(agents.agents),
    hasLaunchableAgent: launchable.length > 0,
    taskCreated: created.status === 0 && task.ok === true,
    templatesLoaded: task.task.nodeCount >= 1,
  };
  assert.deepEqual(actual, {
    discoveryRan: true,
    hasLaunchableAgent: true,
    taskCreated: true,
    templatesLoaded: true,
  });
  console.log(
    resultLine("machine_first_task_from_empty_dir", actual, actual, {
      machine: true,
      agents: launchable.map((agent) => `${agent.product} ${agent.version ?? ""}`.trim()),
      graphId: task.task?.graphId,
    }),
  );
});
test("each_permission_needs_its_own_decision", async () => {
  const { appendSoloDecision, waitForSoloDecision } = await import(
    "../dist/app/solo-run.js"
  );
  const { mkdtemp, readFile } = await import("node:fs/promises");
  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "t14-queue")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t14-queue-"));
  const file = path.join(root, "decisions.json");

  // 一次批准只够一次请求：第二次必须再决定，否则会超时。
  await appendSoloDecision(file, "approve");
  const first = await waitForSoloDecision(file, 2_000);
  let secondTimedOut = false;
  try {
    await waitForSoloDecision(file, 600);
  } catch {
    secondTimedOut = true;
  }
  const afterFirst = JSON.parse(await readFile(file, "utf8"));

  // 再批准一次：第二次请求拿到的是新的决定。
  await appendSoloDecision(file, "deny");
  const second = await waitForSoloDecision(file, 2_000);
  const afterSecond = JSON.parse(await readFile(file, "utf8"));

  const actual = {
    first,
    secondRequiresNewDecision: secondTimedOut,
    second,
    queueDrained: (afterSecond.permitQueue ?? []).length === 0,
    firstQueueEmpty: (afterFirst.permitQueue ?? []).length === 0,
  };
  assert.deepEqual(actual, {
    first: "approve",
    secondRequiresNewDecision: true,
    second: "deny",
    queueDrained: true,
    firstQueueEmpty: true,
  });
  console.log(resultLine("each_permission_needs_its_own_decision", actual, actual));
});
test("preferences_export_import_rebinds_without_grants", async () => {
  const { exportPreferences, importPreferences } = await import("../dist/cli/preferences.js");
  const { mkdtemp, mkdir, readFile, writeFile } = await import("node:fs/promises");
  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "t14-prefs")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t14-prefs-"));
  const dataDir = path.join(root, "data");
  await mkdir(dataDir, { recursive: true });
  const agent = {
    candidateId: "cand_a",
    product: "OpenCode",
    executable: "C:/old/opencode-cli.exe",
    argv: ["acp"],
    transport: "acp",
    version: "2.3.0",
    profile: "default",
    identityHash: "cand_a",
    selectedAt: new Date().toISOString(),
    requestedModel: "magpie/group/deepseek-v4-1-flash",
  };
  const makeState = (projectId) => ({
    version: 1,
    projectId,
    root,
    dataDir,
    settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
    agent,
    leadAgent: null,
    daemon: { instanceId: "d", createdAt: new Date().toISOString() },
    graphs: {},
    runs: {},
  });

  const exported = exportPreferences(makeState("proj_old"));
  assert.equal(exported.configs.length, 1);
  assert.equal(exported.configs[0].grant, null);
  const file = path.join(root, "prefs.json");
  await writeFile(file, JSON.stringify(exported), "utf8");

  const candidates = [
    {
      id: "cand_b",
      product: "OpenCode",
      kind: "agent",
      sources: ["path:user"],
      launcher: "C:/new/opencode-cli.exe",
      entrypoint: "C:/new/opencode-cli.exe",
      entryState: "present",
      version: "2.3.0",
    },
  ];
  const state = makeState("proj_new");
  const result = await importPreferences(state, file, candidates);
  const rewritten = JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8"));

  const actual = {
    bindings: result.bindings.length,
    applied: result.applied.length,
    reboundToNewPath: result.applied[0]?.candidateId === "cand_b",
    keepsModel: rewritten.agent?.requestedModel === "magpie/group/deepseek-v4-1-flash",
    discardedGrants: result.restored.discarded.includes("grants"),
  };
  assert.deepEqual(actual, {
    bindings: 1,
    applied: 1,
    reboundToNewPath: true,
    keepsModel: true,
    discardedGrants: true,
  });
  console.log(resultLine("preferences_export_import_rebinds_without_grants", actual, actual));
});
test("prerequisite_delivery_requires_the_earlier_changes", async () => {
  const { deliverRun } = await import("../dist/cli/tasks.js");
  const crypto = await import("node:crypto");
  const { mkdtemp, mkdir, readFile, writeFile } = await import("node:fs/promises");
  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "t14-prereq")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t14-prereq-"));
  const project = path.join(root, "project");
  const workspace = path.join(root, "workspace");
  for (const dir of [project, workspace]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(project, "export.js"), "old\n", "utf8");
  await writeFile(path.join(project, "tsv.js"), "old\n", "utf8");
  await writeFile(path.join(workspace, "export.js"), "csv-new\n", "utf8");
  await writeFile(path.join(workspace, "tsv.js"), "tsv-new\n", "utf8");
  const sha = (text) => crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
  const preview = {
    root: project,
    workspace,
    deletions: [],
    skippedHostFiles: [],
    items: [
      {
        relativePath: "export.js",
        targetPath: path.join(project, "export.js"),
        mode: "replace",
        beforeSha256: sha("old\n"),
        afterSha256: sha("csv-new\n"),
        status: "ready",
      },
      {
        relativePath: "tsv.js",
        targetPath: path.join(project, "tsv.js"),
        mode: "replace",
        beforeSha256: sha("old\n"),
        afterSha256: sha("tsv-new\n"),
        status: "ready",
      },
    ],
  };
  const previewFile = path.join(root, "preview.json");
  await writeFile(previewFile, JSON.stringify(preview), "utf8");
  const state = {
    version: 1,
    projectId: "proj_prereq",
    root: project,
    dataDir: path.join(root, "data"),
    settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
    daemon: { instanceId: "d", createdAt: new Date().toISOString() },
    graphs: {},
    runs: {
      run_tsv: {
        runId: "run_tsv",
        graphId: "g",
        revision: 1,
        status: "completed",
        pendingRequests: [],
        createdAt: new Date().toISOString(),
        fenceEvidence: ["fence:test"],
        prerequisites: ["export.js"],
        delivery: { previewPath: previewFile, pending: 2, deletions: 0, status: "pending" },
      },
    },
  };
  await mkdir(state.dataDir, { recursive: true });

  // 只选 TSV：前置 CSV 尚未写回，必须阻塞。
  const blocked = await deliverRun(state, "run_tsv", {
    decision: "approve",
    selectedPaths: ["tsv.js"],
  });
  assert.equal(blocked.delivery?.status, "blocked");
  assert.match(blocked.delivery?.detail ?? "", /export\.js/);
  assert.equal(await readFile(path.join(project, "tsv.js"), "utf8"), "old\n");

  // 两项一起选：都写回。
  const applied = await deliverRun(state, "run_tsv", {
    decision: "approve",
    selectedPaths: ["export.js", "tsv.js"],
  });
  const actual = {
    blockedStatus: blocked.delivery?.status,
    blockedWrites: blocked.operations.length,
    appliedStatus: applied.delivery?.status,
    appliedCount: applied.operations.length,
    csv: await readFile(path.join(project, "export.js"), "utf8"),
    tsv: await readFile(path.join(project, "tsv.js"), "utf8"),
  };
  assert.deepEqual(actual, {
    blockedStatus: "blocked",
    blockedWrites: 0,
    appliedStatus: "applied",
    appliedCount: 2,
    csv: "csv-new\n",
    tsv: "tsv-new\n",
  });
  console.log(resultLine("prerequisite_delivery_requires_the_earlier_changes", actual, actual));
});
test("run_decide_without_a_pending_request_is_refused", () => {
  // 前端不能凭空造 RequestRef：没有待决许可请求时，run decide 必须拒绝。
  const created = run([
    "task",
    "create",
    "--template",
    "single-edit",
    "--goal",
    "验证无待决请求时的决定",
    "--json",
  ]);
  run(["task", "confirm", created.task.graphId, "--json"]);
  const started = run(["task", "run", created.task.graphId, "--json"]);
  const result = runRaw(["run", "decide", started.run.runId, "approve", "--json"]);
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout.trim()), {
    ok: false,
    error: `no pending permission request for run ${started.run.runId}`,
  });
  // 合成运行里的“下一步”提示仍可回答，形状不变。
  const answered = run(["run", "answer", started.run.runId, "--text", "已选定", "--json"]);
  assert.deepEqual(answered, {
    ok: true,
    result: { ok: true, runId: started.run.runId, answer: "已选定", file: answered.result.file },
  });
});

test("cli_deliver_writes_only_what_was_approved", async () => {
  // 交付命令经 CLI：拒绝不写、--only 只写选中项、全部批准写完。
  // 三次独立运行：交付会改用户文件，也会在同一预览上记已应用，串在一次里
  // 第二次全量批准会把已写回的文件判成冲突。
  const { mkdtemp, mkdir, writeFile, readFile } = await import("node:fs/promises");
  const crypto = await import("node:crypto");
  const sha = (text) =>
    crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
  const createdAt = new Date().toISOString();

  const prepare = async (label) => {
    const root = await mkdtemp(path.join(os.tmpdir(), `boss-t14-cli-deliver-${label}-`));
    const project = path.join(root, "project");
    const workspace = path.join(root, "workspace");
    const dataDir = path.join(root, "data");
    for (const dir of [project, workspace, dataDir]) await mkdir(dir, { recursive: true });
    await writeFile(path.join(project, "a.txt"), "old\n", "utf8");
    await writeFile(path.join(project, "b.txt"), "old\n", "utf8");
    await writeFile(path.join(workspace, "a.txt"), "new-a\n", "utf8");
    await writeFile(path.join(workspace, "b.txt"), "new-b\n", "utf8");
    const item = (name, after) => ({
      relativePath: name,
      targetPath: path.join(project, name),
      mode: "replace",
      beforeSha256: sha("old\n"),
      afterSha256: sha(after),
      status: "ready",
    });
    const previewFile = path.join(root, "preview.json");
    await writeFile(
      previewFile,
      JSON.stringify({
        root: project,
        workspace,
        deletions: [],
        skippedHostFiles: [],
        items: [item("a.txt", "new-a\n"), item("b.txt", "new-b\n")],
      }),
      "utf8",
    );
    const run = (runId, status) => ({
      runId,
      graphId: "g",
      revision: 1,
      status,
      pendingRequests: [],
      createdAt,
      fenceEvidence: ["fence:test"],
      delivery: { previewPath: previewFile, pending: 2, deletions: 0, status: "pending" },
    });
    await writeFile(
      path.join(dataDir, "project.json"),
      JSON.stringify({
        version: 1,
        projectId: "proj_cli_deliver",
        root: project,
        dataDir,
        settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
        daemon: { instanceId: "d", createdAt },
        graphs: {},
        runs: { run_ok: run("run_ok", "completed"), run_bad: run("run_bad", "failed") },
      }),
      "utf8",
    );
    // 局部辅助函数不能叫 cli：那会遮蔽模块级的 CLI 路径，子进程根本不会启动。
    const boss = (args) =>
      spawnSync(process.execPath, [cli, ...args], {
        cwd: project,
        env: { ...process.env, BOSS_DATA_DIR: dataDir },
        encoding: "utf8",
        timeout: 60_000,
        windowsHide: true,
      });
    const files = async () => [
      await readFile(path.join(project, "a.txt"), "utf8"),
      await readFile(path.join(project, "b.txt"), "utf8"),
    ];
    return { boss, files };
  };

  const denied = await prepare("deny");
  const deniedResult = denied.boss(["run", "deliver", "run_ok", "deny", "--json"]);
  const deniedBody = JSON.parse(deniedResult.stdout.trim());

  const only = await prepare("only");
  const onlyResult = only.boss(["run", "deliver", "run_ok", "approve", "--only", "a.txt", "--json"]);
  const onlyBody = JSON.parse(onlyResult.stdout.trim());

  const all = await prepare("all");
  const allResult = all.boss(["run", "deliver", "run_ok", "approve", "--json"]);
  const allBody = JSON.parse(allResult.stdout.trim());
  const watched = all.boss(["run", "watch", "run_ok", "--json"]);

  const unfinished = all.boss(["run", "deliver", "run_bad", "approve", "--json"]);

  const actual = {
    deny: {
      exit: deniedResult.status,
      ok: deniedBody.ok,
      status: deniedBody.result.status,
      files: await denied.files(),
    },
    only: {
      exit: onlyResult.status,
      ok: onlyBody.ok,
      status: onlyBody.result.status,
      applied: onlyBody.result.applied,
      files: await only.files(),
    },
    all: {
      exit: allResult.status,
      ok: allBody.ok,
      status: allBody.result.status,
      applied: allBody.result.applied,
      files: await all.files(),
    },
    watched: JSON.parse(watched.stdout.trim()).run.delivery.status,
    unfinished: {
      exit: unfinished.status,
      body: JSON.parse(unfinished.stdout.trim()),
    },
  };
  assert.deepEqual(actual, {
    deny: { exit: 0, ok: true, status: "denied", files: ["old\n", "old\n"] },
    only: { exit: 0, ok: true, status: "applied", applied: 1, files: ["new-a\n", "old\n"] },
    all: { exit: 0, ok: true, status: "applied", applied: 2, files: ["new-a\n", "new-b\n"] },
    watched: "applied",
    unfinished: {
      exit: 1,
      body: { ok: false, error: "run run_bad cannot be delivered while status is failed" },
    },
  });
});

test("home_menu_shows_the_last_workspace", async () => {
  // 无参数启动（桌面快捷方式）：直接进入主界面，显示上次工作区而不是向导。
  const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
  const { projectIdFor } = await import("../dist/cli/settings.js");
  const root = await mkdtemp(path.join(os.tmpdir(), "boss-t14-home-"));
  const project = path.join(root, "project");
  const appData = path.join(root, "appdata");
  const projectId = projectIdFor(project);
  const dataDir = path.join(appData, "B-O-S-S", "projects", projectId);
  await mkdir(project, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  const createdAt = new Date().toISOString();
  await writeFile(
    path.join(dataDir, "project.json"),
    JSON.stringify({
      version: 1,
      projectId,
      root: project,
      dataDir,
      settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
      agent: {
        candidateId: "cand_a",
        product: "OpenCode",
        executable: "C:/opencode.exe",
        argv: ["acp"],
        transport: "acp",
        version: "2.3.0",
        profile: "default",
        identityHash: "cand_a",
        selectedAt: createdAt,
        requestedModel: "magpie/m",
      },
      leadAgent: null,
      daemon: { instanceId: "d1", createdAt },
      graphs: {
        tg_1: {
          graphId: "tg_1",
          revision: 1,
          objective: "修正错字",
          workspace: { root: project, mode: "files" },
          constraints: {},
          routing: { mode: "auto", pool: "" },
          delegation: { mode: "auto", minimumWorkers: 1, workerNodes: ["edit"], distinctOwners: [] },
          nodes: [
            {
              id: "edit",
              title: "修改",
              role: "lead",
              instruction: "只改错字",
              inputs: [],
              outputs: [],
              requiredCapabilities: [],
              workspacePolicy: "files",
              permissionProfile: "workspace-write",
              acceptance: ["差异可审阅"],
              readScopes: ["."],
              writeScopes: ["."],
              approvalOperations: [],
              tempDir: "tmp/edit",
            },
          ],
          edges: [],
          finalAcceptance: { mode: "user", requiredEvidence: [] },
          state: "confirmed",
          hash: "h",
        },
      },
      runs: {
        run_1: {
          runId: "run_1",
          graphId: "tg_1",
          revision: 1,
          status: "awaiting_user",
          pendingRequests: [],
          createdAt,
          mode: "synthetic",
          reason: "尚未选择 Agent",
        },
      },
    }),
    "utf8",
  );

  const result = spawnSync(process.execPath, [cli], {
    cwd: root,
    env: { ...process.env, BOSS_DATA_DIR: "", LOCALAPPDATA: appData },
    input: "q\n",
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const text = result.stdout;

  assert.deepEqual(
    {
      workspace: text.includes(`工作目录：${project}`),
      member: text.includes("成员：OpenCode 2.3.0 · magpie/m · opencode.exe"),
      tasks: text.includes("任务：1 个"),
      lastRun: text.includes("最近运行：run_1 · awaiting_user（尚未选择 Agent）"),
      menu: text.includes("1. 新建任务") && text.includes("q. 退出"),
      noWizard: !text.includes("首次运行向导") && !text.includes("配置向导"),
    },
    { workspace: true, member: true, tasks: true, lastRun: true, menu: true, noWizard: true },
  );
});

test("home_menu_rereads_project_state_every_loop", async () => {
  // 主菜单每轮都要重读项目状态：向导跑完一次任务后服务把 `project.json`
  // 写回，进菜单时读的那份就过期了——任务数、最近运行、选项 2 用的 `last`
  // 都停在进入时的旧值。
  const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
  const { projectIdFor } = await import("../dist/cli/settings.js");
  const root = await mkdtemp(path.join(os.tmpdir(), "boss-t14-home-reload-"));
  const project = path.join(root, "project");
  const appData = path.join(root, "appdata");
  const projectId = projectIdFor(project);
  const dataDir = path.join(appData, "B-O-S-S", "projects", projectId);
  const stateFile = path.join(dataDir, "project.json");
  await mkdir(project, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const createdAt = "2026-01-01T00:00:00.000Z";
  const graph = (graphId, objective) => ({
    graphId,
    revision: 1,
    objective,
    workspace: { root: project, mode: "files" },
    constraints: {},
    routing: { mode: "auto", pool: "" },
    delegation: { mode: "auto", minimumWorkers: 1, workerNodes: ["edit"], distinctOwners: [] },
    nodes: [
      {
        id: "edit",
        title: "修改",
        role: "lead",
        instruction: "只改错字",
        inputs: [],
        outputs: [],
        requiredCapabilities: [],
        workspacePolicy: "files",
        permissionProfile: "workspace-write",
        acceptance: ["差异可审阅"],
        readScopes: ["."],
        writeScopes: ["."],
        approvalOperations: [],
        tempDir: "tmp/edit",
      },
    ],
    edges: [],
    finalAcceptance: { mode: "user", requiredEvidence: [] },
    state: "confirmed",
    hash: "h",
  });
  // `completed` 是真实终态：重启对账只改 running/awaiting_user，不会动它。
  const run = (runId, graphId, at) => ({
    runId,
    graphId,
    revision: 1,
    status: "completed",
    pendingRequests: [],
    createdAt: at,
    mode: "live",
    reason: null,
  });

  const baseState = {
    version: 1,
    projectId,
    root: project,
    dataDir,
    settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
    agent: {
      candidateId: "cand_a",
      product: "OpenCode",
      executable: "C:/opencode.exe",
      argv: ["acp"],
      transport: "acp",
      version: "2.3.0",
      profile: "default",
      identityHash: "cand_a",
      selectedAt: createdAt,
      requestedModel: "magpie/m",
    },
    leadAgent: null,
    daemon: { instanceId: "d1", createdAt },
    graphs: { tg_1: graph("tg_1", "修正错字") },
    runs: { run_1: run("run_1", "tg_1", createdAt) },
  };
  await writeFile(stateFile, JSON.stringify(baseState), "utf8");

  const child = spawn(process.execPath, [cli], {
    cwd: root,
    env: { ...process.env, BOSS_DATA_DIR: "", LOCALAPPDATA: appData },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  // 必须提前注册：子进程可能在我们开始等待之前就已经退出，
  // 事后再挂监听永远等不到事件。
  const exited = new Promise((resolve) => {
    child.on("exit", (code) => resolve(code));
  });

  const PROMPT = /选择 \[1-4\/q\]：/g;
  const promptCount = () => (output.match(PROMPT) ?? []).length;
  const waitUntil = async (predicate, label) => {
    for (let index = 0; index < 400; index += 1) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`timed out waiting for ${label}; output so far:\n${output}`);
  };

  try {
    await waitUntil(() => promptCount() >= 1, "the first menu");

    // 菜单停在这里等输入——此刻由外部把状态改掉，等价于向导跑完一次任务后
    // 服务写回 `project.json`。
    const updated = {
      ...baseState,
      graphs: { tg_1: graph("tg_1", "修正错字"), tg_2: graph("tg_2", "补一个用例") },
      runs: {
        run_1: run("run_1", "tg_1", createdAt),
        run_2: run("run_2", "tg_2", "2026-01-02T00:00:00.000Z"),
      },
    };
    await writeFile(stateFile, JSON.stringify(updated), "utf8");

    // 选 4 只打印帮助并 `continue` 回到菜单——不碰任务流程，专测这一轮重读。
    child.stdin.write("4\n");
    await waitUntil(
      () => output.includes("常用命令") && promptCount() >= 2,
      "the second menu",
    );

    child.stdin.write("q\n");
    const code = await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(() => resolve("timeout"), 15_000)),
    ]);

    const helpAt = output.indexOf("常用命令");
    const firstMenu = output.slice(0, helpAt);
    const afterHelp = output.slice(helpAt);

    assert.deepEqual(
      {
        firstTasks: firstMenu.includes("任务：1 个"),
        firstRun: firstMenu.includes("最近运行：run_1 · completed"),
        secondTasks: afterHelp.includes("任务：2 个"),
        secondRun: afterHelp.includes("最近运行：run_2 · completed"),
        // 旧值不该还留在第二轮里。
        secondStillShowsOldRun: afterHelp.includes("最近运行：run_1"),
        exited: code,
      },
      {
        firstTasks: true,
        firstRun: true,
        secondTasks: true,
        secondRun: true,
        secondStillShowsOldRun: false,
        exited: 0,
      },
    );
  } finally {
    child.stdin.end();
    child.kill();
  }
});

test("home_delivery_preview_defers_and_rejects_through_the_real_menu", async () => {
  // 菜单 2 走真实路径：先看清单，暂不处理不发任何命令，拒绝才发 delivery.reject。
  // 回执显示业务状态，不能把命令状态 completed 当成交付状态。
  const { mkdtemp, mkdir, readFile, writeFile } = await import("node:fs/promises");
  const { projectIdFor } = await import("../dist/cli/settings.js");
  const root = await mkdtemp(path.join(os.tmpdir(), "boss-t14-delivery-"));
  const project = path.join(root, "project");
  const appData = path.join(root, "appdata");
  const projectId = projectIdFor(project);
  const dataDir = path.join(appData, "B-O-S-S", "projects", projectId);
  await mkdir(project, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(project, "a.txt"), "old-a\n", "utf8");

  const createdAt = "2026-01-01T00:00:00.000Z";
  const previewPath = path.join(root, "preview.json");
  await writeFile(
    previewPath,
    JSON.stringify({
      items: [{ relativePath: "a.txt", mode: "replace", status: "ready" }],
      deletions: [],
    }),
    "utf8",
  );
  await writeFile(
    path.join(dataDir, "project.json"),
    JSON.stringify({
      version: 1,
      projectId,
      root: project,
      dataDir,
      settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
      agent: {
        candidateId: "cand_a",
        product: "OpenCode",
        executable: "C:/opencode.exe",
        argv: ["acp"],
        transport: "acp",
        version: "2.3.0",
        profile: "default",
        identityHash: "cand_a",
        selectedAt: createdAt,
        requestedModel: "magpie/m",
      },
      leadAgent: null,
      daemon: { instanceId: "d1", createdAt },
      graphs: {},
      runs: {
        run_1: {
          runId: "run_1",
          graphId: "tg_1",
          revision: 1,
          status: "completed",
          pendingRequests: [],
          createdAt,
          mode: "live",
          reason: null,
          delivery: { previewPath, pending: 1, deletions: 0, status: "pending" },
        },
      },
    }),
    "utf8",
  );

  const child = spawn(process.execPath, [cli], {
    cwd: root,
    env: { ...process.env, BOSS_DATA_DIR: "", LOCALAPPDATA: appData },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  const exited = new Promise((resolve) => {
    child.on("exit", (code) => resolve(code));
  });
  const menuCount = () => (output.match(/选择 \[1-4\/q\]：/g) ?? []).length;
  const choiceCount = () => (output.match(/写回方式：/g) ?? []).length;
  const waitUntil = async (predicate, label) => {
    for (let index = 0; index < 400; index += 1) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`timed out waiting for ${label}; output so far:\n${output}`);
  };

  try {
    await waitUntil(() => menuCount() >= 1, "the first menu");

    // 第一次：看清单后选 3（暂不处理）——一个命令都不许发，文件不许变。
    child.stdin.write("2\n");
    await waitUntil(() => choiceCount() >= 1, "the delivery choice prompt");
    child.stdin.write("3\n");
    await waitUntil(() => menuCount() >= 2, "the second menu");
    const afterDefer = output;

    // 第二次：选 4（拒绝交付）——只有这条才发 delivery.reject。
    child.stdin.write("2\n");
    await waitUntil(() => choiceCount() >= 2, "the second delivery choice prompt");
    child.stdin.write("4\n");
    await waitUntil(() => menuCount() >= 3, "the third menu");

    child.stdin.write("q\n");
    const code = await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(() => resolve("timeout"), 15_000)),
    ]);

    assert.deepEqual(
      {
        previewShown: afterDefer.includes("待写回 1 个文件"),
        itemShown: afterDefer.includes("替换 a.txt"),
        deferAnnounced: afterDefer.includes("暂不处理"),
        rejected: output.includes("交付：denied"),
        // 命令状态不得当成交付状态显示。
        noCommandStatusAsDelivery: !output.includes("交付：completed"),
        fileUntouched: await readFile(path.join(project, "a.txt"), "utf8"),
        exited: code,
      },
      {
        previewShown: true,
        itemShown: true,
        deferAnnounced: true,
        rejected: true,
        noCommandStatusAsDelivery: true,
        fileUntouched: "old-a\n",
        exited: 0,
      },
    );
  } finally {
    child.stdin.end();
    child.kill();
  }
});
