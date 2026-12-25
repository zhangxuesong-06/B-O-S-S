/**
 * 任务图确认页（F5）。
 *
 * 旧向导创建后立刻确认并启动——用户看到的图只是通知，不是可审阅的草案。
 * 这里把草案摊开给人看：建议人数、理由、角色与配置、读写目录、审批操作、
 * 依赖、交付物、验收方式，阻塞项给出可做的动作。
 *
 * 三条口径：
 * - **多节点待确认、含澄清或用户取消时，绝不发 `run.start`**；
 * - **确认用刚显示的图版本**：`snapshot.revision` 与 `graph.revision` 是两回事，
 *   确认发的是 `graph.revision`；
 * - **选图查询要校验返回的 `graphId`**：项目里已有旧运行时，不能让旧图顶替
 *   刚生成的草案。
 */

import type { BackendSnapshot, TaskGraphSnapshot } from "../frontend/contracts.js";

/** 确认页给用户的选项。 */
export type ConfirmChoice = "confirm" | "cancel" | "adjust";

/** 确认页上可编辑的一个节点。 */
export interface DraftNodeView {
  nodeId: string;
  title: string;
  role: string;
  readScopes: string[];
  writeScopes: string[];
  acceptance: string[];
}

/**
 * 一条阻塞项，区分能靠用户操作解决与运行环境不足。
 *
 * 旧实现只给消息文本，向导一律停下。可回答的阻塞与运行条件不足的阻塞处理
 * 方式不同：前者继续让用户输入，后者才停下说明补救办法。
 */
export interface DraftBlocker {
  code: string;
  message: string;
  /** 用户能在确认页里解决它（回答问题、补范围、改分工）。 */
  answerable: boolean;
  /** 后端给出的定位：问题标识或工作区路径；没有时为 null。 */
  path: string | null;
}

/** 确认页上的一个选项。全部来自后端提案，前端不生成、不补全。 */
export interface DraftOptionView {
  id: string;
  label: string;
  impact: string | null;
}

/** 确认页上的一道待决问题。 */
export interface DraftQuestionView {
  id: string;
  text: string;
  /** 空数组表示开放题：用户自由回答，没有选项可选。 */
  options: DraftOptionView[];
  recommendedOptionId: string | null;
  recommendationReason: string | null;
}

/** 确认页上的一个候选方案。 */
export interface DraftCandidateView {
  id: string;
  label: string;
  summary: string | null;
  impact: string | null;
  recommended: boolean;
  reason: string | null;
}

/** 提案来源；`fixture` 只在开发时出现，界面上如实标注，不当成 Lead 提案。 */
export type DraftPlanSource = "lead" | "fixture" | "template" | "fallback";

/** Lead 规划失败的分类（与 `leadError` 配套）。 */
export type DraftLeadErrorKind =
  | "no_proposal"
  | "invalid_proposal"
  | "validation_failed"
  | "planning_failed";

export interface DraftView {
  graphId: string;
  revision: number;
  lines: string[];
  /** 后端判定这张图需要用户拍板才能开始。 */
  requiresConfirmation: boolean;
  /** 需要用户先回答的澄清问题；非空时不能直接确认。 */
  clarifications: string[];
  /** 阻塞项；非空时确认前必须处理。 */
  blockers: string[];
  /** 带代码的阻塞项，供向导区分处理。 */
  blockerDetails: DraftBlocker[];
  /** 可编辑的节点；确认页按它选节点、改范围与验收。 */
  nodes: DraftNodeView[];
  /** 待决问题（P1 动态提案）；零问题为 []。 */
  questions: DraftQuestionView[];
  /** 候选方案；后端没给时为 []。 */
  candidates: DraftCandidateView[];
  recommendedCandidateId: string | null;
  recommendationReason: string | null;
  source: DraftPlanSource | null;
  leadError: string | null;
  leadErrorKind: DraftLeadErrorKind | null;
}

/**
 * 用户在确认页里能解决的阻塞码。
 *
 * 不是猜的：updateTask（src/cli/tasks.ts）成功后会清掉这些码——改目标、
 * 改分工、改节点范围与验收分别对应其中几类。其余阻塞（缺 Agent、缺角色、
 * 图结构错误等）在确认页里无能为力，向导应当停下并说明补救办法。
 */
