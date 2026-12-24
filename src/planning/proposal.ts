/**
 * 动态规划提案与回答（P1）。
 *
 * Lead（规划会话）只能通过结构化的 JSON 提案影响任务图；终端文本或自然语言
 * 输出不能直接当作操作指令。宿主在这里做三层校验：
 * 1. 提案 JSON 形状、唯一 ID、有效选项/推荐引用；
 * 2. 应用到草稿后重新跑 validateGraph（依赖、环、范围、验收、独立复核）；
 * 3. 回答必须绑定当前版本仍待决的问题与选项，过期/串题/未知/冲突一律拒绝。
 */

import type {
  DelegationMode,
  GraphNode,
  Issue,
  PlanAnswer,
  PlanCandidate,
  PlanPreview,
  PlanProposal,
  PlanQuestion,
  PlanQuestionOption,
  TaskGraph,
  TemplateName,
} from "./graph.js";
import { validateGraph } from "./graph.js";

export class PlanValidationError extends Error {
  readonly code: string;
  /** 服务层把带稳定码的领域失败透传到 receipt.code。 */
  readonly serviceCode: string;
  readonly issues: Issue[];

  constructor(code: string, message: string, issues: Issue[] = []) {
    super(message);
    this.name = "PlanValidationError";
    this.code = code;
    this.serviceCode = code;
    this.issues = issues;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const asString = (value: unknown, path: string, allowEmpty = false): string => {
  if (typeof value !== "string") {
    throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `${path} must be a string`);
  }
  const trimmed = value.trim();
  if (!allowEmpty && trimmed.length === 0) {
    throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `${path} must be non-empty`);
  }
  return allowEmpty ? value : trimmed;
};

const optionalString = (value: unknown, path: string): string | undefined =>
  value === undefined || value === null ? undefined : asString(value, path);

const stringArray = (value: unknown, path: string): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `${path} must be an array`);
  }
  return value.map((item, index) => asString(item, `${path}[${index}]`));
};

const normalizeQuestions = (value: unknown): PlanQuestion[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", "proposal.questions must be an array");
  }
  const ids = new Set<string>();
  return value.map((raw, index) => {
    const at = `proposal.questions[${index}]`;
    if (!isRecord(raw)) {
      throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `${at} must be an object`);
    }
    const id = asString(raw.id, `${at}.id`);
    if (ids.has(id)) {
      throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `duplicate question id: ${id}`);
    }
    ids.add(id);
    const text = asString(raw.text, `${at}.text`);
    let options: PlanQuestionOption[] = [];
    if (raw.options !== undefined && raw.options !== null) {
      if (!Array.isArray(raw.options)) {
        throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `${at}.options must be an array`);
      }
      const optionIds = new Set<string>();
      options = raw.options.map((entry, optionIndex) => {
        const optionAt = `${at}.options[${optionIndex}]`;
        if (!isRecord(entry)) {
          throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `${optionAt} must be an object`);
        }
        const optionId = asString(entry.id, `${optionAt}.id`);
        if (optionIds.has(optionId)) {
          throw new PlanValidationError(
            "ERR_PLAN_PROPOSAL_INVALID",
            `duplicate option id ${optionId} in question ${id}`,
          );
        }
        optionIds.add(optionId);
        const label = asString(entry.label, `${optionAt}.label`);
        const impact = optionalString(entry.impact, `${optionAt}.impact`);
        return { id: optionId, label, ...(impact !== undefined ? { impact } : {}) };
      });
    }
    const recommended = raw.recommendedOptionId;
    if (recommended !== undefined && recommended !== null) {
      if (typeof recommended !== "string" || !options.some((option) => option.id === recommended)) {
        throw new PlanValidationError(
          "ERR_PLAN_PROPOSAL_INVALID",
          `question ${id} recommends unknown option ${String(recommended)}`,
        );
      }
    }
    const recommendationReason =
      raw.recommendationReason === undefined || raw.recommendationReason === null
        ? null
        : asString(raw.recommendationReason, `${at}.recommendationReason`, true);
    return {
      id,
      text,
      options,
      ...(typeof recommended === "string" ? { recommendedOptionId: recommended } : { recommendedOptionId: null }),
      ...(recommendationReason !== null ? { recommendationReason } : { recommendationReason: null }),
    };
  });
};

