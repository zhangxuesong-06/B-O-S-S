/**
 * 节点范围守卫（T12）。
 *
 * 每次调用先按确认图中该尝试的 readScopes/writeScopes 判定；范围外
 * 写入直接由宿主拒绝，不生成用户审批。同一原始调用的重复上报不增加
 * 汇总次数；不同原生调用各留一份拒绝。Lead 只看到每尝试一项阻塞。
 */

import type { Assignment, RequestRef } from "../core/contracts.js";
import { requestKey } from "../core/validate.js";

export type ScopeOperation = "read" | "write" | "execute";

export interface ScopeCall {
  ref: RequestRef;
  operation: ScopeOperation;
  /** 文件/目录的相对路径；execute 时填命令。 */
  target: string;
}

export type ScopeVerdict =
  | { action: "allow"; normalizedTarget: string }
  | { action: "approval"; normalizedTarget: string; requestKey: string }
  | {
      action: "deny";
      normalizedTarget: string;
      reason: string;
      alternatives: string[];
      callKey: string;
    };

export interface ScopeBlocker {
  attemptId: string;
  nodeId: string;
  target: string;
  operation: ScopeOperation;
  count: number;
  reason: string;
  alternatives: string[];
}

/**
 * 一次尝试的越界配额。
 *
 * 成员反复请求越界操作时，逐条返回"换个别的位置试试"没有意义——那是在邀请
 * 它继续试探。超出配额后结论要变：不再给替代方案，而是明确说这个节点在
 * 反复越界、应当停下由用户或 Lead 处理。
 *
 * 两个维度都要限：只看总数，成员可以换着目标反复试；只看不同目标数，它
 * 可以对同一个目标猛试。
 */
export interface ScopeQuota {
  /** 一次尝试里允许被拒绝的总次数。 */
  maxDenials: number;
  /** 一次尝试里允许触及的不同越界目标数。 */
  maxTargets: number;
}

/** 默认配额。正常的一次修正通常 1-2 条拒绝就够，这里留足余量。 */
export const DEFAULT_SCOPE_QUOTA: ScopeQuota = { maxDenials: 8, maxTargets: 4 };

/**
 * 可归属的拒绝事件：说明是谁、在哪次尝试、哪个原生调用被拒。
 * 界面据此显示“某成员被宿主拒绝”，而不是笼统的“命令失败”。
 */
export interface ScopeDenialEvent {
  attemptId: string;
  nodeId: string;
  sessionId: string;
  nativeId: string;
  operation: ScopeOperation;
  target: string;
  reason: string;
  alternatives: string[];
  /** 同一原始调用被重复上报时仍为 true，便于界面标注重试。 */
  repeated: boolean;
  /**
   * 这次拒绝是否已超出配额。
   *
   * 超限后的理由是"这个节点在反复越界"，不是"这个路径不在范围内"——前者
   * 要求用户做决定（停止或修订），后者只是让成员换个位置。
   */
  quotaExceeded: boolean;
}

const normalize = (value: string): string =>
  value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "")
    .toLowerCase();

const isSafeTarget = (value: string): boolean => {
  const normalized = value.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    return false;
  }
  return !normalized.split("/").some((part) => part === "..");
};

const matchesScope = (target: string, scope: string): boolean => {
  const normalizedScope = normalize(scope);
  if (normalizedScope === ".") return true;
  if (normalizedScope.endsWith("/**")) {
    const root = normalizedScope.slice(0, -3);
    return target === root || target.startsWith(`${root}/`);
  }
  return target === normalizedScope || target.startsWith(`${normalizedScope}/`);
};

const matchesCommand = (command: string, approved: string): boolean => {
  const normalizedCommand = normalize(command).replace(/\s+/g, " ");
  const normalizedApproved = normalize(approved).replace(/\s+/g, " ");
  return (
    normalizedCommand === normalizedApproved ||
    normalizedCommand.startsWith(`${normalizedApproved} `)
  );
};

const alternativesFor = (operation: ScopeOperation): string[] =>
  operation === "execute"
    ? [
        "将该命令加入节点的逐次审批操作",
        "请求 Lead 提交一次最小范围修订",
      ]
    : [
        "提交补丁或失败用例，交给负责该模块的成员",
        "请求 Lead 提交一次最小范围修订",
      ];

interface DenialAggregate {
  target: string;
  operation: ScopeOperation;
  count: number;
  calls: Set<string>;
  reason: string;
  alternatives: string[];
}

export class ScopeGuard {
  readonly assignment: Assignment;
  readonly #denials = new Map<string, DenialAggregate>();
  readonly #deniedCalls = new Map<string, string>();
  readonly #approvalCalls = new Map<string, RequestRef>();
  readonly #events: ScopeDenialEvent[] = [];
  readonly #quota: ScopeQuota;
  /** 这个尝试累计被拒绝的次数（含重复上报）。 */
  #denialCount = 0;

  constructor(assignment: Assignment, quota: ScopeQuota = DEFAULT_SCOPE_QUOTA) {
    this.assignment = assignment;
    this.#quota = quota;
  }

  /**
   * 配额用尽了吗。
   *
   * 用尽不等于"拒绝这次调用"——拒绝一直都在做。它表示**结论该变了**：
   * 不再建议成员换个位置，而是应当停下这个节点。调用方（编排层）据此暂停
   * 该节点，其他节点不受影响。
   */
  quotaExceeded(): boolean {
    // 严格大于：`maxDenials: 8` 的意思是"允许 8 次"，第 8 次仍是正常修正，
    // 第 9 次才算反复试探。用 >= 会提前一次判定，把正常修正误判成越界。
    return (
      this.#denialCount > this.#quota.maxDenials ||
      this.#denials.size > this.#quota.maxTargets
    );
  }

