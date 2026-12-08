/**
 * 工作区事实识别（T18）。
 *
 * 识别所选目录是否在 Git 仓库内、真实仓库根、共用 Git 目录、当前工作树、
 * 分支或分离 HEAD、提交号与无首提交状态。写入授权只覆盖所选目录。
 */

import { spawnSync } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import type {
  GitCompatibility,
  GitCompatibilityConcern,
  WorkspaceFacts,
} from "../core/contracts.js";
import {
  runGit,
  selectGit,
  type GitCandidate,
  type GitClient,
  type GitRunResult,
} from "./git-client.js";

export interface InspectFsStat {
  exists: boolean;
  isFile: boolean;
  isDirectory: boolean;
  readable: boolean;
}

export interface InspectFs {
  stat(target: string): Promise<InspectFsStat>;
  /** 可选：读取目录项，用于识别钩子脚本；缺省视为空目录。 */
  readdir?(target: string): Promise<string[]>;
  /** 可选：读文本（如 .gitattributes）；缺省视为空内容。 */
  readText?(target: string): Promise<string>;
}

export interface InspectOptions {
  fs?: InspectFs;
  gitCandidates?: GitCandidate[];
  gitRunner?: (client: GitClient, args: string[], cwd: string) => GitRunResult;
  /** 探测配置里引用的外部程序是否存在；缺省查本机文件系统。 */
  programExists?: (program: string) => Promise<boolean>;
}

const realFs: InspectFs = {
  async stat(target) {
    try {
      const info = await stat(target);
      let readable = true;
      try {
        await access(target, fsConstants.R_OK);
      } catch {
        readable = false;
      }
      return {
        exists: true,
        isFile: info.isFile(),
        isDirectory: info.isDirectory(),
        readable,
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM") {
        return {
          exists: true,
          isFile: false,
          isDirectory: false,
          readable: false,
        };
      }
      return { exists: false, isFile: false, isDirectory: false, readable: false };
    }
  },
  async readdir(target) {
    return readdir(target);
  },
  async readText(target) {
    return readFile(target, "utf8");
  },
};

const findGitMarker = async (
  selectedRoot: string,
  fs: InspectFs,
): Promise<
  | { state: "missing" }
  | { state: "inaccessible"; marker: string }
  | { state: "found"; marker: string }
> => {
  let current = selectedRoot;
  for (;;) {
    const marker = path.join(current, ".git");
    const markerStat = await fs.stat(marker);
    if (markerStat.exists) {
      return markerStat.readable
        ? { state: "found", marker }
        : { state: "inaccessible", marker };
    }
    const parent = path.dirname(current);
    if (parent === current) return { state: "missing" };
    current = parent;
  }
};

const accessDenied = (result: GitRunResult): boolean =>
  result.code === "EACCES" ||
  result.code === "EPERM" ||
  /permission denied|access is denied|dubious ownership|EACCES/i.test(
    `${result.stderr} ${result.error ?? ""}`,
  );

const baseFacts = (
  selectedRoot: string,
  overrides: Partial<WorkspaceFacts>,
): WorkspaceFacts => ({
  selectedRoot,
  authorizedRoots: [selectedRoot],
  git: null,
  ...overrides,
});

const programExistsOnMachine = async (program: string): Promise<boolean> => {
  if (!program) return false;
  if (/[\\/]/.test(program)) {
    const stat = await realFs.stat(program);
    return stat.exists && stat.isFile;
  }
  const where = spawnSync(
    process.platform === "win32" ? "where" : "which",
    [program],
    { encoding: "utf8", timeout: 10_000, windowsHide: true },
  );
  return where.status === 0 && Boolean((where.stdout ?? "").trim());
};

/** 配置命令的第一个词是程序名，其余是参数；带空格的路径用引号包起来。 */
const programOf = (command: string): string => {
  const trimmed = command.trim();
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    return end > 0 ? trimmed.slice(1, end) : trimmed.slice(1);
  }
  if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1);
    return end > 0 ? trimmed.slice(1, end) : trimmed.slice(1);
  }
  return trimmed.split(/\s+/)[0] ?? "";
};

/**
 * 程序候选：先看整串（`gpg.program` 常写成带空格的未加引号路径），
 * 再看首个词（`git-lfs clean -- %f` 这类命令）。
 */
