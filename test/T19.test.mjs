import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { qualifyScope } from "../dist/host/scope.js";
import {
  applyFiles,
  previewFiles,
  recoverWrites,
  stageFiles,
} from "../dist/workspace/files.js";
import { upsertJournal } from "../dist/workspace/write-journal.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const sha = (text) =>
  createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

test("same_filename_and_crash", async () => {
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t19")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t19-"));
  const work = path.join(root, "work");
  const storage = path.join(root, "storage");
  const journalDir = path.join(root, "journal");
  await mkdir(work, { recursive: true });
  const configPath = path.join(work, "config.json");
  const reportPath = path.join(work, "out", "report.pdf");
  const deliveredPath = path.join(work, "delivered.txt");
  const unknownPath = path.join(work, "unknown.txt");
  await writeFile(configPath, "v1", "utf8");

  const scopeProof = await qualifyScope(
    {
      id: "cfg_t19_scope",
      candidateId: "cand_t19_scope",
      executable: process.execPath,
      argv: [],
      cwd: null,
      profile: "default",
      version: "test",
      identityHash: "hash-t19-scope",
      transport: "command",
      requestedModel: null,
    },
    { mode: "workspace-write", allowedRoots: [work], network: "deny" },
    {
      selectedRoot: work,
      authorizedRoots: [work],
      git: null,
      gitState: "missing",
    },
  );
  assert.equal(scopeProof.verified, true);

  const attempt = {
    runId: "run_t19",
    nodeId: "impl",
    attemptId: "att_1",
    storageDir: storage,
  };
  const artifacts = await stageFiles(attempt, [
    {
      targetPath: configPath,
      data: "v2",
      mode: "replace",
      expectedBeforeSha256: sha("v1"),
      source: "fixture:config",
    },
    {
      targetPath: reportPath,
      data: "A-pdf",
      mode: "create",
      source: "fixture:member-A",
    },
    {
      targetPath: deliveredPath,
      data: "done",
      mode: "create",
      source: "fixture:delivered",
    },
    {
      targetPath: unknownPath,
      data: "new",
      mode: "create",
      source: "fixture:unknown",
    },
  ]);
  const byPath = (target) => artifacts.find((artifact) => artifact.purposePath === target);

  const preview = await previewFiles(artifacts, {
    scopeProof,
    journalDir,
  });
  // 用户先外部保存配置；应用时指纹不符，保留用户现场。
  await writeFile(configPath, "v3", "utf8");
  const receipt = await applyFiles(
    preview,
    {
      approvedArtifactIds: [
        byPath(configPath).id,
        byPath(reportPath).id,
        byPath(deliveredPath).id,
      ],
    },
  );
  assert.equal(receipt.status, "conflict");
  const externalEditPreserved = (await readFile(configPath, "utf8")) === "v3";
  assert.equal(externalEditPreserved, true);
  assert.equal(await readFile(reportPath, "utf8"), "A-pdf");

  // 两个成员同名交付：后到的 B 不覆盖已应用的 A。
  const [artifactB] = await stageFiles(attempt, [
    {
      targetPath: reportPath,
      data: "B-pdf",
      mode: "create",
      source: "fixture:member-B",
    },
  ]);
  const previewB = await previewFiles([artifactB], {
    scopeProof,
    journalDir,
  });
  assert.equal(previewB.items[0].status, "conflict");
  const applyB = await applyFiles(previewB, {
    approvedArtifactIds: [artifactB.id],
  });
  assert.equal(applyB.status, "conflict");
  assert.equal(await readFile(reportPath, "utf8"), "A-pdf");

  // 已应用项恢复不重复。
  const recovery = await recoverWrites("run_t19", journalDir);
  const appliedIds = new Set(recovery.applied.map((entry) => entry.artifactId));
  const alreadyAppliedRepeated = recovery.applied.length - appliedIds.size;
  assert.equal(alreadyAppliedRepeated, 0);

  // 模拟日志已写、第三方又改了内容：恢复只标冲突，不回滚第三种内容。
  await upsertJournal(journalDir, {
    runId: "run_t19",
    artifactId: byPath(unknownPath).id,
    targetPath: unknownPath,
    beforeSha256: null,
    afterSha256: sha("new"),
    state: "pending",
    updatedAt: new Date().toISOString(),
  });
  await writeFile(unknownPath, "third", "utf8");
  const recoveryAfterCrash = await recoverWrites("run_t19", journalDir);
  const unknownConflict = recoveryAfterCrash.conflicts.some(
    (entry) => entry.targetPath === unknownPath,
  );
  const unknownContentRolledBack =
    unknownConflict && (await readFile(unknownPath, "utf8")) === "new";
  assert.equal(unknownContentRolledBack, false);

  const actual = {
    externalEditPreserved,
    alreadyAppliedRepeated,
    unknownContentRolledBack,
  };
  assert.deepEqual(actual, {
    externalEditPreserved: true,
    alreadyAppliedRepeated: 0,
    unknownContentRolledBack: false,
  });
  console.log(
    resultLine(
      "same_filename_and_crash",
      {
        externalEditPreserved: true,
        alreadyAppliedRepeated: 0,
        unknownContentRolledBack: false,
      },
      actual,
      {
        machine: true,
        receipt,
        recovery: {
          applied: recovery.applied.length,
          pending: recovery.pending.length,
          conflicts: recovery.conflicts.length,
        },
        unknownConflict,
      },
    ),
  );
});