const ANSWERABLE_BLOCKER_CODES: ReadonlySet<string> = new Set([
  // 回答待决问题可解（P1 动态提案）。
  "PLAN_QUESTION_UNANSWERED",
  // 改目标或回答澄清可解。
  "NEEDS_USER_DECISION",
  // 改分工可解。
  "LEAD_SOLO_CONFLICT",
  "INDEPENDENT_REVIEW_CONFLICT",
  "MISSING_INDEPENDENT_REVIEW",
  "MISSING_WORKERS",
  "MISSING_REQUIRED_WORKER",
  // 改节点范围与验收可解。
  "MISSING_ACCEPTANCE",
  "MALFORMED_SCOPE",
  "UNSCOPED_WRITE",
  "MISSING_APPROVAL_OPERATIONS",
  "READ_ONLY_HAS_WRITE_SCOPE",
]);

/** 图的节点是否带 B6 的详情字段；旧快照可缺省。 */
const nodeDetail = (node: TaskGraphSnapshot["nodes"][number]) => {
  const n = node as unknown as Record<string, unknown>;
  return {
    inputs: Array.isArray(n.inputs) ? (n.inputs as string[]) : [],
    outputs: Array.isArray(n.outputs) ? (n.outputs as string[]) : [],
    acceptance: Array.isArray(n.acceptance) ? (n.acceptance as string[]) : [],
    approvalOperations: Array.isArray(n.approvalOperations)
      ? (n.approvalOperations as string[])
      : [],
    allowFileApproval: n.allowFileApproval === true,
    suggestedConfig: (n.suggestedConfig ?? null) as
      | { configId: string; agentId: string; product: string; model: string | null }
      | null,
  };
};

/** 提案来源的界面说法；只描述来源，不替后端编内容。 */
const SOURCE_LABEL: Record<DraftPlanSource, string> = {
  lead: "Lead 动态提案",
  fixture: "夹具提案（仅开发用，不是真实 Lead 的判断）",
  template: "模板",
  fallback: "降级草稿（Lead 没能出图）",
};

const LEAD_ERROR_KINDS: ReadonlySet<string> = new Set([
  "no_proposal",
  "invalid_proposal",
  "validation_failed",
  "planning_failed",
]);

/**
 * Lead 规划失败时给用户的说法。
 *
 * 四类失败能做的事不同：没出图可以重试或换 Lead；提案形状或整图校验不过，
 * 只能调约束或手工改草案；规划会话本身跑不起来要查环境。分类缺失时只复述
 * 后端给的原因，不替它猜是哪一类。
 */
export function describeLeadError(
  kind: DraftLeadErrorKind | null,
  message: string | null,
): string[] {
  if (!message && !kind) return [];
  const reason = message ? `后端原因：${message}` : "后端没有给出原因";
  switch (kind) {
    case "no_proposal":
      return ["Lead 没有给出可解析的提案：可以重试，或换一个 Lead。", reason];
    case "invalid_proposal":
      return ["Lead 的提案没通过形状校验：可以调整约束，或直接在下面编辑草案。", reason];
    case "validation_failed":
      return ["Lead 的提案没通过整图校验：可以调整约束，或直接在下面编辑草案。", reason];
    case "planning_failed":
      return ["规划会话本身运行异常：检查运行环境后重试。", reason];
    default:
      return ["Lead 规划没有成功。", reason];
  }
}

const asText = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 选项按后端给的原样读；没有标识的选项无法按 ID 提交，不进确认页。 */
const optionViews = (value: unknown): DraftOptionView[] =>
  asArray(value)
    .filter(isRecord)
    .map((option) => ({
      id: typeof option.id === "string" ? option.id : "",
      label: typeof option.label === "string" ? option.label : "",
      impact: asText(option.impact),
    }))
    .filter((option) => option.id.length > 0);

const questionViews = (value: unknown): DraftQuestionView[] =>
  asArray(value)
    .filter(isRecord)
    .map((question) => ({
      id: typeof question.id === "string" ? question.id : "",
      text: typeof question.text === "string" ? question.text : "",
      // 空数组（或缺席）就是开放题：用户自由回答，没有选项可选。
      options: optionViews(question.options),
      recommendedOptionId: asText(question.recommendedOptionId),
      recommendationReason: asText(question.recommendationReason),
    }))
    .filter((question) => question.id.length > 0);