const programCandidates = (command: string): string[] => {
  const trimmed = command.trim();
  const whole = trimmed.replace(/^["']|["']$/g, "");
  const first = programOf(trimmed);
  return [...new Set([whole, first].filter(Boolean))];
};

const anyProgramExists = async (
  candidates: string[],
  exists: (program: string) => Promise<boolean>,
): Promise<{ found: boolean; program: string }> => {
  for (const candidate of candidates) {
    if (await exists(candidate)) return { found: true, program: candidate };
  }
  return { found: false, program: candidates[0] ?? "" };
};

const configValue = (
  runner: (client: GitClient, args: string[], cwd: string) => GitRunResult,
  client: GitClient,
  root: string,
  key: string,
): string | null => {
  const result = runner(client, ["config", "--get", key], root);
  if (result.exitCode !== 0) return null;
  const value = result.stdout.trim();
  return value ? value : null;
};

const configEntries = (
  runner: (client: GitClient, args: string[], cwd: string) => GitRunResult,
  client: GitClient,
  root: string,
  pattern: string,
): Array<{ key: string; value: string }> => {
  const result = runner(
    client,
    ["config", "--get-regexp", pattern],
    root,
  );
  if (result.exitCode !== 0) return [];
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const space = line.indexOf(" ");
      return space < 0
        ? { key: line, value: "" }
        : { key: line.slice(0, space), value: line.slice(space + 1) };
    });
};

const filterDrivers = (
  runner: (client: GitClient, args: string[], cwd: string) => GitRunResult,
  client: GitClient,
  root: string,
): Array<{ name: string; command: string }> => {
  const drivers = new Map<string, string>();
  for (const entry of configEntries(runner, client, root, "^filter\\.")) {
    // filter.lfs.clean / filter.lfs.process → 驱动名 lfs。
    const name = entry.key.split(".")[1] ?? "";
    if (!name) continue;
    if (/(clean|smudge|process|required)$/i.test(entry.key) && entry.value) {
      const previous = drivers.get(name);
      if (!previous) drivers.set(name, entry.value);
    }
  }
  return [...drivers].map(([name, command]) => ({ name, command }));
};

/** 读 .gitattributes，收集仓库实际使用的过滤器名。 */
const usedFilterNames = async (
  runner: (client: GitClient, args: string[], cwd: string) => GitRunResult,
  client: GitClient,
  root: string,
  fs: InspectFs,
): Promise<string[]> => {
  const listed = runner(
    client,
    ["ls-files", "-z", "--cached", "--", ":(glob)**/.gitattributes"],
    root,
  );
  if (listed.exitCode !== 0) return [];
  const names = new Set<string>();
  for (const relative of listed.stdout.split(String.fromCharCode(0))) {
    const file = relative.trim();
    if (!file) continue;
    const text = fs.readText
      ? await fs.readText(path.resolve(root, file)).catch(() => "")
      : "";
    for (const line of text.split(String.fromCharCode(10))) {
      const match = /(?:^|\s)filter=([^\s]+)/.exec(line);
      if (match && match[1]) names.add(match[1]);
    }
  }
  return [...names];
};


/**
 * 识别仓库自带的过滤器、签名、钩子与仓库扩展，并判断所选客户端能否处理。
 *
 * 本机 MinGit 不含 git-lfs 之类的外部驱动，带过滤器的仓库必须由用户
 * 指定经核实的客户端；这里只给出提案，不改仓库、不执行钩子。
 */
