/** 跨轮运行与产物血缘（T16）。 */
const lineages = new Map();
export function registerLineage(lineage) {
    lineages.set(lineage.runId, {
        ...lineage,
        dependencies: [...lineage.dependencies],
        artifacts: lineage.artifacts.map((artifact) => ({ ...artifact })),
    });
    return lineages.get(lineage.runId);
}
export function getLineage(runId) {
    return lineages.get(runId);
}
export function resetLineage() {
    lineages.clear();
}
//# sourceMappingURL=lineage.js.map