/** 管理区许可视图（T13）。 */

import type { RequestRef } from "../core/contracts.js";
import type { ViewState } from "./transcript.js";

export interface ApprovalView {
  paneId: string;
  role: string;
  title: string;
  command: string | null;
  scope: string | null;
  request: RequestRef;
}

export function listApprovals(state: ViewState): ApprovalView[] {
  return state.panes.flatMap((pane) =>
    pane.pendingApprovals.map((approval) => ({
      paneId: pane.id,
      role: pane.role,
      title: approval.title,
      command: approval.command ?? null,
      scope: approval.scope ?? null,
      request: approval.ref,
    })),
  );
}

export function findApproval(
  state: ViewState,
  ref: RequestRef,
): ApprovalView | null {
  return listApprovals(state).find(
    (approval) =>
      approval.request.sessionId === ref.sessionId &&
      approval.request.nativeId === ref.nativeId &&
      approval.request.connectionEpoch === ref.connectionEpoch &&
      approval.request.kind === ref.kind,
  ) ?? null;
}
