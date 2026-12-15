/**
 * Windows 安装来源发现（T02）。
 *
 * 枚举 PATH、App Paths、卸载记录、MSIX、快捷方式、包管理器安装根、可读
 * 进程路径与配置目录，交给 `resolve.ts` 解析成 Candidate。发现器不执行
 * 产品，也不声明会话能力；能力由 T03 探测。
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants as fsConstants, statSync } from "node:fs";
import { access, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Candidate } from "../core/contracts.js";
import {
  basename,
  isInterestingHint,
  joinWindows,
  matchRuleByHint,
  matchRuleByName,
  matchRuleByPath,
  type ProductRule,
} from "./products.js";
import {
  mergeEntries,
  resolveHint,
  type EntryHint,
  type ResolvedEntry,
} from "./resolve.js";

export type PathScope = "user" | "system" | "process";

export interface PathEntry {
  dir: string;
  scope: PathScope;
  origin: string;
}

export interface AppPathRecord {
  name: string;
  path: string;
  hive: string;
  view: string;
}

export interface UninstallRecord {
  displayName: string;
  installLocation: string | null;
  displayIcon: string | null;
  version: string | null;
  hive: string;
  view: string;
}

export interface MsixPackage {
  name: string;
  installLocation: string;
  version: string | null;
}

export interface ShortcutRecord {
  path: string;
  target: string | null;
  arguments: string | null;
  workingDirectory: string | null;
  source: string;
}

export interface PackageRootRecord {
  kind: string;
  path: string;
  /**
   * 该根目录属于某个已知产品时给出规则 id（如 `cursor-cli`）。
   *
   * 带产品提示的根目录按该规则的启动器名（含 `rootLaunchers` 里的别名）
   * 认文件；这样通用别名 `agent.cmd` 只在 Cursor CLI 的安装目录里生效，
   * 不会在任意 PATH 目录里被误认。
   */
  productHint?: string | null;
}

export interface ProcessRecord {
  pid: number;
  path: string | null;
}

export interface ConfigDirRecord {
  path: string;
  productHint: string | null;
}

/** 用户手动选择的文件或目录；来源必须标注为 manual。 */
export interface ManualSelection {
  path: string;
  productHint: string | null;
  kind: "file" | "directory";
}

export interface FsEntry {
  name: string;
  isDirectory: boolean;
}

export interface FsStat {
  exists: boolean;
  isFile: boolean;
  isDirectory: boolean;
  readable: boolean;
  /** 文件字节数（仅文件提供）；用于识别同一份文件的两个副本。 */
  size?: number;
  /** 修改时间毫秒（仅文件提供）。 */
  mtimeMs?: number;
}

export interface FsProbe {
  stat(path: string): Promise<FsStat>;
  readdir(path: string): Promise<FsEntry[]>;
  readText(path: string): Promise<string>;
}

export interface DiscoverySources {
  platform: string;
  env: Record<string, string | undefined>;
  pathEntries: PathEntry[];
  appPaths: AppPathRecord[];
  uninstallRecords: UninstallRecord[];
  msixPackages: MsixPackage[];
  shortcuts: ShortcutRecord[];
  packageRoots: PackageRootRecord[];
  processPaths: ProcessRecord[];
  configDirs: ConfigDirRecord[];
  manualSelections?: ManualSelection[];
  fs: FsProbe;
}

const addHint = (sink: EntryHint[], hint: EntryHint): void => {
  sink.push(hint);
};

const stripIconArguments = (value: string | null): string | null => {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    if (end > 1) return trimmed.slice(1, end);
  }
  const comma = trimmed.lastIndexOf(",");
  return (comma > 2 ? trimmed.slice(0, comma) : trimmed).trim() || null;
};

