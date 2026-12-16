/**
 * Linux/macOS 入口发现（前后端架构 Task 10）。
 *
 * 只做一件事：把 POSIX 上的线索（PATH 目录、常见用户安装目录、产品配置目录）
 * 按现有 `PRODUCT_RULES` 归成 Candidate，供 T03 探测继续判断能力。不执行
 * 产品、不声明能力；包装脚本（shebang / .js）在这一层只记启动器路径。
 *
 * 与 Windows 发现器共用同一份产品规则；规则里的无扩展名别名（`opencode`、
 * `claude`、`cursor-agent`、`agy` 等）正对应 POSIX 可执行文件名。
 */

import { constants as fsConstants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

import type { Candidate } from "../core/contracts.js";
import { PRODUCT_RULES, matchRuleByName, type ProductRule } from "./products.js";

export type PosixDiscoveryPlatform = "linux" | "darwin";

export interface PosixFsStat {
  exists: boolean;
  isFile: boolean;
  isDirectory: boolean;
  /** 可读可执行（POSIX 的 X_OK）；无法判断时为 undefined。 */
  executable?: boolean;
}

export interface PosixDiscoveryFs {
  stat(target: string): Promise<PosixFsStat>;
  readdir(dir: string): Promise<string[]>;
}

export interface PosixDiscoverySources {
  platform: PosixDiscoveryPlatform;
  /** PATH 目录（按顺序）。 */
  pathEntries: string[];
  /** 额外扫描目录（常见用户安装位置），去重后与 PATH 一起扫描。 */
  extraDirs: Array<{ path: string; source: string }>;
  /** 产品配置目录线索（如 `~/.claude`），只在没有真实入口时给出 unresolved。 */
  configDirs: string[];
  fs: PosixDiscoveryFs;
}

const identityOf = (product: string, entry: string): string =>
  createHash("sha256")
    .update(`${product.toLowerCase()}|${entry.toLowerCase()}`)
    .digest("hex")
    .slice(0, 16);

const toCandidate = (
  rule: ProductRule,
  entrypoint: string | null,
  entryState: Candidate["entryState"],
  sources: string[],
  evidence: Candidate["evidence"],
): Candidate => ({
  id: `cand_${identityOf(rule.product, entrypoint ?? sources[0] ?? rule.id)}`,
  product: rule.product,
  kind: rule.kind,
  sources,
  launcher: entrypoint,
  entrypoint,
  arguments: null,
  entryState,
  version: null,
  probeState: "unprobed",
  approvalState: "unreviewed",
  evidence,
});

/**
 * 扫描 PATH 与额外目录：只按文件名匹配 `PRODUCT_RULES`。
 * 同一产品找到多个不同路径时都保留（与 Windows 一致：由调用方/界面区分）；
 * 规则里没有的未知文件不进入列表（避免把每个系统命令都当候选）。
 */
export async function discoverPosix(
  sources: PosixDiscoverySources,
): Promise<Candidate[]> {
  const checkedAt = new Date().toISOString();
  const found: Array<{ rule: ProductRule; file: string; source: string; executable: boolean }> = [];
  const seen = new Set<string>();
  const scanDir = async (dir: string, source: string): Promise<void> => {
    if (!dir || seen.has(`${source}:${dir}`)) return;
    seen.add(`${source}:${dir}`);
    let names: string[];
    try {
      names = await sources.fs.readdir(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const rule = matchRuleByName(name);
      if (!rule) continue;
      const full = path.posix.join(dir.replace(/\\/g, "/"), name);
      let info: PosixFsStat;
      try {
        info = await sources.fs.stat(full);
      } catch {
        continue;
      }
      if (!info.exists || !info.isFile) continue;
      found.push({ rule, file: full, source, executable: info.executable !== false });
    }
  };

  for (const [index, dir] of sources.pathEntries.entries()) {
    await scanDir(dir, `path:posix:${index}`);
  }
  for (const extra of sources.extraDirs) {
    await scanDir(extra.path, extra.source);
  }

  const byProduct = new Map<string, Array<{ file: string; source: string; executable: boolean }>>();
  for (const item of found) {
    const list = byProduct.get(item.rule.id) ?? [];
    if (!list.some((entry) => entry.file === item.file)) {
      list.push({ file: item.file, source: item.source, executable: item.executable });
    }
    byProduct.set(item.rule.id, list);
  }

  const candidates: Candidate[] = [];
  const covered = new Set<string>();
  for (const rule of PRODUCT_RULES) {
    const hits = byProduct.get(rule.id);
    if (!hits || hits.length === 0) continue;
    covered.add(rule.id);
    for (const hit of hits) {
      const state: Candidate["entryState"] = hit.executable ? "present" : "unreadable";
      candidates.push(
        toCandidate(rule, hit.file, state, [hit.source], [
          {
            source: hit.source,
            locator: hit.file,
            checkedAt,
            detail: hit.executable
              ? "POSIX 可执行文件（PATH/常见目录扫描）"
              : "文件存在但不可执行（缺少执行权限）",
          },
        ]),
      );
    }
  }

  // 只有配置目录线索时给出 unresolved 条目（与 Windows 的 configOnly 一致），
  // 已有真实入口的产品不再单列配置线索。
  for (const rule of PRODUCT_RULES) {
    if (covered.has(rule.id)) continue;
    for (const hint of rule.configDirHints) {
      const matching = sources.configDirs.filter((item) => item.endsWith(hint));
      let dir: string | null = null;
      for (const candidate of matching) {
        try {
          const info = await sources.fs.stat(candidate);
          if (info.exists && info.isDirectory) {
            dir = candidate;
            break;
          }
        } catch {
          // 看不了就当作不存在
        }
      }
      if (!dir) continue;
      candidates.push(
        toCandidate(rule, null, "unresolved", [`config:${dir}`], [
          {
            source: "config",
            locator: dir,
            checkedAt,
            detail: "只有配置目录线索，未找到可执行入口",
          },
        ]),
      );
      break;
    }
  }

  return candidates.sort(
    (left, right) =>
      left.product.localeCompare(right.product) ||
      left.entryState.localeCompare(right.entryState) ||
      (left.entrypoint ?? "").localeCompare(right.entrypoint ?? ""),
  );
}

const realFs: PosixDiscoveryFs = {
  async stat(target) {
    try {
      const info = await stat(target);
      let executable = true;
      if (info.isFile()) {
        try {
          await access(target, fsConstants.X_OK);
        } catch {
          executable = false;
        }
      }
      return {
        exists: true,
        isFile: info.isFile(),
        isDirectory: info.isDirectory(),
        executable,
      };
    } catch {
      return { exists: false, isFile: false, isDirectory: false };
    }
  },
  async readdir(dir) {
    try {
      return await readdir(dir);
    } catch {
      return [];
    }
  },
};

export const createPosixSources = (options: {
  platform: PosixDiscoveryPlatform;
  env?: Record<string, string | undefined>;
  home?: string;
  fs?: PosixDiscoveryFs;
}): PosixDiscoverySources => {
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  const pathValue = env.PATH ?? "";
  const pathEntries = pathValue
    .split(":")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const extraDirs = [
    { path: path.posix.join(home, ".local/bin"), source: "known:local-bin" },
    { path: path.posix.join(home, ".npm-global/bin"), source: "known:npm-global" },
    ...(options.platform === "darwin"
      ? [
          { path: "/opt/homebrew/bin", source: "known:homebrew" },
          { path: "/usr/local/bin", source: "known:usr-local" },
        ]
      : [{ path: "/usr/local/bin", source: "known:usr-local" }]),
  ];
  const configDirs: string[] = [];
  for (const rule of PRODUCT_RULES) {
    for (const hint of rule.configDirHints) {
      configDirs.push(path.posix.join(home, hint));
    }
  }
  return {
    platform: options.platform,
    pathEntries,
    extraDirs,
    configDirs,
    fs: options.fs ?? realFs,
  };
};
