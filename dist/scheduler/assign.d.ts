/**
 * 配置与节点匹配（T10）。
 *
 * 先按岗位必需能力、角色与剩余容量过滤；同一节点只产生一个尝试。
 */
import type { Assignment, CapabilitySet } from "../core/contracts.js";
import type { GraphNode } from "../planning/graph.js";
export interface AssignConfig {
    configId: string;
    product: string;
    /** 该配置可承担的岗位；`*` 表示不限。 */
    roles: string[];
    capacity: number;
    active: number;
    capabilities: CapabilitySet;
}
export declare const configCanTake: (node: GraphNode, config: AssignConfig) => boolean;
export declare function chooseConfig(node: GraphNode, configs: AssignConfig[]): AssignConfig | null;
export declare function makeAssignment(runId: string, revision: number, node: GraphNode, config: AssignConfig, attemptId: string): Assignment;
