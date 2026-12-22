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
}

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
  if (preview) {
    lines.push(`建议人数：${preview.nodeCount} 个节点（${preview.mode}）`);
    if (preview.reasons.length > 0) {
      lines.push(`理由：${preview.reasons.join("；")}`);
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
    const upstream = graph.edges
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
  const clarifications = preview?.clarifications ?? [];
  if (clarifications.length > 0) {
    lines.push("需要先回答：");
    for (const question of clarifications) lines.push(`  ${question}`);
  }

  return {
    graphId: graph.graphId,
    revision: graph.revision,
    lines,
    // 后端判定需要确认、或有阻塞项/澄清时，都不能直接开跑。
    requiresConfirmation:
      preview?.requiresConfirmation === true ||
      blockerMessages.length > 0 ||
      clarifications.length > 0 ||
      graph.nodes.length > 1,
    clarifications,
    blockers: blockerMessages,
  };
}

/** 分工三选一。 */
export type DelegationChoice = "auto" | "required" | "lead-only";

/** 用户在确认页可选的修订动作。 */
export type AdjustAction =
  | { kind: "delegation"; delegation: DelegationChoice }
  | { kind: "goal"; goal: string }
  | { kind: "scope"; nodeId: string; writeScopes: string[] };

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
  changes?: Array<{ nodeId: string; writeScopes: string[] }>;
} {
  const base = { type: "task.update" as const, graphId: draft.graphId, revision: draft.revision };
  if (action.kind === "delegation") return { ...base, delegation: action.delegation };
  if (action.kind === "goal") return { ...base, goal: action.goal };
  return { ...base, changes: [{ nodeId: action.nodeId, writeScopes: action.writeScopes }] };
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
