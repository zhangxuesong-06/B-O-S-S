/** 跨轮运行与产物血缘（T16）。 */

export interface RunArtifact {
  id: string;
  label: string;
  runId: string;
  applied: boolean;
  accepted: boolean;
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
