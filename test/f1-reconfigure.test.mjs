/**
 * F1 · 菜单 3 能真正换目录、保存配置和解除 Lead。
 *
 * 向导的分支（取消、换目录、Lead 三选一）不该依赖本机装了什么，所以候选、
 * 模型目录与提问函数都注入；扫描本机是另一条已单独验收的路径。
 *
 * 旧行为（复现过）：
 * - `home.ts` 把 `state.root` 当固定 `workspace` 传进来 → 目录跳过提问，等于不让换；
 * - 选 0 落在 `undefined` 分支，而 `selectAgent` 从不清空 → 旧 Lead 还在；
 * - 保存后直接进首任务 → 只想定配置也被推进任务流程。
 */

import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const { runSetup } = await import("../dist/cli/setup.js");
const { projectIdFor, dataDirFor } = await import("../dist/cli/settings.js");

const candidate = (over = {}) => ({
  id: "cand_opencode",
  product: "OpenCode",
  kind: "agent",
  sources: ["fixture"],
  launcher: "C:/opencode.exe",
  entrypoint: "C:/opencode.exe",
  arguments: null,
  entryState: "present",
  version: "2.5.1",
  ...over,
});

const dsh = candidate({
  id: "cand_dsh",
  product: "DeepSeek Harness",
  launcher: "C:/dsh.exe",
  entrypoint: "C:/dsh.exe",
  version: "1.0",
});

const CANDIDATES = [candidate(), dsh];

/** 按问题里的关键字回答；没登记的回 fallback。 */
const scripted = (answers) => {
  const asked = [];
  const ask = async (question, fallback) => {
    asked.push(question);
    for (const [needle, answer] of answers) {
      if (question.includes(needle)) return answer;
    }
    return fallback;
  };
  return { asked, ask };
};

/** 向导会打很多行；测试只关心结果。 */
const quiet = async (body) => {
  const log = console.log;
  const error = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    return await body();
  } finally {
    console.log = log;
    console.error = error;
  }
};

/** 每个用例独立的 LOCALAPPDATA：最近目录与项目状态都落在里面，互不干扰。 */
const withSandbox = async (body) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-f1-"));
  const previous = process.env.LOCALAPPDATA;
  const previousData = process.env.BOSS_DATA_DIR;
  const appData = path.join(dir, "appdata");
  await mkdir(appData, { recursive: true });
  process.env.LOCALAPPDATA = appData;
  delete process.env.BOSS_DATA_DIR;
  try {
    return await body({ dir, appData });
  } finally {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    if (previousData === undefined) delete process.env.BOSS_DATA_DIR;
    else process.env.BOSS_DATA_DIR = previousData;
  }
};

const readState = async (root) =>
  JSON.parse(
    await readFile(path.join(dataDirFor(root), "project.json"), "utf8"),
  );

test("home_reconfigure_switches_root_without_starting_task", async () => {
  await withSandbox(async ({ dir }) => {
    const rootA = path.join(dir, "A");
    // 目录名带空格：路径含空格是既有约束，不能只在简单路径下成立。
    const rootB = path.join(dir, "B with spaces");
    await mkdir(rootA, { recursive: true });
    await mkdir(rootB, { recursive: true });

    const { ask } = scripted([
      ["工作目录", rootB],
      ["选择成员 Agent", "1"],
      ["选择只读 Lead", "0"],
    ]);
    const result = await quiet(() =>
      runSetup({
        defaultWorkspace: rootA,
        configureOnly: true,
        candidates: CANDIDATES,
        models: [],
        ask,
      }),
    );

    const reopened = await readState(rootB);
    assert.deepEqual(
      {
        root: result.root,
        remembered: result.remembered,
        reopenedRoot: reopened.root,
        // 只保存不启动任务：B 里没有任何运行。
        runs: Object.keys(reopened.runs).length,
        graphs: Object.keys(reopened.graphs).length,
        member: reopened.agent?.candidateId ?? null,
        // 选 0 = 沿用目标项目；B 是空项目，所以没有 Lead。
        lead: reopened.leadAgent ?? null,
      },
      {
        root: path.resolve(rootB),
        remembered: true,
        reopenedRoot: path.resolve(rootB),
        runs: 0,
        graphs: 0,
        member: "cand_opencode",
        lead: null,
      },
    );
  });
});

