import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  detectGitCandidates,
  runGit,
  selectGit,
} from "../dist/workspace/git-client.js";
import { inspectWorkspace } from "../dist/workspace/inspect.js";
import { chooseMode } from "../dist/workspace/mode.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const normalize = (value) => (value ? path.normalize(value) : value);

const workRoot = process.env.BOSS_TEST_ROOT
  ? path.resolve(process.env.BOSS_TEST_ROOT)
  : await mkdtemp(path.join(os.tmpdir(), "boss-t18-"));

const memoryFs = (existing) => {
  const paths = new Map();
  for (const [key, value] of Object.entries(existing)) {
    paths.set(path.normalize(key).toLowerCase(), value);
  }
  return {
    async stat(target) {
      const entry = paths.get(path.normalize(target).toLowerCase());
      if (!entry) {
        return { exists: false, isFile: false, isDirectory: false, readable: false };
      }
      return { exists: true, readable: entry.readable !== false, ...entry };
    },
    async readdir() {
      return [];
    },
    async readText() {
      return "";
    },
  };
};

const gitOk = (stdout) => ({
  exitCode: 0,
  stdout,
  stderr: "",
  signal: null,
  error: null,
});

const gitRunner = (_client, args) => {
  const command = args.join(" ");
  switch (command) {
    case "rev-parse --show-toplevel":
      return gitOk("C:/repo\n");
    case "rev-parse --git-common-dir":
      return gitOk("../.git\n");
    case "symbolic-ref --short HEAD":
      return gitOk("main\n");
    case "rev-parse --abbrev-ref HEAD":
      return gitOk("main\n");
    case "rev-parse HEAD":
      return gitOk("0123456789abcdef0123456789abcdef01234567\n");
    default:
      return {
        exitCode: 128,
        stdout: "",
        stderr: `unexpected: ${command}`,
        signal: null,
        error: null,
      };
  }
};

const deniedRunner = () => ({
  exitCode: 128,
  stdout: "",
  stderr: "fatal: detected dubious ownership in repository",
  signal: null,
  error: "EACCES",
  code: "EACCES",
});

const unbornRunner = (_client, args) => {
  const command = args.join(" ");
  switch (command) {
    case "rev-parse --show-toplevel":
      return gitOk("C:/repo\n");
    case "rev-parse --git-common-dir":
      return gitOk("../.git\n");
    case "symbolic-ref --short HEAD":
      return gitOk("review\n");
    case "rev-parse --abbrev-ref HEAD":
      return gitOk("review\n");
    case "rev-parse HEAD":
      return {
        exitCode: 128,
        stdout: "",
        stderr: "fatal: ambiguous argument 'HEAD'",
        signal: null,
        error: null,
      };
    default:
      return {
        exitCode: 128,
        stdout: "",
        stderr: `unexpected: ${command}`,
        signal: null,
        error: null,
      };
  }
};

const client = {
  path: process.execPath,
  version: "2.55.0.windows.3-test",
  source: "system",
  verified: true,
  env: {},
};

const plainFacts = {
  selectedRoot: "C:/work/papers",
  authorizedRoots: ["C:/work/papers"],
  git: null,
  gitState: "missing",
};