const candidateViews = (value: unknown): DraftCandidateView[] =>
  asArray(value)
    .filter(isRecord)
    .map((candidate) => ({
      id: typeof candidate.id === "string" ? candidate.id : "",
      label: typeof candidate.label === "string" ? candidate.label : "",
      summary: asText(candidate.summary),
      impact: asText(candidate.impact),
      recommended: candidate.recommended === true,
      reason: asText(candidate.reason),
    }))
    .filter((candidate) => candidate.id.length > 0);

/**
 * 把一张草案图说成用户能审阅的样子。
 *
 * `expectedGraphId` 给出时校验返回的 `graphId`：项目里留着旧运行时，
 * 按图查询拿回旧图会让用户确认一张不是自己刚要的图。
 */
export function describeDraft(
  snapshot: BackendSnapshot,
  expectedGraphId?: string,
): DraftView {
  const graph = snapshot.graph;
  if (!graph) {
    return {
      graphId: expectedGraphId ?? "",
      revision: 0,
      lines: ["任务图：后端没有返回草案"],
      requiresConfirmation: true,
      clarifications: [],
      blockers: ["后端没有返回任务图，无法确认"],
      blockerDetails: [
        {
          code: "NO_GRAPH",
          message: "后端没有返回任务图，无法确认",
          answerable: false,
          path: null,
        },
      ],
      nodes: [],
      questions: [],
      candidates: [],
      recommendedCandidateId: null,
      recommendationReason: null,
      source: null,
      leadError: null,
      leadErrorKind: null,
    };
  }
  if (expectedGraphId !== undefined && graph.graphId !== expectedGraphId) {
    return {
      graphId: graph.graphId,
      revision: graph.revision,
      lines: [
        `任务图对不上：要的是 ${expectedGraphId}，拿到的是 ${graph.graphId}`,
        "项目里可能留着旧运行；请重新创建任务，避免确认一张不是刚生成的图。",
      ],
      requiresConfirmation: true,
      clarifications: [],
      blockers: ["拿到的图不是刚生成的草案"],
      blockerDetails: [
        {
          code: "GRAPH_MISMATCH",
          message: "拿到的图不是刚生成的草案",
          answerable: false,
          path: null,
        },
      ],
      nodes: [],
      questions: [],
      candidates: [],
      recommendedCandidateId: null,
      recommendationReason: null,
      source: null,
      leadError: null,
      leadErrorKind: null,
    };
  }

  // 数组字段都可能缺席（旧快照或部分构造）：一律按空数组读，不让渲染抛错。
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  const blockers = Array.isArray(graph.blockers) ? graph.blockers : [];
  const issues = Array.isArray(graph.issues) ? graph.issues : [];
  const nodeScopes = (node: TaskGraphSnapshot["nodes"][number]) => ({
    read: Array.isArray(node.readScopes) ? node.readScopes : [],
    write: Array.isArray(node.writeScopes) ? node.writeScopes : [],
  });

  const lines: string[] = [];
  lines.push(`任务图 ${graph.graphId} · 版本 ${graph.revision} · ${graph.state}`);
  lines.push(`目标：${graph.objective}`);

  const preview = graph.preview;
  // 提案内容一律从后端给的字段读：问题、选项、候选、推荐与理由都不在这里生成，
  // 也不按任务类型补默认答案。字段缺席或形状不对时按"没有"处理，不让渲染抛错。
  const questions = questionViews(preview?.questions);
  const candidates = candidateViews(preview?.candidates);
  const recommendedCandidateId = asText(preview?.recommendedCandidateId);
  const recommendationReason = asText(preview?.recommendationReason);
  const sourceValue = (preview as { source?: unknown } | undefined)?.source;
  const source =
    typeof sourceValue === "string" && sourceValue in SOURCE_LABEL
      ? (sourceValue as DraftPlanSource)
      : null;
  const leadError = asText(preview?.leadError);
  const leadErrorKindValue = (preview as { leadErrorKind?: unknown } | undefined)
    ?.leadErrorKind;
  const leadErrorKind =
    typeof leadErrorKindValue === "string" && LEAD_ERROR_KINDS.has(leadErrorKindValue)
      ? (leadErrorKindValue as DraftLeadErrorKind)
      : null;

  if (preview) {
    lines.push(`建议人数：${preview.nodeCount} 个节点（${preview.mode}）`);
    if (Array.isArray(preview.reasons) && preview.reasons.length > 0) {
      lines.push(`理由：${preview.reasons.join("；")}`);
    }
  }
  if (source) lines.push(`提案来源：${SOURCE_LABEL[source]}`);
  for (const line of describeLeadError(leadErrorKind, leadError)) lines.push(line);
  if (candidates.length > 0) {
    // 候选方案**只供阅读**（后端 2026-12-25c 定为 A）：不新增 `candidateId`，
    // 也不把候选合成假的问题/选项标识——需要用户选择的互斥方案由 Lead 写成
    // `questions[]` 里带 `options` 的问题，走现有 `answers[]` 通道。
    lines.push("候选方案：");
    lines.push("  （仅供阅读；需要你选择的互斥方案会作为问题单独出现）");
    candidates.forEach((candidate, index) => {
      lines.push(
        `  ${index + 1}. ${candidate.label}${candidate.recommended ? "（推荐）" : ""}`,
      );
      if (candidate.summary) lines.push(`     ${candidate.summary}`);
      if (candidate.impact) lines.push(`     影响：${candidate.impact}`);
      if (candidate.reason) lines.push(`     理由：${candidate.reason}`);
    });
    if (recommendedCandidateId) {
      const recommended = candidates.find(
        (candidate) => candidate.id === recommendedCandidateId,
      );
      lines.push(
        `推荐方案：${recommended?.label ?? recommendedCandidateId}` +
          (recommendationReason ? `（${recommendationReason}）` : ""),
      );
    }
  }
  const delegation = graph.delegation;
  if (delegation) {
    lines.push(
      `分工：${delegation.mode}，最少 ${delegation.minimumWorkers} 个成员` +
        (delegation.workerNodes.length > 0
          ? `（${delegation.workerNodes.join("、")}）`
          : ""),
    );
  }
  if (graph.requiresIndependentReview === true) {
    lines.push("需要独立复核：会保留独立岗位，不合并成一人");
  }

  lines.push("节点：");
  for (const node of nodes) {
    const detail = nodeDetail(node);
    const scope =
      node.writeScopes.length > 0 ? `可写 ${node.writeScopes.join("、")}` : "只读";
    lines.push(`  ${node.nodeId} · ${node.title} · ${node.role} · ${scope}`);
    if (detail.suggestedConfig) {
      const c = detail.suggestedConfig;
      lines.push(
        `    配置：${c.product}${c.model ? ` · ${c.model}` : ""}（${c.agentId}）`,
      );
    }
    if (detail.approvalOperations.length > 0 || detail.allowFileApproval) {
      const ops = detail.approvalOperations.join("、");
      lines.push(
        `    审批：${ops || "无具名操作"}${detail.allowFileApproval ? "（含文件许可）" : ""}`,
      );
    }
    // 图节点快照不带 dependsOn：依赖从 depends_on 边推导。
    const upstream = edges
      .filter((edge) => edge.kind === "depends_on" && edge.to === node.nodeId)
      .map((edge) => edge.from);
    const deps = upstream.length > 0 ? upstream.join("、") : "无";
    const outputs = detail.outputs.length > 0 ? detail.outputs.join("、") : "无";
    lines.push(`    依赖：${deps}  交付物：${outputs}`);
    if (detail.acceptance.length > 0) {
      lines.push(`    验收：${detail.acceptance.join("；")}`);
    }
  }

  if (edges.length > 0) {
    lines.push("依赖链：");
    for (const edge of edges) {
      lines.push(
        `  ${edge.from} → ${edge.to}（${edge.kind === "depends_on" ? "等待上游" : "提供产物"}）`,
      );
    }
  }
  const finalAcceptance = graph.finalAcceptance;
  if (finalAcceptance) {
    const evidence =
      finalAcceptance.requiredEvidence.length > 0
        ? `（${finalAcceptance.requiredEvidence.join("、")}）`
        : "";
    lines.push(
      `验收方式：${finalAcceptance.mode === "user" ? "用户验收" : "自动验收"}${evidence}`,
    );
  }

  const blockerMessages = blockers.map((b) => b.message);
  if (blockerMessages.length > 0) {
    lines.push("阻塞项：");
    for (const message of blockerMessages) lines.push(`  ${message}`);
    lines.push("可做的动作：补配 Agent / 改目标 / 调整范围（改完由后端生成新版本）");
  }
  const errorIssues = issues.filter((i) => i.severity === "error");
  if (errorIssues.length > 0) {
    lines.push("校验问题：");
    for (const issue of errorIssues) lines.push(`  ${issue.message}`);
  }
  const clarifications = Array.isArray(preview?.clarifications) ? preview.clarifications : [];
  if (questions.length > 0) {
    lines.push("需要先回答：");
    for (const question of questions) {
      lines.push(`  ${question.text}（${question.id}）`);
      if (question.options.length === 0) {
        lines.push("    开放题：没有选项，请直接输入你的回答。");
      } else {
        question.options.forEach((option, index) => {
          lines.push(
            `    ${index + 1}. ${option.label}${option.impact ? ` — ${option.impact}` : ""}`,
          );
        });
      }
      if (question.recommendedOptionId) {
        const recommended = question.options.find(
          (option) => option.id === question.recommendedOptionId,
        );
        lines.push(
          `    推荐：${recommended?.label ?? question.recommendedOptionId}` +
            (question.recommendationReason ? `（${question.recommendationReason}）` : ""),
        );
      }
    }
  } else if (clarifications.length > 0) {
    // 旧快照只有字符串澄清：只显示原文，不从字符串里猜选项。
    lines.push("需要先回答：");
    for (const question of clarifications) lines.push(`  ${question}`);
  }

  return {
    graphId: graph.graphId,
    revision: graph.revision,
    lines,
    // 后端判定需要确认、或有阻塞项/澄清/待决问题时，都不能直接开跑。
    requiresConfirmation:
      preview?.requiresConfirmation === true ||
      blockerMessages.length > 0 ||
      clarifications.length > 0 ||
      questions.length > 0 ||
      nodes.length > 1,
    clarifications,
    blockers: blockerMessages,
    blockerDetails: blockers.map((b) => ({
      code: b.code,
      message: b.message,
      answerable: ANSWERABLE_BLOCKER_CODES.has(b.code),
      path: asText((b as { path?: unknown }).path),
    })),
    nodes: nodes.map((node) => ({
      nodeId: node.nodeId,
      title: node.title,
      role: node.role,
      readScopes: nodeScopes(node).read,
      writeScopes: nodeScopes(node).write,
      acceptance: nodeDetail(node).acceptance,
    })),
    questions,
    candidates,
    recommendedCandidateId,
    recommendationReason,
    source,
    leadError,
    leadErrorKind,
  };
}

