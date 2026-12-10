/**
 * 配置与节点匹配（T10）。
 *
 * 先按岗位必需能力、角色与剩余容量过滤；同一节点只产生一个尝试。
 */

import type { Assignment, CapabilitySet } from "../core/contracts.js";
import type { GraphNode } from "../planning/graph.js";
import { isProven } from "../adapters/runtime-registry.js";

export interface AssignConfig {
  configId: string;
  product: string;
  /** 该配置可承担的岗位；`*` 表示不限。 */
  roles: string[];
  capacity: number;
  active: number;
  capabilities: CapabilitySet;
}

/**
 * 这条能力是否已被证实。
 *
 * 用注册表的 `isProven` 而不是本地再写一份：它要求状态 verified、来源不是
 * 夹具/元数据、且带版本。只查 `state` 会把夹具证据当成真实能力——夹具证明
 * 的是"替身能跑通"，不是"这个入口能跑通"。
 */
const verified = (config: AssignConfig, capability: string): boolean =>
  isProven(
    config.capabilities.capabilities[
      capability as keyof typeof config.capabilities.capabilities
    ],
  );

export const configCanTake = (
  node: GraphNode,
  config: AssignConfig,
): boolean => {
  if (config.active >= config.capacity) return false;
  if (!config.roles.includes("*") && !config.roles.includes(node.role)) {
    return false;
  }
  return node.requiredCapabilities.every((capability) =>
    verified(config, capability),
  );
};

export function chooseConfig(
  node: GraphNode,
  configs: AssignConfig[],
): AssignConfig | null {
  return (
    configs
      .filter((config) => configCanTake(node, config))
      .sort(
        (left, right) =>
          left.active - right.active ||
          left.configId.localeCompare(right.configId),
      )[0] ?? null
  );
}

export function makeAssignment(
  runId: string,
  revision: number,
  node: GraphNode,
  config: AssignConfig,
  attemptId: string,
): Assignment {
  return {
    runId,
    revision,
    nodeId: node.id,
    attemptId,
    configId: config.configId,
    role: node.role,
    inputArtifactIds: [...node.inputs],
    permissionProfile: node.permissionProfile,
    readScopes: [...(node.readScopes ?? [])],
    writeScopes: [...(node.writeScopes ?? [])],
    approvalOperations: [...(node.approvalOperations ?? [])],
    tempDir: node.tempDir,
  };
}