test("mode_is_not_headcount", async () => {
  // 两名检索成员收 PDF：人数不是建仓理由，交付是文件。
  const literature = chooseMode(
    plainFacts,
    {
      activity: "retrieve",
      deliverables: ["files", "sources"],
      memberCount: 2,
    },
    { filePolicy: "auto" },
  );
  assert.equal(literature.mode, "files");
  assert.ok(
    literature.reasons.some((reason) => reason.includes("人数")),
  );

  // 一人明确要求可推送的项目历史：普通目录先提案在原目录建仓。
  const onePersonWantsHistory = chooseMode(
    plainFacts,
    {
      activity: "publish",
      deliverables: ["project-history"],
      requiresHistory: true,
      requiresPush: true,
      memberCount: 1,
    },
    { filePolicy: "auto" },
  );
  assert.equal(onePersonWantsHistory.mode, "init-project");
  assert.ok(
    onePersonWantsHistory.actions.some((action) => action.includes(".git")),
  );
  assert.equal(onePersonWantsHistory.requiresConfirmation, true);

  // 父仓库子目录：识别真实根，但授权只到所选子目录。
  const repoFs = memoryFs({
    "C:/repo": { isFile: false, isDirectory: true },
    "C:/repo/.git": { isFile: false, isDirectory: true },
    "C:/repo/docs": { isFile: false, isDirectory: true },
    "C:/repo/docs/readme.md": { isFile: true, isDirectory: false },
  });
  const subFacts = await inspectWorkspace("C:/repo/docs", {
    fs: repoFs,
    gitCandidates: [client],
    gitRunner,
  });
  assert.equal(normalize(subFacts.git.root), normalize("C:/repo"));
  assert.deepEqual(
    subFacts.authorizedRoots.map(normalize),
    [normalize("C:/repo/docs")],
  );
  assert.equal(subFacts.gitState, "ok");
  // 从 repo/docs 打开的共用目录是 ../.git，必须解析为 repo/.git。
  assert.equal(normalize(subFacts.git.commonDir), normalize("C:/repo/.git"));

  // 默认的“实现并交付补丁”就要隔离，不依赖调用方额外传 requiresHistory。
  const defaultWrite = chooseMode(
    subFacts,
    { activity: "implement", deliverables: ["patch"] },
    { filePolicy: "auto" },
  );
  assert.equal(defaultWrite.mode, "git-worktree");
  // 只有重叠写入、没有历史要求的小改动也要隔离。
  const overlapping = chooseMode(
    subFacts,
    {
      activity: "small-change",
      deliverables: ["files"],
      overlappingWrites: true,
    },
    { filePolicy: "auto" },
  );
  assert.equal(overlapping.mode, "git-worktree");
  // 已有仓库的小改也要受管工作树，不能因为交付是 files 就直写。
  const smallChange = chooseMode(
    subFacts,
    { activity: "small-change", deliverables: ["files"] },
    { filePolicy: "auto" },
  );
  assert.equal(smallChange.mode, "git-worktree");

  // 普通目录已保存“按文件管理”偏好时，单项实现交付仍是 files。
  const plainPreferredFiles = chooseMode(
    plainFacts,
    { activity: "implement", deliverables: ["files"] },
    { filePolicy: "files" },
  );
  assert.equal(plainPreferredFiles.mode, "files");

  // 识别失败（无权限）时保留待核实，不自动建仓。
  const inaccessibleFacts = await inspectWorkspace("C:/repo/docs", {
    fs: repoFs,
    gitCandidates: [client],
    gitRunner: deniedRunner,
  });
  assert.equal(inaccessibleFacts.gitState, "inaccessible");
  assert.equal(inaccessibleFacts.needsReview, true);
  const blocked = chooseMode(
    inaccessibleFacts,
    {
      activity: "publish",
      deliverables: ["project-history"],
      requiresHistory: true,
      requiresPush: true,
    },
    { filePolicy: "auto" },
  );
  const inaccessibleRepoAutoInit = blocked.mode === "init-project";
  assert.equal(inaccessibleRepoAutoInit, false);
  assert.equal(
    blocked.actions.some((action) => action.includes(".git")),
    false,
  );

  // 已有仓库需要历史时使用受管工作树，不再建仓。
  const worktree = chooseMode(
    subFacts,
    { activity: "implement", deliverables: ["patch"], requiresHistory: true },
    { filePolicy: "auto" },
  );
  assert.equal(worktree.mode, "git-worktree");

  // 已 init、尚无首提交：分支名仍应识别，写任务不能提议缺失基线的分离工作树。
  const unbornFacts = await inspectWorkspace("C:/repo/docs", {
    fs: repoFs,
    gitCandidates: [client],
    gitRunner: unbornRunner,
  });
  assert.equal(unbornFacts.gitState, "no-head");
  assert.equal(unbornFacts.git.branch, "review");
  assert.equal(unbornFacts.git.detached, false);
  const noHeadWrite = chooseMode(
    unbornFacts,
    { activity: "implement", deliverables: ["patch"] },
    { filePolicy: "auto" },
  );
  assert.equal(noHeadWrite.mode, "blocked");
  assert.equal(
    noHeadWrite.actions.some((action) => action.includes("first commit")),
    true,
  );

  const actual = {
    literature: literature.mode,
    onePersonWantsHistory: onePersonWantsHistory.mode,
    inaccessibleRepoAutoInit,
  };
  assert.deepEqual(actual, {
    literature: "files",
    onePersonWantsHistory: "init-project",
    inaccessibleRepoAutoInit: false,
  });
  console.log(
    resultLine(
      "mode_is_not_headcount",
      {
        literature: "files",
        onePersonWantsHistory: "init-project",
        inaccessibleRepoAutoInit: false,
      },
      actual,
      {
        subRepoRoot: normalize(subFacts.git?.root ?? ""),
        authorizedRoots: subFacts.authorizedRoots.map(normalize),
        blockedReasons: blocked.reasons,
      },
    ),
  );
});