/** 分工三选一。 */
export type DelegationChoice = "auto" | "required" | "lead-only";

/**
 * 一条回答：按**问题标识与选项标识**提交，不带序号、不带标签。
 *
 * 选项标签会变、序号只是显示顺序；只有标识是后端认的东西。开放题不带
 * `optionId`，选择题的 `text` 是选择之后的补充说明。
 */
export interface DraftAnswer {
  questionId: string;
  optionId?: string | null;
  text?: string | null;
}

/**
 * 用户在确认页可选的修订动作。
 *
 * `node` 只带**用户实际改过的字段**——没改的键不出现，后端因此不会动它们。
 * 带 `undefined` 与不带是两回事：带 `undefined` 表示"用户明确清空"，不带表示
 * "保持原样"。这里不折叠这两种意图。
 */
export type AdjustAction =
  | { kind: "delegation"; delegation: DelegationChoice }
  | { kind: "goal"; goal: string }
  | {
      kind: "node";
      nodeId: string;
      readScopes?: string[];
      writeScopes?: string[];
      acceptance?: string[];
    }
  | { kind: "answers"; answers: DraftAnswer[] };

/** 一次节点编辑：哪些字段用户碰过。 */
export interface NodeEdit {
  readScopes?: string[];
  writeScopes?: string[];
  acceptance?: string[];
}

