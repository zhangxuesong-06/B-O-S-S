/**
 * 写边界门槛接进真实运行路径（Task 5）。
 *
 * `writeAuthorityForProof` 的三档语义在 `write-authority.test.mjs` 里测过；
 * 这里测的是它**真的在 `graph-team` 启动节点前被调用**：探测跑了且边界不
 * 成立时，有写范围的节点不启动、如实报 blocked。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { runGraphTeam } from "../dist/app/graph-team.js";

const now = () => new Date().toISOString();

const agent = (product = "OpenCode") => ({
  candidateId: "cand_gate",
  product,
  executable: process.execPath,
  argv: ["-e", "0"],
  transport: "acp",
  version: "test",
  profile: "default",
  identityHash: "cand_gate",
  selectedAt: now(),
});

const graph = (root) => ({
  graphId: "tg_gate",
  revision: 1,
  objective: "改一处",
  workspace: { root, mode: "files" },
  constraints: {},
  routing: { mode: "auto", pool: "default" },
  delegation: { mode: "auto", minimumWorkers: 1, workerNodes: ["spec"], distinctOwners: [] },
  nodes: [
    {
      id: "spec",
      title: "约定",
      role: "analysis",
      instruction: "约定",
      inputs: [],
      outputs: [],
      requiredCapabilities: [],
      workspacePolicy: "files",
      permissionProfile: "standard",
      acceptance: [],
      // 关键：这个节点有写范围（真实图里是实现节点有；这里放在首节点上，
      // 好在任何端口被启动之前就走到门槛）。
      readScopes: ["."],
      writeScopes: ["src"],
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

const proof = (overrides = {}) => ({
  writableRoots: [],
  policy: "workspace-write",
  enforcedBy: "appcontainer",
  parentChildTested: true,
  evidence: [],
  checkedAt: now(),
  verified: false,
  unverifiedReasons: ["child process escaped the writable root"],
  ...overrides,
});

test("a_node_with_write_scope_is_blocked_when_the_scope_probe_fails", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-scope-gate-"));
  try {
    const root = path.join(dir, "proj");
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "src", "a.txt"), "x\n", "utf8");
    let portStarted = false;
    const result = await runGraphTeam({
      root,
      runRoot: path.join(dir, "run"),
      graph: graph(root),
      lead: agent("DSH"),
      member: agent(),
      decideFile: path.join(dir, "decisions.json"),
      projectId: "proj_gate",
      runId: "run_gate",
      timeoutMs: 5_000,
      scopeProbe: async () => proof(),
      portFactory: () => {
        portStarted = true;
        throw new Error("the blocked node must not start a port");
      },
    });
    // 节点没启动。
    assert.equal(portStarted, false, "a blocked node must not start its agent");
    const spec = result.nodes.find((node) => node.nodeId === "spec");
    assert.equal(spec?.status, "blocked");
    assert.match(spec?.reason ?? "", /did not verify/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a_node_with_write_scope_is_not_blocked_when_the_probe_never_ran", async () => {
  // 没有原生宿主时（`parentChildTested: false`）不能拦——否则没有宿主支持的
  // 机器写不了任何文件。这里只验证它**没有**被门槛拦下：端口被请求启动。
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-scope-gate2-"));
  try {
    const root = path.join(dir, "proj");
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "src", "a.txt"), "x\n", "utf8");
    let portRequested = false;
    await runGraphTeam({
      root,
      runRoot: path.join(dir, "run"),
      graph: graph(root),
      lead: agent("DSH"),
      member: agent(),
      decideFile: path.join(dir, "decisions.json"),
      projectId: "proj_gate2",
      runId: "run_gate2",
      timeoutMs: 3_000,
      scopeProbe: async () =>
        proof({ parentChildTested: false, verified: false, unverifiedReasons: ["native scope host not found"] }),
      portFactory: () => {
        portRequested = true;
        throw new Error("port start attempted — the gate did not block");
      },
    }).catch(() => undefined);
    assert.equal(portRequested, true, "without a probe result the node must still be allowed to start");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
