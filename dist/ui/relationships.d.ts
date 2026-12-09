/**
 * 任务关系与跳转（T13；Task 6 关系视图）。
 *
 * `buildRelationships` 是按窗格跳转的旧入口；`buildNodeRelationships` 与
 * `renderRelationships` 直接消费后端快照，展示 Lead、成员节点、依赖、尝试
 * 与产物。关系视图只读，不产生命令。
 */
import type { BackendSnapshot } from "../frontend/contracts.js";
import type { TaskGraph } from "../planning/graph.js";
import type { ViewState } from "./transcript.js";
export interface RelationshipView {
    fromNode: string;
    toNode: string;
    label: string;
    jumpPaneId: string | null;
}
export declare function buildRelationships(graph: TaskGraph, state: ViewState): RelationshipView[];
export interface NodeRelationship {
    nodeId: string;
    title: string;
    role: string;
    status: string;
    dependsOn: string[];
    providesTo: string[];
    attemptIds: string[];
    artifactIds: string[];
    paneIds: string[];
    readScopes: string[];
    writeScopes: string[];
}
export declare function buildNodeRelationships(snapshot: BackendSnapshot): NodeRelationship[];
export declare function renderRelationships(snapshot: BackendSnapshot): string[];