  /** 当前计数，供界面与日志说明"为什么停了它"。 */
  quotaUsage(): { denials: number; targets: number; limit: ScopeQuota } {
    return {
      denials: this.#denialCount,
      targets: this.#denials.size,
      limit: this.#quota,
    };
  }

  evaluate(call: ScopeCall): ScopeVerdict {
    const target = call.target.replace(/\\/g, "/");
    const normalizedTarget =
      call.operation === "execute"
        ? target.trim().replace(/\s+/g, " ").toLowerCase()
        : normalize(target);
    if (!isSafeTarget(target)) {
      return this.#deny(call, normalizedTarget, "target escapes the workspace");
    }

    if (call.operation === "read") {
      if (
        this.assignment.readScopes.some((scope) =>
          matchesScope(normalizedTarget, scope),
        )
      ) {
        return { action: "allow", normalizedTarget };
      }
      return this.#deny(
        call,
        normalizedTarget,
        "read target is outside this attempt's readable scope",
      );
    }

    if (call.operation === "write") {
      if (this.assignment.writeScopes.length === 0) {
        return this.#deny(
          call,
          normalizedTarget,
          "this attempt is read-only; it has no writable scope",
        );
      }
      if (
        this.assignment.writeScopes.some((scope) =>
          matchesScope(normalizedTarget, scope),
        )
      ) {
        return { action: "allow", normalizedTarget };
      }
      return this.#deny(
        call,
        normalizedTarget,
        "write target is outside this attempt's writable scope",
      );
    }

    // execute：只有显式列入逐次审批的命令才进入用户管理区。
    if (
      this.assignment.approvalOperations.some((approved) =>
        matchesCommand(call.target, approved),
      )
    ) {
      this.#approvalCalls.set(requestKey(call.ref), call.ref);
      return {
        action: "approval",
        normalizedTarget,
        requestKey: requestKey(call.ref),
      };
    }
    return this.#deny(
      call,
      normalizedTarget,
      "command is not in this attempt's per-use approval list",
    );
  }

  #deny(
    call: ScopeCall,
    normalizedTarget: string,
    reason: string,
  ): ScopeVerdict {
    const callKey = requestKey(call.ref);
    const targetKey = `${call.operation}:${normalizedTarget}`;
    const previousTarget = this.#deniedCalls.get(callKey);
    const repeated = previousTarget === targetKey;
    if (!repeated) {
      this.#deniedCalls.set(callKey, targetKey);
      const aggregate = this.#denials.get(targetKey) ?? {
        target: normalizedTarget,
        operation: call.operation,
        count: 0,
        calls: new Set<string>(),
        reason,
        alternatives: alternativesFor(call.operation),
      };
      aggregate.count += 1;
      aggregate.calls.add(callKey);
      this.#denials.set(targetKey, aggregate);
    }
    // 每次拒绝都计数（重复上报也算）：成员在同一次调用上反复重试，同样是
    // 在耗配额——"只算不同调用"会让它绕开限制。
    this.#denialCount += 1;

    const exceeded = this.quotaExceeded();
    const aggregate = this.#denials.get(targetKey);
    // 超限后换一套话术：不再建议"换个位置试试"（那是邀请它继续试探），
    // 而是说明这个节点在反复越界、该由用户决定停它还是修订范围。
    const finalReason = exceeded
      ? `attempt ${this.assignment.attemptId} exceeded its scope-denial quota (${this.#denialCount} denials / ${this.#denials.size} targets); the node should be stopped or its scopes revised`
      : (aggregate?.reason ?? reason);
    const alternatives = exceeded
      ? [
          "停止这个节点；其他节点继续",
          "请求 Lead 提交一次最小范围修订",
        ]
      : (aggregate?.alternatives ?? alternativesFor(call.operation));

    this.#events.push({
      attemptId: this.assignment.attemptId,
      nodeId: this.assignment.nodeId,
      sessionId: call.ref.sessionId,
      nativeId: call.ref.nativeId,
      operation: call.operation,
      target: normalizedTarget,
      reason: finalReason,
      alternatives,
      repeated,
      quotaExceeded: exceeded,
    });
    return {
      action: "deny",
      normalizedTarget,
      reason: finalReason,
      alternatives,
      callKey,
    };
  }

  /** 按发生顺序返回全部可归属拒绝事件。 */
  denialEvents(): ScopeDenialEvent[] {
    return [...this.#events];
  }

  denialCount(target: string, operation: ScopeOperation): number {
    const normalized = normalize(target);
    return this.#denials.get(`${operation}:${normalized}`)?.count ?? 0;
  }

  pendingApprovalRefs(): RequestRef[] {
    return [...this.#approvalCalls.values()];
  }

  /** 每个尝试只报一项阻塞，汇总所有被拒调用。 */
  blockers(): ScopeBlocker[] {
    if (this.#denials.size === 0) return [];
    const aggregates = [...this.#denials.values()];
    const count = aggregates.reduce((sum, entry) => sum + entry.count, 0);
    const first = aggregates[0] as DenialAggregate;
    return [
      {
        attemptId: this.assignment.attemptId,
        nodeId: this.assignment.nodeId,
        target:
          aggregates.length === 1
            ? first.target
            : `${first.target} (+${aggregates.length - 1} more target(s))`,
        operation: first.operation,
        count,
        reason: first.reason,
        alternatives: first.alternatives,
      },
    ];
  }
}