const scanDirectory = async (
  dir: string,
  source: string,
  fs: FsProbe,
  knownOnly: boolean,
  version: string | null,
  sink: EntryHint[],
  productHint: string | null = null,
): Promise<void> => {
  let entries: FsEntry[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return;
  }
  const rootRule = productHint ? matchRuleByHint(productHint) : null;
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const lower = entry.name.toLowerCase();
    const rule = rootRule ?? matchRuleByName(lower);
    if (rootRule) {
      // 产品自己的安装根：只认该规则的启动器名与根目录别名，不把目录里
      // 别的文件（更新器、说明、脚本）都收进来。
      const names = [...rootRule.matchNames, ...(rootRule.rootLaunchers ?? [])];
      if (!names.includes(lower)) continue;
    } else {
      if (!rule && knownOnly && !isInterestingHint(lower)) continue;
      if (!rule && !/\.(exe|cmd|bat|com|mjs|cjs|js)$/i.test(lower)) continue;
    }
    addHint(sink, {
      path: joinWindows(dir, entry.name),
      source,
      version,
      productHint: rule?.id ?? null,
    });
  }
};

/**
 * 在安装根下有界地找启动器。MSIX/桌面包常把引擎放在 app/resources 等
 * 子目录，不能只检查包根顶层。
 */
const findLauncherDeep = async (
  rule: ProductRule,
  dir: string,
  fs: FsProbe,
  depth = 3,
): Promise<string | null> => {
  let entries: FsEntry[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return null;
  }
  const direct = entries
    .filter(
      (entry) =>
        !entry.isDirectory &&
        rule.matchNames.includes(entry.name.toLowerCase()),
    )
    .sort((left, right) => left.name.length - right.name.length)[0];
  if (direct) return joinWindows(dir, direct.name);
  if (depth <= 0) return null;
  for (const entry of entries) {
    if (!entry.isDirectory) continue;
    const found = await findLauncherDeep(
      rule,
      joinWindows(dir, entry.name),
      fs,
      depth - 1,
    );
    if (found) return found;
  }
  return null;
};

