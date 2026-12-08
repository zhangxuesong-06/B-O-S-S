/** 任务关系与跳转（T13）。 */
import type { TaskGraph } from "../planning/graph.js";
import type { ViewState } from "./transcript.js";
export interface RelationshipView {
    fromNode: string;
    toNode: string;
    label: string;
    jumpPaneId: string | null;
}
export declare function buildRelationships(graph: TaskGraph, state: ViewState): RelationshipView[];
