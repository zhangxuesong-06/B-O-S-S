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
export declare function registerLineage(lineage: RunLineage): RunLineage;
export declare function getLineage(runId: string): RunLineage | undefined;
export declare function resetLineage(): void;