const collectHints = async (sources: DiscoverySources): Promise<EntryHint[]> => {
  const hints: EntryHint[] = [];
  const fs = sources.fs;

  for (const pathEntry of sources.pathEntries) {
    await scanDirectory(
      pathEntry.dir,
      `path:${pathEntry.scope}`,
      fs,
      true,
      null,
      hints,
    );
  }

  for (const record of sources.appPaths) {
    if (!record.path) continue;
    const interesting =
      matchRuleByPath(record.path) ??
      matchRuleByPath(record.name) ??
      (isInterestingHint(record.name) || isInterestingHint(record.path));
    if (!interesting) continue;
    addHint(hints, {
      path: record.path,
      source: `app-path:${record.hive}:${record.view}`,
      version: null,
      productHint: record.name,
    });
  }

  for (const record of sources.uninstallRecords) {
    const source = `uninstall:${record.hive}:${record.view}`;
    const icon = stripIconArguments(record.displayIcon);
    const rule =
      matchRuleByPath(record.displayName) ??
      (record.installLocation ? matchRuleByPath(record.installLocation) : null) ??
      (icon ? matchRuleByPath(icon) : null);
    const interesting =
      Boolean(rule) ||
      isInterestingHint(record.displayName) ||
      isInterestingHint(record.installLocation ?? "") ||
      isInterestingHint(icon ?? "");
    if (!interesting) continue;
    if (icon && (rule || !record.installLocation)) {
      addHint(hints, {
        path: icon,
        source,
        version: record.version,
        productHint: record.displayName,
      });
    }
    if (record.installLocation) {
      addHint(hints, {
        path: record.installLocation,
        source: `${source}:install`,
        version: record.version,
        productHint: record.displayName,
      });
    }
  }

  for (const packageRecord of sources.msixPackages) {
    if (!packageRecord.installLocation) continue;
    const rule =
      matchRuleByPath(packageRecord.name) ??
      matchRuleByPath(packageRecord.installLocation);
    if (!rule) continue;
    // 包内引擎可能在 app/resources 等子目录；可读时必须有启动器，
    // 只读不到时保留安装根线索，由解析器标缺。
    let readable = true;
    try {
      await fs.readdir(packageRecord.installLocation);
    } catch {
      readable = false;
    }
    const launcher = readable
      ? await findLauncherDeep(rule, packageRecord.installLocation, fs, 3)
      : null;
    if (readable && !launcher) continue;
    addHint(hints, {
      path: launcher ?? packageRecord.installLocation,
      source: `msix:${packageRecord.name}`,
      version: packageRecord.version,
      productHint: packageRecord.name,
    });
  }

  for (const shortcut of sources.shortcuts) {
    const target = shortcut.target ?? "";
    const isExecutable = /\.(exe|cmd|bat|com|mjs|cjs|js)$/i.test(target);
    const rule =
      matchRuleByPath(target) ??
      matchRuleByPath(shortcut.path) ??
      (shortcut.workingDirectory
        ? matchRuleByPath(shortcut.workingDirectory)
        : null);
    // 解释器快捷方式要看脚本参数：只收与 agent 线索相关的脚本，避免把
    // 每个 Python/Anaconda 快捷方式都当成可派工入口。
    const hintText = `${shortcut.path} ${target} ${shortcut.arguments ?? ""}`;
    if (!rule && !isExecutable) continue;
    if (!rule && !isInterestingHint(hintText)) continue;
    addHint(hints, {
      path: shortcut.path,
      target: shortcut.target,
      arguments: shortcut.arguments,
      workingDirectory: shortcut.workingDirectory,
      source: `shortcut:${shortcut.source}`,
      version: null,
      productHint: null,
    });
  }

  for (const root of sources.packageRoots) {
    await scanDirectory(
      root.path,
      `package-root:${root.kind}`,
      fs,
      true,
      null,
      hints,
      root.productHint ?? null,
    );
  }

  for (const processRecord of sources.processPaths) {
    if (!processRecord.path) continue;
    const name = basename(processRecord.path);
    // 运行时代理、渲染器与辅助进程不是可派工入口。
    if (/[-_.](host|helper|service|crashpad|renderer|gpu|utility)\.exe$/i.test(name)) {
      continue;
    }
    // 只看进程映像文件名；node.exe、python.exe 之类的宿主进程不是入口。
    const interesting =
      matchRuleByName(name) ?? isInterestingHint(name);
    if (!interesting) continue;
    addHint(hints, {
      path: processRecord.path,
      source: `process:${processRecord.pid}`,
      version: null,
      productHint: null,
    });
  }

  for (const configDir of sources.configDirs) {
    addHint(hints, {
      path: configDir.path,
      source: "config",
      version: null,
      productHint: configDir.productHint,
      configOnly: true,
    });
  }

  for (const manual of sources.manualSelections ?? []) {
    addHint(hints, {
      path: manual.path,
      source: `manual:${manual.kind}`,
      version: null,
      productHint: manual.productHint,
    });
  }

  return hints;
};

const toCandidate = (entry: ResolvedEntry): Candidate => {
  const identity = createHash("sha256")
    .update(
      `${entry.product.toLowerCase()}|${(entry.entrypoint ?? entry.launcher ?? "")
        .replace(/\//g, "\\")
        .toLowerCase()}`,
    )
    .digest("hex")
    .slice(0, 16);
  return {
    id: `cand_${identity}`,
    product: entry.product,
    kind: entry.kind,
    sources: entry.sources,
    launcher: entry.launcher,
    entrypoint: entry.entrypoint,
    arguments: entry.arguments,
    entryState: entry.entryState,
    version: entry.version,
    probeState: "unprobed",
    approvalState: "unreviewed",
    evidence: entry.evidence,
  };
};