export async function inspectGitCompatibility(
  client: GitClient,
  root: string,
  commonDir: string,
  options: {
    gitRunner?: (client: GitClient, args: string[], cwd: string) => GitRunResult;
    fs?: InspectFs;
    programExists?: (program: string) => Promise<boolean>;
  } = {},
): Promise<GitCompatibility> {
  const runner = options.gitRunner ?? runGit;
  const fs = options.fs ?? realFs;
  const programExists = options.programExists ?? programExistsOnMachine;
  const concerns: GitCompatibilityConcern[] = [];

  const formatRaw = configValue(
    runner,
    client,
    root,
    "core.repositoryformatversion",
  );
  const repositoryFormatVersion = Number.parseInt(formatRaw ?? "0", 10) || 0;
  if (repositoryFormatVersion > 1) {
    concerns.push({
      kind: "repository-format",
      key: `core.repositoryformatversion=${repositoryFormatVersion}`,
      detail:
        "仓库格式版本高于当前客户端默认支持的版本，需要经核实的新客户端",
      satisfiedByClient: "unknown",
    });
  }

  const extensions = configEntries(runner, client, root, "^extensions\\.")
    .filter((entry) => !/^extensions\.objectformat$/i.test(entry.key) || entry.value !== "sha1")
    .map((entry) => `${entry.key}=${entry.value}`);
  if (extensions.length > 0) {
    concerns.push({
      kind: "extension",
      key: extensions.join(", "),
      detail: "仓库声明了扩展，必须由能识别它的客户端处理，不能降级使用",
      satisfiedByClient: "unknown",
    });
  }

  // 只有仓库确实在 .gitattributes 里用到的过滤器才需要处理；
  // 全局配置里残留的 filter.lfs 不能把所有仓库都判成不可用。
  const usedFilters = await usedFilterNames(runner, client, root, fs);
  const filters: string[] = [];
  const drivers = filterDrivers(runner, client, root);
  for (const name of usedFilters) {
    filters.push(name);
    const driver = drivers.find((entry) => entry.name === name);
    if (!driver) {
      concerns.push({
        kind: "filter",
        key: `filter.${name}`,
        detail: `仓库使用了过滤器 ${name}，但客户端没有对应驱动`,
        satisfiedByClient: false,
      });
      continue;
    }
    const candidates = programCandidates(driver.command);
    const { found, program } = await anyProgramExists(candidates, programExists);
    concerns.push({
      kind: "filter",
      key: `filter.${name}`,
      detail: `过滤器需要外部程序 ${program || "(未配置命令)"}`,
      satisfiedByClient: found,
    });
  }

  const hooksDirRaw = configValue(runner, client, root, "core.hooksPath");
  const hooksDir = hooksDirRaw
    ? path.isAbsolute(hooksDirRaw)
      ? hooksDirRaw
      : path.resolve(root, hooksDirRaw)
    : path.join(commonDir, "hooks");
  let hooks: string[] = [];
  try {
    const entries = (await fs.readdir?.(hooksDir)) ?? [];
    hooks = entries.filter((name) => !/\.sample$/i.test(name));
  } catch {
    hooks = [];
  }
  if (hooks.length > 0) {
    concerns.push({
      kind: "hook",
      key: hooksDir,
      detail: `仓库带 ${hooks.length} 个钩子脚本，宿主不执行它们；提交前需确认行为`,
      satisfiedByClient: "unknown",
    });
  }

  const signingRequired =
    /^(true|yes|on|1)$/i.test(
      configValue(runner, client, root, "commit.gpgsign") ?? "",
    ) ||
    /^(true|yes|on|1)$/i.test(
      configValue(runner, client, root, "tag.gpgsign") ?? "",
    );
  const signingProgram = configValue(runner, client, root, "gpg.program");
  const signingFormat = configValue(runner, client, root, "gpg.format");
  let signingProgramFound = true;
  if (signingRequired) {
    // gpg.program 常写成带空格的未加引号路径，先按整串探测。
    const candidates = signingProgram ? programCandidates(signingProgram) : ["gpg"];
    const resolved = await anyProgramExists(candidates, programExists);
    signingProgramFound = resolved.found;
    concerns.push({
      kind: "signing",
      key: signingProgram ?? "gpg",
      detail: `仓库要求签名提交，签名程序 ${resolved.program}${
        signingProgramFound ? "已找到" : "未找到"
      }`,
      satisfiedByClient: signingProgramFound,
    });
  }

  return {
    repositoryFormatVersion,
    filters,
    hooks,
    signing: {
      required: signingRequired,
      format: signingFormat,
      program: signingProgram,
      programFound: signingProgramFound,
    },
    extensions,
    client: { path: client.path, source: client.source },
    concerns,
    verified: concerns.every((concern) => concern.satisfiedByClient === true),
  };
}