/**
 * 回答在发出前先自查一遍：返回问题说明，空数组表示可以发。
 *
 * 只做后端也会拒的那几类（问题不在当前草案、选项不属于该题、开放题缺文本、
 * 同一题重复回答），目的是别把注定被拒的请求发出去、也别让用户在"我明明选了"
 * 之后才看到失败。**不替后端裁决**：后端仍有版本门禁与自己的校验。
 */
export function checkAnswers(draft: DraftView, answers: DraftAnswer[]): string[] {
  const problems: string[] = [];
  if (answers.length === 0) {
    problems.push("没有可提交的回答。");
    return problems;
  }
  const seen = new Set<string>();
  for (const answer of answers) {
    const question = draft.questions.find((entry) => entry.id === answer.questionId);
    if (!question) {
      problems.push(
        `问题「${answer.questionId}」不在当前草案里：可能已被回答或已随新版本失效，请重新审阅后再答。`,
      );
      continue;
    }
    if (seen.has(answer.questionId)) {
      problems.push(`问题「${question.text}」被回答了两次：请只保留一条。`);
      continue;
    }
    seen.add(answer.questionId);
    const optionId = answer.optionId ?? null;
    const text = (answer.text ?? "").trim();
    if (question.options.length === 0) {
      // 开放题：只能给文本，给选项后端会按未知选项拒。
      if (optionId) {
        problems.push(`问题「${question.text}」是开放题，不能带选项。`);
      }
      if (text.length === 0) {
        problems.push(`问题「${question.text}」需要填写回答。`);
      }
      continue;
    }
    if (!optionId) {
      problems.push(`问题「${question.text}」需要先从选项里选一个。`);
      continue;
    }
    if (!question.options.some((option) => option.id === optionId)) {
      problems.push(
        `选项「${optionId}」不属于问题「${question.text}」：请重新选择，不要沿用旧版本的选项。`,
      );
    }
  }
  return problems;
}

