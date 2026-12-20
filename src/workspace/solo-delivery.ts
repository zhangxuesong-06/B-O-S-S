/**
 * 单会话交付（T19 的供应商围栏路线）。
 *
 * 成员在尝试副本里工作，宿主比对副本与基线，只把用户批准的差异写回
 * 用户目录。与 T19 的 AppContainer 路线不同，这里的边界由供应商围栏
 * 保证；回执如实写明这一点，不冒充宿主 ACL 已验证。
 */

import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import type { ApplyOperation, ApplyReceipt } from "../core/contracts.js";
import { upsertJournal, type JournalEntry } from "../workspace/write-journal.js";

const now = (): string => new Date().toISOString();

const sha256 = (data: Uint8Array | string): string =>
  createHash("sha256")
    .update(typeof data === "string" ? Buffer.from(data, "utf8") : data)
    .digest("hex");

/** 交付时跳过的目录：仓库元数据、应用数据与依赖缓存都不是成员产物。 */
const SKIP_DIRS = new Set([".git", ".boss", "node_modules"]);
const SKIP_FILES = new Set([".DS_Store", "Thumbs.db"]);
/**
 * 宿主注入的围栏配置不是成员产物：把它写回用户目录会把权限放宽，
 * 因此永远不参与交付比对。
 */
const HOST_INJECTED = new Set(["opencode.json", "opencode.jsonc"]);

const walk = async (root: string, base = root): Promise<string[]> => {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      out.push(...(await walk(full, base)));
    } else if (entry.isFile() && !SKIP_FILES.has(entry.name)) {
      out.push(path.relative(base, full));
    }
  }
  return out;
};

export interface SoloChange {
  relativePath: string;
  targetPath: string;
  mode: "create" | "replace";
  beforeSha256: string | null;
  afterSha256: string;
  status: "ready" | "conflict";
  reason?: string;
}

export interface SoloPreview {
  root: string;
  /** 尝试副本；交付时从这里读取成员产物。 */
  workspace: string;
  items: SoloChange[];
  /** 尝试副本里被删除的文件；删除必须单独确认，不随本次交付执行。 */
  deletions: string[];
  /** 宿主注入、已从比对中排除的文件（围栏配置等）。 */
  skippedHostFiles: string[];
}

const hashOf = async (file: string): Promise<string | null> => {
  try {
    const info = await stat(file);
    if (!info.isFile()) return null;
    return sha256(await readFile(file));
  } catch {
    return null;
  }
};

/**
 * 比对基线与尝试副本，落到用户目录的真实路径，并检查用户是否在运行
 * 期间改过同一文件（改过就报冲突，不覆盖）。
 */
export async function previewSoloChanges(options: {
  baseRoot: string;
  workspace: string;
  userRoot: string;
}): Promise<SoloPreview> {
  const baseFiles = new Set(await walk(options.baseRoot));
  const workFiles = await walk(options.workspace);
  const items: SoloChange[] = [];
  const deletions: string[] = [];
  const skippedHostFiles: string[] = [];

  for (const relative of workFiles.sort()) {
    // 宿主写进尝试副本的围栏配置不是成员产物，永不交付。
    if (HOST_INJECTED.has(path.basename(relative).toLowerCase())) {
      skippedHostFiles.push(relative.replace(/\\/g, "/"));
      continue;
    }
    const workspaceFile = path.join(options.workspace, relative);
    const baseFile = path.join(options.baseRoot, relative);
    const afterSha256 = await hashOf(workspaceFile);
    if (!afterSha256) continue;
    const beforeSha256 = baseFiles.has(relative)
      ? await hashOf(baseFile)
      : null;
    if (beforeSha256 === afterSha256) continue; // 未改动
    const targetPath = path.join(options.userRoot, relative);
    const currentSha256 = await hashOf(targetPath);
    const mode: "create" | "replace" = beforeSha256 === null ? "create" : "replace";
    let status: SoloChange["status"] = "ready";
    let reason: string | undefined;
    if (mode === "create" && currentSha256 !== null) {
      status = "conflict";
      reason = "目标已存在，运行期间被创建";
    } else if (mode === "replace" && currentSha256 !== beforeSha256) {
      status = "conflict";
      reason = "用户原文件在运行期间被修改";
    }
    items.push({
      relativePath: relative.replace(/\\/g, "/"),
      targetPath,
      mode,
      beforeSha256,
      afterSha256,
      status,
      ...(reason ? { reason } : {}),
    });
  }

  for (const relative of [...baseFiles].sort()) {
    if (HOST_INJECTED.has(path.basename(relative).toLowerCase())) continue;
    if (!workFiles.includes(relative)) deletions.push(relative.replace(/\\/g, "/"));
  }

  return {
    root: options.userRoot,
    workspace: options.workspace,
    items,
    deletions,
    skippedHostFiles,
  };
}

export interface SoloApplyResult extends ApplyReceipt {
  /** 交付路线的如实标注：供应商围栏 + 用户逐次批准。 */
  route: "vendor-fence";
  fenceEvidence: string[];
}

/**
 * 应用用户批准的差异。未批准或存在冲突时不写任何文件。
 * `fenceEvidence` 由调用方给出（本次尝试实际写入的围栏规则），
 * 空数组表示无法证明围栏存在，拒绝交付。
 */
