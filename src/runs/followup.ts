/**
 * 续办与依赖预览（T16）。
 *
 * 只选后续轮次时，尚未应用的前置改动不构成写授权；A+B 同选时每份依赖
 * 只出现一次。小小的默认值修改可由 Lead 独做。
 */

import { randomUUID } from "node:crypto";

import { getLineage, type RunArtifact } from "./lineage.js";

export type FollowupKind =
  | "explain"
  | "return-node"
  | "new-deliverable"
  | "retry"
  | "small-change";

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

export function beginFollowup(
  parentRunId: string,
  intent: FollowupIntent,
): FollowupDraft {
  const parent = getLineage(parentRunId);
  if (!parent) throw new Error(`unknown parent run: ${parentRunId}`);
  const parentArtifacts = parent.artifacts;
  if (intent.kind === "small-change") {
    return {
      runId: parentRunId,
      parentRunId,
      conversationId: parent.conversationId,
      kind: intent.kind,
      dependencies: [],
      requiresWriteAuthorization: false,
      leadSolo: true,
      reuseSession: true,
      reasons: ["默认值修改可在原对话由 Lead 独做"],
    };
  }
  if (intent.kind === "explain") {
    return {
      runId: parentRunId,
      parentRunId,
      conversationId: parent.conversationId,
      kind: intent.kind,
      dependencies: [],
      requiresWriteAuthorization: false,
      leadSolo: true,
      reuseSession: true,
      reasons: ["解释原决定只查历史，不产生新交付"],
    };
  }
  const unapplied = parentArtifacts.filter(
    (artifact) =>
      !artifact.applied &&
      artifact.accepted &&
      artifact.denied !== true &&
      artifact.stale !== true,
  );
  return {
    runId: `run_${randomUUID()}`,
    parentRunId,
    conversationId: parent.conversationId,
    kind: intent.kind,
    dependencies: unapplied.map((artifact) => artifact.label),
    requiresWriteAuthorization: unapplied.length > 0,
    leadSolo: false,
    reuseSession: true,
    reasons: [
      `沿用原对话与配置（${parent.conversationId}）`,
      ...(unapplied.length > 0
        ? [`前置改动尚未应用：${unapplied.map((artifact) => artifact.label).join(", ")}`]
        : []),
    ],
  };
}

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
  groups: Array<{ runId: string; artifacts: RunArtifact[] }>;
}

const closureOf = (selected: SelectedRun[]): Set<string> => {
  const runs = new Set<string>();
  const visit = (runId: string): void => {
    if (runs.has(runId)) return;
    runs.add(runId);
    const lineage = getLineage(runId);
    for (const dependency of lineage?.dependencies ?? []) visit(dependency);
  };
  for (const selectedRun of selected) visit(selectedRun.runId);
  return runs;
};

export function resolveInputs(
  selected: SelectedRun[],
  current: ResolveInputsContext = {},
): DependencyPreview {
  const selectedIds = new Set(selected.map((item) => item.runId));
  const closure = closureOf(selected);
  const artifacts: RunArtifact[] = [];
  for (const runId of closure) {
    artifacts.push(...(getLineage(runId)?.artifacts ?? []));
  }

  const occurrences = new Map<string, number>();
  for (const artifact of artifacts) {
    occurrences.set(artifact.id, (occurrences.get(artifact.id) ?? 0) + 1);
  }
  const duplicateInputs = [...occurrences.values()].filter(
    (count) => count > 1,
  ).length;

  const applied = new Set(current.appliedArtifactIds ?? []);
  const dependsOn = [
    ...new Set(
      artifacts
        .filter(
          (artifact) =>
            !artifact.applied &&
            artifact.denied !== true &&
            artifact.stale !== true &&
            !applied.has(artifact.id) &&
            // 被选中的交付本身不是“前置依赖”；只列需要先应用的上游。
            !selectedIds.has(artifact.runId),
        )
        .map((artifact) => artifact.label),
    ),
  ];
  const canApply = artifacts.every(
    (artifact) =>
      artifact.denied === true ||
      artifact.stale === true ||
      artifact.applied ||
      applied.has(artifact.id) ||
      selectedIds.has(artifact.runId),
  );
  const tsvOnlyCanApply = canApply;

  const groups = [...closure].map((runId) => ({
    runId,
    artifacts: (getLineage(runId)?.artifacts ?? []).map((artifact) => ({
      ...artifact,
    })),
  }));

  return {
    runs: closure.size,
    dependsOn,
    canApply,
    tsvOnlyCanApply,
    duplicateInputs,
    groups,
  };
}
