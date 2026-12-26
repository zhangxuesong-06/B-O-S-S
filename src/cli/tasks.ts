/** 任务命令（T14）。 */

import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { RequestRef, Route, RuntimeSession } from "../core/contracts.js";
import { requestKey } from "../core/validate.js";
import { LiveBudget, loadLiveProfiles } from "../app/live-budget.js";
import { attemptRouteFor, runGraphTeam } from "../app/graph-team.js";
import { AttemptPendingTracker } from "../app/pending-attempts.js";
import {
  configFor,
  runSoloAgent,
  renderSoloView,
  saveSoloView,
  waitForSoloDecision,
  type SelectedAgent,
  type SoloPending,
} from "../app/solo-run.js";
import {
  probePermissionNative,
  type PermissionProbeOptions,
  type PermissionProbeResult,
} from "../app/capability-probe.js";
import {
  hasVerifiedCapability,
  hasVerifiedCapabilityFor,
  loadCapabilityAssessments,
  recordCapabilityEvidence,
} from "../backend/capability-evidence.js";
import {
  runLiveTeam,
  runScriptedTeam,
  type TeamRunDecisions,
  type TeamRunPending,
  type TeamRunResult,
} from "../app/team-run.js";
import { openStore } from "../store/sqlite.js";
import { detectGitCandidates } from "../workspace/git-client.js";
import { inspectWorkspace } from "../workspace/inspect.js";
import {
  applySoloChanges,
  previewSoloChanges,
  type SoloPreview,
} from "../workspace/solo-delivery.js";
import {
  artifactsFromPreview,
  previewArtifact,
} from "../workspace/artifact-preview.js";
import type { ViewState } from "../ui/transcript.js";
import {
  confirm,
  draftPlan,
  isReadOnlyNode,
  validateGraph,
  type GraphNode,
  type Issue,
  type LeadErrorKind,
  type LeadPlanner,
  type LeadPlanningRequest,
  type PlanAnswer,
  type PlanCandidate,
  type PlanPreview,
  type PlanProposal,
  type PlanQuestion,
  type PlanningContext,
  type TaskGraph,
} from "../planning/graph.js";
import {
  PlanValidationError,
  applyAnswersLocally,
  applyProposal,
  parsePlanProposal,
  validateAnswers,
} from "../planning/proposal.js";
import type {
  ProjectState,
  ProjectRunState,
  RunNodeBinding,
} from "./settings.js";

/**
 * 运行启动时绑定的节点策略（读模型据此投影授权，不按角色名猜）。
 *
 * `single-edit` 的节点角色是 `lead`、策略却是 `workspace-write` 且有写范围；
 * 只按角色把 Lead 当只读会让它的权限投影成只读（并要求不了文件审批）。
 * 有效只读看节点策略：`permissionProfile`/`workspacePolicy` 是只读，或没有
 * 可写范围。
 */
const bindNode = (
  node: GraphNode,
  paneId: string,
  configId: string,
  attemptId: string,
  sessionId: string,
): RunNodeBinding => {
  const readScopes = [...(node.readScopes ?? ["."])];
  const writeScopes = [...(node.writeScopes ?? ["."])];
  const readOnly = isReadOnlyNode(node) || writeScopes.length === 0;
  return {
    nodeId: node.id,
    paneId,
    configId,
    attemptId,
    sessionId,
    permissionProfile:
      node.permissionProfile ?? (readOnly ? "readonly" : "workspace-write"),
    readOnly,
    allowMemberInput: !readOnly,
    allowAnswer: true,
    allowFileApproval: node.allowFileApproval === true,
    approvalOperations: [...(node.approvalOperations ?? [])],
    readScopes,
    writeScopes,
  };
};
import { saveProjectState } from "./settings.js";

export interface TaskSummary {
  graphId: string;
  revision: number;
  state: string;
  objective: string;
  nodeCount: number;
  /**
   * 草稿阶段已确定的阻塞项。
   *
   * 这个字段名历史上装的是 `graph.blockers`，与"整张图的校验结果"不是一回事。
   * 为了不改既有调用方的行为，`issues` 保持原含义（仍是 blockers），另加
   * `blockers` 与 `validation` 把话说清。判断"图有没有问题"应读 `validation`。
   */
  issues: Issue[];
  /** 草稿阻塞项，与 `issues` 同值；新调用方读这个。 */
  blockers: Issue[];
  /** 后端对整张图的校验结果；与 `validateTask` 一致。 */
  validation: Issue[];
  preview: {
    mode: string;
    nodeCount: number;
    requiresConfirmation: boolean;
    clarifications: string[];
    reasons: string[];
    questions: PlanQuestion[];
    candidates?: PlanCandidate[];
    recommendedCandidateId?: string | null;
    recommendationReason?: string | null;
    source?: PlanPreview["source"];
    leadError?: string;
    leadErrorKind?: LeadErrorKind;
  };
}

const graphFor = (state: ProjectState, graphId: string): TaskGraph => {
  const graph = state.graphs[graphId];
  if (!graph) throw new Error(`unknown graph: ${graphId}`);
  return graph;
};

const summaryOf = (graph: TaskGraph): TaskSummary => {
  const savedPreview = graph.preview;
  return {
    graphId: graph.graphId,
    revision: graph.revision,
    state: graph.state,
    objective: graph.objective,
    nodeCount: graph.nodes.length,
    // `issues` 保持原含义（blockers），不改变既有调用方的行为。
    issues: graph.blockers ?? [],
    blockers: graph.blockers ?? [],
    // 校验结果现算：它是"这张图有没有问题"的唯一诚实来源。
    validation: validateGraph(graph),
    preview: {
      mode: savedPreview?.mode ?? graph.workspace.mode,
      nodeCount: savedPreview?.nodeCount ?? graph.nodes.length,
      requiresConfirmation:
        savedPreview?.requiresConfirmation ?? graph.state !== "confirmed",
      clarifications: [...(savedPreview?.clarifications ?? [])],
      reasons: [...(savedPreview?.reasons ?? [])],
      questions: (savedPreview?.questions ?? []).map((question) => ({
        ...question,
        options: question.options.map((option) => ({ ...option })),
      })),
      ...(savedPreview?.candidates !== undefined
        ? { candidates: savedPreview.candidates.map((candidate) => ({ ...candidate })) }
        : {}),
      recommendedCandidateId: savedPreview?.recommendedCandidateId ?? null,
      recommendationReason: savedPreview?.recommendationReason ?? null,
      source: savedPreview?.source ?? "template",
      ...(savedPreview?.leadError ? { leadError: savedPreview.leadError } : {}),
      ...(savedPreview?.leadErrorKind ? { leadErrorKind: savedPreview.leadErrorKind } : {}),
    },
  };
};

/** 为 Lead 规划会话收集当前项目上下文（不读取/不发送凭据）。 */
async function buildPlanningContext(
  state: ProjectState,
  graph: TaskGraph,
  goal: string,
  options: {
    template?: PlanningContext["template"];
    businessGoal?: string;
    explicitFileMode?: "files" | "git";
    previousAnswers?: PlanAnswer[];
  } = {},
): Promise<PlanningContext> {
  const assessments = await loadCapabilityAssessments(state).catch(() => []);
  const agents: PlanningContext["availableAgents"] = [];
  const addAgent = (role: "lead" | "member", agent: SelectedAgent | null | undefined) => {
    if (!agent) return;
    const configId = configFor(agent).id;
    const caps =
      assessments.find((item) => item.configId === configId)?.capabilities ?? {};
    agents.push({
      role,
      agentId: agent.candidateId,
      product: agent.product,
      version: agent.version,
      model: agent.requestedModel ?? null,
      capabilities: Object.entries(caps)
        .filter(([, evidence]) => evidence?.state === "verified")
        .map(([name]) => name),
    });
  };
  addAgent("lead", state.leadAgent ?? (graph.nodes.length === 1 ? state.agent : null));
  addAgent("member", state.agent);
  return {
    goal,
    ...(options.template ? { template: options.template } : {}),
    ...(options.businessGoal ? { businessGoal: options.businessGoal } : {}),
    ...(options.explicitFileMode ? { explicitFileMode: options.explicitFileMode } : {}),
    workspace: {
      root: graph.workspace.root,
      hasGit: graph.workspace.mode === "git",
    },
    constraints: { ...graph.constraints },
    preferences: {
      filePolicy: state.settings.filePolicy,
      delegation: state.settings.delegation,
      memberInput: state.settings.memberInput,
      concurrency: state.settings.concurrency,
    },
    availableAgents: agents,
    previousAnswers: options.previousAnswers ?? [],
    draft: {
      graphId: graph.graphId,
      revision: graph.revision,
      objective: graph.objective,
      mode: graph.preview?.mode ?? graph.workspace.mode,
      delegation: {
        ...graph.delegation,
        workerNodes: [...graph.delegation.workerNodes],
        distinctOwners: graph.delegation.distinctOwners.map((pair) => [...pair]),
      },
      nodes: graph.nodes.map((node) => ({
        id: node.id,
        title: node.title,
        role: node.role,
        readScopes: [...node.readScopes],
        writeScopes: [...(node.writeScopes ?? [])],
        acceptance: [...node.acceptance],
        outputs: [...node.outputs],
      })),
      ...(graph.template ? { template: graph.template } : {}),
    },
  };
}

/**
 * Lead 规划提示词：要求只输出结构化提案 JSON，不允许调用工具或修改文件。
 * 宿主只接受可校验的结构化提案；展示文本/终端按键不能充当操作。
 */
export const leadPlanningPrompt = (request: LeadPlanningRequest): string => {
  const { context, answers, phase, draft } = request;
  return [
    "你是 B-O-S-S 的任务规划 Lead。只做受限规划，不执行任务、不调用任何工具、不修改任何文件。",
    "只输出一个 JSON 对象（不要 markdown、不要解释文字）。结构：",
    '{"objective":"...","template":"single-edit|literature|change-and-verify|auto",',
    ' "questions":[{"id":"q1","text":"...","options":[{"id":"opt1","label":"...","impact":"..."}],"recommendedOptionId":"opt1","recommendationReason":"..."}],',
    ' "candidates":[{"id":"c1","label":"...","summary":"...","impact":"...","recommended":true,"reason":"..."}],',
    ' "recommendedCandidateId":"c1","recommendationReason":"...",',
    ' "delegation":{"mode":"auto|required|lead-only","minimumWorkers":1,"workerNodes":["..."],"reason":"..."},',
    ' "nodes":[{"id":"...","title":"...","role":"analysis|implementation|test-author|verification|lead","instruction":"...","inputs":[],"outputs":[],"requiredCapabilities":[],"workspacePolicy":"read-only|files","permissionProfile":"readonly|workspace-write","acceptance":["..."],"readScopes":["."],"writeScopes":[],"approvalOperations":[],"allowFileApproval":false,"tempDir":"tmp/..."}],',
    ' "reasons":["..."],"requiresConfirmation":true}',
    "规则：明确简单的小任务可以没有任何问题（questions 为空数组），也可由单个合格会话完成。",
    "只有会改变成果、权限或大量返工的不确定点才提问；每题 options 可为空表示开放题，必须给稳定唯一的 id；recommendedOptionId 只能引用本题选项；不要为了提问而提问。",
    "candidates 仅用于说明考虑过的方案与推荐取舍，不能直接驱动执行；若不同候选会导致不同的交付物、权限、分工或验收，必须把该选择写成 questions 中一道带 options 的问题，由用户回答后重新规划出图；无需用户选择时按提案已给出的 nodes/delegation 执行。",
    "请针对当前任务提出候选方案及取舍，并给出推荐方案与理由。真实任务：",
    `用户原话: ${context.goal}`,
    `规划阶段: ${phase}`,
    `当前草稿目标: ${context.draft.objective}`,
    `业务目标/文件管理: ${context.businessGoal ?? "(未指定)"} / ${context.explicitFileMode ?? "(未指定)"}`,
    `工作区: ${context.workspace.root} (git=${context.workspace.hasGit})`,
    `硬约束: ${JSON.stringify(context.constraints)}`,
    `偏好: ${JSON.stringify(context.preferences)}`,
    `可用 Agent: ${JSON.stringify(context.availableAgents)}`,
    `之前的回答: ${JSON.stringify(answers)}`,
    `当前节点: ${JSON.stringify(draft.nodes.map((node) => ({ id: node.id, role: node.role, readScopes: node.readScopes, writeScopes: node.writeScopes, acceptance: node.acceptance, outputs: node.outputs })))}`,
  ].join("\n");
};

