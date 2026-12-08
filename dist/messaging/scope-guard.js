/**
 * 节点范围守卫（T12）。
 *
 * 每次调用先按确认图中该尝试的 readScopes/writeScopes 判定；范围外
 * 写入直接由宿主拒绝，不生成用户审批。同一原始调用的重复上报不增加
 * 汇总次数；不同原生调用各留一份拒绝。Lead 只看到每尝试一项阻塞。
 */
import { requestKey } from "../core/validate.js";
const normalize = (value) => value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "")
    .toLowerCase();
const isSafeTarget = (value) => {
    const normalized = value.replace(/\\/g, "/");
    if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
        return false;
    }
    return !normalized.split("/").some((part) => part === "..");
};
const matchesScope = (target, scope) => {
    const normalizedScope = normalize(scope);
    if (normalizedScope === ".")
        return true;
    if (normalizedScope.endsWith("/**")) {
        const root = normalizedScope.slice(0, -3);
        return target === root || target.startsWith(`${root}/`);
    }
    return target === normalizedScope || target.startsWith(`${normalizedScope}/`);
};
const matchesCommand = (command, approved) => {
    const normalizedCommand = normalize(command).replace(/\s+/g, " ");
    const normalizedApproved = normalize(approved).replace(/\s+/g, " ");
    return (normalizedCommand === normalizedApproved ||
        normalizedCommand.startsWith(`${normalizedApproved} `));
};
const alternativesFor = (operation) => operation === "execute"
    ? [
        "将该命令加入节点的逐次审批操作",
        "请求 Lead 提交一次最小范围修订",
    ]
    : [
        "提交补丁或失败用例，交给负责该模块的成员",
        "请求 Lead 提交一次最小范围修订",
    ];
export class ScopeGuard {
    assignment;
    #denials = new Map();
    #deniedCalls = new Map();
    #approvalCalls = new Map();
    #events = [];
    constructor(assignment) {
        this.assignment = assignment;
    }
    evaluate(call) {
        const target = call.target.replace(/\\/g, "/");
        const normalizedTarget = call.operation === "execute"
            ? target.trim().replace(/\s+/g, " ").toLowerCase()
            : normalize(target);
        if (!isSafeTarget(target)) {
            return this.#deny(call, normalizedTarget, "target escapes the workspace");
        }
        if (call.operation === "read") {
            if (this.assignment.readScopes.some((scope) => matchesScope(normalizedTarget, scope))) {
                return { action: "allow", normalizedTarget };
            }
            return this.#deny(call, normalizedTarget, "read target is outside this attempt's readable scope");
        }
        if (call.operation === "write") {
            if (this.assignment.writeScopes.length === 0) {
                return this.#deny(call, normalizedTarget, "this attempt is read-only; it has no writable scope");
            }
            if (this.assignment.writeScopes.some((scope) => matchesScope(normalizedTarget, scope))) {
                return { action: "allow", normalizedTarget };
            }
            return this.#deny(call, normalizedTarget, "write target is outside this attempt's writable scope");
        }
        // execute：只有显式列入逐次审批的命令才进入用户管理区。
        if (this.assignment.approvalOperations.some((approved) => matchesCommand(call.target, approved))) {
            this.#approvalCalls.set(requestKey(call.ref), call.ref);
            return {
                action: "approval",
                normalizedTarget,
                requestKey: requestKey(call.ref),
            };
        }
        return this.#deny(call, normalizedTarget, "command is not in this attempt's per-use approval list");
    }
    #deny(call, normalizedTarget, reason) {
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
                calls: new Set(),
                reason,
                alternatives: alternativesFor(call.operation),
            };
            aggregate.count += 1;
            aggregate.calls.add(callKey);
            this.#denials.set(targetKey, aggregate);
        }
        const aggregate = this.#denials.get(targetKey);
        const alternatives = aggregate?.alternatives ?? alternativesFor(call.operation);
        this.#events.push({
            attemptId: this.assignment.attemptId,
            nodeId: this.assignment.nodeId,
            sessionId: call.ref.sessionId,
            nativeId: call.ref.nativeId,
            operation: call.operation,
            target: normalizedTarget,
            reason: aggregate?.reason ?? reason,
            alternatives,
            repeated,
        });
        return {
            action: "deny",
            normalizedTarget,
            reason: aggregate?.reason ?? reason,
            alternatives,
            callKey,
        };
    }
    /** 按发生顺序返回全部可归属拒绝事件。 */
    denialEvents() {
        return [...this.#events];
    }
    denialCount(target, operation) {
        const normalized = normalize(target);
        return this.#denials.get(`${operation}:${normalized}`)?.count ?? 0;
    }
    pendingApprovalRefs() {
        return [...this.#approvalCalls.values()];
    }
    /** 每个尝试只报一项阻塞，汇总所有被拒调用。 */
    blockers() {
        if (this.#denials.size === 0)
            return [];
        const aggregates = [...this.#denials.values()];
        const count = aggregates.reduce((sum, entry) => sum + entry.count, 0);
        const first = aggregates[0];
        return [
            {
                attemptId: this.assignment.attemptId,
                nodeId: this.assignment.nodeId,
                target: aggregates.length === 1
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
//# sourceMappingURL=scope-guard.js.map