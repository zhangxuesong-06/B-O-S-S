/** 跨轮运行与产物血缘（T16）。 */

export interface RunArtifact {
  id: string;
  label: string;
  runId: string;
  applied: boolean;
  accepted: boolean;
  /** 用户拒绝了这次交付；被拒绝的产物不得进入后续依赖/播种（B8）。 */
  denied?: boolean;
  /** 产物哈希/来源失效，不得复用。 */
  stale?: boolean;
}

export interface RunLineage {
  runId: string;
  conversationId: string;
  parentRunId: string | null;
  dependencies: string[];
  artifacts: RunArtifact[];
}

const lineages = new Map<string, RunLineage>();

export function registerLineage(lineage: RunLineage): RunLineage {
  lineages.set(lineage.runId, {
    ...lineage,
    dependencies: [...lineage.dependencies],
    artifacts: lineage.artifacts.map((artifact) => ({ ...artifact })),
  });
  return lineages.get(lineage.runId) as RunLineage;
}

export function getLineage(runId: string): RunLineage | undefined {
  return lineages.get(runId);
}

export function resetLineage(): void {
  lineages.clear();
}
