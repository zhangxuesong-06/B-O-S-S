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

import type { PlanRef, WorkspaceFacts } from "../core/contracts.js";
import { chooseMode } from "../workspace/mode.js";

export type GraphState = "draft" | "confirmed";
export type DelegationMode = "auto" | "required" | "lead-only";

export interface GraphNode {
  id: string;
  title: string;
  role: string;
  instruction: string;
  inputs: string[];
  outputs: string[];
  requiredCapabilities: string[];
  workspacePolicy: string;
  permissionProfile: string;
  acceptance: string[];
  /** 可读取的工作区相对范围。 */
  readScopes: string[];
  /** 可写入的工作区相对范围；只读节点为空。 */
  writeScopes: string[];
  /** 范围内仍需逐次审批的命令。 */
  approvalOperations: string[];
  /**
   * 允许在写范围内申请逐次审批的文件操作（与命令审批清单分开）。
   * 缺省按旧语义（false）：只有 approvalOperations 非空才提供批准。
   */
  allowFileApproval?: boolean;
  /** 宿主分配的私有临时目录（相对尝试临时根）。 */
  tempDir: string;
  owner?: string | null;
  needsConfirmation?: string[];
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: "depends_on" | "provides";
}

export type TemplateName = "single-edit" | "literature" | "change-and-verify";

export interface PlanQuestionOption {
  id: string;
  label: string;
  impact?: string;
}

export interface PlanQuestion {
  id: string;
  text: string;
  /** 空数组表示开放题（用户自由回答）。 */
  options: PlanQuestionOption[];
  recommendedOptionId?: string | null;
  recommendationReason?: string | null;
}

export interface PlanCandidate {
  id: string;
  label: string;
  summary?: string;
  impact?: string;
  recommended?: boolean;
  reason?: string;
}

export interface PlanAnswer {
  questionId: string;
  optionId?: string | null;
  text?: string | null;
}

/** Lead 规划失败的结构化分类（`leadError` 仍是可读字符串，保留兼容）。 */
export type LeadErrorKind =
  | "no_proposal"       // 规划会话未完成/超时，或没有返回可解析的结构化提案
  | "invalid_proposal"  // 返回了 JSON，但提案形状/唯一性/引用校验失败
  | "validation_failed" // 提案结构可解析，但宿主对整图/约束的校验拒绝
  | "planning_failed";  // 规划会话运行本身异常（端口/网络/权限等）

export interface PlanPreview {
  mode: string;
  nodeCount: number;
  reasons: string[];
  requiresConfirmation: boolean;
  /** 旧字符串澄清列表：由 questions[].text 派生，保留兼容读取。 */
  clarifications: string[];
  questions: PlanQuestion[];
  candidates?: PlanCandidate[];
  recommendedCandidateId?: string | null;
  recommendationReason?: string | null;
  source?: "lead" | "fixture" | "template" | "fallback";
  leadError?: string;
  leadErrorKind?: LeadErrorKind;
}

export interface PlanningContext {
  goal: string;
  template?: "single-edit" | "literature" | "change-and-verify" | "auto";
  businessGoal?: string;
  explicitFileMode?: "files" | "git";
  workspace: { root: string; hasGit: boolean; gitState?: string };
  constraints: Record<string, string>;
  preferences: {
    filePolicy: "auto" | "files" | "git";
    delegation?: DelegationMode;
    memberInput?: boolean;
    concurrency?: number;
  };
  availableAgents: Array<{
    role: "lead" | "member";
    agentId: string;
    product: string;
    version: string | null;
    model: string | null;
    capabilities: string[];
  }>;
  previousAnswers: PlanAnswer[];
  draft: {
    graphId: string;
    revision: number;
    objective: string;
    mode: string;
    delegation: TaskGraph["delegation"];
    nodes: Array<{
      id: string;
      title: string;
      role: string;
      readScopes: string[];
      writeScopes: string[];
      acceptance: string[];
      outputs: string[];
    }>;
    template?: TemplateName;
  };
}

export interface PlanProposal {
  objective?: string;
  template?: TemplateName | "auto";
  mode?: string;
  questions?: PlanQuestion[];
  candidates?: PlanCandidate[];
  recommendedCandidateId?: string | null;
  recommendationReason?: string | null;
  delegation?: {
    mode: DelegationMode;
    minimumWorkers?: number;
    workerNodes?: string[];
    distinctOwners?: string[][];
    reason?: string;
  };
  nodes?: Array<Record<string, unknown>>;
  reasons?: string[];
  requiresConfirmation?: boolean;
  clarifications?: string[];
}

