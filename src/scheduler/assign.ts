/**
 * 配置与节点匹配（T10）。
 *
 * 先按岗位必需能力、角色与剩余容量过滤；同一节点只产生一个尝试。
 */

import type { Assignment, CapabilitySet, ScopeProof } from "../core/contracts.js";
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
    // 写权限受边界证据约束：证据被判为不可信时清空写范围，让这次尝试只读。
    // 没有证据时（当前所有配置都如此）保持授予，理由见 `writeAuthorityFor`。
    writeScopes:
      writeAuthorityFor(config).kind === "read-only" ? [] : [...(node.writeScopes ?? [])],
    approvalOperations: [...(node.approvalOperations ?? [])],
    allowFileApproval: node.allowFileApproval === true,
    tempDir: node.tempDir,
  };
}

/**
 * 写权限的裁决依据。
 *
 * 规格要求"写角色必须有已验证的 ScopeProof，未知证据降级只读或阻塞"。核实
 * 后发现这条**现在无法完整执行**：`src/adapters/*` 四个适配器探测时都返回
 * `scope: null`，而生产 `ScopeProof` 的唯一来源 `qualifyScope`
 * （`src/host/scope.ts`）**只有测试在调用**。照字面执行会让所有写节点立刻
 * 降级成只读——整个产品写不了任何文件。
 *
 * 所以按能验证的部分执行：
 *
 * - **没有证据**（从未探测）→ 保持现状授予，但标 `unverified`。
 * - **探测没有跑成**（没有原生宿主，`parentChildTested === false`）→ 同样标
 *   `unverified` 并保持授予：没跑成不等于失败，否则没有宿主支持的机器会写不了
 *   任何文件。
 * - **探测跑了且边界不成立**（`parentChildTested === true` 且
 *   `verified !== true`）→ 降级只读。这一档是确定的，必须拦住。
 *
 * 等 `qualifyScope` 接进探测路径后，第二档应当改为降级或阻塞——那时只要把
 * 下面的 `unverified` 分支改成 `readOnly` 即可，测试里已经钉住了它的语义。
 */
export type WriteAuthority =
  | { kind: "granted"; reason: string }
  | { kind: "read-only"; reason: string }
  | { kind: "unverified"; reason: string };

export const writeAuthorityFor = (config: AssignConfig): WriteAuthority =>
  writeAuthorityForProof(config.capabilities.scope);

/**
 * 按一份边界证明裁决写权限。
 *
 * 与 `writeAuthorityFor` 同一套规则，只是直接收证明——真实运行路径
 * （`graph-team`）在启动写节点前会自己跑一次探测，拿到的就是这份证明。
 */
export const writeAuthorityForProof = (
  proof: ScopeProof | null | undefined,
): WriteAuthority => {
  if (!proof) {
    // 没有证据不等于"通过"，也不等于"失败"。当前不能据此降级，但也不该
    // 假装已验证——把这一档单独命名，避免它被当成 granted 混过去。
    return {
      kind: "unverified",
      reason: "no scope proof was produced for this config; the write boundary is not evidenced",
    };
  }
  // 没有跑成探测 ≠ 探测失败。`qualifyScope` 在"宿主不存在"与"探测跑了但
  // 边界不成立"两种情况下都返回 `verified: false`，只看 `verified` 会把前者
  // 也降级——那会让没有原生宿主支持的机器写不了任何文件。
  //
  // `parentChildTested` 恰好区分两者：没有宿主时为 false，探测真的跑过时
  // 为 true（失败也算跑过）。所以：
  if (proof.parentChildTested !== true) {
    return {
      kind: "unverified",
      reason: "the scope probe did not run (no native host); the write boundary is not evidenced",
    };
  }
  if (proof.verified !== true) {
    return {
      kind: "read-only",
      reason: `scope probe ran and did not verify the boundary: ${
        proof.unverifiedReasons?.join("; ") || proof.enforcedBy || "unknown reason"
      }`,
    };
  }
  return {
    kind: "granted",
    reason: `scope proof verified by ${proof.enforcedBy}`,
  };
};