/**
 * 折叠同一份文件的多个副本。
 *
 * 真实例子：OpenCode 桌面版自带的 `resources\opencode-cli.exe` 与它复制到
 * `%APPDATA%\ai.opencode.desktop\cli\<版本>-x64\opencode-cli.exe` 的副本
 * 字节完全相同（同大小、同修改时间）；后者的候选只来自正在运行的进程路径。
 * 两条入口路径不同，按入口归并不会合并——结果是 `agent list` 里同一个
 * OpenCode 出现两次（一个带版本、一个不带）。
 *
 * 判据取「同一产品 + 入口文件大小相同 + 修改时间相同」：不是靠产品名硬折叠，
 * 两个真实不同的安装（版本/构建不同）不会误合。保留版本有值 / 来源更多的
 * 那条，另一条的来源与证据并进来。
 */
const foldDuplicateEntries = async (
  entries: ResolvedEntry[],
  fs: FsProbe,
): Promise<ResolvedEntry[]> => {
  const identityOf = async (entry: ResolvedEntry): Promise<string | null> => {
    if (entry.entryState !== "present") return null;
    const path = entry.entrypoint ?? entry.launcher;
    if (!path) return null;
    try {
      const info = await fs.stat(path);
      if (typeof info.size !== "number" || typeof info.mtimeMs !== "number") {
        return null;
      }
      return `${info.size}:${Math.round(info.mtimeMs)}`;
    } catch {
      return null;
    }
  };
  const score = (entry: ResolvedEntry): number =>
    (entry.version ? 100 : 0) + entry.sources.length;

  const kept: Array<{ entry: ResolvedEntry; identity: string | null }> = [];
  for (const entry of entries) {
    const fileIdentity = await identityOf(entry);
    const key = fileIdentity
      ? `${entry.product.toLowerCase()}|${fileIdentity}`
      : null;
    const existing = key
      ? kept.find((item) => item.identity === key)
      : undefined;
    if (!existing) {
      kept.push({ entry: { ...entry }, identity: key });
      continue;
    }
    const winner =
      score(entry) > score(existing.entry) ? entry : existing.entry;
    const loser = winner === entry ? existing.entry : entry;
    existing.entry = {
      ...winner,
      sources: [...new Set([...winner.sources, ...loser.sources])],
      evidence: [...winner.evidence, ...loser.evidence],
    };
    existing.identity = key;
  }
  return kept.map((item) => item.entry);
};

/**
 * 从注入的来源发现候选。合成测试传入内存文件系统，现场模式传入
 * `createWindowsSources()` 的扫描结果。
 */
export async function discover(
  sources: DiscoverySources,
): Promise<Candidate[]> {
  if (sources.platform !== "win32") {
    throw new Error(`unsupported platform: ${sources.platform}`);
  }
  const hints = await collectHints(sources);
  const resolved: ResolvedEntry[] = [];
  for (const hint of hints) {
    try {
      resolved.push(await resolveHint(hint, sources));
    } catch (error) {
      resolved.push({
        product: hint.productHint ?? basename(hint.path ?? "unknown"),
        kind: "unknown",
        launcher: hint.path,
        entrypoint: hint.path,
        arguments: hint.arguments ?? null,
        entryState: "unresolved",
        version: null,
        sources: [hint.path ?? hint.source].filter(
          (value): value is string => Boolean(value),
        ),
        evidence: [
          {
            source: hint.source,
            locator: hint.path ?? "<none>",
            checkedAt: new Date().toISOString(),
            detail: `resolution error: ${String(error)}`,
          },
        ],
      });
    }
  }
  const merged = await foldDuplicateEntries(mergeEntries(resolved), sources.fs);
  const presentProducts = new Set(
    merged
      .filter((entry) => entry.entryState === "present")
      .map((entry) => entry.product.toLowerCase()),
  );
  // 已经找到真实入口时，单纯的配置目录线索不再单列。
  const filtered = merged.filter(
    (entry) =>
      !(
        entry.entryState === "unresolved" &&
        entry.entrypoint === null &&
        presentProducts.has(entry.product.toLowerCase())
      ),
  );
  return filtered
    .map(toCandidate)
    .sort(
      (left, right) =>
        left.product.localeCompare(right.product) ||
        left.entryState.localeCompare(right.entryState) ||
        (left.entrypoint ?? "").localeCompare(right.entrypoint ?? ""),
    );
}