test("cancel_reconfigure_preserves_previous_lead", async () => {
  await withSandbox(async ({ dir }) => {
    const rootA = path.join(dir, "A");
    await mkdir(rootA, { recursive: true });
    const dataDir = dataDirFor(rootA);
    await mkdir(dataDir, { recursive: true });
    const createdAt = new Date().toISOString();
    // A 已经配好成员与 Lead；取消后两者都必须原样保留。
    await writeFile(
      path.join(dataDir, "project.json"),
      JSON.stringify({
        version: 1,
        projectId: projectIdFor(rootA),
        root: path.resolve(rootA),
        dataDir,
        settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
        agent: {
          candidateId: "cand_opencode",
          product: "OpenCode",
          executable: "C:/opencode.exe",
          argv: ["acp"],
          transport: "acp",
          version: "2.5.1",
          profile: "default",
          identityHash: "cand_opencode",
          selectedAt: createdAt,
        },
        leadAgent: {
          candidateId: "cand_dsh",
          product: "DeepSeek Harness",
          executable: "C:/dsh.exe",
          argv: ["--profile", "acp"],
          transport: "acp",
          version: "1.0",
          profile: "default",
          identityHash: "cand_dsh",
          selectedAt: createdAt,
        },
        daemon: { instanceId: "d1", createdAt },
        graphs: {},
        runs: {},
      }),
      "utf8",
    );

    // 在成员那一步取消：此时还没写任何东西。
    const { ask } = scripted([
      ["工作目录", rootA],
      ["选择成员 Agent", "0"],
    ]);
    const result = await quiet(() =>
      runSetup({
        defaultWorkspace: rootA,
        configureOnly: true,
        candidates: CANDIDATES,
        models: [],
        ask,
      }),
    );

    const after = await readState(rootA);
    assert.deepEqual(
      {
        root: result.root,
        memberAgentId: after.agent?.candidateId ?? null,
        leadAgentId: after.leadAgent?.candidateId ?? null,
      },
      { root: null, memberAgentId: "cand_opencode", leadAgentId: "cand_dsh" },
    );
  });
});

test("explicit_clear_removes_lead", async () => {
  await withSandbox(async ({ dir }) => {
    const rootA = path.join(dir, "A");
    await mkdir(rootA, { recursive: true });
    const dataDir = dataDirFor(rootA);
    await mkdir(dataDir, { recursive: true });
    const createdAt = new Date().toISOString();
    await writeFile(
      path.join(dataDir, "project.json"),
      JSON.stringify({
        version: 1,
        projectId: projectIdFor(rootA),
        root: path.resolve(rootA),
        dataDir,
        settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
        agent: {
          candidateId: "cand_opencode",
          product: "OpenCode",
          executable: "C:/opencode.exe",
          argv: ["acp"],
          transport: "acp",
          version: "2.5.1",
          profile: "default",
          identityHash: "cand_opencode",
          selectedAt: createdAt,
        },
        leadAgent: {
          candidateId: "cand_dsh",
          product: "DeepSeek Harness",
          executable: "C:/dsh.exe",
          argv: ["--profile", "acp"],
          transport: "acp",
          version: "1.0",
          profile: "default",
          identityHash: "cand_dsh",
          selectedAt: createdAt,
        },
        daemon: { instanceId: "d1", createdAt },
        graphs: {},
        runs: {},
      }),
      "utf8",
    );

    // 成员沿用第一项，Lead 显式选 1 = 解除绑定。
    const { ask } = scripted([
      ["工作目录", rootA],
      ["选择成员 Agent", "1"],
      ["选择只读 Lead", "1"],
    ]);
    const result = await quiet(() =>
      runSetup({
        defaultWorkspace: rootA,
        configureOnly: true,
        candidates: CANDIDATES,
        models: [],
        ask,
      }),
    );

    const after = await readState(rootA);
    assert.deepEqual(
      {
        root: result.root,
        leadAgent: after.leadAgent ?? null,
        // 成员仍在：解除 Lead 不该连成员一起清掉。
        memberAgentId: after.agent?.candidateId ?? null,
      },
      { root: path.resolve(rootA), leadAgent: null, memberAgentId: "cand_opencode" },
    );
  });
});

test("keeping_the_lead_reuses_the_target_project_value", async () => {
  await withSandbox(async ({ dir }) => {
    const rootA = path.join(dir, "A");
    await mkdir(rootA, { recursive: true });
    const dataDir = dataDirFor(rootA);
    await mkdir(dataDir, { recursive: true });
    const createdAt = new Date().toISOString();
    await writeFile(
      path.join(dataDir, "project.json"),
      JSON.stringify({
        version: 1,
        projectId: projectIdFor(rootA),
        root: path.resolve(rootA),
        dataDir,
        settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
        agent: {
          candidateId: "cand_opencode",
          product: "OpenCode",
          executable: "C:/opencode.exe",
          argv: ["acp"],
          transport: "acp",
          version: "2.5.1",
          profile: "default",
          identityHash: "cand_opencode",
          selectedAt: createdAt,
        },
        leadAgent: {
          candidateId: "cand_dsh",
          product: "DeepSeek Harness",
          executable: "C:/dsh.exe",
          argv: ["--profile", "acp"],
          transport: "acp",
          version: "1.0",
          profile: "default",
          identityHash: "cand_dsh",
          selectedAt: createdAt,
        },
        daemon: { instanceId: "d1", createdAt },
        graphs: {},
        runs: {},
      }),
      "utf8",
    );

    const { ask } = scripted([
      ["工作目录", rootA],
      ["选择成员 Agent", "1"],
      ["选择只读 Lead", "0"],
    ]);
    await quiet(() =>
      runSetup({
        defaultWorkspace: rootA,
        configureOnly: true,
        candidates: CANDIDATES,
        models: [],
        ask,
      }),
    );

    const after = await readState(rootA);
    assert.equal(after.leadAgent?.candidateId, "cand_dsh");
  });
});