/** 通过真实运行时端口让选定的 Lead 做一次受限规划（只读副本，无工具操作）。 */
async function runRuntimeLeadPlanning(
  state: ProjectState,
  leadAgent: SelectedAgent,
  request: LeadPlanningRequest,
  options: {
    portFactory?: Parameters<typeof runSoloAgent>[0]["portFactory"];
    planningTimeoutMs?: number;
  },
): Promise<PlanProposal> {
  const runRoot = path.join(
    state.dataDir,
    "planning",
    request.context.draft.graphId,
    `${request.phase}-${randomUUID()}`,
  );
  await mkdir(runRoot, { recursive: true });
  try {
    const result = await runSoloAgent({
      root: state.root,
      runRoot,
      agent: leadAgent,
      goal: "受限任务规划（只输出结构化提案 JSON）",
      instruction: leadPlanningPrompt(request),
      nodeId: "planning",
      role: "lead",
      projectId: state.projectId,
      runId: `plan_${request.context.draft.graphId}`,
      attemptId: `att_plan_${randomUUID()}`,
      sessionId: `sess_plan_${randomUUID()}`,
      readScopes: ["."],
      writeScopes: [],
      approvalOperations: [],
      allowFileApproval: false,
      permissionCapabilityVerified: true,
      decide: async () => "deny",
      timeoutMs: options.planningTimeoutMs ?? 60_000,
      ...(options.portFactory ? { portFactory: options.portFactory } : {}),
    });
    if (result.status !== "completed") {
      throw new Error(
        `Lead planning did not complete: ${result.status}${result.reason ? ` (${result.reason})` : ""}`,
      );
    }
    return parsePlanProposal(result.finalText);
  } finally {
    await rm(runRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 识别一批编辑是否扩大了权限范围（供预览 reasons 提示需要重新确认）。 */
function permissionExpanded(before: TaskGraph, after: TaskGraph): boolean {
  const old = new Map(before.nodes.map((node) => [node.id, node]));
  for (const node of after.nodes) {
    const previous = old.get(node.id);
    if (!previous) {
      if ((node.writeScopes?.length ?? 0) > 0 || !isReadOnlyNode(node)) return true;
      continue;
    }
    const beforeScopes = new Set(previous.writeScopes ?? []);
    if ((node.writeScopes ?? []).some((scope) => !beforeScopes.has(scope))) return true;
    if (node.allowFileApproval === true && previous.allowFileApproval !== true) return true;
    const beforeOps = new Set(previous.approvalOperations ?? []);
    if ((node.approvalOperations ?? []).some((op) => !beforeOps.has(op))) return true;
    if (isReadOnlyNode(previous) && !isReadOnlyNode(node)) return true;
  }
  return false;
}

const LEAD_ERROR_KINDS: readonly LeadErrorKind[] = [
  "no_proposal",
  "invalid_proposal",
  "validation_failed",
  "planning_failed",
];

/** 把 Lead 规划异常归为可区分的四类；`leadError` 文本仍完整保留。 */
const leadErrorKindOf = (error: unknown): LeadErrorKind => {
  const record =
    error !== null && typeof error === "object"
      ? (error as { code?: unknown; leadErrorKind?: unknown })
      : null;
  if (
    record &&
    typeof record.leadErrorKind === "string" &&
    LEAD_ERROR_KINDS.includes(record.leadErrorKind as LeadErrorKind)
  ) {
    return record.leadErrorKind as LeadErrorKind;
  }
  const code = record && typeof record.code === "string" ? record.code : "";
  const message = error instanceof Error ? error.message : String(error);
  if (
    /Lead returned no JSON proposal|Lead planning did not complete/i.test(message)
  ) {
    return "no_proposal";
  }
  if (code === "ERR_PLAN_REJECTED") return "validation_failed";
  if (code === "ERR_PLAN_PROPOSAL_INVALID") return "invalid_proposal";
  return "planning_failed";
};

function fallbackPreview(
  graph: TaskGraph,
  source: PlanPreview["source"],
  leadError?: string,
  leadErrorKind?: LeadErrorKind,
): PlanPreview {
  const base = graph.preview ?? {
    mode: graph.workspace.mode,
    nodeCount: graph.nodes.length,
    reasons: [],
    requiresConfirmation: true,
    clarifications: [],
    questions: [],
  };
  return {
    ...base,
    nodeCount: graph.nodes.length,
    source,
    ...(leadError ? { leadError } : {}),
    ...(leadErrorKind ? { leadErrorKind } : {}),
  };
}

export interface TaskPlanningOptions {
  delegation?: "auto" | "required" | "lead-only";
  businessGoal?: string;
  planner?: LeadPlanner;
  plannerSource?: PlanPreview["source"];
  portFactory?: Parameters<typeof runSoloAgent>[0]["portFactory"];
  planningTimeoutMs?: number;
}

export async function createTask(
  state: ProjectState,
  template: "single-edit" | "literature" | "change-and-verify" | "auto",
  goal: string,
  options: TaskPlanningOptions = {},
): Promise<TaskSummary> {
  const facts = await inspectWorkspace(state.root, {
    gitCandidates: detectGitCandidates(),
  });
  const draft = draftPlan(
    {
      text: goal,
      template,
      ...(options.businessGoal ? { businessGoal: options.businessGoal } : {}),
    },
    facts,
    {
      filePolicy: state.settings.filePolicy,
      delegation: options.delegation ?? state.settings.delegation,
    },
  );
  let graph = draft.graph;
  const context = await buildPlanningContext(state, graph, goal, {
    template,
    ...(options.businessGoal ? { businessGoal: options.businessGoal } : {}),
  });
  const sessionId = `plan_${randomUUID()}`;
  const leadAgent = state.leadAgent ?? state.agent ?? null;
  let source: PlanPreview["source"] = "template";
  let leadError: string | undefined;
  let leadErrorKind: LeadErrorKind | undefined;
  const planner: LeadPlanner | undefined =
    options.planner ??
    (leadAgent
      ? (request) =>
          runRuntimeLeadPlanning(state, leadAgent, request, {
            ...(options.portFactory ? { portFactory: options.portFactory } : {}),
            ...(options.planningTimeoutMs !== undefined
              ? { planningTimeoutMs: options.planningTimeoutMs }
              : {}),
          })
      : undefined);
  if (planner) {
    const plannerSource = options.plannerSource ?? (options.planner ? "fixture" : "lead");
    try {
      const raw = await planner({
        context,
        draft: graph,
        answers: [],
        phase: "initial",
      });
      const proposal = parsePlanProposal(raw);
      graph = applyProposal(graph, proposal, { source: plannerSource });
      source = plannerSource;
    } catch (error) {
      source = "fallback";
      leadError = error instanceof Error ? error.message : String(error);
      leadErrorKind = leadErrorKindOf(error);
    }
  }
  graph.preview = fallbackPreview(graph, source, leadError, leadErrorKind);
  graph.planning = {
    sessionId,
    source,
    leadConfigId: leadAgent?.candidateId ?? null,
    context,
    answers: [],
    ...(leadError ? { leadError } : {}),
    ...(leadErrorKind ? { leadErrorKind } : {}),
  };
  state.graphs[graph.graphId] = graph;
  await saveProjectState(state);
  return summaryOf(graph);
}

export function showTask(state: ProjectState, graphId: string): TaskSummary {
  return summaryOf(graphFor(state, graphId));
}

export function validateTask(state: ProjectState, graphId: string): Issue[] {
  return validateGraph(graphFor(state, graphId));
}

export async function confirmTask(
  state: ProjectState,
  graphId: string,
  expectedRevision?: number,
): Promise<{ graphId: string; revision: number; hash: string }> {
  const graph = graphFor(state, graphId);
  // 调用者看到的是哪个版本，就必须在那个版本上确认。旧版本确认不能悄悄
  // 确认更新的图：用户看过的内容与他按下的"确认"必须指向同一份草稿。
  const revision = expectedRevision ?? graph.revision;
  if (graph.revision !== revision) {
    throw Object.assign(
      new Error(
        `task graph revision mismatch: caller expected revision ${revision}, current revision is ${graph.revision}; refresh the graph before confirming`,
      ),
      { serviceCode: "ERR_PLAN_REVISION_STALE" },
    );
  }
  const plan = confirm(graph, revision);
  await saveProjectState(state);
  return plan;
}

export interface DraftEditInput {
  graphId: string;
  revision: number;
  goal?: string;
  delegation?: "auto" | "required" | "lead-only";
  changes?: Array<{
    nodeId: string;
    readScopes?: string[];
    writeScopes?: string[];
    acceptance?: string[];
  }>;
  /** P1：回答绑定当前草稿版本仍待决的问题。 */
  answers?: PlanAnswer[];
}

/**
 * 修订草稿并生成新版本（B6/P1）。
 *
 * 只有草稿可以改；版本号必须匹配调用者看到的草稿。用户回答会先校验是否
 * 绑定当前仍待决的问题/选项，再送回原规划上下文由 Lead 修订（无规划器时
 * 本地清除已回答问题与阻塞，保留其余问题）。成功后 revision+1、清空 hash
 * 回到 draft；失败保持旧草稿不变，方便重试/换 Lead/继续编辑。
 */
export async function updateTask(
  state: ProjectState,
  edit: DraftEditInput,
  options: TaskPlanningOptions = {},
): Promise<TaskSummary> {
  const graph = graphFor(state, edit.graphId);
  if (graph.revision !== edit.revision) {
    throw Object.assign(
      new Error(
        `task graph revision mismatch: caller expected revision ${edit.revision}, current revision is ${graph.revision}; refresh before editing`,
      ),
      { serviceCode: "ERR_PLAN_REVISION_STALE" },
    );
  }
  if (graph.state !== "draft") {
    throw new Error(
      `task graph ${graph.graphId} is confirmed and immutable; create a new draft to revise it`,
    );
  }
  const changes = edit.changes ?? [];
  const hasAnswers = edit.answers !== undefined;
  if (
    edit.goal === undefined &&
    edit.delegation === undefined &&
    changes.length === 0 &&
    !hasAnswers
  ) {
    throw new Error(
      "task.update requires at least one change (goal, delegation, changes or answers)",
    );
  }
  // 先校验回答（过期版本/串题/未知选项/冲突重复）——失败不产生任何修改。
  const validatedAnswers: PlanAnswer[] = hasAnswers
    ? validateAnswers(graph, edit.answers)
    : [];

  let next = JSON.parse(JSON.stringify(graph)) as TaskGraph;
  if (edit.goal !== undefined) {
    next.objective = edit.goal.trim();
    if (!next.objective) throw new Error("task.update goal must be non-empty");
  }
  if (edit.delegation !== undefined) {
    if (edit.delegation === "lead-only") {
      if (next.requiresIndependentReview) {
        throw new Error(
          "task.update rejected: lead-only conflicts with the independent review required by this task; keep a distinct author and verifier (INDEPENDENT_REVIEW_CONFLICT)",
        );
      }
      next.delegation = {
        ...next.delegation,
        mode: "lead-only",
        minimumWorkers: 0,
        workerNodes: [],
        distinctOwners: [],
      };
      next.blockers = (next.blockers ?? []).filter(
        (issue) =>
          !["LEAD_SOLO_CONFLICT", "INDEPENDENT_REVIEW_CONFLICT", "MISSING_INDEPENDENT_REVIEW"].includes(
            issue.code,
          ),
      );
    } else if (edit.delegation === "required") {
      const nonLead = next.nodes.filter((node) => node.role !== "lead").map((node) => node.id);
      const workerNodes =
        next.delegation.workerNodes.length > 0
          ? next.delegation.workerNodes.filter((id) =>
              next.nodes.some((node) => node.id === id && node.role !== "lead"),
            )
          : nonLead;
      next.delegation = {
        ...next.delegation,
        mode: "required",
        workerNodes,
        minimumWorkers: Math.max(
          1,
          Math.min(next.delegation.minimumWorkers || 1, workerNodes.length || 1),
        ),
      };
      next.blockers = (next.blockers ?? []).filter(
        (issue) =>
          !["LEAD_SOLO_CONFLICT", "INDEPENDENT_REVIEW_CONFLICT", "MISSING_INDEPENDENT_REVIEW"].includes(
            issue.code,
          ),
      );
    } else {
      next.delegation = {
        ...next.delegation,
        mode: next.requiresIndependentReview ? "required" : "auto",
      };
    }
  }
  for (const change of changes) {
    const node = next.nodes.find((item) => item.id === change.nodeId);
    if (!node) throw new Error(`task.update rejected: unknown node ${change.nodeId}`);
    if (change.readScopes !== undefined) node.readScopes = [...change.readScopes];
    if (change.writeScopes !== undefined) node.writeScopes = [...change.writeScopes];
    if (change.acceptance !== undefined) node.acceptance = [...change.acceptance];
  }
  const baseValidation = validateGraph(next);
  const baseErrors = baseValidation.filter((issue) => issue.severity === "error");
  if (baseErrors.length > 0) {
    throw new Error(
      `task.update rejected: ${baseErrors
        .map((issue) => `${issue.code}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  if (next.requiresIndependentReview && next.delegation.mode === "lead-only") {
    throw new Error(
      "task.update rejected: lead-only conflicts with independent review (INDEPENDENT_REVIEW_CONFLICT)",
    );
  }

  const previousAnswers = graph.planning?.answers ?? [];
  const accumulatedAnswers = [...previousAnswers, ...validatedAnswers];
  const context: PlanningContext = graph.planning?.context
    ? {
        ...graph.planning.context,
        draft: {
          ...graph.planning.context.draft,
          revision: next.revision,
          objective: next.objective,
          delegation: {
            ...next.delegation,
            workerNodes: [...next.delegation.workerNodes],
            distinctOwners: next.delegation.distinctOwners.map((pair) => [...pair]),
          },
          nodes: next.nodes.map((node) => ({
            id: node.id,
            title: node.title,
            role: node.role,
            readScopes: [...node.readScopes],
            writeScopes: [...(node.writeScopes ?? [])],
            acceptance: [...node.acceptance],
            outputs: [...node.outputs],
          })),
        },
        previousAnswers: accumulatedAnswers,
      }
    : await buildPlanningContext(state, next, next.objective, {
        previousAnswers: accumulatedAnswers,
      });
  const leadAgent = state.leadAgent ?? state.agent ?? null;
  const planner: LeadPlanner | undefined =
    options.planner ??
    (leadAgent && (graph.planning?.source === "lead" || options.plannerSource !== undefined || options.planner)
      ? (request) =>
          runRuntimeLeadPlanning(state, leadAgent, request, {
            ...(options.portFactory ? { portFactory: options.portFactory } : {}),
            ...(options.planningTimeoutMs !== undefined
              ? { planningTimeoutMs: options.planningTimeoutMs }
              : {}),
          })
      : undefined);
  // 若被替换的 Lead/初始就是模板草稿但用户现在已选 Lead，也允许 replan。
  const activePlanner = planner;
  const shouldReplan =
    activePlanner !== undefined &&
    (validatedAnswers.length > 0 ||
      edit.goal !== undefined ||
      edit.delegation !== undefined ||
      changes.length > 0);
  let source: PlanPreview["source"] =
    graph.planning?.source ?? graph.preview?.source ?? "template";
  let replanReasons: string[] = [];
  if (shouldReplan && activePlanner) {
    const plannerSource = options.plannerSource ?? (options.planner ? "fixture" : "lead");
    try {
      const raw = await activePlanner({
        context,
        draft: next,
        answers: accumulatedAnswers,
        phase: "replan",
      });
      const proposal = parsePlanProposal(raw);
      next = applyProposal(next, proposal, {
        source: plannerSource,
        previousQuestions: graph.preview?.questions ?? [],
      });
      // 已回答的问题不能在修订后的提案里复活（即使 Lead 又原样返回）。
      const answeredIds = new Set(accumulatedAnswers.map((answer) => answer.questionId));
      if (next.preview?.questions?.some((question) => answeredIds.has(question.id))) {
        const remaining = next.preview.questions.filter(
          (question) => !answeredIds.has(question.id),
        );
        next.preview = {
          ...next.preview,
          questions: remaining,
          clarifications: remaining.map((question) => question.text),
        };
        next.blockers = (next.blockers ?? []).filter(
          (issue) =>
            !(
              issue.code === "PLAN_QUESTION_UNANSWERED" &&
              issue.path !== undefined &&
              answeredIds.has(issue.path)
            ),
        );
      }
      source = plannerSource;
      replanReasons = [...(next.preview?.reasons ?? [])];
    } catch (error) {
      const code =
        error !== null &&
        typeof error === "object" &&
        typeof (error as { code?: unknown }).code === "string" &&
        (error as { code: string }).code.startsWith("ERR_PLAN_")
          ? (error as { code: string }).code
          : "ERR_PLAN_REPLAN_FAILED";
      throw Object.assign(
        new Error(
          `Lead replanning failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
        { serviceCode: code },
      );
    }
  } else if (validatedAnswers.length > 0) {
    next = applyAnswersLocally(next, validatedAnswers, source);
  } else {
    // 纯宿主编辑（无 Lead 修订）：不再复制旧 preview 的 reasons/clarifications；
    // 若改了目标，旧问题不再适用，清掉待决问题与对应阻塞。
    if (edit.goal !== undefined) {
      next.blockers = (next.blockers ?? []).filter(
        (issue) => issue.code !== "PLAN_QUESTION_UNANSWERED",
      );
      if (next.preview) {
        next.preview = {
          ...next.preview,
          questions: [],
          clarifications: [],
        };
      }
    }
  }

  const finalValidation = validateGraph(next);
  const finalErrors = finalValidation.filter((issue) => issue.severity === "error");
  if (finalErrors.length > 0) {
    throw new Error(
      `task.update rejected: ${finalErrors
        .map((issue) => `${issue.code}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  next.revision = graph.revision + 1;
  next.state = "draft";
  next.hash = null;
  if (next.planning) {
    next.planning = {
      ...next.planning,
      source,
      context,
      answers: accumulatedAnswers,
    };
    delete next.planning.leadError;
    delete next.planning.leadErrorKind;
  } else {
    next.planning = {
      sessionId: `plan_${next.graphId}`,
      source,
      leadConfigId: leadAgent?.candidateId ?? null,
      context,
      answers: accumulatedAnswers,
    };
  }
  const basePreview = next.preview ?? fallbackPreview(next, source);
  const remainingQuestions = basePreview.questions ?? [];
  const expanded = permissionExpanded(graph, next);
  const reasons = [
    ...replanReasons,
    ...finalValidation
      .filter((issue) => issue.severity === "warning")
      .map((issue) => issue.message),
    ...(expanded ? ["权限范围变化，需要重新确认"] : []),
  ];
  next.preview = {
    ...basePreview,
    mode: basePreview.mode ?? graph.preview?.mode ?? graph.workspace.mode,
    nodeCount: next.nodes.length,
    reasons: [...new Set(reasons)],
    questions: remainingQuestions,
    clarifications: remainingQuestions.map((question) => question.text),
    requiresConfirmation: true,
    source,
    ...(basePreview.leadError ? { leadError: basePreview.leadError } : {}),
  };
  state.graphs[edit.graphId] = next;
  await saveProjectState(state);
  return summaryOf(next);
}

export interface RunTaskOptions {
  onStarted?: (run: ProjectRunState) => void | Promise<void>;
  onPending?: (pending: SoloPending[], route?: Route) => void | Promise<void>;
  /**
   * 节点状态变化。
   *
   * 只在多节点图运行时发生；单会话运行只有一个窗格，它的状态变化走
   * `onPending` 与运行自身的 status。后端据此发出 `node.status` 事件。
   */
  onNode?: (nodeId: string, status: string, attemptId?: string) => void | Promise<void>;
  /** 每次视图帧产生时回调（B4：服务据此发布窗格/条目事件）。 */
  onView?: (view: ViewState) => void | Promise<void>;
  /** 原生适配器会话启动/结束（P0 路线 A：宿主托管原生 TUI 窗格）。 */
  onSession?: (session: RuntimeSession) => void | Promise<void>;
  onSessionEnd?: (session: RuntimeSession) => void | Promise<void>;
  /** 活跃成员会话控制句柄（member.send / input.enable / revoke）。 */
  onMemberControl?: Parameters<typeof runSoloAgent>[0]["onMemberControl"];
  /**
   * 登记某个节点的中止控制器。
   *
   * `attempt.stop` 通过它让正在跑的那个节点收尾；`null` 表示该节点已结束。
   * 节点串行执行，所以任一时刻最多一个有效控制器。
   */
  onAbort?: (
    nodeId: string,
    controller: AbortController | null,
    attemptId?: string,
  ) => void;
  baseFrom?: string;
  seed?: {
    seedFiles: Array<{ relativePath: string; sourcePath: string }>;
    prerequisites: string[];
    prerequisiteHashes?: Record<string, string>;
  };
  /** 测试注入的许可往返探测（缺省 `probePermissionNative`）。 */
  permissionProbe?: (options: PermissionProbeOptions) => Promise<PermissionProbeResult>;
  /** 测试注入的写边界探测（缺省 `qualifyScope`）。 */
  scopeProbe?: Parameters<typeof runGraphTeam>[0]["scopeProbe"];
  /** 测试/集成注入的运行端口工厂；生产不传，按 Agent 配置实际创建。 */
  portFactory?: Parameters<typeof runSoloAgent>[0]["portFactory"];
}

/**
 * 从团队结果里摘出契约要的三项证据。
 *
 * `audit` 是异构记录（脚本化路径是小对象、现场路径是嵌套结构），`executions`
 * 可能缺席——缺席时按 0 计，但**不编造一个非零值**：0 的意思是"没有记录到
 * 执行许可"，与"确实一次都没执行"在脚本化拒绝路径上是同一件事。
 */
const teamEvidenceOf = (result: TeamRunResult): {
  askToolAnswer: string;
  userDecisionSource: string;
  executions: number;
} => {
  const audit = result.audit as { executions?: unknown };
  const executions =
    typeof audit?.executions === "number" && Number.isInteger(audit.executions) && audit.executions >= 0
      ? audit.executions
      : 0;
  return {
    askToolAnswer: result.askToolAnswer,
    userDecisionSource: result.userDecisionSource,
    executions,
  };
};

const pendingToRun = (
  pending: TeamRunPending,
): ProjectRunState["pendingRequests"] => [
  {
    request: pending.ask.ref,
    text: pending.ask.question,
    command: null,
  },
  {
    request: pending.permit.ref,
    text: "运行一次语法检查",
    command: pending.permit.command,
  },
];

const decisionFile = (dataDir: string, runId: string): string =>
  path.join(dataDir, "runs", runId, "decisions.json");

const externalRunRoot = (state: ProjectState, runId: string): string => {
  const root = path.resolve(state.root);
  const dataRoot = path.resolve(state.dataDir);
  const relative = path.relative(root, dataRoot);
  const dataInsideRoot =
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative));
  const base = dataInsideRoot
    ? path.join(path.dirname(root), ".boss-runs", state.projectId)
    : path.join(dataRoot, "runs");
  return path.join(base, runId);
};

/**
 * 等用户对一次团队运行的决定。
 *
 * 决定文件有两种写法：旧的扁平 `permit` / `answer`，以及按请求寻址的
 * `permits` / `answers`（键是 `requestKey`）。**写入方已经改成了后者**
 * （`decideRun` / `answerRun` 带引用时写 `permits[key]`），这里只读扁平形状
 * 就会永远等不到——实测团队运行一直停在 `awaiting_user`，决定写进去了却
 * 不生效。
 *
 * 所以两种都读：优先取一条尚未消费的按请求决定（取走后删除，避免被下一次
 * 请求复用），没有再退回扁平形状（旧调用方与既有测试走的仍是那条）。
 */
async function waitForDecisions(
  dataDir: string,
  runId: string,
  timeoutMs: number,
): Promise<TeamRunDecisions> {
  const file = decisionFile(dataDir, runId);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = JSON.parse(await readFile(file, "utf8")) as {
        permit?: "approve" | "deny";
        answer?: string;
        permits?: Record<string, "approve" | "deny">;
        answers?: Record<string, string>;
      };
      const permits = { ...(value.permits ?? {}) };
      const answers = { ...(value.answers ?? {}) };
      const permitEntry = Object.entries(permits)[0];
      const answerEntry = Object.entries(answers)[0];
      const permit = permitEntry?.[1] ?? value.permit;
      const answer = answerEntry?.[1] ?? value.answer;
      if (permit && typeof answer === "string") {
        if (permitEntry) delete permits[permitEntry[0]];
        if (answerEntry) delete answers[answerEntry[0]];
        if (permitEntry || answerEntry) {
          // 消费掉这一对，写回文件；否则同一个决定会被下一次请求再取走。
          await writeFile(
            file,
            `${JSON.stringify(
              { ...value, permits, answers, updatedAt: new Date().toISOString() },
              null,
              2,
            )}
`,
            "utf8",
          );
        }
        return { permit, answer, source: "cli-user" };
      }
    } catch {
      // 文件尚未创建或尚未写完整；继续等。
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("user decision timed out");
}

async function patchDecisionFile(
  dataDir: string,
  runId: string,
  patch: { permit?: "approve" | "deny"; answer?: string },
): Promise<string> {
  const file = decisionFile(dataDir, runId);
  await mkdir(path.dirname(file), { recursive: true });
  let current: Record<string, unknown> = {};
  try {
    current = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  } catch {
    // 首次决定。
  }
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return file;
}

/** 读取上一轮尚未写回的交付，作为本轮基线。 */
type Seed = {
  seedFiles: Array<{ relativePath: string; sourcePath: string }>;
  prerequisites: string[];
  prerequisiteHashes?: Record<string, string>;
};

const hashFileIfExists = (file: string): Promise<string | null> =>
  readFile(file)
    .then((data) => createHash("sha256").update(data).digest("hex"))
    .catch(() => null);

async function seedFromRun(
  state: ProjectState,
  baseRunId: string,
): Promise<Seed> {
  const run = state.runs[baseRunId];
  if (!run) throw new Error(`run ${baseRunId} has no delivery preview (unknown base run)`);
  if (run.status !== "completed") {
    throw new Error(`base run ${baseRunId} is ${run.status}; only a completed run can seed a followup`);
  }
  if (!run.delivery?.previewPath) {
    throw new Error(`run ${baseRunId} has no delivery preview`);
  }
  if (!state.graphs[run.graphId] && Object.keys(state.graphs).length > 0) {
    throw new Error(`run ${baseRunId} belongs to another project (graph ${run.graphId} is not in this project)`);
  }
  // 已拒绝/冲突的交付不能作为后续种子：拒绝意味着用户不接受这些改动。
  if (run.delivery.status === "denied") {
    throw new Error(`run ${baseRunId} delivery was denied; denied changes cannot seed a followup`);
  }
  if (run.delivery.status === "conflict") {
    throw new Error(`run ${baseRunId} delivery has conflicts; resolve or redo before a followup`);
  }
  const preview = JSON.parse(
    await readFile(run.delivery.previewPath, "utf8"),
  ) as SoloPreview;
  if (path.resolve(preview.root) !== path.resolve(state.root)) {
    throw new Error(`run ${baseRunId} preview belongs to another workspace: ${preview.root}`);
  }
  // 已写回的内容直接从当前目录读取（项目基线已经包含）；只有尚未写回的
  // 就绪产物才需要作为种子，并核对候选源文件仍匹配预览哈希。
  if (run.delivery.status === "applied") {
    return { seedFiles: [], prerequisites: [] };
  }
  const seedFiles: Array<{ relativePath: string; sourcePath: string }> = [];
  const prerequisiteHashes: Record<string, string> = {};
  for (const item of preview.items) {
    if (item.status !== "ready") continue;
    const normalized = item.relativePath.replace(/\\/g, "/");
    if (normalized.startsWith("/") || normalized.split("/").includes("..")) continue;
    const sourcePath = path.join(preview.workspace, item.relativePath);
    const sourceHash = await hashFileIfExists(sourcePath);
    if (sourceHash !== item.afterSha256) continue;
    seedFiles.push({ relativePath: item.relativePath, sourcePath });
    prerequisiteHashes[item.relativePath] = item.afterSha256;
  }
  return {
    seedFiles,
    prerequisites: seedFiles.map((file) => file.relativePath),
    prerequisiteHashes,
  };
}

/**
 * 团队执行器当前完整支持的 change-and-verify 节点与岗位。
 *
 * 图可以保存、查看与确认任意模板（文献图亦然），但真正开跑前必须按执行
 * 能力预检：不支持的节点不能悄悄跳过，也不能退化成"只跑第一个节点"。
 */
const TEAM_SUPPORTED_NODES: Record<string, string> = {
  spec: "analysis",
  implement: "implementation",
  cases: "test-author",
  verify: "verification",
};

const isReadOnlyTeamRole = (role: string): boolean =>
  role === "lead" || role === "analysis" || role === "verification";

/**
 * 运行启动预检：在登记任何运行或启动任何端口之前，按图形态与当前选中的
 * 人员判断能不能跑，返回具体、可操作的问题列表。
 *
 * - 空图：直接报错。
 * - 单节点：需要选定的成员 Agent（不要求 Lead）。只选了 Lead 时说明缺执行器。
 * - 多节点：团队执行器只支持四节点 change-and-verify；未知节点/岗位逐项
 *   报告；每个只读岗位需要独立 Lead，写岗位需要成员 Agent。
 * - 成员与 Lead 都没选：交给后面的合成引导分支（标为 synthetic，不启动
 *   任何端口，不算正式执行）。
 * - 显式 `BOSS_TEAM_FAKE/LIVE`：允许没有成员配置的夹具分支运行（仅测试入口）。
 */
export const preflightRun = (state: ProjectState, graph: TaskGraph): Issue[] => {
  const issues: Issue[] = [];
  if (graph.nodes.length === 0) {
    issues.push({
      code: "EMPTY_GRAPH",
      severity: "error",
      message: "task graph has no nodes to run",
    });
    return issues;
  }
  const fixtureActive =
    (process.env.BOSS_TEAM_FAKE === "1" ||
      process.env.BOSS_TEAM_LIVE === "1") &&
    !state.agent;
  if (!state.agent && !state.leadAgent) return issues;
  if (fixtureActive) return issues;

  if (graph.nodes.length === 1) {
    if (!state.agent) {
      issues.push({
        code: "MISSING_MEMBER",
        severity: "error",
        message:
          "single-node run requires a member Agent (executor); only a Lead is selected — select a member with `boss agent select <candidate-id>`",
      });
    }
    return issues;
  }

  const seen = new Set<string>();
  for (const node of graph.nodes) {
    seen.add(node.id);
    const expectedRole = TEAM_SUPPORTED_NODES[node.id];
    if (!expectedRole) {
      issues.push({
        code: "UNSUPPORTED_NODE",
        severity: "error",
        message: `team execution does not support node ${node.id} (role ${node.role}); supported change-and-verify nodes are spec, implement, cases, verify`,
        nodeId: node.id,
      });
    } else if (node.role !== expectedRole) {
      issues.push({
        code: "UNSUPPORTED_ROLE",
        severity: "error",
        message: `team execution does not support role ${node.role} for node ${node.id}; expected ${expectedRole}`,
        nodeId: node.id,
      });
    }
  }
  for (const id of Object.keys(TEAM_SUPPORTED_NODES)) {
    if (!seen.has(id)) {
      issues.push({
        code: "MISSING_NODE",
        severity: "error",
        message: `team execution requires node ${id}`,
      });
    }
  }
  const needsLead = graph.nodes.some((node) => isReadOnlyTeamRole(node.role));
  const needsMember = graph.nodes.some((node) => !isReadOnlyTeamRole(node.role));
  if (needsLead && !state.leadAgent) {
    issues.push({
      code: "MISSING_LEAD",
      severity: "error",
      message:
        "team execution requires a read-only Lead Agent for analysis/verification nodes; select one with `boss agent select <candidate-id> --role lead`",
    });
  }
  if (needsMember && !state.agent) {
    issues.push({
      code: "MISSING_MEMBER",
      severity: "error",
      message:
        "team execution requires a member Agent (executor) for implementation/test nodes; select one with `boss agent select <candidate-id>`",
    });
  }
  return issues;
};

export interface PermissionPreflightResult {
  permissionCapabilityVerified: boolean;
  permissionBlockReason?: string;
}

/**
 * 许可岗位的批准能力预检（P0-2 / B2）。
 *
 * 单人运行与团队写岗位共用这一条入口：
 * - 只读岗位不需要许可；
 * - 写岗位先看节点策略是否允许许可（`allowFileApproval` 或命令清单）；
 * - 已有与当前 configId/version/profile/identityHash 匹配的 verified 证据
 *   就直接复用（同一配置的第二岗位不再探测）；
 * - 没有证据时在受管临时副本做一次一次性拒绝往返，并把证据按身份落盘；
 * - 探测失败返回明确阻塞原因，由 runSoloAgent 在收到许可请求时立即拒绝并收尾。
 *
 * 并发探测对同一身份合并（同一 dataDir + 同一配置身份只起一次探测），
 * 证据写入由 `recordCapabilityEvidence` 按项目串行合并。
 */
const inflightPermissionProbes = new Map<string, Promise<PermissionProbeResult>>();

export async function preflightPermissionCapability(
  state: ProjectState,
  agent: SelectedAgent,
  binding: Pick<
    RunNodeBinding,
    "readOnly" | "allowFileApproval" | "approvalOperations"
  >,
  options: {
    permissionProbe?: RunTaskOptions["permissionProbe"];
    dataDir?: string;
  } = {},
): Promise<PermissionPreflightResult> {
  if (binding.readOnly) {
    return { permissionCapabilityVerified: true };
  }
  const permissionPolicy =
    binding.allowFileApproval === true ||
    (binding.approvalOperations?.length ?? 0) > 0;
  if (!permissionPolicy) {
    return {
      permissionCapabilityVerified: false,
      permissionBlockReason:
        "node policy does not allow permission approval (allowFileApproval=false and approvalOperations=[])",
    };
  }
  const dataDir = options.dataDir ?? state.dataDir;
  const config = configFor(agent);
  if (await hasVerifiedCapabilityFor(config, "permission.native", dataDir)) {
    return { permissionCapabilityVerified: true };
  }
  const probeKey = [
    path.resolve(dataDir),
    config.id,
    config.version ?? "",
    config.profile ?? "",
    config.identityHash ?? "",
  ].join("|");
  let probePromise = inflightPermissionProbes.get(probeKey);
  if (!probePromise) {
    const probeFn = options.permissionProbe ?? probePermissionNative;
    probePromise = (async () => {
      const probe = await probeFn({ agent, dataDir });
      if (probe.ok && probe.evidence) {
        await recordCapabilityEvidence(
          dataDir,
          config,
          probe.evidence,
          agent.product,
        );
      }
      return probe;
    })();
    inflightPermissionProbes.set(probeKey, probePromise);
    void probePromise
      .catch(() => undefined)
      .finally(() => {
        if (inflightPermissionProbes.get(probeKey) === probePromise) {
          inflightPermissionProbes.delete(probeKey);
        }
      });
  }
  const probe = await probePromise;
  if (probe.ok && probe.evidence) {
    return { permissionCapabilityVerified: true };
  }
  return {
    permissionCapabilityVerified: false,
    permissionBlockReason: `permission.native capability is not verified: ${
      probe.reason ?? "no native permission round-trip"
    }`,
  };
}

export async function runTask(
  state: ProjectState,
  graphId: string,
  options: RunTaskOptions = {},
): Promise<{
  runId: string;
  graphId: string;
  revision: number;
  daemonCount: 1;
  pendingRequests: ProjectRunState["pendingRequests"];
  status: ProjectRunState["status"];
  reason?: string;
  team?: TeamRunResult;
}> {
  const graph = graphFor(state, graphId);
  if (graph.state !== "confirmed") {
    throw new Error("task graph must be confirmed before run");
  }
  const preflight = preflightRun(state, graph);
  if (preflight.length > 0) {
    throw new Error(
      `run preflight failed: ${preflight.map((issue) => issue.message).join("; ")}`,
    );
  }
  const runId = `run_${randomUUID()}`;

  const seed = options.baseFrom
    ? await seedFromRun(state, options.baseFrom)
    : { seedFiles: [], prerequisites: [] };
  // 多节点图 + 已选 Lead：走真实多成员流程（实现/测试各一次尝试）。
  // 预检已保证多节点图不会在缺 Lead 时掉进下面的单人路径。
  if (graph.nodes.length > 1 && state.agent && state.leadAgent) {
    return runGraphTask(state, graph, runId, { ...options, seed });
  }
  // 用户选定了 Agent：按真实会话跑，不再进入固定的合成待答流程。
  if (state.agent) {
    return runSelectedAgent(state, graph, runId, { ...options, seed });
  }

  if (
    process.env.BOSS_TEAM_LIVE === "1" ||
    process.env.BOSS_TEAM_FAKE === "1"
  ) {
    const fake = process.env.BOSS_TEAM_FAKE === "1";
    const profiles = fake ? [] : loadLiveProfiles();
    const budget = fake ? null : new LiveBudget(profiles);
    // 团队夹具分支也要写节点绑定：读模型按绑定投影授权，没有绑定就没有
    // authorisation，逐请求授权会把这条许可请求拒成 ERR_APPROVAL_NOT_ALLOWED
    // （前端分支经契约校验器跑 team_cli_user_decision 就是这样失败的）。
    // 夹具的两条固定许可命令列入逐次审批清单；这是测试/演示分支，不代表
    // 真实节点策略。
    const teamBindings: Record<string, RunNodeBinding> = {};
    for (const node of graph.nodes) {
      const binding = bindNode(
        node,
        `pane_${node.id}`,
        `cfg_team_${node.id}`,
        `att_${node.id}_${graph.revision}`,
        `sess_${node.id}_${graph.revision}`,
      );
      binding.approvalOperations = [
        "node --check test/csv.test.cjs",
        "edit tests/b-check.txt",
      ];
      teamBindings[node.id] = binding;
    }
    const run: ProjectRunState = {
      runId,
      graphId,
      revision: graph.revision,
      status: "running",
      pendingRequests: [],
      createdAt: new Date().toISOString(),
      bindings: teamBindings,
      // 重启对账靠它判活：这个进程不在了，这次运行就没人跑了。
      ownerPid: process.pid,
    };
    state.runs[runId] = run;
    await saveProjectState(state);
    await options.onStarted?.(run);
    await mkdir(path.join(state.dataDir, "runs", runId), { recursive: true });
    const onPending = async (pending: TeamRunPending) => {
      run.pendingRequests = pendingToRun(pending);
      run.status = "awaiting_user";
      await saveProjectState(state);
    };
    const decide = () => waitForDecisions(state.dataDir, runId, 180_000);
    let result: TeamRunResult;
    try {
      result = fake
        ? await runScriptedTeam({
            projectId: state.projectId,
            runId,
            // 引用的 nodeId 必须指向快照 nodes[] 里真实存在的节点，否则
            // `attempt.stop` 这类按节点定位的命令会被 ERR_UNKNOWN_NODE 拒。
            // 单节点图两个成员用同一个节点编号。
            nodeA: graph.nodes[0]?.id,
            nodeB: graph.nodes[1]?.id ?? graph.nodes[0]?.id,
            onPending,
            decide,
          })
        : await (async () => {
            const runRoot = externalRunRoot(state, runId);
            return runLiveTeam({
              profiles,
              budget: budget as LiveBudget,
              // 请求引用会持久化进 project.json，并进入前端快照；必须
              // 指向真实的项目与运行，不能是团队夹具的固定标识。
              projectId: state.projectId,
              runId,
              cwd: path.join(runRoot, "base"),
              sourceRoot: state.root,
              excludeRoots: [state.dataDir, runRoot],
              baseRoot: path.join(runRoot, "base"),
              attemptRoot: path.join(runRoot, "attempts"),
              onPending,
              decide,
            });
          })();
    } catch (error) {
      run.status = "failed";
      run.reason = error instanceof Error ? error.message : String(error);
      await saveProjectState(state);
      throw error;
    }
    if (result.blocked) {
      run.status = "blocked";
      run.reason = result.blocked;
      (run as ProjectRunState & { team?: TeamRunResult }).team = result;
      run.teamEvidence = teamEvidenceOf(result);
      await saveProjectState(state);
      return {
        runId,
        graphId,
        revision: graph.revision,
        daemonCount: 1,
        pendingRequests: run.pendingRequests,
        status: run.status,
        reason: run.reason,
        team: result,
      };
    }
    run.pendingRequests = [];
    run.status = "completed";
    delete run.reason;
    (run as ProjectRunState & { team?: TeamRunResult }).team = result;
    run.teamEvidence = teamEvidenceOf(result);
    await saveProjectState(state);
    return {
      runId,
      graphId,
      revision: graph.revision,
      daemonCount: 1,
      pendingRequests: run.pendingRequests,
      status: run.status,
      team: result,
    };
  }

  // 未选择 Agent：不得伪装成真实会话，也不得凭空编一个问题让用户回答。
  // 这里给出可执行的下一步，并标为合成会话，等用户选定 Agent 后再跑。
  const attemptId = `att_${randomUUID()}`;
  const sessionId = `sess_${randomUUID()}`;
  const node = graph.nodes[0];
  const request: RequestRef = {
    projectId: state.projectId,
    runId,
    revision: graph.revision,
    nodeId: node?.id ?? "edit",
    attemptId,
    sessionId,
    kind: "ask",
    connectionEpoch: 1,
    nativeId: "7",
  };
  const run: ProjectRunState = {
    runId,
    graphId: graph.graphId,
    revision: graph.revision,
    // 合成会话：尚未选定 Agent 时只给出下一步，不冒充真实成员提问。
    status: "awaiting_user",
    reason:
      "尚未选择 Agent：先运行 `boss agent list`，再用 `boss agent select <candidate-id>` 选定本机入口",
    pendingRequests: [
      {
        request,
        text: "尚未选择 Agent：先运行 `boss agent list`，再用 `boss agent select <candidate-id>` 选定本机入口",
        command: null,
      },
    ],
    createdAt: new Date().toISOString(),
    mode: "synthetic",
  };
  state.runs[runId] = run;
  await saveProjectState(state);
  await options.onStarted?.(run);
  return {
    runId,
    graphId: graph.graphId,
    revision: graph.revision,
    daemonCount: 1,
    pendingRequests: run.pendingRequests,
    status: run.status,
    ...(run.reason ? { reason: run.reason } : {}),
  };
}

/**
 * 交付一次真实会话的差异。批准前只读预览；批准时逐项核对用户原文件，
 * 运行期间被改过的文件报冲突、不覆盖。
 */
export async function deliverRun(
  state: ProjectState,
  runId: string,
  options: { decision: "approve" | "deny"; selectedPaths?: string[] },
): Promise<{
  runId: string;
  decision: string;
  delivery: ProjectRunState["delivery"];
  operations: Array<{ path: string; status: string }>;
}> {
  const run = state.runs[runId];
  if (!run) throw new Error(`unknown run: ${runId}`);
  if (!run.delivery) throw new Error(`run ${runId} has no delivery`);
  // 会话没跑完（失败/阻塞/仍在等）时不接受交付，避免把半成品写进用户目录。
  // 交付本身被前置条件挡下时允许再试。
  if (run.status !== "completed") {
    throw new Error(
      `run ${runId} cannot be delivered while status is ${run.status}`,
    );
  }
  const preview = JSON.parse(
    await readFile(run.delivery.previewPath, "utf8"),
  ) as SoloPreview;

  if (options.decision === "deny") {
    run.delivery = {
      ...run.delivery,
      status: "denied",
      pending: 0,
      detail: "用户拒绝交付",
    };
    await saveProjectState(state);
    return { runId, decision: "deny", delivery: run.delivery, operations: [] };
  }

  // 三种形态不得折叠：
  //   省略 selectedPaths       → 交付全部就绪文件（用户没做选择）
  //   给出非空列表             → 只交付所列文件
  //   显式空数组               → 一个文件都不交付（用户明确全不选）
  // 空数组若被当成"省略"，就会把用户明确的不选择变成"全部写回"。
  const selectionGiven = options.selectedPaths !== undefined;
  const approvedPaths: string[] =
    options.selectedPaths !== undefined
      ? options.selectedPaths
      : preview.items
          .filter((item) => item.status === "ready")
          .map((item) => item.relativePath);

  // 依赖尚未写回的前置交付时，单独选后续产物必须先把前置一起选中（或已写回）。
  const prerequisites = run.prerequisites ?? [];
  const hashOf = (file: string) =>
    readFile(file)
      .then((data) => createHash("sha256").update(data).digest("hex"))
      .catch(() => null);
  if (selectionGiven && prerequisites.length > 0) {
    const missing: string[] = [];
    for (const relative of prerequisites) {
      if (approvedPaths.includes(relative)) continue;
      const item = preview.items.find((entry) => entry.relativePath === relative);
      const expected = run.prerequisiteHashes?.[relative] ?? item?.afterSha256;
      if (!expected) continue;
      const target = path.join(preview.root, relative);
      const current = await hashOf(target);
      if (current !== expected) missing.push(relative);
    }
    if (missing.length > 0) {
      run.delivery = {
        ...run.delivery,
        status: "blocked",
        detail: `predecessor changes are not applied yet: ${missing.join(", ")}`,
      };
      await saveProjectState(state);
      return {
        runId,
        decision: "approve",
        delivery: run.delivery,
        operations: [],
      };
    }
  }
  const result = await applySoloChanges(
    preview,
    { approvedPaths },
    {
      runId,
      journalDir: path.join(state.dataDir, "journal"),
      fenceEvidence: run.fenceEvidence ?? [],
    },
  );
  run.delivery = {
    ...run.delivery,
    status:
      result.status === "applied"
        ? "applied"
        : result.status === "conflict"
          ? "conflict"
          : "blocked",
    // 已应用的差异不再是“待批准”。
    pending: result.status === "applied" ? 0 : run.delivery.pending,
    applied: result.operations.filter((op) => op.status === "applied").length,
    detail:
      result.status === "applied"
        ? "已按批准写回"
        : (result.detail ?? run.delivery.detail),
  };
  await saveProjectState(state);
  return {
    runId,
    decision: "approve",
    delivery: run.delivery,
    operations: result.operations.map((op) => ({
      path: op.path,
      status: op.status,
    })),
  };
}

/**
 * 按运行登记的真实产物输出受限只读预览（B8 `artifact.preview`）。
 *
 * 只读取交付预览登记的候选内容与当前基线，不执行命令、不写文件；候选
 * 哈希与登记不一致时拒绝，二进制只给摘要，文本差异限制在 32000 字符内。
 */
export async function artifactPreview(
  state: ProjectState,
  runId: string,
  artifactId: string,
): Promise<Record<string, unknown>> {
  const run = state.runs[runId];
  if (!run) throw new Error(`unknown run: ${runId}`);
  const artifact = (run.artifacts ?? []).find((item) => item.artifactId === artifactId);
  if (!artifact) {
    throw new Error(`unknown artifact: ${artifactId} is not registered for run ${runId}`);
  }
  if (!run.delivery?.previewPath) {
    throw new Error(`run ${runId} has no delivery preview to inspect`);
  }
  let preview: SoloPreview;
  try {
    preview = JSON.parse(
      await readFile(run.delivery.previewPath, "utf8"),
    ) as SoloPreview;
  } catch (error) {
    throw new Error(
      `artifact.preview cannot read delivery preview for run ${runId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return { ...(await previewArtifact({ runId, preview, artifact })), deliveryStatus: run.delivery.status };
}

const recordedVerificationResult = (
  runId: string,
  recorded: NonNullable<ProjectRunState["verification"]>,
): Record<string, unknown> => ({
  runId,
  source: "recorded",
  rerunnable: false,
  executedAt: recorded.executedAt ?? null,
  command: recorded.command,
  exitCode: recorded.exitCode,
  stdout: recorded.stdout,
  stderr: recorded.stderr,
  attempts: recorded.attempts,
});

/**
 * 重新执行一次运行记录的宿主验收（B8 `verification.run`）。
 *
 * 只重跑运行记录里由测试成员提交的 JS 测试文件（在记录的验证副本目录内，
 * 直接调用当前 Node，不解析任意 shell 命令）；返回新的退出码、输出与执行
 * 时间。旧结果不冒充新结果：无法重跑时明确标 `source:"recorded"`。
 */
export async function rerunVerification(
  state: ProjectState,
  runId: string,
): Promise<Record<string, unknown>> {
  const run = state.runs[runId];
  if (!run) throw new Error(`unknown run: ${runId}`);
  const recorded = run.verification;
  if (!recorded) {
    throw new Error(`run ${runId} has no recorded verification result`);
  }
  const files = recorded.files ?? [];
  const workspace = recorded.workspace ?? null;
  if (!recorded.command || !workspace || files.length === 0) {
    return recordedVerificationResult(runId, recorded);
  }
  if (!path.isAbsolute(workspace)) {
    throw new Error("recorded verification workspace must be an absolute path");
  }
  const root = path.resolve(workspace);
  const targets: string[] = [];
  for (const relative of files) {
    const normalized = relative.replace(/\\/g, "/");
    if (!normalized || path.isAbsolute(normalized) || normalized.split("/").includes("..")) {
      throw new Error(`verification file escapes its workspace: ${relative}`);
    }
    const target = path.resolve(root, normalized);
    if (!target.startsWith(`${root}${path.sep}`)) {
      throw new Error(`verification file escapes its workspace: ${relative}`);
    }
    try {
      await readFile(target);
    } catch {
      throw new Error(`verification file is missing from workspace: ${relative}`);
    }
    targets.push(target);
  }
  let exitCode = 0;
  let stdout = "";
  let stderr = "";
  for (const target of targets) {
    const result = spawnSync(process.execPath, [target], {
      cwd: root,
      encoding: "utf8",
      timeout: 120_000,
      windowsHide: true,
    });
    stdout += result.stdout ?? "";
    stderr += result.stderr ?? "";
    if (result.error) {
      stderr += `${stderr ? "\n" : ""}${result.error.message}`;
      exitCode = 1;
      break;
    }
    if ((result.status ?? 1) !== 0) {
      exitCode = result.status ?? 1;
      break;
    }
  }
  const executedAt = new Date().toISOString();
  const attempts = recorded.attempts + 1;
  const previous = {
    source: recorded.source ?? "recorded",
    executedAt: recorded.executedAt ?? null,
    command: recorded.command,
    exitCode: recorded.exitCode,
    stdout: recorded.stdout,
    stderr: recorded.stderr,
    attempts: recorded.attempts,
  };
  run.verification = {
    ...recorded,
    command: recorded.command,
    exitCode,
    stdout,
    stderr,
    attempts,
    files: [...files],
    workspace,
    executedAt,
    source: "rerun",
  };
  return {
    runId,
    source: "rerun",
    rerunnable: true,
    executedAt,
    command: recorded.command,
    exitCode,
    stdout,
    stderr,
    attempts,
    previous,
  };
}

/**
 * 多节点真实运行：Lead 只读分析，成员各建尝试副本，宿主组合并跑测试。
 * 测试失败时退回实现节点重跑一次；交付仍等用户批准。
 */
async function runGraphTask(
  state: ProjectState,
  graph: TaskGraph,
  runId: string,
  options: RunTaskOptions & { seed?: Seed },
): Promise<{
  runId: string;
  graphId: string;
  revision: number;
  daemonCount: 1;
  pendingRequests: ProjectRunState["pendingRequests"];
  status: ProjectRunState["status"];
  reason?: string;
}> {
  const lead = state.leadAgent!;
  const member = state.agent!;
  const runRoot = externalRunRoot(state, runId);
  const decideFile = decisionFile(state.dataDir, runId);
  await rm(decideFile, { force: true });
  await mkdir(runRoot, { recursive: true });

  // 每个节点启动前就固定它的配置与策略（graph-team 的选配规则：只读角色
  // 用 Lead 的配置，其余用成员——与 runGraphTeam 一致）。
  const bindings: Record<string, RunNodeBinding> = {};
  for (const node of graph.nodes) {
    const readOnlyRole =
      node.role === "lead" ||
      node.role === "analysis" ||
      node.role === "verification";
    const agentForNode = readOnlyRole ? lead : member;
    const initialRoute = attemptRouteFor(graph.revision, node.id, 1);
    bindings[node.id] = bindNode(
      node,
      `pane_${node.id}`,
      `cfg_${agentForNode.candidateId}`,
      initialRoute.attemptId,
      initialRoute.sessionId,
    );
  }
  const run: ProjectRunState = {
    runId,
    graphId: graph.graphId,
    revision: graph.revision,
    status: "running",
    pendingRequests: [],
    createdAt: new Date().toISOString(),
    mode: "live",
    bindings,
    attemptHistory: Object.values(bindings).map((binding) => ({
      nodeId: binding.nodeId,
      attemptId: binding.attemptId,
      sessionId: binding.sessionId,
      configId: binding.configId,
    })),
    // 重启对账靠它判活：这个进程不在了，这次运行就没人跑了。
    ownerPid: process.pid,
    // 运行中也能 watch：graph-team 会把窗格实时写进这个文件。
    viewPath: path.join(runRoot, "view.json"),
    ...(options.baseFrom ? { baseFrom: options.baseFrom } : {}),
    ...(options.seed?.prerequisites.length ? { prerequisites: options.seed.prerequisites } : {}),
    ...(options.seed?.prerequisiteHashes && Object.keys(options.seed.prerequisiteHashes).length > 0
      ? { prerequisiteHashes: { ...options.seed.prerequisiteHashes } }
      : {}),
  };
  state.runs[runId] = run;
  await saveProjectState(state);
  await options.onStarted?.(run);

  // 每个尝试的待决请求单独维护，再聚合到 run.pendingRequests（B5）：
  // 清理 B 的请求只删除 B 那一份，不能把 A 的待决一起覆盖掉。
  const pendingTracker = new AttemptPendingTracker();
  const applyPending = async (route: Route | undefined, pending: SoloPending[]): Promise<void> => {
    const aggregate = pendingTracker.set(
      route ?? {
        projectId: state.projectId,
        runId,
        revision: graph.revision,
        nodeId: "legacy",
        attemptId: "legacy",
        sessionId: "legacy",
      },
      pending,
    );
    run.pendingRequests = aggregate.map((item) => ({
      request: item.request,
      text: item.text,
      command: item.command,
    }));
    run.status = aggregate.length > 0 ? "awaiting_user" : "running";
    await saveProjectState(state);
    await options.onPending?.(aggregate, route);
  };

  const result = await runGraphTeam({
    root: state.root,
    runRoot,
    graph,
    lead,
    member,
    decideFile,
    // 每个节点的请求引用与 Assignment 都指向这次真实运行。
    projectId: state.projectId,
    runId,
    timeoutMs: 240_000,
    seedFiles: options.seed?.seedFiles,
    onPending: async (route, pending) => {
      await applyPending(route, pending);
    },
    onAttemptRoute: async (nodeId, identity) => {
      const existing = bindings[nodeId];
      if (!existing) return;
      if (
        existing.attemptId === identity.attemptId &&
        existing.sessionId === identity.sessionId
      ) {
        return;
      }
      // 重试先换绑定再启动：迟到的旧尝试停止/决定按旧路由会被拒绝，新尝试
      // 的快照与授权使用新身份；历史尝试目录仍保留在 nodes/ 下。
      bindings[nodeId] = { ...existing, ...identity };
      run.attemptHistory = [
        ...(run.attemptHistory ?? []).filter(
          (entry) =>
            entry.nodeId !== nodeId || entry.attemptId !== identity.attemptId,
        ),
        {
          nodeId,
          attemptId: identity.attemptId,
          sessionId: identity.sessionId,
          configId: existing.configId,
        },
      ];
      await saveProjectState(state);
    },
    onNode: async (nodeId, status, attemptId) => {
      if (status.startsWith("running") && !pendingTracker.pending) {
        run.status = "running";
        await saveProjectState(state);
      }
      // 状态变化本身要传出去：后端据此发 node.status 事件，客户端才不用
      // 轮询快照才知道某个节点动了。
      await options.onNode?.(nodeId, status, attemptId);
    },
    ...(options.onAbort ? { onAbort: options.onAbort } : {}),
    ...(options.portFactory ? { portFactory: options.portFactory } : {}),
    ...(options.scopeProbe ? { scopeProbe: options.scopeProbe } : {}),
    ...(options.onView ? { onView: options.onView } : {}),
    ...(options.onSession ? { onSession: options.onSession } : {}),
    ...(options.onSessionEnd ? { onSessionEnd: options.onSessionEnd } : {}),
    ...(options.onMemberControl ? { onMemberControl: options.onMemberControl } : {}),
    permissionPreflight: async (node, agent) => {
      const binding = bindings[node.id];
      if (!binding) {
        return {
          permissionCapabilityVerified: false,
          permissionBlockReason: `no node binding for ${node.id}`,
        };
      }
      return preflightPermissionCapability(state, agent, binding, {
        ...(options.permissionProbe ? { permissionProbe: options.permissionProbe } : {}),
      });
    },
  });

  run.status =
    result.status === "completed"
      ? "completed"
      : result.status === "blocked"
        ? "blocked"
        : "failed";
  if (result.reason) run.reason = result.reason;
  else delete run.reason;
  run.pendingRequests = [];
  run.fenceEvidence = result.fenceEvidence;
  run.verification = {
    ...result.verification,
    ...(result.verification.files ? { files: [...result.verification.files] } : {}),
    ...(result.verification.workspace !== undefined
      ? { workspace: result.verification.workspace }
      : {}),
    executedAt: new Date().toISOString(),
    source: "run",
  };
  // 记下每个节点的真实结局。窗格状态会把 failed 折成 done、blocked 折成
  // awaiting_user（`UiPane.status` 只有五档，表达不了这两档），所以快照不能
  // 只看窗格——否则失败的成员在界面上显示成"已完成"。
  if (result.nodes.length > 0) {
    run.nodeResults = result.nodes.map((node) => ({
      nodeId: node.nodeId,
      status: node.status,
      ...(node.reason ? { reason: node.reason } : {}),
    }));
  }
  await saveSoloView(runRoot, result.view);
  run.viewPath = path.join(runRoot, "view.json");

  if (result.preview) {
    const previewFile = path.join(runRoot, "preview.json");
    await writeFile(
      previewFile,
      `${JSON.stringify(result.preview, null, 2)}\n`,
      "utf8",
    );
    const ready = result.preview.items.filter(
      (item) => item.status === "ready",
    ).length;
    run.delivery = {
      previewPath: previewFile,
      pending: ready,
      deletions: result.preview.deletions.length,
      status: ready > 0 || result.preview.deletions.length > 0 ? "pending" : "applied",
      ...(ready > 0 || result.preview.deletions.length > 0
        ? { detail: "等待用户批准后写回" }
        : { applied: 0, detail: "没有需要交付的差异" }),
    };
    // 真实预览登记产物；多节点组合预览按节点 changed 归属，无法归属时落到
    // 写岗位节点（不编造只读节点产物）。
    const owners = new Map<string, string>();
    for (const nodeResult of result.nodes) {
      for (const changed of nodeResult.changed) {
        const relative = changed.replace(/\\/g, "/");
        if (!owners.has(relative)) owners.set(relative, nodeResult.nodeId);
      }
    }
    const writerNodes = graph.nodes.filter(
      (candidate) => run.bindings?.[candidate.id] && !isReadOnlyNode(candidate),
    );
    const fallbackWriter = writerNodes[writerNodes.length - 1] ?? graph.nodes[0];
    run.artifacts = artifactsFromPreview(
      runId,
      result.preview,
      (relative) => {
        const nodeId = owners.get(relative) ?? fallbackWriter?.id ?? graph.nodes[0]?.id ?? "";
        const binding = run.bindings?.[nodeId];
        return {
          nodeId,
          attemptId: binding?.attemptId ?? `att_${nodeId}_${graph.revision}`,
        };
      },
      run.status === "completed",
    );
  } else {
    run.delivery = {
      previewPath: "",
      pending: 0,
      deletions: 0,
      status: "blocked",
      detail: result.reason ?? "no deliverable",
    };
    run.artifacts = [];
  }
  await saveProjectState(state);

  return {
    runId,
    graphId: graph.graphId,
    revision: graph.revision,
    daemonCount: 1,
    pendingRequests: run.pendingRequests,
    status: run.status,
    ...(run.reason ? { reason: run.reason } : {}),
  };
}

/**
 * 用用户选定的 Agent 跑一次真实会话。
 *
 * 每次运行把同屏视图写入运行目录，`run watch` 可以重新打开；
 * 权限请求落到待答列表，`run decide` 写决定文件，本进程轮询后回传。
 */
async function runSelectedAgent(
  state: ProjectState,
  graph: TaskGraph,
  runId: string,
  options: RunTaskOptions & { seed?: Seed },
): Promise<{
  runId: string;
  graphId: string;
  revision: number;
  daemonCount: 1;
  pendingRequests: ProjectRunState["pendingRequests"];
  status: ProjectRunState["status"];
  reason?: string;
}> {
  const agent = state.agent!;
  const node = graph.nodes[0];
  if (!node) throw new Error("task graph has no node to run");
  const runRoot = externalRunRoot(state, runId);
  const decideFile = decisionFile(state.dataDir, runId);
  await rm(decideFile, { force: true });
  await mkdir(runRoot, { recursive: true });

  const attemptId = `att_${node.id}_${graph.revision}`;
  const sessionId = `sess_${node.id}_${graph.revision}`;
  const binding = bindNode(
    node,
    "pane_lead",
    `cfg_${agent.candidateId}`,
    attemptId,
    sessionId,
  );
  const run: ProjectRunState = {
    runId,
    graphId: graph.graphId,
    revision: graph.revision,
    status: "running",
    pendingRequests: [],
    createdAt: new Date().toISOString(),
    mode: "live",
    // 启动时固定的节点策略与配置：授权投影依据它，不按角色名猜。
    bindings: { [node.id]: binding },
    // 重启对账靠它判活：这个进程不在了，这次运行就没人跑了。
    ownerPid: process.pid,
    // 运行中也能 watch：每次事件都重写这个文件。
    viewPath: path.join(runRoot, "view.json"),
    ...(options.baseFrom ? { baseFrom: options.baseFrom } : {}),
    ...(options.seed?.prerequisites.length ? { prerequisites: options.seed.prerequisites } : {}),
    ...(options.seed?.prerequisiteHashes && Object.keys(options.seed.prerequisiteHashes).length > 0
      ? { prerequisiteHashes: { ...options.seed.prerequisiteHashes } }
      : {}),
  };
  state.runs[runId] = run;
  await saveProjectState(state);
  await options.onStarted?.(run);

  // 许可岗位的批准能力（P0-2）：先看已存证据（按配置/版本/指纹重评估），
  // 没有就做一次受控许可往返（受管副本里一次性拒绝），成功才持久化证据。
  // 没有已验证的许可能力时不进入 180 秒等待——由 runSoloAgent 直接拒绝并
  // 以 blocked 收尾说明原因。
  const permission = await preflightPermissionCapability(state, agent, binding, {
    ...(options.permissionProbe ? { permissionProbe: options.permissionProbe } : {}),
  });
  const permissionCapabilityVerified = permission.permissionCapabilityVerified;
  const permissionBlockReason = permission.permissionBlockReason;

  // 单节点运行也要登记中止控制器：attempt.stop / run.cancel 只有拿到它
  // 才能真正结束正在跑的会话（此前只给多节点图运行登记，单节点停不下来）。
  const controller = new AbortController();
  options.onAbort?.(node.id, controller, attemptId);
  let latestView: ViewState | null = null;
  let result: Awaited<ReturnType<typeof runSoloAgent>>;
  try {
    result = await runSoloAgent({
      root: state.root,
      runRoot,
      // 单会话的请求引用同样带真实项目与运行标识。
      projectId: state.projectId,
      runId,
      seedFiles: options.seed?.seedFiles,
      agent,
      goal: graph.objective || node.title,
      instruction: node.instruction,
      nodeId: node.id,
      role: node.role,
      // 节点策略同步进这次尝试：范围、命令审批清单与文件操作审批开关。
      readScopes: binding.readScopes,
      writeScopes: binding.writeScopes,
      approvalOperations: binding.approvalOperations,
      allowFileApproval: binding.allowFileApproval,
      permissionCapabilityVerified,
      ...(permissionBlockReason ? { permissionBlockReason } : {}),
      // 窗格身份与读模型的合成规则一致（att_<node>_<rev> / sess_<node>_<rev>）：
      // 待决请求引用里的 attemptId/sessionId 才能和快照里的窗格对得上，否则
      // 校验器会拒整份快照（真实 OpenCode 单会话运行实测）。
      attemptId,
      sessionId,
      // 正式路径传真实确认图、哈希/版本、输入、权限档与独立目录（B5）。
      revision: graph.revision,
      plan: {
        graphId: graph.graphId,
        revision: graph.revision,
        hash: graph.hash ?? "",
      },
      ...(node.inputs ? { inputArtifactIds: node.inputs } : {}),
      permissionProfile: binding.permissionProfile,
      tempDir: node.tempDir ?? `tmp/${node.id}`,
      // 按请求寻址：正式路径把决定写在 permits[requestKey] 里（`decideRun` 带
      // 引用时），这里必须拿同一条请求的键去取——不传键只会读旧的 permitQueue，
      // 永远等不到服务写下的那条决定（真实 OpenCode 单节点运行实测 180s 超时）。
      decide: (pending) =>
        waitForSoloDecision(
          decideFile,
          180_000,
          requestKey(pending.request),
          controller.signal,
        ),
      onView: (view) => {
        latestView = view;
        void options.onView?.(view);
        return saveSoloView(runRoot, view).catch(() => {});
      },
      onPending: async (pending) => {
        // 待决状态对外可见前，先把当前视图帧写实：第二个观察者看到请求时，
        // 同一时刻的快照里已经有刚产生的条目与状态。
        if (latestView) await saveSoloView(runRoot, latestView);
        run.pendingRequests = pending.map((item) => ({
          request: item.request,
          text: item.text,
          command: item.command,
        }));
        // 决定后队列会变空：此时不该继续显示“等待用户”。
        run.status = pending.length > 0 ? "awaiting_user" : "running";
        await saveProjectState(state);
        await options.onPending?.(pending);
      },
      abort: controller.signal,
      ...(options.portFactory ? { portFactory: options.portFactory } : {}),
      ...(options.onSession ? { onSession: options.onSession } : {}),
      ...(options.onSessionEnd ? { onSessionEnd: options.onSessionEnd } : {}),
      ...(options.onMemberControl ? { onMemberControl: options.onMemberControl } : {}),
    });
  } finally {
    options.onAbort?.(node.id, null, attemptId);
  }

  await saveSoloView(runRoot, result.view);
  run.status =
    result.status === "completed"
      ? "completed"
      : result.status === "blocked"
        ? "blocked"
        : "failed";
  if (result.reason) run.reason = result.reason;
  else delete run.reason;
  // 会话已结束：待答列表只记录仍在等的请求；已决定的不会留下。
  run.pendingRequests = [];
  run.viewPath = path.join(runRoot, "view.json");

  // 只做预览：把差异列出来等用户批准，绝不自动写回用户目录。
  // 基线一律相对用户目录：带上尚未写回的前置交付，才能让用户一次选全。
  const preview = await previewSoloChanges({
    baseRoot: state.root,
    workspace: result.workspace,
    userRoot: state.root,
  });
  const previewFile = path.join(runRoot, "preview.json");
  await writeFile(previewFile, `${JSON.stringify(preview, null, 2)}\n`, "utf8");
  const ready = preview.items.filter((item) => item.status === "ready").length;
  const completable = result.status === "completed";
  run.delivery = {
    previewPath: previewFile,
    pending: completable ? ready : 0,
    deletions: preview.deletions.length,
    status: !completable
      ? "blocked"
      : ready > 0 || preview.deletions.length > 0
        ? "pending"
        : "applied",
    ...(!completable
      ? { detail: "会话未完成，产物不可交付" }
      : ready > 0 || preview.deletions.length > 0
        ? { detail: "等待用户批准后写回" }
        : { applied: 0, detail: "没有需要交付的差异" }),
  };
  run.fenceEvidence = result.fenceEvidence;
  run.artifacts = artifactsFromPreview(
    runId,
    preview,
    () => ({
      nodeId: node.id,
      attemptId: run.bindings?.[node.id]?.attemptId ?? attemptId,
    }),
    completable,
  );
  await saveProjectState(state);

  return {
    runId,
    graphId: graph.graphId,
    revision: graph.revision,
    daemonCount: 1,
    pendingRequests: run.pendingRequests,
    status: run.status,
    ...(run.reason ? { reason: run.reason } : {}),
  };
}

/**
 * 记录一次用户决定。
 *
 * `requestRef` 给出时按请求寻址：决定只对那一条请求生效，别的成员等着的
 * 请求不会被顺手放行。省略时退化为旧行为（队列表 + 单一 permit 槽），
 * 供尚未携带请求引用的调用方与既有测试使用。
 */
/**
 * 用 SQLite 事务登记并占用一条按请求寻址的决定（B5）。
 *
 * `reserveRequest` + `decideOnce` 保证同一运行的同一请求只有一条决定
 * 消费路径：另一个进程先决定时，相同答案按原结果返回（不重复写/投递），
 * 相异答案报冲突，已关闭/过期的请求拒绝。写入决定文件前先 markOutboxSent，
 * 成功后 markOutboxConfirmed；中途失败留下 sent 条目，恢复时按"待核实"
 * 保留，不盲目重发。
 */
async function commitDecision(
  state: ProjectState,
  runId: string,
  ref: RequestRef,
  input: { decision: "approve" | "deny" | "answer"; text?: string },
  write: () => Promise<string>,
): Promise<{ file: string; created: boolean; storedDecision: string }> {
  const file = decisionFile(state.dataDir, runId);
  await mkdir(path.dirname(file), { recursive: true });
  const store = openStore(path.join(path.dirname(file), "requests.db"));
  try {
    store.reserveRequest(ref);
    let outcome: {
      created: boolean;
      decision: "approve" | "deny" | "answer";
      outboxId: number;
      mismatch: boolean;
    };
    try {
      outcome = store.decideOnce(ref, input);
    } catch (error) {
      const code = (error as { code?: string }).code;
      const message = error instanceof Error ? error.message : String(error);
      if (code === "ERR_REQUEST_CLOSED") {
        throw new Error(`request ${requestKey(ref)} is closed or expired: ${message}`);
      }
      throw error;
    }
    if (outcome.mismatch) {
      throw new Error(
        `conflicting decision for request ${requestKey(ref)}: already ${outcome.decision}`,
      );
    }
    if (!outcome.created) {
      // 相同答案重放：返回原结果，不再写文件或重复投递。
      return { file, created: false, storedDecision: outcome.decision };
    }
    // 外部动作是写决定文件：先标记已发送（崩溃后转待核实，不自动重发），
    // 写成功再确认；失败时保持 sent 状态并保留错误。
    store.markOutboxSent(outcome.outboxId);
    const written = await write();
    store.markOutboxConfirmed(outcome.outboxId);
    return { file: written, created: true, storedDecision: outcome.decision };
  } finally {
    store.close();
  }
}

export async function decideRun(
  state: ProjectState,
  runId: string,
  decision: "approve" | "deny",
  requestRef?: RequestRef,
): Promise<{ ok: true; runId: string; decision: string; file: string }> {
  const run = state.runs[runId];
  if (!run) throw new Error(`unknown run: ${runId}`);
  if (requestRef) {
    const { recordSoloPermit } = await import("../app/solo-run.js");
    const committed = await commitDecision(
      state,
      runId,
      requestRef,
      { decision },
      () =>
        recordSoloPermit(
          decisionFile(state.dataDir, runId),
          requestKey(requestRef),
          decision,
        ),
    );
    return {
      ok: true,
      runId,
      decision: committed.storedDecision,
      file: committed.file,
    };
  }
  // 单会话运行逐次消费许可：队列里追加一条，第二次请求必须再决定。
  if (run.mode === "live") {
    const { appendSoloDecision } = await import("../app/solo-run.js");
    const file = await appendSoloDecision(
      decisionFile(state.dataDir, runId),
      decision,
    );
    return { ok: true, runId, decision, file };
  }
  const file = await patchDecisionFile(state.dataDir, runId, {
    permit: decision,
  });
  return { ok: true, runId, decision, file };
}

/**
 * 记录一条澄清答案。`requestRef` 的语义与 `decideRun` 相同：给出时按请求
 * 寻址，答案只会交给提问的那一条请求。
 */
export async function answerRun(
  state: ProjectState,
  runId: string,
  text: string,
  requestRef?: RequestRef,
): Promise<{ ok: true; runId: string; answer: string; file: string }> {
  if (!state.runs[runId]) throw new Error(`unknown run: ${runId}`);
  if (requestRef) {
    const { recordSoloAnswer } = await import("../app/solo-run.js");
    const committed = await commitDecision(
      state,
      runId,
      requestRef,
      { decision: "answer", text },
      () =>
        recordSoloAnswer(
          decisionFile(state.dataDir, runId),
          requestKey(requestRef),
          text,
        ),
    );
    return { ok: true, runId, answer: text, file: committed.file };
  }
  const file = await patchDecisionFile(state.dataDir, runId, { answer: text });
  return { ok: true, runId, answer: text, file };
}

export async function watchRun(
  state: ProjectState,
  runId: string,
): Promise<{
  runId: string;
  graphId: string;
  revision: number;
  daemonCount: 1;
  daemonInstanceId: string;
  pendingRequests: ProjectRunState["pendingRequests"];
  status: ProjectRunState["status"];
  reason?: string;
  mode?: "live" | "synthetic";
  /** 重开时的同屏内容（若该运行有真实会话）。 */
  view?: { lines: string[]; panes: number };
  /** 交付状态；`run deliver` 用同一份。 */
  delivery?: ProjectRunState["delivery"];
  /** 多节点运行的宿主验收记录。 */
  verification?: ProjectRunState["verification"];
  team?: TeamRunResult;
}> {
  const run = state.runs[runId];
  if (!run) throw new Error(`unknown run: ${runId}`);
  let view: { lines: string[]; panes: number } | undefined;
  if (run.viewPath) {
    try {
      const parsed = JSON.parse(await readFile(run.viewPath, "utf8")) as ViewState;
      view = { lines: renderSoloView(parsed), panes: parsed.panes.length };
    } catch {
      view = undefined;
    }
  }
  return {
    runId: run.runId,
    graphId: run.graphId,
    revision: run.revision,
    daemonCount: 1,
    daemonInstanceId: state.daemon.instanceId,
    pendingRequests: run.pendingRequests,
    status: run.status,
    ...(run.reason ? { reason: run.reason } : {}),
    ...(run.mode ? { mode: run.mode } : {}),
    ...(run.delivery ? { delivery: run.delivery } : {}),
    ...(run.verification ? { verification: run.verification } : {}),
    ...(view ? { view } : {}),
    team: (run as ProjectRunState & { team?: TeamRunResult }).team,
  };
}
