/**
 * 交付工作流组合（T24）。
 *
 * 合成/产品共用入口：把已验收的产物按依赖顺序预览并应用，重复预览
 * 不会重复写；普通文件夹走 T19，Git 交付由 T21 复核后单独应用。
 */

import type { ApplyReceipt, ArtifactRef, ScopeProof } from "../core/contracts.js";
import {
  applyFiles,
  previewFiles,
  stageFiles,
} from "../workspace/files.js";

export interface WorkflowArtifactInput {
  targetPath: string;
  data: string | Uint8Array;
  mode?: "create" | "replace";
  expectedBeforeSha256?: string | null;
  source: string;
}

export interface WorkflowBindings {
  root: string;
  storageDir: string;
  journalDir: string;
  scopeProof?: ScopeProof | null;
  testOnly?: boolean;
  /** 未提供时按“用户尚未决定”处理，不写任何文件。 */
  approval?: boolean | { approvedArtifactIds?: string[] };
  /** 只批准这些来源的产物；缺省且 approval=true 时批准全部。 */
  selectedSources?: string[];
  /**
   * 产出这些产物的尝试是否已被宿主暂停（范围越界、持续重试等）。
   * 暂停的尝试不能交付：即使产物看起来完整，也要先解除阻塞。
   */
  pausedAttempts?: string[];
  /** 本次交付对应的尝试 ID；用于和 pausedAttempts 比对。 */
  attemptId?: string;
}

export interface WorkflowRunResult {
  format: string;
  artifacts: ArtifactRef[];
  applied: ApplyReceipt;
  reapplied: ApplyReceipt;
  duplicateAppliedArtifacts: number;
  /** 因尝试暂停而拒绝交付时为 true，此时 applied 为空操作。 */
  blockedByPause?: boolean;
}

/** 暂停尝试的空回执：0 次操作，状态 blocked。 */
const emptyReceipt = (targetPath: string): ApplyReceipt => ({
  targetPath,
  authorization: { kind: "policy", ref: "paused-attempt" },
  operations: [],
  appliedAt: new Date().toISOString(),
  accepted: false,
  status: "blocked",
  detail: "attempt is paused; delivery requires resolving the blocker first",
});

export async function runWorkflow(
  confirmedPlan: {
    runId: string;
    nodeId: string;
    attemptId: string;
    format: string;
    artifacts: WorkflowArtifactInput[];
  },
  bindings: WorkflowBindings,
): Promise<WorkflowRunResult> {
  // 暂停的尝试不交付：即使产物看起来完整，也要先解除阻塞。
  // 在暂存之前判定，避免把暂停尝试的产物写进交付存储。
  const attemptId = bindings.attemptId ?? confirmedPlan.attemptId;
  const paused = (bindings.pausedAttempts ?? []).includes(attemptId);
  if (paused) {
    return {
      format: confirmedPlan.format,
      artifacts: [],
      applied: emptyReceipt(confirmedPlan.artifacts[0]?.targetPath ?? ""),
      reapplied: emptyReceipt(confirmedPlan.artifacts[0]?.targetPath ?? ""),
      duplicateAppliedArtifacts: 0,
      blockedByPause: true,
    };
  }
  const artifacts = await stageFiles(
    {
      runId: confirmedPlan.runId,
      nodeId: confirmedPlan.nodeId,
      attemptId: confirmedPlan.attemptId,
      storageDir: bindings.storageDir,
    },
    confirmedPlan.artifacts,
  );
  const preview = await previewFiles(artifacts, {
    scopeProof: bindings.scopeProof ?? null,
    journalDir: bindings.journalDir,
  });
  const approval =
    bindings.approval ??
    (bindings.selectedSources
      ? {
          approvedArtifactIds: artifacts
            .filter((artifact) =>
              artifact.acceptanceEvidence.some((source) =>
                bindings.selectedSources?.includes(source),
              ),
            )
            .map((artifact) => artifact.id),
        }
      : false);
  const applied = await applyFiles(preview, approval, {
    testOnly: bindings.testOnly,
  });
  // 同一批产物再预览一次；普通文件交付按 create/replace 指纹判定冲突，
  // 不应重复写。第二次结果只作为幂等回归证据。
  const rePreview = await previewFiles(artifacts, {
    scopeProof: bindings.scopeProof ?? null,
    journalDir: bindings.journalDir,
  });
  const reapplied = await applyFiles(rePreview, approval, {
    testOnly: bindings.testOnly,
  });
  return {
    format: confirmedPlan.format,
    artifacts,
    applied,
    reapplied,
    duplicateAppliedArtifacts: reapplied.operations.filter(
      (operation) => operation.status === "applied",
    ).length,
  };
}