test("an_unrecognised_lead_answer_changes_nothing", async () => {
  await withSandbox(async ({ dir }) => {
    const rootA = path.join(dir, "A");
    await mkdir(rootA, { recursive: true });
    // 认不出的输入不猜：既不当成沿用（用户想换），也不当成解除。
    const { ask } = scripted([
      ["工作目录", rootA],
      ["选择成员 Agent", "1"],
      ["选择只读 Lead", "L9"],
    ]);
    const result = await quiet(() =>
      runSetup({
        defaultWorkspace: rootA,
        configureOnly: true,
        candidates: CANDIDATES,
        models: [],
        ask,
      }),
    );
    assert.equal(result.root, null);
    // 即使是空项目也会被“最近目录”恢复逻辑找到。取消时不能提前建档。
    await assert.rejects(readState(rootA), { code: "ENOENT" });
  });
});

const configure = (workspace, extra = {}) => quiet(() => runSetup({
  workspace, candidates: CANDIDATES, configureOnly: true, models: [],
  ask: scripted([]).ask, ...extra,
}));

test("wizard_submits_one_project_configure_for_both_roles", async () => {
  await withSandbox(async ({ dir }) => {
    const root = path.join(dir, "new project");
    const result = await configure(root, {
      model: "provider/member", ask: scripted([["选择只读 Lead", "L1"]]).ask,
    });
    assert.deepEqual(result, { root, remembered: true });
    const state = await readState(root);
    assert.equal(state.agent.requestedModel, "provider/member");
    assert.equal(state.leadAgent.candidateId, "cand_dsh");
    const receipts = path.join(dataDirFor(root), "receipts");
    const files = (await readdir(receipts)).filter(name => name.endsWith(".json"));
    assert.equal(files.length, 1);
    const { receipt } = JSON.parse(await readFile(path.join(receipts, files[0]), "utf8"));
    assert.equal(receipt.type, "project.configure");
    assert.equal(receipt.status, "completed");
    assert.equal(receipt.result.member.agentId, state.agent.candidateId);
    assert.equal(receipt.result.lead.agentId, state.leadAgent.candidateId);
  });
});

test("wizard_invalid_selections_never_replace_the_saved_project_or_recent_root", async () => {
  await withSandbox(async ({ dir, appData }) => {
    const root = path.join(dir, "saved");
    await configure(root, { leadId: "cand_dsh", model: "original" });
    await configure(path.join(dir, "recent"));
    const project = path.join(dataDirFor(root), "project.json");
    const recent = path.join(appData, "B-O-S-S", "last-workspace.json");
    const before = await Promise.all([readFile(project), readFile(recent)]);
    for (const extra of [
      { agentId: "missing" }, { leadId: "missing" },
      { ask: scripted([["选择成员 Agent", "99"]]).ask },
    ]) {
      assert.equal((await configure(root, extra)).root, null);
      assert.deepEqual(await Promise.all([readFile(project), readFile(recent)]), before);
    }
  });
});

test("wizard_respects_backend_active_run_rejection", async () => {
  await withSandbox(async ({ dir, appData }) => {
    const root = path.join(dir, "active");
    await configure(root, { model: "original" });
    const project = path.join(dataDirFor(root), "project.json");
    const recent = path.join(appData, "B-O-S-S", "last-workspace.json");
    const state = await readState(root);
    state.runs.run_active = {
      runId: "run_active", graphId: "tg_active", revision: 1, mode: "live",
      createdAt: new Date().toISOString(), ownerPid: process.pid,
      status: "running", pendingRequests: [], reason: null,
    };
    await writeFile(project, JSON.stringify(state));
    const before = await Promise.all([readFile(project), readFile(recent)]);
    assert.equal((await configure(root, { model: "changed" })).root, null);
    assert.deepEqual(await Promise.all([readFile(project), readFile(recent)]), before);
    const folder = path.join(dataDirFor(root), "receipts");
    const receipts = await Promise.all((await readdir(folder)).map(async name =>
      JSON.parse(await readFile(path.join(folder, name), "utf8")).receipt));
    assert.ok(receipts.some(r => r.type === "project.configure" &&
      r.status === "failed" && r.detail.includes("run_active")));
  });
});

test("wizard_keeps_the_saved_root_when_recent_workspace_cannot_be_updated", async () => {
  await withSandbox(async ({ dir, appData }) => {
    const root = path.join(dir, "saved project");
    await mkdir(path.join(appData, "B-O-S-S", "last-workspace.json"), { recursive: true });
    const result = await configure(root, { leadId: "cand_dsh" });
    assert.deepEqual(result, { root, remembered: false });
    assert.equal((await readState(root)).leadAgent.candidateId, "cand_dsh");
  });
});