test("packaged_git_uses_app_root", async () => {
  const appRoot = path.join(workRoot, "app-install");
  const fakeGit = path.join(appRoot, "resources", "git", "cmd", "git.exe");
  await mkdir(path.dirname(fakeGit), { recursive: true });
  await writeFile(fakeGit, "", "utf8");

  const candidates = detectGitCandidates({ appRoot });
  const packaged = candidates.find((candidate) => candidate.source === "packaged");
  assert.ok(packaged);
  assert.equal(normalize(packaged.path), normalize(fakeGit));
  // 用户从项目目录启动时，项目内的 resources/ 不能冒充随包 Git。
  assert.equal(
    candidates.some(
      (candidate) =>
        normalize(candidate.path) ===
        normalize(path.resolve(process.cwd(), "resources", "git", "cmd", "git.exe")),
    ),
    false,
  );
});

// 仓库带过滤器/签名/钩子/扩展时，按配置问答模拟 git；文件系统里只有
// 钩子目录。程序探测单独注入，不依赖本机装了什么。
const configurableRunner = (config) => (_client, args) => {
  const command = args.join(" ");
  switch (command) {
    case "rev-parse --show-toplevel":
      return gitOk("C:/repo\n");
    case "rev-parse --git-common-dir":
      return gitOk(".git\n");
    case "symbolic-ref --short HEAD":
      return gitOk("main\n");
    case "rev-parse --abbrev-ref HEAD":
      return gitOk("main\n");
    case "rev-parse HEAD":
      return gitOk("0123456789abcdef0123456789abcdef01234567\n");
    case "config --get core.repositoryformatversion":
      return config.formatVersion
        ? gitOk(`${config.formatVersion}\n`)
        : { exitCode: 1, stdout: "", stderr: "", signal: null, error: null };
    case "config --get-regexp ^extensions\\.":
      return config.extensions?.length
        ? gitOk(config.extensions.map((entry) => `${entry}\n`).join(""))
        : { exitCode: 1, stdout: "", stderr: "", signal: null, error: null };
    case "ls-files -z --cached -- :(glob)**/.gitattributes":
      // -z 用 NUL 分隔；测试里用空串表示没有 .gitattributes。
      return gitOk(
        (config.attributes ?? []).map((entry) => `${entry}\0`).join(""),
      );
    case "config --get-regexp ^filter\\.":
      return config.filters?.length
        ? gitOk(config.filters.map((entry) => `${entry}\n`).join(""))
        : { exitCode: 1, stdout: "", stderr: "", signal: null, error: null };
    case "config --get core.hooksPath":
      return config.hooksPath
        ? gitOk(`${config.hooksPath}\n`)
        : { exitCode: 1, stdout: "", stderr: "", signal: null, error: null };
    case "config --get commit.gpgsign":
      return config.sign ? gitOk("true\n") : { exitCode: 1, stdout: "", stderr: "", signal: null, error: null };
    case "config --get tag.gpgsign":
      return { exitCode: 1, stdout: "", stderr: "", signal: null, error: null };
    case "config --get gpg.program":
      return config.gpgProgram
        ? gitOk(`${config.gpgProgram}\n`)
        : { exitCode: 1, stdout: "", stderr: "", signal: null, error: null };
    case "config --get gpg.format":
      return config.gpgFormat
        ? gitOk(`${config.gpgFormat}\n`)
        : { exitCode: 1, stdout: "", stderr: "", signal: null, error: null };
    default:
      return {
        exitCode: 128,
        stdout: "",
        stderr: `unexpected: ${command}`,
        signal: null,
        error: null,
      };
  }
};

