import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { runWorkflow } from "../../dist/app/workflow.js";
import { beginFollowup } from "../../dist/runs/followup.js";
import { registerLineage, resetLineage } from "../../dist/runs/lineage.js";
import { detectGitCandidates, runGit, selectGit } from "../../dist/workspace/git-client.js";

const expectedCsv = '姓名,备注\n王明,"甲,乙"\n李华,\n';

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

export async function runCsvThreeRounds() {
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t24-csv")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t24-csv-"));
  const repo = path.join(root, "repo with spaces");
  await mkdir(repo, { recursive: true });
  const client = selectGit(repo, detectGitCandidates());
  runGit(client, ["init", "-b", "main"], repo);
  runGit(client, ["config", "core.autocrlf", "false"], repo);
  const initialCsv = "旧表头\n";
  await writeFile(path.join(repo, "sample.csv"), initialCsv, "utf8");
  await writeFile(path.join(repo, "staged.txt"), "base\n", "utf8");
  runGit(client, ["add", "-A"], repo);
  runGit(
    client,
    [
      "-c",
      "user.name=BOSS Test",
      "-c",
      "user.email=boss@example.invalid",
      "commit",
      "-m",
      "base",
    ],
    repo,
  );
  // 用户原有暂存差异：工作区修改并 git add，审批前后应保持不变。
  await writeFile(path.join(repo, "staged.txt"), "staged by user\n", "utf8");
  runGit(client, ["add", "staged.txt"], repo);
  const indexBefore = runGit(client, ["diff", "--cached", "--binary"], repo).stdout;

  const storageDir = path.join(root, "artifacts");
  const journalDir = path.join(root, "journal");
  const result = await runWorkflow(
    {
      runId: "run_csv",
      nodeId: "verify",
      attemptId: "att_csv",
      format: "UTF-8 无 BOM，LF，保留末尾换行",
      artifacts: [
        {
          targetPath: path.join(repo, "sample.csv"),
          data: expectedCsv,
          mode: "replace",
          expectedBeforeSha256: sha256(Buffer.from(initialCsv, "utf8")),
          source: "implement.patch",
        },
        {
          targetPath: path.join(repo, "test", "csv.test.cjs"),
          data: 'const assert = require("node:assert");\nassert.ok(true);\n',
          mode: "create",
          source: "cases.test-patch",
        },
      ],
    },
    { root: repo, storageDir, journalDir, testOnly: true, approval: true },
  );

  const csvBytes = await readFile(path.join(repo, "sample.csv"), "utf8");
  const indexAfter = runGit(client, ["diff", "--cached", "--binary"], repo).stdout;
  resetLineage();
  registerLineage({
    runId: "run_csv",
    conversationId: "conv_csv",
    parentRunId: null,
    dependencies: [],
    artifacts: [
      { id: "csv", label: "CSV", runId: "run_csv", applied: true, accepted: true },
      { id: "test", label: "test", runId: "run_csv", applied: true, accepted: true },
    ],
  });
  const small = beginFollowup("run_csv", {
    kind: "small-change",
    text: "只改默认文件名",
  });

  return {
    csvFixtureBytesMatch: csvBytes === expectedCsv,
    duplicateAppliedArtifacts: result.duplicateAppliedArtifacts,
    originalIndexPreserved: indexBefore === indexAfter,
    lastSmallTaskWorkers: small.leadSolo ? 0 : 1,
    applied: result.applied,
    reapplied: result.reapplied,
    format: result.format,
    smallChange: small,
    root,
  };
}
