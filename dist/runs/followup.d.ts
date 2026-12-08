/**
 * 续办与依赖预览（T16）。
 *
 * 只选后续轮次时，尚未应用的前置改动不构成写授权；A+B 同选时每份依赖
 * 只出现一次。小小的默认值修改可由 Lead 独做。
 */
import { type RunArtifact } from "./lineage.js";
export type FollowupKind = "explain" | "return-node" | "new-deliverable" | "retry" | "small-change";
export interface FollowupIntent {
    kind: FollowupKind;
    text: string;
    dependsOnRunIds?: string[];
}
export interface FollowupDraft {
    runId: string;
    parentRunId: string;
    conversationId: string;
    kind: FollowupKind;
    dependencies: string[];
    requiresWriteAuthorization: boolean;
    leadSolo: boolean;
    reuseSession: boolean;
    reasons: string[];
}
export declare function beginFollowup(parentRunId: string, intent: FollowupIntent): FollowupDraft;
export interface SelectedRun {
    runId: string;
}
export interface ResolveInputsContext {
    appliedArtifactIds?: string[];
}
export interface DependencyPreview {
    runs: number;
    dependsOn: string[];
    canApply: boolean;
    tsvOnlyCanApply: boolean;
    duplicateInputs: number;
    groups: Array<{
        runId: string;
        artifacts: RunArtifact[];
    }>;
}
export declare function resolveInputs(selected: SelectedRun[], current?: ResolveInputsContext): DependencyPreview;