test("repository_specific_features_need_verified_client", async () => {
  const repoFs = memoryFs({
    "C:/repo": { isFile: false, isDirectory: true },
    "C:/repo/.git": { isFile: false, isDirectory: true },
    "C:/repo/.git/hooks": { isFile: false, isDirectory: true },
  });
  repoFs.readdir = async (target) => {
    const key = normalize(target).toLowerCase();
    if (key === normalize("C:/repo/.git/hooks").toLowerCase()) {
      // 只有 .sample 模板，不算仓库自带钩子。
      return ["pre-commit.sample", "post-checkout.sample"];
    }
    // core.hooksPath 指向的目录里有一个真正的钩子。
    if (key === normalize("C:/repo/.githooks").toLowerCase()) {
      return ["pre-commit"];
    }
    return [];
  };

  // 仓库里没有 .gitattributes 时，全局残留的 filter 配置不应拖垮所有仓库。
  const clean = await inspectWorkspace("C:/repo", {
    fs: repoFs,
    gitCandidates: [client],
    gitRunner: configurableRunner({}),
    programExists: async () => false,
  });
  assert.equal(clean.gitState, "ok");
  assert.equal(clean.needsReview, false);
  assert.equal(clean.git.compatibility.verified, true);

  // 纯配置、无外部依赖的仓库仍可直接用；.sample 钩子不算钩子。
  assert.deepEqual(clean.git.compatibility.hooks, []);

  repoFs.readText = async (target) =>
    /[\\/]\.gitattributes$/i.test(String(target)) ? "*.bin filter=lfs\n" : "";
  const filtered = await inspectWorkspace("C:/repo", {
    fs: repoFs,
    gitCandidates: [client],
    gitRunner: configurableRunner({
      attributes: [".gitattributes"],
      filters: [
        "filter.lfs.clean git-lfs clean -- %f",
        "filter.lfs.smudge git-lfs smudge -- %f",
        "filter.lfs.process git-lfs filter-process",
        "filter.lfs.required true",
      ],
      hooksPath: ".githooks",
      sign: true,
      gpgProgram: "C:/Program Files/Git/mingw64/bin/gpg.exe",
      gpgFormat: "openpgp",
    }),
    programExists: async (program) =>
      normalize(program).toLowerCase() ===
      normalize("C:/Program Files/Git/mingw64/bin/gpg.exe").toLowerCase(),
  });
  const kinds = filtered.git.compatibility.concerns.map(
    (concern) => concern.kind,
  );
  assert.deepEqual(kinds.sort(), ["filter", "hook", "signing"]);
  assert.deepEqual(filtered.git.compatibility.filters, ["lfs"]);
  assert.equal(filtered.git.compatibility.signing.programFound, true);
  assert.equal(filtered.git.compatibility.verified, false);
  assert.equal(filtered.needsReview, true);
  assert.match(filtered.detail ?? "", /git-lfs|filter\.lfs/);

  const proposal = chooseMode(
    filtered,
    { activity: "implement", deliverables: ["patch"] },
    { filePolicy: "auto" },
  );
  assert.equal(proposal.mode, "blocked");
  assert.equal(proposal.requiresConfirmation, true);
  assert.ok(
    proposal.actions.some((action) => action.includes("verified Git client")),
  );

  // 签名程序缺失同样拦下；过滤器程序齐全、无钩子时视为可用。
  const signingMissing = await inspectWorkspace("C:/repo", {
    fs: repoFs,
    gitCandidates: [client],
    gitRunner: configurableRunner({
      sign: true,
      gpgProgram: "C:/missing/gpg.exe",
    }),
    programExists: async () => false,
  });
  assert.equal(signingMissing.git.compatibility.signing.programFound, false);
  assert.equal(signingMissing.needsReview, true);

  const supported = await inspectWorkspace("C:/repo", {
    fs: repoFs,
    gitCandidates: [client],
    gitRunner: configurableRunner({
      filters: ["filter.lfs.process git-lfs filter-process"],
      gpgFormat: "ssh",
    }),
    programExists: async (program) => program === "git-lfs",
  });
  assert.equal(supported.git.compatibility.verified, true);
  assert.equal(supported.needsReview, false);

  const actual = {
    cleanVerified: clean.git.compatibility.verified,
    sampleHooksIgnored: clean.git.compatibility.hooks.length === 0,
    filteredConcerns: kinds.sort(),
    filteredBlocked: proposal.mode === "blocked",
    signingMissingBlocks: signingMissing.needsReview === true,
    supportedVerified: supported.git.compatibility.verified,
  };
  assert.deepEqual(actual, {
    cleanVerified: true,
    sampleHooksIgnored: true,
    filteredConcerns: ["filter", "hook", "signing"],
    filteredBlocked: true,
    signingMissingBlocks: true,
    supportedVerified: true,
  });
  console.log(
    resultLine(
      "repository_specific_features_need_verified_client",
      actual,
      actual,
      {
        filteredConcerns: filtered.git.compatibility.concerns.map(
          (concern) => ({
            kind: concern.kind,
            key: concern.key,
            satisfiedByClient: concern.satisfiedByClient,
          }),
        ),
      },
    ),
  );
});

