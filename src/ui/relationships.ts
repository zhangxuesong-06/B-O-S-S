/** 任务关系与跳转（T13）。 */

import type { TaskGraph } from "../planning/graph.js";
import type { ViewState } from "./transcript.js";

export interface RelationshipView {
  fromNode: string;
  toNode: string;
  label: string;
  jumpPaneId: string | null;
}

export function buildRelationships(
  graph: TaskGraph,
  state: ViewState,
): RelationshipView[] {
  const paneByNode = new Map(
    state.panes.map((pane) => [pane.nodeId, pane.id]),
  );
  return graph.edges.map((edge) => ({
    fromNode: edge.from,
    toNode: edge.to,
    label: edge.kind === "depends_on" ? "等待上游" : "提供产物",
    jumpPaneId: paneByNode.get(edge.from) ?? null,
  }));
}
