import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { artifactIdFor, artifactsFromPreview, previewArtifact } from "../dist/workspace/artifact-preview.js";
import { createTask, confirmTask } from "../dist/cli/tasks.js";
import { loadProjectState, saveProjectState } from "../dist/cli/settings.js";
import { createService } from "../dist/backend/service.js";
import { assertBackendSnapshot } from "../dist/backend/contracts.js";
import { testTmpRoot } from "./tmp-root.mjs";

const sha = (value) =>
  createHash("sha256").update(typeof value === "string" ? Buffer.from(value, "utf8") : value).digest("hex");

const withTemp = async (name, body) => {
  const dir = await mkdtemp(path.join(testTmpRoot(), `boss-artifact-${name}-`));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("artifact_preview_returns_bounded_text_diff_binary_summary_and_rejects_tamper", async () => {
  await withTemp("unit", async (dir) => {
    const root = path.join(dir, "project");
    const workspace = path.join(dir, "work");
    await mkdir(root, { recursive: true });
    await mkdir(workspace, { recursive: true });
    const before = "line1\nold\nline3\n";
    const after = "line1\nnew\nline3\n";
    await writeFile(path.join(root, "hello.txt"), before, "utf8");
    await writeFile(path.join(workspace, "hello.txt"), after, "utf8");
    await writeFile(path.join(workspace, "created.txt"), "alpha\nbeta\n", "utf8");
    await writeFile(path.join(root, "blob.bin"), Buffer.from([0, 1, 2, 3]));
    await writeFile(path.join(workspace, "blob.bin"), Buffer.from([0, 9, 8, 7, 6]));
    const preview = {
      root,
      workspace,
      items: [
        {
          relativePath: "hello.txt",
          targetPath: path.join(root, "hello.txt"),
          mode: "replace",
          beforeSha256: sha(before),
          afterSha256: sha(after),
          status: "ready",
        },
        {
          relativePath: "created.txt",
          targetPath: path.join(root, "created.txt"),
          mode: "create",
          beforeSha256: null,
          afterSha256: sha("alpha\nbeta\n"),
          status: "ready",
        },
        {
          relativePath: "blob.bin",
          targetPath: path.join(root, "blob.bin"),
          mode: "replace",
          beforeSha256: sha(Buffer.from([0, 1, 2, 3])),
          afterSha256: sha(Buffer.from([0, 9, 8, 7, 6])),
          status: "ready",
        },
      ],
      deletions: [],
      skippedHostFiles: [],
    };
    const artifacts = artifactsFromPreview(
      "run_unit",
      preview,
      () => ({ nodeId: "edit", attemptId: "att_edit_1" }),
      true,
    );
    assert.equal(artifacts.length, 3);
    assert.equal(artifacts[0].artifactId, artifactIdFor("run_unit", "hello.txt"));
    assert.equal(artifacts[0].path, "hello.txt");
    assert.equal(artifacts[0].verified, true);

    const textResult = await previewArtifact({ runId: "run_unit", preview, artifact: artifacts[0] });
    assert.equal(textResult.path, "hello.txt");
    assert.equal(textResult.source, "delivery-preview");
    assert.equal(textResult.sha256, sha(after));
    assert.equal(textResult.binary, false);
    assert.equal(textResult.truncated, false);
    assert.equal(textResult.added, 1);
    assert.equal(textResult.removed, 1);
    assert.match(textResult.diff, /--- a\/hello\.txt/);
    assert.match(textResult.diff, /-old/);
    assert.match(textResult.diff, /\+new/);
    assert.equal(typeof textResult.limitChars, "number");

    // 新建文件没有基线：只给新增行。
    const createdResult = await previewArtifact({ runId: "run_unit", preview, artifact: artifacts[1] });
    assert.equal(createdResult.beforeBytes, 0);
    assert.equal(createdResult.added, 2);
    assert.equal(createdResult.removed, 0);
    assert.match(createdResult.diff, /\+alpha/);
    assert.match(createdResult.diff, /\+beta/);

    // 二进制只给摘要，不给文本差异。
    const binaryResult = await previewArtifact({ runId: "run_unit", preview, artifact: artifacts[2] });
    assert.equal(binaryResult.binary, true);
    assert.equal(binaryResult.diff, null);
    assert.match(binaryResult.note, /binary file/);

    // 候选内容在登记后变化：拒绝用旧哈希展示。
    await writeFile(path.join(workspace, "hello.txt"), "line1\nchanged\n", "utf8");
    await assert.rejects(
      () => previewArtifact({ runId: "run_unit", preview, artifact: artifacts[0] }),
      /content changed after preview registration/,
    );

    // 路径越界项被拒绝。
    const escaping = {
      ...preview,
      items: [
        {
          relativePath: "../escape.txt",
          targetPath: path.join(root, "escape.txt"),
          mode: "create",
          beforeSha256: null,
          afterSha256: sha("x"),
          status: "ready",
        },
      ],
    };
    const badArtifact = {
      ...artifacts[0],
      artifactId: "art_bad",
      path: "../escape.txt",
    };
    await assert.rejects(
      () => previewArtifact({ runId: "run_unit", preview: escaping, artifact: badArtifact }),
      /escapes its workspace/,
    );
  });
});

test("artifact_registration_reaches_snapshot_and_service_preview_command", async () => {
  await withTemp("service", async (dir) => {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    const workspace = path.join(dir, "work");
    await mkdir(root, { recursive: true });
    await mkdir(workspace, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# old\n", "utf8");
    await writeFile(path.join(workspace, "readme.md"), "# new\n", "utf8");

    const state = await loadProjectState(root, dataDir);
    const task = await createTask(state, "single-edit", "改文档");
    await confirmTask(state, task.graphId, 1);
    const graph = state.graphs[task.graphId];
    const node = graph.nodes[0];
    const attemptId = `att_${node.id}_1`;
    const sessionId = `sess_${node.id}_1`;
    const previewFile = path.join(dataDir, "runs", "run_ap", "preview.json");
    await mkdir(path.dirname(previewFile), { recursive: true });
    const preview = {
      root,
      workspace,
      items: [
        {
          relativePath: "readme.md",
          targetPath: path.join(root, "readme.md"),
          mode: "replace",
          beforeSha256: sha("# old\n"),
          afterSha256: sha("# new\n"),
          status: "ready",
        },
      ],
      deletions: [],
      skippedHostFiles: [],
    };
    await writeFile(previewFile, JSON.stringify(preview, null, 2), "utf8");
    const artifacts = artifactsFromPreview(
      "run_ap",
      preview,
      () => ({ nodeId: node.id, attemptId }),
      true,
    );
    state.runs.run_ap = {
      runId: "run_ap",
      graphId: task.graphId,
      revision: 1,
      status: "completed",
      pendingRequests: [],
      createdAt: new Date().toISOString(),
      mode: "live",
      delivery: {
        previewPath: previewFile,
        pending: 1,
        deletions: 0,
        status: "pending",
        detail: "等待用户批准后写回",
      },
      fenceEvidence: ["fence:test"],
      artifacts,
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
    const snapshot = assertBackendSnapshot(await service.snapshot({ runId: "run_ap" }));
    assert.equal(snapshot.artifacts.length, 1);
    assert.equal(snapshot.artifacts[0].path, "readme.md");
    assert.equal(snapshot.artifacts[0].nodeId, node.id);
    assert.equal(snapshot.artifacts[0].attemptId, attemptId);
    assert.equal(snapshot.artifacts[0].verified, true);
    const nodeSnap = snapshot.nodes.find((item) => item.nodeId === node.id);
    assert.deepEqual(nodeSnap.artifactIds, [artifacts[0].artifactId]);

    const stateBefore = await readFile(path.join(dataDir, "project.json"), "utf8");
    const receipt = await service.submit({
      commandId: "cmd_artifact_preview",
      type: "artifact.preview",
      projectId: snapshot.projectId,
      payload: { runId: "run_ap", artifactId: artifacts[0].artifactId },
    });
    assert.equal(receipt.status, "completed", receipt.detail ?? "");
    assert.equal(receipt.result.path, "readme.md");
    assert.equal(receipt.result.source, "delivery-preview");
    assert.equal(receipt.result.binary, false);
    assert.equal(receipt.result.truncated, false);
    assert.match(receipt.result.diff, /-# old/);
    assert.match(receipt.result.diff, /\+# new/);
    assert.match(receipt.detail, /artifact preview: readme\.md/);
    const stateAfter = await readFile(path.join(dataDir, "project.json"), "utf8");
    assert.equal(stateAfter, stateBefore, "artifact.preview is read-only and must not rewrite state");

    const missing = await service.submit({
      commandId: "cmd_artifact_missing",
      type: "artifact.preview",
      projectId: snapshot.projectId,
      payload: { runId: "run_ap", artifactId: "art_missing" },
    });
    assert.equal(missing.status, "failed");
    assert.match(missing.detail, /unknown artifact/);
  });
});
