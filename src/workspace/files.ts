/**
 * 普通文件夹交付（T19）。
 *
 * 默认在未验证 ScopeProof 时拒绝写入；测试可在临时目录使用 testOnly
 * 脚手架验证交付/冲突/恢复逻辑，但不得据此声明写岗位安全。
 */

import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import type {
  ApplyOperation,
  ApplyReceipt,
  ArtifactRef,
  ScopeProof,
} from "../core/contracts.js";
import {
  readJournal,
  upsertJournal,
  type JournalEntry,
} from "./write-journal.js";

export interface StageAttempt {
  runId: string;
  nodeId: string;
  attemptId: string;
  storageDir: string;
}

export interface StageInput {
  targetPath: string;
  data: string | Uint8Array;
  mode?: "create" | "replace";
  expectedBeforeSha256?: string | null;
  source: string;
}

const now = (): string => new Date().toISOString();

const sha256 = (data: Uint8Array | string): string =>
  createHash("sha256")
    .update(typeof data === "string" ? Buffer.from(data, "utf8") : data)
    .digest("hex");

const hashFile = async (filePath: string): Promise<string | null> => {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return null;
    return sha256(await readFile(filePath));
  } catch {
    return null;
  }
};

export async function stageFiles(
  attempt: StageAttempt,
  input: StageInput[],
): Promise<ArtifactRef[]> {
  await mkdir(attempt.storageDir, { recursive: true });
  const artifacts: ArtifactRef[] = [];
  for (const [index, item] of input.entries()) {
    const id = `art_${attempt.runId}_${attempt.nodeId}_${index + 1}`;
    const storagePath = path.join(attempt.storageDir, id);
    const data =
      typeof item.data === "string" ? Buffer.from(item.data, "utf8") : item.data;
    await writeFile(storagePath, data);
    artifacts.push({
      id,
      runId: attempt.runId,
      nodeId: attempt.nodeId,
      attemptId: attempt.attemptId,
      parentArtifactIds: [],
      sha256: sha256(data),
      purposePath: item.targetPath,
      storagePath,
      acceptanceEvidence: [item.source],
      verified: false,
      mode: item.mode ?? "create",
      expectedBeforeSha256: item.expectedBeforeSha256 ?? null,
    });
  }
  return artifacts;
}

export interface PreviewItem {
  artifact: ArtifactRef;
  targetPath: string;
  currentSha256: string | null;
  status: "ready" | "conflict";
  reason?: string;
}

export interface FilePreview {
  items: PreviewItem[];
  scopeProof: ScopeProof | null;
  journalDir: string;
}

export async function previewFiles(
  selection: ArtifactRef[],
  options: { scopeProof?: ScopeProof | null; journalDir: string },
): Promise<FilePreview> {
  const items: PreviewItem[] = [];
  for (const artifact of selection) {
    const targetPath = artifact.purposePath;
    const currentSha256 = await hashFile(targetPath);
    const mode = artifact.mode ?? "create";
    let status: PreviewItem["status"] = "ready";
    let reason: string | undefined;
    if (mode === "create" && currentSha256 !== null) {
      status = "conflict";
      reason = "target already exists";
    } else if (
      mode === "replace" &&
      currentSha256 !== (artifact.expectedBeforeSha256 ?? null)
    ) {
      status = "conflict";
      reason = "target fingerprint differs from expected baseline";
    }
    items.push({
      artifact,
      targetPath,
      currentSha256,
      status,
      ...(reason ? { reason } : {}),
    });
  }
  return {
    items,
    scopeProof: options.scopeProof ?? null,
    journalDir: options.journalDir,
  };
}

export type ApplyApproval =
  | boolean
  | { approvedArtifactIds?: string[] };

export interface ApplyOptions {
  /** 仅用于 T19 合成脚手架；真实产品必须依赖 verified ScopeProof。 */
  testOnly?: boolean;
}

export async function applyFiles(
  preview: FilePreview,
  approval: ApplyApproval,
  options: ApplyOptions = {},
): Promise<ApplyReceipt> {
  const verified = preview.scopeProof?.verified === true;
  if (!verified && !options.testOnly) {
    return {
      targetPath: preview.items[0]?.targetPath ?? "",
      authorization: { kind: "policy", ref: "scope-proof" },
      operations: [],
      appliedAt: now(),
      accepted: false,
      status: "blocked",
      detail: "write requires a verified ScopeProof (T17)",
    };
  }
  const approved =
    approval === true
      ? new Set(preview.items.map((item) => item.artifact.id))
      : approval === false
        ? new Set<string>()
        : new Set(approval.approvedArtifactIds ?? []);
  const operations: ApplyOperation[] = [];

  for (const item of preview.items) {
    if (!approved.has(item.artifact.id)) continue;
    const currentSha256 = await hashFile(item.targetPath);
    const mode = item.artifact.mode ?? "create";
    if (
      (mode === "create" && currentSha256 !== null) ||
      (mode === "replace" &&
        currentSha256 !== (item.artifact.expectedBeforeSha256 ?? null))
    ) {
      operations.push({
        path: item.targetPath,
        beforeSha256: currentSha256,
        afterSha256: item.artifact.sha256,
        status: "conflict",
      });
      continue;
    }

    await mkdir(path.dirname(item.targetPath), { recursive: true });
    const baseEntry: JournalEntry = {
      runId: item.artifact.runId,
      artifactId: item.artifact.id,
      targetPath: item.targetPath,
      beforeSha256: currentSha256,
      afterSha256: item.artifact.sha256,
      state: "pending",
      updatedAt: now(),
    };
    await upsertJournal(preview.journalDir, baseEntry);
    if (currentSha256 !== null) {
      const backupDir = path.join(preview.journalDir, "backup");
      await mkdir(backupDir, { recursive: true });
      await copyFile(
        item.targetPath,
        path.join(backupDir, `${item.artifact.id}.bak`),
      );
    }
    const temp = `${item.targetPath}.boss-tmp-${process.pid}`;
    await writeFile(temp, await readFile(item.artifact.storagePath));
    await copyFile(temp, item.targetPath);
    await unlink(temp);
    await upsertJournal(preview.journalDir, {
      ...baseEntry,
      state: "applied",
      updatedAt: now(),
    });
    operations.push({
      path: item.targetPath,
      beforeSha256: currentSha256,
      afterSha256: item.artifact.sha256,
      status: "applied",
    });
  }

  const conflicts = operations.some((operation) => operation.status === "conflict");
  return {
    targetPath: preview.items[0]?.targetPath ?? "",
    authorization: { kind: "user", ref: "approval" },
    operations,
    appliedAt: now(),
    accepted: !conflicts && operations.length > 0,
    status: conflicts ? "conflict" : "applied",
  };
}

export interface RecoveryReport {
  applied: JournalEntry[];
  pending: JournalEntry[];
  conflicts: JournalEntry[];
}

export async function recoverWrites(
  runId: string,
  journalDir: string,
): Promise<RecoveryReport> {
  const entries = await readJournal(journalDir, runId);
  const applied: JournalEntry[] = [];
  const pending: JournalEntry[] = [];
  const conflicts: JournalEntry[] = [];
  for (const entry of entries) {
    const current = await hashFile(entry.targetPath);
    if (current === entry.afterSha256) applied.push(entry);
    else if (current === entry.beforeSha256) pending.push(entry);
    else conflicts.push(entry);
  }
  return { applied, pending, conflicts };
}