/**
 * 修订请求体：只带用户改的那一项。
 *
 * `revision` 必须是**刚显示给用户的那个版本**：后端按它比对，不一致就拒，
 * 用户看到的是旧草案而确认的是新图。
 */
export function buildUpdate(
  draft: DraftView,
  action: AdjustAction,
): {
  type: "task.update";
  graphId: string;
  revision: number;
  goal?: string;
  delegation?: DelegationChoice;
  changes?: Array<{
    nodeId: string;
    readScopes?: string[];
    writeScopes?: string[];
    acceptance?: string[];
  }>;
  answers?: DraftAnswer[];
} {
  const base = { type: "task.update" as const, graphId: draft.graphId, revision: draft.revision };
  if (action.kind === "delegation") return { ...base, delegation: action.delegation };
  if (action.kind === "goal") return { ...base, goal: action.goal };
  if (action.kind === "answers") {
    // 只带真正有值的键：空文本与没填是两回事，带空串会被后端当成"给了空答案"。
    const answers = action.answers.map((answer) => {
      const entry: DraftAnswer = { questionId: answer.questionId };
      if (answer.optionId) entry.optionId = answer.optionId;
      const text = (answer.text ?? "").trim();
      if (text.length > 0) entry.text = text;
      return entry;
    });
    return { ...base, answers };
  }
  // 节点修订：只带用户碰过的键。`in` 判据而不是真值判断——空数组是
  // "明确清空"，真值判断会把清空整个丢掉。
  const change: {
    nodeId: string;
    readScopes?: string[];
    writeScopes?: string[];
    acceptance?: string[];
  } = { nodeId: action.nodeId };
  if ("readScopes" in action) change.readScopes = action.readScopes;
  if ("writeScopes" in action) change.writeScopes = action.writeScopes;
  if ("acceptance" in action) change.acceptance = action.acceptance;
  return { ...base, changes: [change] };
}

/**
 * 把一行用户输入解析成路径或条件列表。
 *
 * 只按逗号类分隔符切（英文逗号、中文逗号、顿号、分号、换行），**不按空格**——
 * 路径与验收条件里本来就有空格，按空格切会把 `src/my files/` 拆成两项。
 * 两端空白去掉。空输入得到**空数组**：这是"清空"，不是"不改"，调用方要按
 * 意图区分。
 */
export function parseListInput(text: string): string[] {
  return text
    .split(/[,，、;\n\r]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** 修订后必须重新确认：后端把图打回草稿、版本加一。 */
export const revisionAfterUpdate = (current: number): number => current + 1;

/**
 * 需不需要用户拍板。
 *
 * 明确的小修改且后端判定可直接开始时保留短路径——不是每次都要多问一遍。
 */
export const needsConfirmation = (draft: DraftView): boolean =>
  draft.requiresConfirmation;
