import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { runWorkflow } from "../../dist/app/workflow.js";
import { detectGitCandidates, runGit, selectGit } from "../../dist/workspace/git-client.js";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

const testRoot = async (name) =>
  process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, name)
    : await mkdtemp(path.join(os.tmpdir(), `boss-${name}-`));

const initRepo = async (root, files) => {
  const repo = path.join(root, "repo with spaces");
  await mkdir(repo, { recursive: true });
  const client = selectGit(repo, detectGitCandidates());
  runGit(client, ["init", "-b", "main"], repo);
  runGit(client, ["config", "core.autocrlf", "false"], repo);
  for (const [name, data] of Object.entries(files)) {
    await writeFile(path.join(repo, name), data, "utf8");
  }
  runGit(client, ["add", "-A"], repo);
  runGit(
    client,
    ["-c", "user.name=BOSS Test", "-c", "user.email=boss@example.invalid", "commit", "-m", "base"],
    repo,
  );
  return { repo, client };
};

/**
 * TSV 三轮：格式约定是制表符分隔、保留末尾换行；交付后再次预览应 0 次重复应用。
 */
export async function runTsvThreeRounds() {
  const root = await testRoot("t24-tsv");
  const initial = "旧表头\n";
  const expected = "姓名\t备注\n王明\t甲\t乙\n李华\t\n";
  const { repo, client } = await initRepo(root, { "sample.tsv": initial });
  const indexBefore = runGit(client, ["diff", "--cached", "--binary"], repo).stdout;

  const result = await runWorkflow(
    {
      runId: "run_tsv",
      nodeId: "verify",
      attemptId: "att_tsv",
      format: "UTF-8 无 BOM，LF，制表符分隔，保留末尾换行",
      artifacts: [
        {
          targetPath: path.join(repo, "sample.tsv"),
          data: expected,
          mode: "replace",
          expectedBeforeSha256: sha256(Buffer.from(initial, "utf8")),
          source: "implement.patch",
        },
      ],
    },
    {
      root: repo,
      storageDir: path.join(root, "artifacts"),
      journalDir: path.join(root, "journal"),
      testOnly: true,
      approval: true,
    },
  );

  const bytes = await readFile(path.join(repo, "sample.tsv"), "utf8");
  const indexAfter = runGit(client, ["diff", "--cached", "--binary"], repo).stdout;
  return {
    tsvBytesMatch: bytes === expected,
    duplicateAppliedArtifacts: result.duplicateAppliedArtifacts,
    originalIndexPreserved: indexBefore === indexAfter,
    applied: result.applied,
    root,
  };
}

/**
 * 失败回退：产物未通过验收（缺少 acceptanceEvidence 来源）时不得写入。
 */
export async function runFailedAcceptanceFallback() {
  const root = await testRoot("t24-fallback");
  const { repo, client } = await initRepo(root, { "sample.csv": "旧表头\n" });
  const before = runGit(client, ["status", "--porcelain"], repo).stdout;
  const indexBefore = runGit(client, ["diff", "--cached", "--binary"], repo).stdout;

  // 只批准一个不存在于产物验收证据里的来源 → 没有任何产物被批准。
  const result = await runWorkflow(
    {
      runId: "run_fallback",
      nodeId: "verify",
      attemptId: "att_fallback",
      format: "UTF-8",
      artifacts: [
        {
          targetPath: path.join(repo, "sample.csv"),
          data: "姓名,备注\n",
          mode: "replace",
          source: "implement.patch",
        },
      ],
    },
    {
      root: repo,
      storageDir: path.join(root, "artifacts"),
      journalDir: path.join(root, "journal"),
      testOnly: true,
      selectedSources: ["cases.test-patch"],
    },
  );

  const after = runGit(client, ["status", "--porcelain"], repo).stdout;
  const indexAfter = runGit(client, ["diff", "--cached", "--binary"], repo).stdout;
  const content = await readFile(path.join(repo, "sample.csv"), "utf8");
  return {
    unapprovedWrites: result.applied.operations.length,
    worktreeUnchanged: before === after,
    indexUnchanged: indexBefore === indexAfter,
    contentUnchanged: content === "旧表头\n",
    applied: result.applied,
    root,
  };
}

/**
 * 文献文件夹场景：普通目录（非 Git）里的多个文件按依赖顺序交付，
 * 同名不覆盖、重复应用 0 次。
 */
export async function runLiteratureFolderScenario() {
  const root = await testRoot("t24-literature");
  const folder = path.join(root, "文献 资料");
  await mkdir(path.join(folder, "notes"), { recursive: true });
  const summary = "第一章\n摘要：……\n";
  const result = await runWorkflow(
    {
      runId: "run_literature",
      nodeId: "verify",
      attemptId: "att_literature",
      format: "UTF-8 无 BOM，LF",
      artifacts: [
        {
          targetPath: path.join(folder, "notes", "summary.md"),
          data: summary,
          mode: "create",
          source: "implement.patch",
        },
        {
          targetPath: path.join(folder, "index.md"),
          data: "[[notes/summary.md]]\n",
          mode: "create",
          source: "cases.test-patch",
        },
      ],
    },
    {
      root: folder,
      storageDir: path.join(root, "artifacts"),
      journalDir: path.join(root, "journal"),
      testOnly: true,
      approval: true,
    },
  );

  const summaryBytes = await readFile(path.join(folder, "notes", "summary.md"), "utf8");
  const indexBytes = await readFile(path.join(folder, "index.md"), "utf8");
  return {
    summaryMatch: summaryBytes === summary,
    indexMatch: indexBytes === "[[notes/summary.md]]\n",
    duplicateAppliedArtifacts: result.duplicateAppliedArtifacts,
    applied: result.applied.operations.length,
    root,
  };
}
