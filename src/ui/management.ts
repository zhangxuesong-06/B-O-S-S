/**
 * 管理区：待决定请求与副作用命令（Task 6）。
 *
 * 这里只把用户在管理区的动作翻译成后端命令。每个决定都带完整 RequestRef，
 * 每个副作用命令都带运行、节点、尝试与窗格归属；路由不完整、请求不在
 * 管理区、动作与请求种类不符、窗格能力不允许时，一律不产生命令。
 */

import type { RequestRef } from "../core/contracts.js";
import { requestKey } from "../core/validate.js";
import type {
  AttemptRoute,
  BackendCommand,
  FrontendCapability,
} from "../frontend/contracts.js";
import type { UiAction, UiPane, ViewState } from "./transcript.js";

export interface ApprovalView {
  /** 归属的窗格；不属于任何窗格时为 null。 */
  paneId: string | null;
  role: string;
  title: string;
  command: string | null;
  scope: string | null;
  request: RequestRef;
}

export type ManagementAction =
  | UiAction
  | { type: "answer"; requestRef: RequestRef; text: string }
  | { type: "retry"; paneId: string };

export function listApprovals(state: ViewState): ApprovalView[] {
  return [
    ...state.panes.flatMap((pane) =>
      pane.pendingApprovals.map((approval) => ({
        paneId: pane.id as string | null,
        role: pane.role,
        title: approval.title,
        command: approval.command ?? null,
        scope: approval.scope ?? null,
        request: approval.ref,
      })),
    ),
    ...unownedOf(state).map((approval) => ({
      paneId: null,
      role: "运行",
      title: approval.title,
      command: approval.command ?? null,
      scope: approval.scope ?? null,
      request: approval.ref,
    })),
  ];
}

/**
 * 按完整路由找请求。原生编号与连接代次都不跨会话唯一，所以只比较会话、
 * 编号与代次会把请求错路由到别的运行或尝试上。
 */
export function findApproval(
  state: ViewState,
  ref: RequestRef,
): ApprovalView | null {
  const key = requestKey(ref);
  return (
    listApprovals(state).find(
      (approval) => requestKey(approval.request) === key,
    ) ?? null
  );
}

const findPane = (state: ViewState, paneId: string): UiPane | undefined =>
  state.panes.find((pane) => pane.id === paneId);

/** 不属于任何窗格的待决请求；视图没有登记过时按空列表读。 */
const unownedOf = (state: ViewState) => state.unowned ?? [];

/** 窗格没有登记能力时按旧式窗格处理，交给后端复核。 */
const allows = (pane: UiPane, capability: FrontendCapability): boolean =>
  pane.capabilities === undefined || pane.capabilities.includes(capability);

const attemptRoute = (pane: UiPane): AttemptRoute | null =>
  pane.runId && pane.nodeId && pane.attemptId
    ? {
        runId: pane.runId,
        nodeId: pane.nodeId,
        attemptId: pane.attemptId,
        paneId: pane.id,
      }
    : null;

export function managementCommands(
  state: ViewState,
  action: ManagementAction,
): BackendCommand[] {
  switch (action.type) {
    case "approve":
    case "reject":
    case "answer": {
      const approval = findApproval(state, action.requestRef);
      if (!approval) return [];
      // 未归属请求没有窗格能力记录：只有路由完整才能决定，由后端复核。
      const pane = approval.paneId === null ? null : findPane(state, approval.paneId);
      if (approval.paneId !== null && !pane) return [];
      const allowed = (capability: FrontendCapability): boolean =>
        pane ? allows(pane, capability) : true;
      const runId = approval.request.runId;
      if (action.type === "answer") {
        if (approval.request.kind !== "ask" || !allowed("answer")) return [];
        // 空白回答不产生命令：在管理区就拦下，而不是生成命令后到命令出口才抛错。
        if (action.text.trim().length === 0) return [];
        return [
          {
            type: "request.answer",
            runId,
            request: approval.request,
            text: action.text,
          },
        ];
      }
      // 澄清只能用回答处理；批准/拒绝只用于许可。
      if (approval.request.kind !== "permit" || !allowed("approve")) return [];
      return [
        {
          type: action.type === "approve" ? "request.approve" : "request.deny",
          runId,
          request: approval.request,
        },
      ];
    }
    case "stop":
    case "revoke":
    case "retry": {
      const pane = findPane(state, action.paneId);
      if (!pane) return [];
      const route = attemptRoute(pane);
      if (!route) return [];
      if (action.type === "stop") {
        return allows(pane, "stop") ? [{ type: "attempt.stop", ...route }] : [];
      }
      if (action.type === "revoke") {
        return allows(pane, "revoke") ? [{ type: "member.revoke", ...route }] : [];
      }
      return allows(pane, "retry") ? [{ type: "attempt.retry", ...route }] : [];
    }
    case "toggleMemberInput": {
      const pane = findPane(state, action.paneId);
      if (!pane || !pane.canSend || !allows(pane, "send")) return [];
      const route = attemptRoute(pane);
      if (!route) return [];
      return [{ type: "member.input.enable", ...route, enabled: !pane.inputEnabled }];
    }
    case "sendMember": {
      const pane = findPane(state, action.paneId);
      if (!pane || !pane.canSend || !pane.inputEnabled || !allows(pane, "send")) {
        return [];
      }
      const route = attemptRoute(pane);
      // 空白内容不发给成员：只含空白的字符串不算"用户说了什么"。
      if (!route || action.text.trim().length === 0) return [];
      return [{ type: "member.send", ...route, text: action.text }];
    }
    default:
      // 滚动、搜索、展开、焦点：只在本地改视图，不产生命令。
      return [];
  }
}