const realFs: FsProbe = {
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
        ...(info.isFile()
          ? { size: info.size, mtimeMs: info.mtimeMs }
          : {}),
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
  async readdir(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.map((entry) => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
    }));
  },
  async readText(target) {
    return readFile(target, "utf8");
  },
};

const asArray = <T>(value: unknown): T[] => {
  if (Array.isArray(value)) return value as T[];
  if (value === null || value === undefined) return [];
  return [value as T];
};

const providerScript = (): string => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "providers.ps1"),
    path.resolve(here, "../../src/discovery/providers.ps1"),
    path.resolve(process.cwd(), "src/discovery/providers.ps1"),
  ];
  const found = candidates.find((candidate) => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
  if (!found) throw new Error("providers.ps1 not found");
  return found;
};

const powershell = (): string => {
  if (process.platform !== "win32") return "pwsh";
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const full = path.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  try {
    if (statSync(full).isFile()) return full;
  } catch {
    // fall through to PATH
  }
  return "powershell.exe";
};

/** 现场扫描：PowerShell 提供注册表/快捷方式/MSIX，Node 负责文件系统探测。 */
export async function createWindowsSources(): Promise<DiscoverySources> {
  if (process.platform !== "win32") {
    throw new Error(`createWindowsSources requires win32, got ${process.platform}`);
  }
  const script = providerScript();
  const result = spawnSync(
    powershell(),
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      script,
    ],
    {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 90_000,
      windowsHide: true,
      // 不继承调用方的 stdin：向导在同一个控制台里读输入，子进程不能抢走。
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (result.error) {
    throw new Error(`providers.ps1 failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `providers.ps1 exited ${result.status}: ${result.stderr.trim()}`,
    );
  }
  const text = result.stdout.replace(/^\uFEFF/, "").trim();
  if (!text) throw new Error("providers.ps1 produced no JSON");

  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`providers.ps1 produced invalid JSON: ${String(error)}`);
  }

  const providerPathEntries = asArray<PathEntry>(raw.pathEntries);
  const seen = new Set<string>();
  const pathEntries: PathEntry[] = [];
  for (const entry of providerPathEntries) {
    if (!entry?.dir) continue;
    const key = entry.dir.replace(/\//g, "\\").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    pathEntries.push({
      dir: entry.dir,
      scope: entry.scope === "system" ? "system" : "user",
      origin: entry.origin ?? "registry",
    });
  }
  for (const dir of (process.env.PATH ?? "").split(";")) {
    const trimmed = dir.trim().replace(/^"|"$/g, "");
    if (!trimmed) continue;
    const key = trimmed.replace(/\//g, "\\").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    pathEntries.push({
      dir: trimmed,
      scope: "process",
      origin: "process.env.PATH",
    });
  }

  return {
    platform: "win32",
    env: { ...process.env },
    pathEntries,
    appPaths: asArray<AppPathRecord>(raw.appPaths),
    uninstallRecords: asArray<UninstallRecord>(raw.uninstallRecords),
    msixPackages: asArray<MsixPackage>(raw.msixPackages),
    shortcuts: asArray<ShortcutRecord>(raw.shortcuts).filter(
      (shortcut) => Boolean(shortcut?.path),
    ),
    packageRoots: asArray<PackageRootRecord>(raw.packageRoots),
    processPaths: asArray<ProcessRecord>(raw.processPaths),
    configDirs: asArray<ConfigDirRecord>(raw.configDirs),
    fs: realFs,
  };
}