const normalizeCandidates = (value: unknown): PlanCandidate[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", "proposal.candidates must be an array");
  }
  const ids = new Set<string>();
  return value.map((raw, index) => {
    const at = `proposal.candidates[${index}]`;
    if (!isRecord(raw)) {
      throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `${at} must be an object`);
    }
    const id = asString(raw.id, `${at}.id`);
    if (ids.has(id)) {
      throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `duplicate candidate id: ${id}`);
    }
    ids.add(id);
    const label = asString(raw.label, `${at}.label`);
    const summary = optionalString(raw.summary, `${at}.summary`);
    const impact = optionalString(raw.impact, `${at}.impact`);
    const reason = optionalString(raw.reason, `${at}.reason`);
    if (raw.recommended !== undefined && typeof raw.recommended !== "boolean") {
      throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `${at}.recommended must be boolean`);
    }
    return {
      id,
      label,
      ...(summary !== undefined ? { summary } : {}),
      ...(impact !== undefined ? { impact } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(raw.recommended !== undefined ? { recommended: raw.recommended } : {}),
    };
  });
};

/** 从 Lead 文本里抽取 JSON 并校验提案形状；非 JSON 文本不能产生操作。 */
export function parsePlanProposal(raw: unknown): PlanProposal {
  let value: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1]!.trim() : trimmed;
    try {
      value = JSON.parse(candidate);
    } catch {
      const start = candidate.indexOf("{");
      const end = candidate.lastIndexOf("}");
      if (start < 0 || end <= start) {
        throw new PlanValidationError(
          "ERR_PLAN_PROPOSAL_INVALID",
          "Lead returned no JSON proposal; plain display text cannot be used as an operation",
        );
      }
      try {
        value = JSON.parse(candidate.slice(start, end + 1));
      } catch (error) {
        throw new PlanValidationError(
          "ERR_PLAN_PROPOSAL_INVALID",
          `Lead proposal is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  if (!isRecord(value)) {
    throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", "Lead proposal must be a JSON object");
  }
  const proposal: PlanProposal = {};
  if (value.objective !== undefined) proposal.objective = asString(value.objective, "proposal.objective");
  if (value.template !== undefined) {
    if (
      value.template !== "auto" &&
      value.template !== "single-edit" &&
      value.template !== "literature" &&
      value.template !== "change-and-verify"
    ) {
      throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", "proposal.template is invalid");
    }
    proposal.template = value.template;
  }
  if (value.mode !== undefined) proposal.mode = asString(value.mode, "proposal.mode");
  proposal.questions = normalizeQuestions(value.questions);
  const candidates = normalizeCandidates(value.candidates);
  if (value.recommendedCandidateId !== undefined && value.recommendedCandidateId !== null) {
    const recommended = asString(value.recommendedCandidateId, "proposal.recommendedCandidateId");
    if (!candidates.some((candidate) => candidate.id === recommended)) {
      throw new PlanValidationError(
        "ERR_PLAN_PROPOSAL_INVALID",
        `proposal.recommendedCandidateId references unknown candidate ${recommended}`,
      );
    }
    proposal.recommendedCandidateId = recommended;
  } else {
    proposal.recommendedCandidateId = null;
  }
  proposal.recommendationReason =
    value.recommendationReason === undefined || value.recommendationReason === null
      ? null
      : asString(value.recommendationReason, "proposal.recommendationReason", true);
  if (candidates.length > 0) proposal.candidates = candidates;
  if (value.delegation !== undefined) {
    if (!isRecord(value.delegation)) {
      throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", "proposal.delegation must be an object");
    }
    const mode = value.delegation.mode;
    if (mode !== "auto" && mode !== "required" && mode !== "lead-only") {
      throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", "proposal.delegation.mode is invalid");
    }
    if (
      value.delegation.minimumWorkers !== undefined &&
      (!Number.isInteger(value.delegation.minimumWorkers) || (value.delegation.minimumWorkers as number) < 0)
    ) {
      throw new PlanValidationError(
        "ERR_PLAN_PROPOSAL_INVALID",
        "proposal.delegation.minimumWorkers must be a non-negative integer",
      );
    }
    proposal.delegation = {
      mode,
      ...(value.delegation.minimumWorkers !== undefined
        ? { minimumWorkers: value.delegation.minimumWorkers as number }
        : {}),
      ...(value.delegation.workerNodes !== undefined
        ? { workerNodes: stringArray(value.delegation.workerNodes, "proposal.delegation.workerNodes") }
        : {}),
      ...(value.delegation.distinctOwners !== undefined
        ? {
            distinctOwners: Array.isArray(value.delegation.distinctOwners)
              ? value.delegation.distinctOwners.map((pair, index) =>
                  stringArray(pair, `proposal.delegation.distinctOwners[${index}]`),
                )
              : (() => {
                  throw new PlanValidationError(
                    "ERR_PLAN_PROPOSAL_INVALID",
                    "proposal.delegation.distinctOwners must be an array",
                  );
                })(),
          }
        : {}),
      ...(value.delegation.reason !== undefined
        ? { reason: asString(value.delegation.reason, "proposal.delegation.reason", true) }
        : {}),
    };
  }
  if (value.nodes !== undefined) {
    if (!Array.isArray(value.nodes)) {
      throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", "proposal.nodes must be an array");
    }
    const nodes: Array<Record<string, unknown>> = [];
    const ids = new Set<string>();
    for (const [index, rawNode] of value.nodes.entries()) {
      if (!isRecord(rawNode)) {
        throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `proposal.nodes[${index}] must be an object`);
      }
      const id = asString(rawNode.id, `proposal.nodes[${index}].id`);
      if (ids.has(id)) {
        throw new PlanValidationError("ERR_PLAN_PROPOSAL_INVALID", `duplicate node id in proposal: ${id}`);
      }
      ids.add(id);
      nodes.push(rawNode);
    }
    proposal.nodes = nodes;
  }
  if (value.reasons !== undefined) proposal.reasons = stringArray(value.reasons, "proposal.reasons");
  if (value.clarifications !== undefined) {
    proposal.clarifications = stringArray(value.clarifications, "proposal.clarifications");
  }
  if (value.requiresConfirmation !== undefined) {
    if (typeof value.requiresConfirmation !== "boolean") {
      throw new PlanValidationError(
        "ERR_PLAN_PROPOSAL_INVALID",
        "proposal.requiresConfirmation must be boolean",
      );
    }
    proposal.requiresConfirmation = value.requiresConfirmation;
  }
  return proposal;
}

const READ_ONLY_ROLES = new Set(["lead", "analysis", "verification"]);

const nodeFromProposal = (
  raw: Record<string, unknown>,
  existing: GraphNode | undefined,
): GraphNode => {
  const id = raw.id as string;
  const role = asString(raw.role ?? existing?.role, `proposal node ${id}.role`);
  const readOnly = READ_ONLY_ROLES.has(role);
  const base: GraphNode =
    existing ??
    ({
      id,
      title: id,
      role,
      instruction: "",
      inputs: [],
      outputs: [],
      requiredCapabilities: readOnly
        ? ["conversation.read", "artifact.report"]
        : ["conversation.read", "workspace.write", "artifact.report"],
      workspacePolicy: readOnly ? "read-only" : "files",
      permissionProfile: readOnly ? "readonly" : "workspace-write",
      acceptance: [],
      readScopes: ["."],
      writeScopes: readOnly ? [] : ["."],
      approvalOperations: [],
      allowFileApproval: false,
      tempDir: `tmp/${id}`,
      owner: null,
    } as GraphNode);
  const merged: GraphNode = {
    ...base,
    ...(typeof raw.title === "string" ? { title: raw.title } : {}),
    ...(typeof raw.role === "string" ? { role: raw.role } : {}),
    ...(typeof raw.instruction === "string" ? { instruction: raw.instruction } : {}),
    ...(raw.inputs !== undefined ? { inputs: stringArray(raw.inputs, `proposal node ${id}.inputs`) } : {}),
    ...(raw.outputs !== undefined ? { outputs: stringArray(raw.outputs, `proposal node ${id}.outputs`) } : {}),
    ...(raw.requiredCapabilities !== undefined
      ? {
          requiredCapabilities: stringArray(
            raw.requiredCapabilities,
            `proposal node ${id}.requiredCapabilities`,
          ),
        }
      : {}),
    ...(typeof raw.workspacePolicy === "string" ? { workspacePolicy: raw.workspacePolicy } : {}),
    ...(typeof raw.permissionProfile === "string" ? { permissionProfile: raw.permissionProfile } : {}),
    ...(raw.acceptance !== undefined
      ? { acceptance: stringArray(raw.acceptance, `proposal node ${id}.acceptance`) }
      : {}),
    ...(raw.readScopes !== undefined
      ? { readScopes: stringArray(raw.readScopes, `proposal node ${id}.readScopes`) }
      : {}),
    ...(raw.writeScopes !== undefined
      ? { writeScopes: stringArray(raw.writeScopes, `proposal node ${id}.writeScopes`) }
      : {}),
    ...(raw.approvalOperations !== undefined
      ? { approvalOperations: stringArray(raw.approvalOperations, `proposal node ${id}.approvalOperations`) }
      : {}),
    ...(raw.allowFileApproval !== undefined
      ? {
          allowFileApproval: (() => {
            if (typeof raw.allowFileApproval !== "boolean") {
              throw new PlanValidationError(
                "ERR_PLAN_PROPOSAL_INVALID",
                `proposal node ${id}.allowFileApproval must be boolean`,
              );
            }
            return raw.allowFileApproval;
          })(),
        }
      : {}),
    ...(typeof raw.tempDir === "string" ? { tempDir: raw.tempDir } : {}),
    ...(raw.owner !== undefined ? { owner: raw.owner === null ? null : String(raw.owner) } : {}),
  };
  return merged;
};

export interface ApplyProposalOptions {
  source: PlanPreview["source"];
  previousQuestions?: PlanQuestion[];
}

/** 把通过形状校验的提案应用到草稿；宿主重新校验整图，失败抛 PlanValidationError。 */
export function applyProposal(
  graph: TaskGraph,
  proposal: PlanProposal,
  options: ApplyProposalOptions,
): TaskGraph {
  const next = clone(graph);
  if (proposal.objective !== undefined) next.objective = proposal.objective;
  if (proposal.template !== undefined && proposal.template !== "auto") {
    next.template = proposal.template as TemplateName;
  }
  if (proposal.nodes !== undefined) {
    const existing = new Map(next.nodes.map((node) => [node.id, node]));
    next.nodes = proposal.nodes.map((raw) => nodeFromProposal(raw, existing.get(raw.id as string)));
  }
  if (proposal.delegation) {
    next.delegation = {
      mode: proposal.delegation.mode as DelegationMode,
      minimumWorkers:
        proposal.delegation.minimumWorkers ?? next.delegation.minimumWorkers,
      workerNodes:
        proposal.delegation.workerNodes !== undefined
          ? [...proposal.delegation.workerNodes]
          : next.delegation.workerNodes,
      distinctOwners:
        proposal.delegation.distinctOwners !== undefined
          ? proposal.delegation.distinctOwners.map((pair) => [...pair])
          : next.delegation.distinctOwners,
    };
  }
  if (
    proposal.delegation?.mode === "lead-only" &&
    next.requiresIndependentReview === true
  ) {
    throw new PlanValidationError(
      "ERR_PLAN_REJECTED",
      "lead-only conflicts with the independent review required by this task",
      [
        {
          code: "INDEPENDENT_REVIEW_CONFLICT",
          severity: "error",
          message: "lead-only conflicts with the independent review required by this task",
        },
      ],
    );
  }
  const questions = proposal.questions ?? [];
  const validation = validateGraph(next);
  const errors = validation.filter((issue) => issue.severity === "error");
  if (errors.length > 0) {
    throw new PlanValidationError(
      "ERR_PLAN_REJECTED",
      `Lead proposal failed host validation: ${errors
        .map((issue) => `${issue.code}: ${issue.message}`)
        .join("; ")}`,
      errors,
    );
  }
  const questionBlockers: Issue[] = questions.map((question) => ({
    code: "PLAN_QUESTION_UNANSWERED",
    severity: "error",
    message: question.text,
    path: question.id,
  }));
  const baseBlockers = (next.blockers ?? []).filter(
    (issue) =>
      issue.code !== "PLAN_QUESTION_UNANSWERED" &&
      issue.code !== "NEEDS_USER_DECISION" &&
      issue.code !== "MISSING_ACCEPTANCE" &&
      issue.code !== "MALFORMED_SCOPE" &&
      issue.code !== "UNSCOPED_WRITE" &&
      issue.code !== "MISSING_APPROVAL_OPERATIONS" &&
      issue.code !== "READ_ONLY_HAS_WRITE_SCOPE" &&
      issue.code !== "MISSING_INDEPENDENT_REVIEW" &&
      issue.code !== "DISTINCT_OWNER_VIOLATION" &&
      issue.code !== "MISSING_REQUIRED_WORKER",
  );
  next.blockers = [...baseBlockers, ...questionBlockers];
  const preview: PlanPreview = {
    mode: proposal.mode ?? next.preview?.mode ?? next.workspace.mode,
    nodeCount: next.nodes.length,
    reasons: [
      ...(proposal.reasons ?? []),
      ...validation
        .filter((issue) => issue.severity === "warning")
        .map((issue) => issue.message),
    ],
    requiresConfirmation:
      proposal.requiresConfirmation ??
      (questions.length > 0 ||
        next.delegation.mode === "required" ||
        errors.length > 0),
    clarifications: questions.map((question) => question.text),
    questions,
    candidates:
      proposal.candidates !== undefined
        ? proposal.candidates
        : (next.preview?.candidates ?? []),
    recommendedCandidateId:
      proposal.recommendedCandidateId !== undefined
        ? proposal.recommendedCandidateId
        : (next.preview?.recommendedCandidateId ?? null),
    recommendationReason:
      proposal.recommendationReason !== undefined
        ? proposal.recommendationReason
        : (next.preview?.recommendationReason ?? null),
    source: options.source,
  };
  next.preview = preview;
  return next;
}

/** 校验一批回答对当前待决问题是否合法；拒绝过期、串题、未知选项和冲突重复。 */
export function validateAnswers(
  graph: TaskGraph,
  rawAnswers: unknown,
): PlanAnswer[] {
  if (!Array.isArray(rawAnswers) || rawAnswers.length === 0) {
    throw new PlanValidationError("ERR_PLAN_ANSWER_INVALID", "answers must be a non-empty array");
  }
  const pending = new Map(
    (graph.preview?.questions ?? []).map((question) => [question.id, question]),
  );
  const alreadyAnswered = new Set((graph.planning?.answers ?? []).map((a) => a.questionId));
  const normalized: PlanAnswer[] = [];
  const byQuestion = new Map<string, PlanAnswer>();
  for (const [index, raw] of rawAnswers.entries()) {
    const at = `answers[${index}]`;
    if (!isRecord(raw)) {
      throw new PlanValidationError("ERR_PLAN_ANSWER_INVALID", `${at} must be an object`);
    }
    if (typeof raw.questionId !== "string" || raw.questionId.trim() === "") {
      throw new PlanValidationError("ERR_PLAN_ANSWER_INVALID", `${at}.questionId must be non-empty`);
    }
    const questionId = raw.questionId.trim();
    if (alreadyAnswered.has(questionId)) {
      throw new PlanValidationError(
        "ERR_PLAN_ANSWER_STALE",
        `question ${questionId} was already answered in an earlier revision`,
      );
    }
    const question = pending.get(questionId);
    if (!question) {
      throw new PlanValidationError(
        "ERR_PLAN_ANSWER_STALE",
        `unknown or stale question: ${questionId} (current questions: ${
          [...pending.keys()].join(", ") || "none"
        })`,
      );
    }
    if (raw.optionId !== undefined && raw.optionId !== null && typeof raw.optionId !== "string") {
      throw new PlanValidationError("ERR_PLAN_ANSWER_INVALID", `${at}.optionId must be string`);
    }
    if (raw.text !== undefined && raw.text !== null && typeof raw.text !== "string") {
      throw new PlanValidationError("ERR_PLAN_ANSWER_INVALID", `${at}.text must be string`);
    }
    const optionId =
      typeof raw.optionId === "string" && raw.optionId.trim() !== ""
        ? raw.optionId.trim()
        : undefined;
    const text =
      typeof raw.text === "string" ? raw.text : undefined;
    if (optionId !== undefined) {
      if (!question.options.some((option) => option.id === optionId)) {
        throw new PlanValidationError(
          "ERR_PLAN_ANSWER_UNKNOWN_OPTION",
          `unknown option ${optionId} for question ${questionId} (available: ${
            question.options.map((option) => option.id).join(", ") || "none"
          })`,
        );
      }
    }
    if (optionId === undefined && (text === undefined || text.trim() === "")) {
      throw new PlanValidationError(
        "ERR_PLAN_ANSWER_INVALID",
        `question ${questionId} requires an optionId or non-empty text`,
      );
    }
    const answer: PlanAnswer = {
      questionId,
      ...(optionId !== undefined ? { optionId } : {}),
      ...(text !== undefined ? { text } : {}),
    };
    const prior = byQuestion.get(questionId);
    if (prior) {
      if (
        prior.optionId !== answer.optionId ||
        prior.text !== answer.text
      ) {
        throw new PlanValidationError(
          "ERR_PLAN_ANSWER_CONFLICT",
          `conflicting duplicate answers for question ${questionId}`,
        );
      }
      continue;
    }
    byQuestion.set(questionId, answer);
    normalized.push(answer);
  }
  return normalized;
}

/** 无 Lead 修订能力时把回答本地落进草稿：清掉已回答的问题/阻塞，保留其余问题。 */
export function applyAnswersLocally(
  graph: TaskGraph,
  answers: PlanAnswer[],
  source?: PlanPreview["source"],
): TaskGraph {
  const next = clone(graph);
  const answeredIds = new Set(answers.map((answer) => answer.questionId));
  const previousQuestions = next.preview?.questions ?? [];
  const remaining = previousQuestions.filter((question) => !answeredIds.has(question.id));
  next.blockers = (next.blockers ?? []).filter(
    (issue) =>
      !(issue.code === "PLAN_QUESTION_UNANSWERED" && issue.path !== undefined && answeredIds.has(issue.path)),
  );
  const answeredTexts = new Set(
    previousQuestions
      .filter((question) => answeredIds.has(question.id))
      .map((question) => question.text),
  );
  next.preview = {
    ...(next.preview ?? {
      mode: next.workspace.mode,
      nodeCount: next.nodes.length,
      reasons: [],
      requiresConfirmation: true,
      clarifications: [],
      questions: [],
    }),
    nodeCount: next.nodes.length,
    questions: remaining,
    clarifications: remaining.map((question) => question.text),
    reasons: (next.preview?.reasons ?? []).filter((reason) => !answeredTexts.has(reason)),
    requiresConfirmation: true,
    ...(source ? { source } : {}),
  };
  const prior = next.planning?.answers ?? [];
  next.planning = next.planning
    ? { ...next.planning, answers: [...prior, ...answers] }
    : {
        sessionId: `plan_${next.graphId}`,
        source: source ?? "fixture",
        context: {
          goal: next.objective,
          workspace: { root: next.workspace.root, hasGit: next.workspace.mode === "git" },
          constraints: { ...next.constraints },
          preferences: { filePolicy: "auto" },
          availableAgents: [],
          previousAnswers: [...answers],
          draft: {
            graphId: next.graphId,
            revision: next.revision,
            objective: next.objective,
            mode: next.preview.mode,
            delegation: next.delegation,
            nodes: [],
          },
        },
        answers: [...answers],
      };
  return next;
}