export async function applySoloChanges(
  preview: SoloPreview,
  approval: { approvedPaths: string[] },
  options: {
    runId: string;
    journalDir: string;
    fenceEvidence: string[];
  },
): Promise<SoloApplyResult> {
  const base = {
    targetPath: preview.root,
    route: "vendor-fence" as const,
    fenceEvidence: options.fenceEvidence,
    appliedAt: now(),
  };
  if (options.fenceEvidence.length === 0) {
    return {
      ...base,
      authorization: { kind: "policy", ref: "vendor-fence-missing" },
      operations: [],
      accepted: false,
      status: "blocked",
      detail: "no fence evidence for this attempt; refusing to deliver",
    };
  }
  const approved = new Set(approval.approvedPaths.map((p) => p.replace(/\\/g, "/")));
  const operations: ApplyOperation[] = [];

  // 整组预检（B8）：在写任何一个文件之前，核对所选条目全部存在、预览状态
  // 就绪、路径仍在用户工作区内、候选源文件哈希未变、目标当前哈希与预览
  // 基线一致。任何一项不成立就整组拒绝（零写入），不能先写一半再报冲突。
  const rootResolved = path.resolve(preview.root);
  const byRelative = new Map(preview.items.map((item) => [item.relativePath, item]));
  for (const relative of approved) {
    const item = byRelative.get(relative);
    if (!item) {
      return {
        ...base,
        authorization: { kind: "user", ref: "approval" },
        operations: [],
        accepted: false,
        status: "blocked",
        detail: `selected file is not in the delivery preview: ${relative}`,
      };
    }
    const normalized = item.relativePath.replace(/\\/g, "/");
    const targetResolved = path.resolve(item.targetPath);
    if (
      normalized.startsWith("/") ||
      normalized.split("/").includes("..") ||
      path.isAbsolute(item.relativePath) ||
      (targetResolved !== rootResolved &&
        !targetResolved.startsWith(`${rootResolved}${path.sep}`))
    ) {
      return {
        ...base,
        authorization: { kind: "user", ref: "approval" },
        operations: [],
        accepted: false,
        status: "conflict",
        detail: `delivery path escapes the workspace: ${item.relativePath}`,
      };
    }
    if (item.status !== "ready") {
      return {
        ...base,
        authorization: { kind: "user", ref: "approval" },
        operations: [],
        accepted: false,
        status: "conflict",
        detail: `delivery item is not ready: ${item.relativePath}${
          item.reason ? ` (${item.reason})` : ""
        }`,
      };
    }
    const sourceHash = await hashOf(path.join(preview.workspace, item.relativePath));
    if (sourceHash !== item.afterSha256) {
      return {
        ...base,
        authorization: { kind: "user", ref: "approval" },
        operations: [],
        accepted: false,
        status: "conflict",
        detail: `candidate content changed after preview: ${item.relativePath}`,
      };
    }
    const currentSha256 = await hashOf(item.targetPath);
    if (
      (item.mode === "create" && currentSha256 !== null) ||
      (item.mode === "replace" && currentSha256 !== item.beforeSha256)
    ) {
      return {
        ...base,
        authorization: { kind: "user", ref: "approval" },
        operations: [],
        accepted: false,
        status: "conflict",
        detail: `target changed after preview: ${item.relativePath}`,
      };
    }
  }

  for (const item of preview.items) {
    if (!approved.has(item.relativePath)) continue;
    const currentSha256 = await hashOf(item.targetPath);
    if (
      (item.mode === "create" && currentSha256 !== null) ||
      (item.mode === "replace" && currentSha256 !== item.beforeSha256)
    ) {
      operations.push({
        path: item.targetPath,
        beforeSha256: currentSha256,
        afterSha256: item.afterSha256,
        status: "conflict",
      });
      continue;
    }
    await mkdir(path.dirname(item.targetPath), { recursive: true });
    const entry: JournalEntry = {
      runId: options.runId,
      artifactId: `solo:${item.relativePath}`,
      targetPath: item.targetPath,
      beforeSha256: currentSha256,
      afterSha256: item.afterSha256,
      state: "pending",
      updatedAt: now(),
    };
    await upsertJournal(options.journalDir, entry);
    if (currentSha256 !== null) {
      const backupDir = path.join(options.journalDir, "backup");
      await mkdir(backupDir, { recursive: true });
      await copyFile(
        item.targetPath,
        path.join(backupDir, `${entry.artifactId.replace(/[\\/:]/g, "_")}.bak`),
      );
    }
    const temp = `${item.targetPath}.boss-tmp-${process.pid}`;
    await writeFile(
      temp,
      await readFile(path.join(preview.workspace, item.relativePath)),
    );
    await copyFile(temp, item.targetPath);
    await unlink(temp);
    await upsertJournal(options.journalDir, {
      ...entry,
      state: "applied",
      updatedAt: now(),
    });
    operations.push({
      path: item.targetPath,
      beforeSha256: currentSha256,
      afterSha256: item.afterSha256,
      status: "applied",
    });
  }

  const conflicts = operations.some((op) => op.status === "conflict");
  // 零操作不是"已写回"：用户显式什么都没选时，如实报告没有任何写入，
  // 不能让界面显示成已应用。
  if (operations.length === 0) {
    return {
      ...base,
      authorization: { kind: "user", ref: "approval" },
      operations,
      accepted: false,
      status: "blocked",
      detail: "nothing was selected for delivery; no file was written",
    };
  }
  return {
    ...base,
    authorization: { kind: "user", ref: "approval" },
    operations,
    accepted: !conflicts && operations.length > 0,
    status: conflicts ? "conflict" : "applied",
  };
}
