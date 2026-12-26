/**
 * 同屏管理界面的文案与行（F4）。
 *
 * 这里只做"把快照与视图状态说成人话"：状态措辞、窗格标题、集中待办区。
 * 不产生命令——决定仍然由 `ui/management.ts` 按完整 `RequestRef` 生成。
 *
 * 三条口径：
 * - **区分等待的种类**：等依赖、运行、等许可、等答复、待验收、失败、阻塞、
 *   结束是八件不同的事。笼统说"等待中"会让用户不知道该不该动手。
 * - **不伪造身份**：没登记的字段显示"未知"，不补一个看起来合理的值。
 * - **心跳不推进进展**：只有真实进展才更新"最近进展"的时间。
 */

import type { BackendSnapshot, NodeSnapshot } from "../frontend/contracts.js";
import { listApprovals, type ApprovalView } from "./management.js";
import type { UiPane, ViewState } from "./transcript.js";

/** 节点在等什么；没有节点信息时按窗格自己的状态说。 */
export type StageKind =
  | "waiting-dependency"
  | "running"
  | "awaiting-permission"
  | "awaiting-answer"
  | "awaiting-verification"
  | "paused"
  | "failed"
  | "blocked"
  | "finished";

/**
 * 一个窗格此刻在等什么。
 *
 * 节点状态与窗格状态合起来看，**顺序要紧**：窗格说 `waiting` 时要看节点——
 * 节点还没轮到它跑就是"等依赖"，节点在跑而窗格停住才是"待验收"。反过来判
 * 会把等依赖说成待验收，用户会去等一个还没开始的节点验收。
 *
 * 暂停（契约里节点与运行都有 `paused`）排在待决请求之后：暂停期间许可与澄清
 * **仍然可答**，不能因为节点暂停就把"等许可"说成"已暂停"，那会让用户以为
 * 不用管了。窗格还在 `running` 时也不说暂停——进行中的回合不被打断。
 */
export function stageOf(pane: UiPane, node: NodeSnapshot | undefined): StageKind {
  if (pane.status === "failed") return "failed";
  if (pane.status === "blocked") return "blocked";
  if (pane.status === "done") return "finished";
  if (pane.status === "awaiting_permission") return "awaiting-permission";
  if (pane.status === "awaiting_user") {
    // 澄清请求只能靠回答处理；许可请求才走批准/拒绝。
    return pane.pendingApprovals.some((approval) => approval.ref.kind === "ask")
      ? "awaiting-answer"
      : "awaiting-permission";
  }
  if (node && node.status === "paused" && pane.status !== "running") return "paused";
  // 节点还没轮到它跑：无论是在等上游还是等轮次，用户此刻都没法动手。
  if (node && node.status === "pending") return "waiting-dependency";
  if (pane.status === "waiting") return "awaiting-verification";
  return "running";
}

const STAGE_LABEL: Record<StageKind, string> = {
  "waiting-dependency": "等依赖",
  running: "运行",
  "awaiting-permission": "等许可",
  "awaiting-answer": "等答复",
  "awaiting-verification": "待验收",
  paused: "已暂停",
  failed: "失败",
  blocked: "阻塞",
  finished: "结束",
};

/** 状态的中文说法。 */
export const stageLabel = (stage: StageKind): string => STAGE_LABEL[stage];

/** 窗格当前动作：最近一条工具或消息条目的摘要；没有就明说没有。 */
export function currentAction(pane: UiPane): string {
  for (let index = pane.entries.length - 1; index >= 0; index -= 1) {
    const entry = pane.entries[index];
    if (!entry) continue;
    if (entry.kind === "tool") return `工具  ${entry.text}`;
    if (entry.kind === "result") return `结果  ${entry.text}`;
  }
  const last = pane.entries.at(-1);
  return last ? `消息  ${last.text}` : "暂无动作";
}

/**
 * 窗格标题：岗位 · 产品/模型 · 节点 · 状态。
 *
 * 模型只显示后端给的那个；没有就写"模型未报告"，不拿配置值顶替——
 * 两者不同，混用会让用户以为界面确认过实际用的模型。
 */
export function paneTitle(
  pane: UiPane,
  node: NodeSnapshot | undefined,
  stage: StageKind,
  model: string | null,
): string {
  const role = pane.role || "未知岗位";
  const product = pane.product || "未知产品";
  const modelText = model ? model : "模型未报告";
  const nodeText = node ? `${node.nodeId} · ${node.title}` : pane.nodeId || "未知节点";
  return `${role} · ${product} · ${modelText} · ${nodeText} · ${stageLabel(stage)}`;
}

/**
 * 集中待办区：把所有窗格与未归属的待决请求列在一起。
 *
 * 每条带来源（哪个窗格转问的）、原节点、范围与操作，批准与拒绝时用户能确认
 * 自己批的是哪一条。
 */
export function renderManagementArea(
  state: ViewState,
  selected: ApprovalView | null,
): string[] {
  const approvals = listApprovals(state);
  if (approvals.length === 0) return ["管理区  暂无待决请求"];
  const lines = [`管理区  ${approvals.length} 个待决请求`];
  for (const approval of approvals) {
    const mark = selected && sameRequest(selected, approval) ? "▶" : " ";
    const from = approval.paneId === null ? "运行（未归属窗格）" : `${approval.role}（${approval.paneId}）`;
    const scope = approval.scope ?? "未声明范围";
    const kind = approval.request.kind === "ask" ? "澄清" : "许可";
    lines.push(`${mark} ${kind} · ${approval.title}`);
    lines.push(`    来源 ${from}  节点 ${approval.request.nodeId}  范围 ${scope}`);
    if (approval.command) lines.push(`    操作 ${approval.command}`);
    lines.push(
      `    请求 ${approval.request.runId} / ${approval.request.attemptId} / ${approval.request.nativeId}`,
    );
  }
  return lines;
}

/** 两条待决是不是同一个请求：按完整引用比，不按标题或序号。 */
export function sameRequest(left: ApprovalView, right: ApprovalView): boolean {
  const a = left.request;
  const b = right.request;
  return (
    a.projectId === b.projectId &&
    a.runId === b.runId &&
    a.revision === b.revision &&
    a.nodeId === b.nodeId &&
    a.attemptId === b.attemptId &&
    a.sessionId === b.sessionId &&
    a.kind === b.kind &&
    a.connectionEpoch === b.connectionEpoch &&
    a.nativeId === b.nativeId
  );
}

/**
 * 目标与依赖链。
 *
 * 验收由宿主执行时标"宿主验收"——用户要知道这一步不是成员自己说了算。
 */
export function renderObjective(snapshot: BackendSnapshot): string[] {
  const graph = snapshot.graph;
  if (!graph) return ["目标  暂无任务图"];
  const lines = [`目标  ${graph.objective}`];
  const nodes = snapshot.nodes;
  if (nodes.length > 0) {
    const chain = nodes
      .map((node) => `${node.title}${node.status === "done" ? " ✓" : ""}`)
      .join(" → ");
    lines.push(`      ${chain}`);
  }
  const finalAcceptance = (graph as { finalAcceptance?: { mode?: string } }).finalAcceptance;
  if (finalAcceptance?.mode === "host") lines.push("      宿主验收");
  return lines;
}