export interface LeadPlanningRequest {
  context: PlanningContext;
  draft: TaskGraph;
  answers: PlanAnswer[];
  phase: "initial" | "replan";
}

export type LeadPlanner = (
  request: LeadPlanningRequest,
) => Promise<PlanProposal | string>;

export interface PlanSessionState {
  sessionId: string;
  source: "lead" | "fixture" | "template" | "fallback";
  leadConfigId?: string | null;
  context: PlanningContext;
  answers: PlanAnswer[];
  leadError?: string;
  leadErrorKind?: LeadErrorKind;
}

export interface TaskGraph {
  graphId: string;
  revision: number;
  objective: string;
  workspace: { root: string; mode: "git" | "files" | "plain" };
  constraints: Record<string, string>;
  routing: { mode: "auto" | "fixed"; pool: string };
  delegation: {
    mode: DelegationMode;
    minimumWorkers: number;
    workerNodes: string[];
    distinctOwners: string[][];
  };
  nodes: GraphNode[];
  edges: GraphEdge[];
  finalAcceptance: { mode: "user" | "auto"; requiredEvidence: string[] };
  state: GraphState;
  hash: string | null;
  /** 草稿阶段已确定、确认时必须处理的阻塞项。 */
  blockers?: Issue[];
  /** 生成草稿时给出的解释与确认提示（B6/P1）；确认哈希不包含它。 */
  preview?: PlanPreview;
  /** 规划会话元数据（P1）；确认哈希不包含它。 */
  planning?: PlanSessionState;
  /** 该草稿来自哪个模板（P1）。 */
  template?: TemplateName;
  /** 用户目标或规划要求独立复核（B6）：约束不能被 lead-only 抹掉。 */
  requiresIndependentReview?: boolean;
}

export interface Issue {
  code: string;
  severity: "error" | "warning";
  message: string;
  nodeId?: string;
  path?: string;
}

export interface GoalInput {
  text: string;
  template?: "single-edit" | "literature" | "change-and-verify" | "auto";
  deliverables?: string[];
  activity?: "retrieve" | "answer" | "small-change" | "implement" | "publish";
  /** 仅表示文件/Git 管理方式；业务目标（预览/移动等）用 businessGoal。 */
  explicitFileMode?: "files" | "git";
  /** 用户业务目标提示（例如 preview / move），不与文件管理方式混用。 */
  businessGoal?: string;
  leadClaimsSolo?: boolean;
  leadRefused?: boolean;
  requireIndependentReview?: boolean;
}

export interface PlanPreferences {
  filePolicy: "auto" | "files" | "git";
  delegation?: DelegationMode;
}

export interface Draft {
  graph: TaskGraph;
  issues: Issue[];
  preview: PlanPreview;
}

export class GraphError extends Error {
  readonly issues: Issue[];

  constructor(issues: Issue[]) {
    super(`task graph has ${issues.filter((issue) => issue.severity === "error").length} error(s)`);
    this.name = "GraphError";
    this.issues = issues;
  }
}

const templateDir = (): string => {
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
    } catch {
      return false;
    }
  });
  if (!found) throw new Error("planning templates not found");
  return found;
};

const loadTemplate = (name: string): TaskGraph => {
  const text = readFileSync(path.join(templateDir(), `${name}.json`), "utf8");
  return JSON.parse(text) as TaskGraph;
};

const chooseTemplate = (goal: GoalInput): string => {
  if (goal.template && goal.template !== "auto") return goal.template;
  const text = goal.text;
  if (/论文|文献|综述/.test(text)) return "literature";
  if (
    /CSV|导出|实现|复核|审查|独立(?:复核|验收)|验收|转换|新增|增加|改造/.test(text)
  ) {
    return "change-and-verify";
  }
  return "single-edit";
};

const wantsIndependentReview = (goal: GoalInput): boolean =>
  goal.requireIndependentReview === true ||
  /独立(?:复核|验收|审查)|independent (?:review|verification)/i.test(goal.text);

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const scopePathIsSafe = (value: string): boolean => {
  const normalized = value.replace(/\\/g, "/");
  if (!normalized || normalized.trim() !== normalized) return false;
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return false;
  return !normalized.split("/").some((part) => part === "..");
};