test("machine_workspace_facts", async (t) => {
  if (process.env.BOSS_TEST_MACHINE !== "1") {
    t.skip("machine flag not set; run with --machine");
    return;
  }
  let client;
  try {
    client = selectGit(process.cwd(), detectGitCandidates());
  } catch (error) {
    console.log(
      resultLine(
        "machine_workspace_facts",
        { gitFound: true, repoInspected: true },
        { gitFound: false, error: String(error) },
        { status: "blocked", machine: true },
      ),
    );
    return;
  }

  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT)
    : await mkdtemp(path.join(os.tmpdir(), "boss-t18-"));
  const repo = path.join(root, "workspace", "repo with spaces");
  await mkdir(path.join(repo, "docs"), { recursive: true });
  await writeFile(path.join(repo, "docs", "readme.md"), "# fixture\n", "utf8");

  const init = runGit(client, ["init", "-b", "main"], repo);
  assert.equal(init.exitCode, 0, init.stderr);
  runGit(client, ["add", "docs/readme.md"], repo);
  const commit = runGit(
    client,
    [
      "-c",
      "user.name=BOSS Test",
      "-c",
      "user.email=boss@example.invalid",
      "commit",
      "-m",
      "fixture",
    ],
    repo,
  );
  assert.equal(commit.exitCode, 0, commit.stderr);

  const facts = await inspectWorkspace(path.join(repo, "docs"), {
    gitCandidates: [client],
  });
  assert.equal(normalize(facts.git.root), normalize(repo));
  assert.deepEqual(
    facts.authorizedRoots.map(normalize),
    [normalize(path.join(repo, "docs"))],
  );
  assert.equal(normalize(facts.git.commonDir), normalize(path.join(repo, ".git")));
  assert.equal(facts.git.branch, "main");
  assert.ok(facts.git.commit.length >= 7);

  const actual = { gitFound: true, repoInspected: true };
  console.log(
    resultLine(
      "machine_workspace_facts",
      { gitFound: true, repoInspected: true },
      actual,
      {
        machine: true,
        git: { path: client.path, version: client.version, source: client.source },
        root: normalize(facts.git.root),
        branch: facts.git.branch,
        authorizedRoots: facts.authorizedRoots.map(normalize),
      },
    ),
  );
});
