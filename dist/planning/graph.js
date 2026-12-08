/**
 * 任务图草案、校验与确认（T09）。
 *
 * 模板只提供可编辑草稿；确认前必须通过节点、依赖、产物、权限、验收和
 * 独立复核校验。确认冻结当前 revision 并计算内容哈希。
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chooseMode } from "../workspace/mode.js";
export class GraphError extends Error {
    issues;
    constructor(issues) {
        super(`task graph has ${issues.filter((issue) => issue.severity === "error").length} error(s)`);
        this.name = "GraphError";
        this.issues = issues;
    }
}
const templateDir = () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
        path.resolve(here, "templates"),
        path.resolve(here, "../../src/planning/templates"),
        path.resolve(process.cwd(), "src/planning/templates"),
    ];
    const found = candidates.find((candidate) => {
        try {
            readFileSync(path.join(candidate, "single-edit.json"));
            return true;
        }
        catch {
            return false;
        }
    });
    if (!found)
        throw new Error("planning templates not found");
    return found;
};
const loadTemplate = (name) => {
    const text = readFileSync(path.join(templateDir(), `${name}.json`), "utf8");
    return JSON.parse(text);
};
const chooseTemplate = (goal) => {
    if (goal.template)
        return goal.template;
    const text = goal.text;
    if (/论文|文献|综述/.test(text))
        return "literature";
    if (/CSV|导出|实现|复核|审查/.test(text))
        return "change-and-verify";
    return "single-edit";
};
const clone = (value) => JSON.parse(JSON.stringify(value));
const scopePathIsSafe = (value) => {
    const normalized = value.replace(/\\/g, "/");
    if (!normalized || normalized.trim() !== normalized)
        return false;
    if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized))
        return false;
    return !normalized.split("/").some((part) => part === "..");
};
const isReadOnlyNode = (node) => /read-only|readonly|read-with/i.test(node.workspacePolicy) ||
    /read-only|readonly|read-with/i.test(node.permissionProfile);
const requiresApproval = (node) => /approval|approved/i.test(node.permissionProfile);
export function validateGraph(graph) {
    const issues = [];
    const nodeById = new Map();
    for (const node of graph.nodes) {
        if (!node.id || nodeById.has(node.id)) {
            issues.push({
                code: "DUPLICATE_NODE_ID",
                severity: "error",
                message: `duplicate or empty node id: ${node.id}`,
                nodeId: node.id,
            });
        }
        else {
            nodeById.set(node.id, node);
        }
        if (!node.role) {
            issues.push({
                code: "MISSING_ROLE",
                severity: "error",
                message: `node ${node.id} has no role`,
                nodeId: node.id,
            });
        }
        if (!node.permissionProfile) {
            issues.push({
                code: "MISSING_PERMISSION",
                severity: "error",
                message: `node ${node.id} has no permission profile`,
                nodeId: node.id,
            });
        }
        if (node.acceptance.length === 0) {
            issues.push({
                code: "MISSING_ACCEPTANCE",
                severity: "error",
                message: `node ${node.id} has no acceptance criteria`,
                nodeId: node.id,
            });
        }
        if (!Array.isArray(node.readScopes) || node.readScopes.length === 0) {
            issues.push({
                code: "MISSING_READ_SCOPE",
                severity: "error",
                message: `node ${node.id} has no readable scope`,
                nodeId: node.id,
            });
        }
        for (const [field, values] of [
            ["readScopes", node.readScopes],
            ["writeScopes", node.writeScopes],
        ]) {
            if (!Array.isArray(values)) {
                issues.push({
                    code: "MALFORMED_SCOPE",
                    severity: "error",
                    message: `node ${node.id}.${field} must be an array`,
                    nodeId: node.id,
                    path: field,
                });
                continue;
            }
            for (const value of values) {
                if (typeof value !== "string" || !scopePathIsSafe(value)) {
                    issues.push({
                        code: "MALFORMED_SCOPE",
                        severity: "error",
                        message: `node ${node.id}.${field} has an unsafe scope: ${String(value)}`,
                        nodeId: node.id,
                        path: field,
                    });
                }
            }
        }
        if (isReadOnlyNode(node) && (node.writeScopes?.length ?? 0) > 0) {
            issues.push({
                code: "READ_ONLY_HAS_WRITE_SCOPE",
                severity: "error",
                message: `read-only node ${node.id} lists writable scopes`,
                nodeId: node.id,
            });
        }
        if (!isReadOnlyNode(node) &&
            (node.writeScopes?.length ?? 0) === 0) {
            issues.push({
                code: "UNSCOPED_WRITE",
                severity: "error",
                message: `write-capable node ${node.id} has no writable scope`,
                nodeId: node.id,
            });
        }
        if (requiresApproval(node) &&
            (node.approvalOperations?.length ?? 0) === 0) {
            issues.push({
                code: "MISSING_APPROVAL_OPERATIONS",
                severity: "error",
                message: `node ${node.id} requires per-use approval but lists no operations`,
                nodeId: node.id,
            });
        }
        if (typeof node.tempDir !== "string" ||
            !scopePathIsSafe(node.tempDir) ||
            !/^(tmp|temp)\//.test(node.tempDir.replace(/\\/g, "/"))) {
            issues.push({
                code: "MALFORMED_TEMP_DIR",
                severity: "error",
                message: `node ${node.id} needs a safe tmp/ directory`,
                nodeId: node.id,
            });
        }
    }
    const tempDirs = new Map();
    for (const node of graph.nodes) {
        if (typeof node.tempDir !== "string")
            continue;
        const key = node.tempDir.replace(/\\/g, "/").toLowerCase();
        tempDirs.set(key, [...(tempDirs.get(key) ?? []), node.id]);
    }
    for (const [tempDir, nodeIds] of tempDirs) {
        if (nodeIds.length > 1) {
            issues.push({
                code: "DUPLICATE_TEMP_DIR",
                severity: "error",
                message: `temp dir ${tempDir} is shared by ${nodeIds.join(", ")}`,
                nodeId: nodeIds[1],
                path: tempDir,
            });
        }
    }
    // 依赖与输入产物必须指向存在的上游。
    for (const edge of graph.edges) {
        if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) {
            issues.push({
                code: "UNKNOWN_EDGE_NODE",
                severity: "error",
                message: `edge ${edge.from} -> ${edge.to} references an unknown node`,
            });
        }
    }
    for (const node of graph.nodes) {
        for (const input of node.inputs) {
            const dot = input.indexOf(".");
            if (dot <= 0) {
                issues.push({
                    code: "MALFORMED_INPUT",
                    severity: "error",
                    message: `input ${input} must be <producer>.<artifact>`,
                    nodeId: node.id,
                });
                continue;
            }
            const producer = input.slice(0, dot);
            const artifact = input.slice(dot + 1);
            const upstream = nodeById.get(producer);
            if (!upstream || !upstream.outputs.includes(artifact)) {
                issues.push({
                    code: "MISSING_ARTIFACT",
                    severity: "error",
                    message: `input ${input} is not produced by ${producer}`,
                    nodeId: node.id,
                    path: input,
                });
            }
        }
        const dependsOn = graph.edges
            .filter((edge) => edge.to === node.id)
            .map((edge) => edge.from);
        const inputProducers = node.inputs
            .map((input) => input.slice(0, input.indexOf(".")))
            .filter((producer) => producer.length > 0);
        for (const producer of inputProducers) {
            if (!dependsOn.includes(producer)) {
                issues.push({
                    code: "MISSING_DEPENDENCY",
                    severity: "warning",
                    message: `node ${node.id} reads ${producer} without a depends_on edge`,
                    nodeId: node.id,
                });
            }
        }
    }
    // 环检测。
    const visiting = new Set();
    const visited = new Set();
    const adjacency = new Map();
    for (const edge of graph.edges) {
        const list = adjacency.get(edge.from) ?? [];
        list.push(edge.to);
        adjacency.set(edge.from, list);
    }
    const visit = (nodeId, stack) => {
        if (visiting.has(nodeId)) {
            issues.push({
                code: "CYCLE",
                severity: "error",
                message: `dependency cycle: ${[...stack, nodeId].join(" -> ")}`,
                nodeId,
            });
            return;
        }
        if (visited.has(nodeId))
            return;
        visiting.add(nodeId);
        for (const next of adjacency.get(nodeId) ?? []) {
            visit(next, [...stack, nodeId]);
        }
        visiting.delete(nodeId);
        visited.add(nodeId);
    };
    for (const node of graph.nodes)
        visit(node.id, []);
    // 必需委派与独立作者/审查者。
    if (graph.delegation.mode === "required") {
        const workers = graph.delegation.workerNodes.filter((id) => {
            const node = nodeById.get(id);
            return node && node.role !== "lead";
        });
        if (workers.length < graph.delegation.minimumWorkers) {
            issues.push({
                code: "MISSING_REQUIRED_WORKER",
                severity: "error",
                message: `required delegation needs ${graph.delegation.minimumWorkers} non-lead worker(s)`,
            });
        }
    }
    for (const pair of graph.delegation.distinctOwners) {
        const [left, right] = pair;
        const leftNode = left ? nodeById.get(left) : null;
        const rightNode = right ? nodeById.get(right) : null;
        if (leftNode?.owner &&
            rightNode?.owner &&
            leftNode.owner === rightNode.owner) {
            issues.push({
                code: "DISTINCT_OWNER_VIOLATION",
                severity: "error",
                message: `${left} and ${right} must have different owners`,
            });
        }
    }
    return issues;
}
const stableHash = (graph) => {
    const copy = clone(graph);
    copy.hash = null;
    copy.state = "draft";
    return createHash("sha256").update(JSON.stringify(copy)).digest("hex");
};
export function draftPlan(goal, facts, preferences) {
    const templateName = chooseTemplate(goal);
    const graph = clone(loadTemplate(templateName));
    graph.graphId = `tg_${randomUUID()}`;
    graph.revision = 1;
    graph.objective = goal.text;
    graph.workspace = {
        root: facts.selectedRoot,
        mode: facts.git ? "git" : "files",
    };
    graph.state = "draft";
    graph.hash = null;
    if (preferences.delegation)
        graph.delegation.mode = preferences.delegation;
    const issues = [];
    const clarifications = [];
    // 实现与独立复核同时存在时，Lead 自报“我能全做”不能抹掉必需岗位。
    if (goal.leadClaimsSolo && graph.delegation.mode === "required") {
        issues.push({
            code: "LEAD_SOLO_CONFLICT",
            severity: "error",
            message: "graph requires independent delivery; Lead cannot downgrade it to solo",
        });
    }
    if (goal.requireIndependentReview) {
        const verification = graph.nodes.find((node) => node.role === "verification");
        const authors = graph.nodes.filter((node) => node.role === "implementation" || node.role === "test-author");
        if (!verification || authors.length === 0) {
            issues.push({
                code: "MISSING_INDEPENDENT_REVIEW",
                severity: "error",
                message: "independent review requires an author and a verifier",
            });
        }
        else {
            for (const author of authors) {
                if (!graph.delegation.distinctOwners.some((pair) => pair.includes(author.id) && pair.includes(verification.id))) {
                    graph.delegation.distinctOwners.push([author.id, verification.id]);
                }
            }
        }
    }
    // “整理下载”既可能是预览，也可能是移动；先保留草稿并追问。
    if (/整理下载/.test(goal.text) && !goal.explicitFileMode) {
        issues.push({
            code: "NEEDS_USER_DECISION",
            severity: "error",
            message: "整理下载需要确认是生成预览还是实际移动文件",
        });
        clarifications.push("要生成整理预览，还是实际移动文件并可撤销？");
    }
    // Lead 拒绝出图时，模板必需岗位保留为可编辑草稿，而不是消失。
    if (goal.leadRefused && goal.deliverables && goal.deliverables.length > 0) {
        graph.nodes = goal.deliverables.map((deliverable, index) => ({
            id: `draft-${index + 1}`,
            title: deliverable,
            role: "analysis",
            instruction: `根据用户列出的交付物完成：${deliverable}`,
            inputs: [],
            outputs: [deliverable],
            requiredCapabilities: ["conversation.read", "artifact.report"],
            workspacePolicy: "read-only",
            permissionProfile: "readonly",
            acceptance: ["用户补齐验收条件后确认"],
            readScopes: ["."],
            writeScopes: [],
            approvalOperations: [],
            tempDir: `tmp/draft-${index + 1}`,
            owner: null,
            needsConfirmation: ["acceptance", "permissionProfile"],
        }));
        graph.edges = [];
        graph.delegation = {
            mode: "required",
            minimumWorkers: graph.nodes.length,
            workerNodes: graph.nodes.map((node) => node.id),
            distinctOwners: [],
        };
        issues.push({
            code: "DRAFT_NEEDS_CONFIRMATION",
            severity: "warning",
            message: "Lead 未出图；按用户列出的交付物生成待确认草稿",
        });
    }
    issues.push(...validateGraph(graph));
    graph.blockers = issues.filter((issue) => issue.severity === "error");
    const modeProposal = chooseMode(facts, {
        activity: goal.activity ?? "implement",
        deliverables: ["files"],
        ...(goal.explicitFileMode ? { fileManagement: goal.explicitFileMode } : {}),
        ...(goal.requireIndependentReview || goal.leadClaimsSolo
            ? { overlappingWrites: true }
            : {}),
    }, { filePolicy: preferences.filePolicy });
    return {
        graph,
        issues,
        preview: {
            mode: modeProposal.mode,
            nodeCount: graph.nodes.length,
            reasons: [...modeProposal.reasons, ...issues.map((issue) => issue.message)],
            requiresConfirmation: issues.some((issue) => issue.severity === "error") ||
                graph.delegation.mode === "required" ||
                // 客户端不兼容的仓库必须由用户改选经核实的客户端才能继续。
                modeProposal.requiresConfirmation,
            clarifications,
        },
    };
}
export function confirm(graph, expectedRevision) {
    if (graph.revision !== expectedRevision) {
        throw new GraphError([
            {
                code: "REVISION_MISMATCH",
                severity: "error",
                message: `expected revision ${expectedRevision}, got ${graph.revision}`,
            },
        ]);
    }
    const issues = [...(graph.blockers ?? []), ...validateGraph(graph)];
    const errors = issues.filter((issue) => issue.severity === "error");
    if (errors.length > 0)
        throw new GraphError(errors);
    graph.state = "confirmed";
    graph.blockers = [];
    graph.hash = stableHash(graph);
    return { graphId: graph.graphId, revision: graph.revision, hash: graph.hash };
}
//# sourceMappingURL=graph.js.map