export const isReadOnlyNode = (node: GraphNode): boolean =>
  /read-only|readonly|read-with/i.test(node.workspacePolicy) ||
  /read-only|readonly|read-with/i.test(node.permissionProfile);

const requiresApproval = (node: GraphNode): boolean =>
  /approval|approved/i.test(node.permissionProfile);

export function validateGraph(graph: TaskGraph): Issue[] {
  const issues: Issue[] = [];
  const nodeById = new Map<string, GraphNode>();

  for (const node of graph.nodes) {
    if (!node.id || nodeById.has(node.id)) {
      issues.push({
        code: "DUPLICATE_NODE_ID",
        severity: "error",
        message: `duplicate or empty node id: ${node.id}`,
        nodeId: node.id,
      });
    } else {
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
    ] as const) {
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
    if (
      !isReadOnlyNode(node) &&
      (node.writeScopes?.length ?? 0) === 0
    ) {
      issues.push({
        code: "UNSCOPED_WRITE",
        severity: "error",
        message: `write-capable node ${node.id} has no writable scope`,
        nodeId: node.id,
      });
    }
    if (
      requiresApproval(node) &&
      (node.approvalOperations?.length ?? 0) === 0
    ) {
      issues.push({
        code: "MISSING_APPROVAL_OPERATIONS",
        severity: "error",
        message: `node ${node.id} requires per-use approval but lists no operations`,
        nodeId: node.id,
      });
    }
    if (
      node.allowFileApproval !== undefined &&
      typeof node.allowFileApproval !== "boolean"
    ) {
      issues.push({
        code: "MALFORMED_ALLOW_FILE_APPROVAL",
        severity: "error",
        message: `node ${node.id} allowFileApproval must be a boolean`,
        nodeId: node.id,
      });
    }
    if (
      typeof node.tempDir !== "string" ||
      !scopePathIsSafe(node.tempDir) ||
      !/^(tmp|temp)\//.test(node.tempDir.replace(/\\/g, "/"))
    ) {
      issues.push({
        code: "MALFORMED_TEMP_DIR",
        severity: "error",
        message: `node ${node.id} needs a safe tmp/ directory`,
        nodeId: node.id,
      });
    }
  }

  const tempDirs = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (typeof node.tempDir !== "string") continue;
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
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const adjacency = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const list = adjacency.get(edge.from) ?? [];
    list.push(edge.to);
    adjacency.set(edge.from, list);
  }
  const visit = (nodeId: string, stack: string[]): void => {
    if (visiting.has(nodeId)) {
      issues.push({
        code: "CYCLE",
        severity: "error",
        message: `dependency cycle: ${[...stack, nodeId].join(" -> ")}`,
        nodeId,
      });
      return;
    }
    if (visited.has(nodeId)) return;
    visiting.add(nodeId);
    for (const next of adjacency.get(nodeId) ?? []) {
      visit(next, [...stack, nodeId]);
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
  };
  for (const node of graph.nodes) visit(node.id, []);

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
    if (
      leftNode?.owner &&
      rightNode?.owner &&
      leftNode.owner === rightNode.owner
    ) {
      issues.push({
        code: "DISTINCT_OWNER_VIOLATION",
        severity: "error",
        message: `${left} and ${right} must have different owners`,
      });
    }
  }

  // 要求独立复核的连接：作者与复核者必须同时在图里，且列入不同属主约束。
  if (graph.requiresIndependentReview) {
    const verification = graph.nodes.find((node) => node.role === "verification");
    const authors = graph.nodes.filter(
      (node) =>
        node.role === "implementation" ||
        node.role === "test-author",
    );
    const covered =
      verification &&
      authors.length > 0 &&
      authors.every((author) =>
        graph.delegation.distinctOwners.some(
          (pair) =>
            pair.includes(author.id) && pair.includes(verification.id),
        ),
      );
    if (!covered) {
      issues.push({
        code: "MISSING_INDEPENDENT_REVIEW",
        severity: "error",
        message: "independent review requires an author and a distinct verifier",
      });
    }
  }

  return issues;
}

const stableHash = (graph: TaskGraph): string => {
  const copy = clone(graph);
  copy.hash = null;
  copy.state = "draft";
  delete copy.preview;
  delete copy.planning;
  return createHash("sha256").update(JSON.stringify(copy)).digest("hex");
};

