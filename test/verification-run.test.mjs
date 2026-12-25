import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { rerunVerification } from "../dist/cli/tasks.js";
import { createTask, confirmTask } from "../dist/cli/tasks.js";
import { loadProjectState, saveProjectState } from "../dist/cli/settings.js";
import { createService } from "../dist/backend/service.js";
import { assertBackendSnapshot } from "../dist/backend/contracts.js";
import { testTmpRoot } from "./tmp-root.mjs";

const withTemp = async (name, body) => {
  const dir = await mkdtemp(path.join(testTmpRoot(), `boss-verification-${name}-`));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("verification_rerun_runs_recorded_test_files_and_tracks_previous_result", async () => {
  await withTemp("unit", async (dir) => {
    const workspace = path.join(dir, "verify");
    await mkdir(path.join(workspace, "checks"), { recursive: true });
    const testFile = path.join(workspace, "checks", "probe.test.cjs");
    await writeFile(testFile, 'console.log("RERUN-OK");\n', "utf8");
    const state = {
      runs: {
        run_v: {
          verification: {
            command: `node checks/probe.test.cjs`,
            exitCode: 1,
            stdout: "OLD",
            stderr: "OLD-ERR",
            attempts: 1,
            files: ["checks/probe.test.cjs"],
            workspace,
            executedAt: "2026-12-25T00:00:00.000Z",
            source: "run",
          },
        },
      },
    };
    const first = await rerunVerification(state, "run_v");
    assert.equal(first.source, "rerun");
    assert.equal(first.rerunnable, true);
    assert.equal(first.exitCode, 0);
    assert.match(first.stdout, /RERUN-OK/);
    assert.equal(first.attempts, 2);
    assert.notEqual(first.executedAt, "2026-12-25T00:00:00.000Z");
    assert.equal(first.previous.exitCode, 1);
    assert.equal(first.previous.source, "run");
    assert.equal(first.previous.attempts, 1);
    const stored = state.runs.run_v.verification;
    assert.equal(stored.exitCode, 0);
    assert.equal(stored.attempts, 2);
    assert.equal(stored.source, "rerun");
    assert.equal(stored.executedAt, first.executedAt);

    await writeFile(testFile, 'console.error("RERUN-FAIL");\nprocess.exit(3);\n', "utf8");
    const second = await rerunVerification(state, "run_v");
    assert.equal(second.exitCode, 3);
    assert.match(second.stderr, /RERUN-FAIL/);
    assert.equal(second.attempts, 3);
    assert.equal(second.previous.exitCode, 0);
    assert.equal(second.previous.source, "rerun");
    assert.equal(state.runs.run_v.verification.exitCode, 3);
    assert.equal(state.runs.run_v.verification.attempts, 3);
  });
});

test("verification_rerun_marks_recorded_source_and_rejects_bad_workspace_or_files", async () => {
  await withTemp("recorded", async (dir) => {
    const oldState = {
      runs: {
        run_old: {
          verification: {
            command: "node test/csv.test.cjs",
            exitCode: 0,
            stdout: "recorded",
            stderr: "",
            attempts: 1,
          },
        },
      },
    };
    const recorded = await rerunVerification(oldState, "run_old");
    assert.equal(recorded.source, "recorded");
    assert.equal(recorded.rerunnable, false);
    assert.equal(recorded.exitCode, 0);
    assert.equal(recorded.stdout, "recorded");
    assert.equal(oldState.runs.run_old.verification.attempts, 1);

    await assert.rejects(() => rerunVerification(oldState, "run_missing"), /unknown run/);
    await assert.rejects(
      () => rerunVerification({ runs: { empty: {} } }, "empty"),
      /no recorded verification/,
    );

    const workspace = path.join(dir, "work");
    await mkdir(workspace, { recursive: true });
    const missingState = {
      runs: {
        run_missing_file: {
          verification: {
            command: "node checks/missing.test.cjs",
            exitCode: 0,
            stdout: "",
            stderr: "",
            attempts: 1,
            files: ["checks/missing.test.cjs"],
            workspace,
          },
        },
      },
    };
    await assert.rejects(
      () => rerunVerification(missingState, "run_missing_file"),
      /missing from workspace/,
    );
    assert.equal(missingState.runs.run_missing_file.verification.attempts, 1);

    const escapeState = {
      runs: {
        run_escape: {
          verification: {
            command: "node ../escape.cjs",
            exitCode: 0,
            stdout: "",
            stderr: "",
            attempts: 1,
            files: ["../escape.cjs"],
            workspace,
          },
        },
      },
    };
    await assert.rejects(
      () => rerunVerification(escapeState, "run_escape"),
      /escapes its workspace/,
    );
  });
});

test("verification_run_service_dispatches_and_persists_new_result", async () => {
  await withTemp("service", async (dir) => {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    const workspace = path.join(dir, "verify");
    await mkdir(root, { recursive: true });
    await mkdir(path.join(workspace, "checks"), { recursive: true });
    await writeFile(path.join(workspace, "checks", "probe.test.cjs"), 'console.log("SERVICE-RERUN");\n', "utf8");
    const state = await loadProjectState(root, dataDir);
    const task = await createTask(state, "single-edit", "改文档");
    await confirmTask(state, task.graphId, 1);
    const graph = state.graphs[task.graphId];
    const node = graph.nodes[0];
    const attemptId = `att_${node.id}_1`;
    const sessionId = `sess_${node.id}_1`;
    state.runs.run_vs = {
      runId: "run_vs",
      graphId: task.graphId,
      revision: 1,
      status: "completed",
      pendingRequests: [],
      createdAt: new Date().toISOString(),
      mode: "live",
      verification: {
        command: "node checks/probe.test.cjs",
        exitCode: 1,
        stdout: "OLD",
        stderr: "",
        attempts: 1,
        files: ["checks/probe.test.cjs"],
        workspace,
        executedAt: "2026-12-25T00:00:00.000Z",
        source: "run",
      },
      bindings: {
        [node.id]: {
          nodeId: node.id,
          paneId: "pane_lead",
          configId: "cfg_test",
          attemptId,
          sessionId,
          permissionProfile: "workspace-write",
          readOnly: false,
          allowMemberInput: true,
          allowAnswer: true,
          allowFileApproval: false,
          approvalOperations: [],
          readScopes: [...node.readScopes],
          writeScopes: [...(node.writeScopes ?? [])],
        },
      },
      attemptHistory: [{ nodeId: node.id, attemptId, sessionId, configId: "cfg_test" }],
      nodeResults: [{ nodeId: node.id, status: "completed" }],
    };
    await saveProjectState(state);

    const service = createService({ root, dataDir });
    const snapshot = assertBackendSnapshot(await service.snapshot({ runId: "run_vs" }));
    assert.equal(snapshot.run.verification.exitCode, 1);
    const receipt = await service.submit({
      commandId: "cmd_verification_run",
      type: "verification.run",
      projectId: snapshot.projectId,
      payload: { runId: "run_vs" },
    });
    assert.equal(receipt.status, "completed", receipt.detail ?? "");
    assert.equal(receipt.result.source, "rerun");
    assert.equal(receipt.result.exitCode, 0);
    assert.match(receipt.result.stdout, /SERVICE-RERUN/);
    assert.equal(receipt.result.attempts, 2);
    assert.equal(receipt.result.previous.exitCode, 1);
    assert.match(receipt.detail, /verification re-run: exit 0/);
    const disk = JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8"));
    assert.equal(disk.runs.run_vs.verification.exitCode, 0);
    assert.equal(disk.runs.run_vs.verification.attempts, 2);
    assert.equal(disk.runs.run_vs.verification.source, "rerun");
  });
});