export async function inspectWorkspace(
  selected: string,
  options: InspectOptions = {},
): Promise<WorkspaceFacts> {
  const selectedRoot = path.resolve(selected);
  const fs = options.fs ?? realFs;
  const selectedStat = await fs.stat(selectedRoot);
  if (!selectedStat.exists) {
    return baseFacts(selectedRoot, {
      gitState: "missing",
      needsReview: true,
      detail: "selected directory does not exist",
    });
  }
  if (!selectedStat.readable || !selectedStat.isDirectory) {
    return baseFacts(selectedRoot, {
      gitState: "inaccessible",
      needsReview: true,
      detail: "selected directory is not readable",
    });
  }

  const marker = await findGitMarker(selectedRoot, fs);
  if (marker.state === "missing") {
    return baseFacts(selectedRoot, {
      gitState: "missing",
      needsReview: false,
    });
  }
  if (marker.state === "inaccessible") {
    return baseFacts(selectedRoot, {
      gitState: "inaccessible",
      needsReview: true,
      detail: `cannot read ${marker.marker}`,
    });
  }

  let client: GitClient;
  try {
    client = selectGit(selectedRoot, options.gitCandidates);
  } catch (error) {
    return baseFacts(selectedRoot, {
      gitState: "unavailable",
      needsReview: true,
      detail: `repository marker found but no Git client: ${String(error)}`,
    });
  }

  const runner = options.gitRunner ?? runGit;
  const top = runner(client, ["rev-parse", "--show-toplevel"], selectedRoot);
  if (top.exitCode !== 0) {
    return baseFacts(selectedRoot, {
      gitState: accessDenied(top) ? "inaccessible" : "unavailable",
      needsReview: true,
      detail: (top.stderr || top.error || "git rev-parse failed").trim(),
    });
  }
  const root = path.normalize(top.stdout.trim());

  const common = runner(client, ["rev-parse", "--git-common-dir"], selectedRoot);
  const commonRaw =
    common.exitCode === 0 ? common.stdout.trim() : path.join(root, ".git");
  // git 返回的是相对当前工作目录（selectedRoot）的路径；从子目录打开时
  // 不能拿仓库根去拼接，否则会指向仓库外一层。
  const commonDir = path.isAbsolute(commonRaw)
    ? path.normalize(commonRaw)
    : path.normalize(path.resolve(selectedRoot, commonRaw));

  // 未出生的分支（已 init、尚无提交）仍能由 symbolic-ref 报出分支名。
  const symbolic = runner(
    client,
    ["symbolic-ref", "--short", "HEAD"],
    selectedRoot,
  );
  let branchName =
    symbolic.exitCode === 0 ? symbolic.stdout.trim() : "";
  let detached = false;
  if (!branchName) {
    const abbrev = runner(
      client,
      ["rev-parse", "--abbrev-ref", "HEAD"],
      selectedRoot,
    );
    const abbrevName = abbrev.exitCode === 0 ? abbrev.stdout.trim() : "";
    if (abbrevName && abbrevName !== "HEAD") branchName = abbrevName;
    else detached = true;
  }

  const commitResult = runner(client, ["rev-parse", "HEAD"], selectedRoot);
  const noHead = commitResult.exitCode !== 0;
  const commit = noHead ? "" : commitResult.stdout.trim();

  const compatibility = await inspectGitCompatibility(client, root, commonDir, {
    gitRunner: options.gitRunner,
    fs,
    programExists: options.programExists,
  });
  const unsupported = compatibility.concerns.filter(
    (concern) => concern.satisfiedByClient !== true,
  );

  return baseFacts(selectedRoot, {
    git: {
      root,
      commonDir,
      worktree: root,
      branch: detached ? null : branchName,
      detached,
      commit,
      clientPath: client.path,
      compatibility,
    },
    gitState: noHead ? "no-head" : "ok",
    // 过滤器/签名/钩子/扩展无法由所选客户端处理时，保留待核实状态，
    // 由用户改选经核实的客户端，不静默降级。
    needsReview: unsupported.length > 0,
    ...(unsupported.length > 0
      ? {
          detail: `仓库需要经核实的 Git 客户端：${unsupported
            .map((concern) => concern.key)
            .join(", ")}`,
        }
      : {}),
  });
}