export function draftPlan(
  goal: GoalInput,
  facts: WorkspaceFacts,
  preferences: PlanPreferences,
): Draft {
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
  graph.template = templateName as TemplateName;

  const issues: Issue[] = [];
  const clarifications: string[] = [];

  const independent = wantsIndependentReview(goal);
  const templateMode = graph.delegation.mode;
  const requested = preferences.delegation;
  let delegationMode = templateMode;
  if (requested === "lead-only") {
    delegationMode = "lead-only";
  } else if (requested === "required") {
    delegationMode = "required";
  } else if (requested === "auto" || requested === undefined) {
    // 项目默认 auto 不应把模板要求的必需岗位（或用户要求的独立复核）抹掉。
    delegationMode =
      independent || templateMode === "required" ? "required" : templateMode;
  }
  graph.delegation.mode = delegationMode;
  if (independent) graph.requiresIndependentReview = true;
  if (delegationMode === "required") {
    const nonLead = graph.nodes.filter((node) => node.role !== "lead");
    if (graph.delegation.workerNodes.length === 0) {
      graph.delegation.workerNodes = nonLead.map((node) => node.id);
    }
    graph.delegation.minimumWorkers = Math.max(
      1,
      Math.min(
        graph.delegation.minimumWorkers || 1,
        graph.delegation.workerNodes.length,
      ),
    );
  } else if (delegationMode === "lead-only" && (independent || templateMode === "required")) {
    issues.push({
      code: "INDEPENDENT_REVIEW_CONFLICT",
      severity: "error",
      message:
        "lead-only conflicts with the independent review required by this task; keep a distinct author and verifier",
    });
  }

  // 实现与独立复核同时存在时，Lead 自报“我能全做”不能抹掉必需岗位。
  if (goal.leadClaimsSolo && (delegationMode === "required" || independent)) {
    issues.push({
      code: "LEAD_SOLO_CONFLICT",
      severity: "error",
      message:
        "graph requires independent delivery; Lead cannot downgrade it to solo",
    });
  }
  if (independent) {
    const verification = graph.nodes.find((node) => node.role === "verification");
    const authors = graph.nodes.filter(
      (node) => node.role === "implementation" || node.role === "test-author",
    );
    if (!verification || authors.length === 0) {
      issues.push({
        code: "MISSING_INDEPENDENT_REVIEW",
        severity: "error",
        message: "independent review requires an author and a verifier",
      });
    } else {
      for (const author of authors) {
        if (
          !graph.delegation.distinctOwners.some(
            (pair) =>
              pair.includes(author.id) && pair.includes(verification.id),
          )
        ) {
          graph.delegation.distinctOwners.push([author.id, verification.id]);
        }
      }
    }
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
      allowFileApproval: false,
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
  const modeProposal = chooseMode(
    facts,
    {
      activity: goal.activity ?? "implement",
      deliverables: ["files"],
      ...(goal.explicitFileMode ? { fileManagement: goal.explicitFileMode } : {}),
      ...(goal.requireIndependentReview || goal.leadClaimsSolo
        ? { overlappingWrites: true }
        : {}),
    },
    { filePolicy: preferences.filePolicy },
  );

  const questions: PlanQuestion[] = [];
  const preview: PlanPreview = {
    mode: modeProposal.mode,
    nodeCount: graph.nodes.length,
    reasons: [...modeProposal.reasons, ...issues.map((issue) => issue.message)],
    requiresConfirmation:
      issues.some((issue) => issue.severity === "error") ||
      graph.delegation.mode === "required" ||
      // 客户端不兼容的仓库必须由用户改选经核实的客户端才能继续。
      modeProposal.requiresConfirmation,
    clarifications: [...clarifications],
    questions,
    candidates: [],
    recommendedCandidateId: null,
    recommendationReason: null,
    source: "template",
  };
  graph.preview = preview;
  return { graph, issues, preview };
}

export function confirm(graph: TaskGraph, expectedRevision: number): PlanRef {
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
  if (errors.length > 0) throw new GraphError(errors);
  graph.state = "confirmed";
  graph.blockers = [];
  graph.hash = stableHash(graph);
  return { graphId: graph.graphId, revision: graph.revision, hash: graph.hash };
}
