/** 任务关系与跳转（T13）。 */
export function buildRelationships(graph, state) {
    const paneByNode = new Map(state.panes.map((pane) => [pane.nodeId, pane.id]));
    return graph.edges.map((edge) => ({
        fromNode: edge.from,
        toNode: edge.to,
        label: edge.kind === "depends_on" ? "等待上游" : "提供产物",
        jumpPaneId: paneByNode.get(edge.from) ?? null,
    }));
}
//# sourceMappingURL=relationships.js.map