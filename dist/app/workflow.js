/**
 * 交付工作流组合（T24）。
 *
 * 合成/产品共用入口：把已验收的产物按依赖顺序预览并应用，重复预览
 * 不会重复写；普通文件夹走 T19，Git 交付由 T21 复核后单独应用。
 */
import { applyFiles, previewFiles, stageFiles, } from "../workspace/files.js";
/** 暂停尝试的空回执：0 次操作，状态 blocked。 */
const emptyReceipt = (targetPath) => ({
    targetPath,
    authorization: { kind: "policy", ref: "paused-attempt" },
    operations: [],
    appliedAt: new Date().toISOString(),
    accepted: false,
    status: "blocked",
    detail: "attempt is paused; delivery requires resolving the blocker first",
});
export async function runWorkflow(confirmedPlan, bindings) {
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
    const artifacts = await stageFiles({
        runId: confirmedPlan.runId,
        nodeId: confirmedPlan.nodeId,
        attemptId: confirmedPlan.attemptId,
        storageDir: bindings.storageDir,
    }, confirmedPlan.artifacts);
    const preview = await previewFiles(artifacts, {
        scopeProof: bindings.scopeProof ?? null,
        journalDir: bindings.journalDir,
    });
    const approval = bindings.approval ??
        (bindings.selectedSources
            ? {
                approvedArtifactIds: artifacts
                    .filter((artifact) => artifact.acceptanceEvidence.some((source) => bindings.selectedSources?.includes(source)))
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
        duplicateAppliedArtifacts: reapplied.operations.filter((operation) => operation.status === "applied").length,
    };
}
//# sourceMappingURL=workflow.js.map