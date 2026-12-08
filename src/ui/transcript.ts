/**
 * 同屏会话视图状态与渲染（T13）。
 *
 * 滚动、搜索、展开、焦点切换只改本地 ViewState；只有管理区决定会生成
 * 外部命令，且命令携带原 RequestRef。心跳不推进有效进展。
 */

import type { RequestRef } from "../core/contracts.js";
import { requestKey } from "../core/validate.js";
import { computeLayout, type PaneRect, type Size } from "./layout.js";

export type PaneStatus =
  | "running"
  | "waiting"
  | "awaiting_user"
  | "awaiting_permission"
  | "done";

export interface PendingApproval {
  ref: RequestRef;
  title: string;
  command?: string | null;
  scope?: string | null;
}

export interface UiEntry {
  id: string;
  /** denial：宿主按范围拒绝，不是成员失败，界面要能区分。 */
  kind: "message" | "tool" | "result" | "summary" | "heartbeat" | "denial";
  text: string;
  time: string;
  source: string;
  progress: boolean;
}

export interface UiPane {
  id: string;
  role: string;
  product: string;
  nodeId: string;
  status: PaneStatus;
  entries: UiEntry[];
  lastProgressAt: string | null;
  pendingApprovals: PendingApproval[];
  inputEnabled: boolean;
  canSend: boolean;
  scrollOffset: number;
  search: string;
  expanded: boolean;
}

export interface ViewState {
  panes: UiPane[];
  activePaneId: string;
  focus: "transcript" | "management";
  revision: number;
}

export type ViewEvent =
  | { type: "session.joined"; pane: UiPane }
  | {
      type: "message" | "tool" | "result" | "summary" | "progress";
      paneId: string;
      text: string;
      time: string;
      source?: string;
      progress?: boolean;
    }
  | { type: "heartbeat"; paneId: string; time: string }
  | {
      type: "permission.request";
      paneId: string;
      requestRef: RequestRef;
      title: string;
      command?: string | null;
      scope?: string | null;
      time?: string;
    }
  | {
      type: "permission.decided";
      paneId: string;
      requestRef: RequestRef;
      decision: "approve" | "deny" | "answer";
      time?: string;
    }
  | {
      /** 宿主按范围拒绝：可归属到具体成员与原生调用。 */
      type: "scope.denied";
      paneId: string;
      nativeId: string;
      operation: string;
      target: string;
      reason: string;
      repeated?: boolean;
      time: string;
    }
  | { type: "focus"; paneId: string; focus?: "transcript" | "management" }
  | { type: "scroll"; paneId: string; delta: number }
  | { type: "search"; paneId: string; query: string }
  | { type: "expand"; paneId: string }
  | { type: "memberInput"; paneId: string; enabled: boolean };

export function createViewState(panes: UiPane[]): ViewState {
  return {
    panes,
    activePaneId: panes[0]?.id ?? "",
    focus: "transcript",
    revision: 1,
  };
}

const findPane = (state: ViewState, paneId: string): UiPane | undefined =>
  state.panes.find((pane) => pane.id === paneId);

const sameRef = (left: RequestRef, right: RequestRef): boolean =>
  requestKey(left) === requestKey(right);

export function reduceView(state: ViewState, event: ViewEvent): ViewState {
  const next = structuredClone(state);
  next.revision += 1;
  if (event.type === "session.joined") {
    if (!findPane(next, event.pane.id)) next.panes.push(event.pane);
    if (!next.activePaneId) next.activePaneId = event.pane.id;
    return next;
  }

  if (event.type === "focus") {
    if (findPane(next, event.paneId)) {
      next.activePaneId = event.paneId;
      next.focus = event.focus ?? "transcript";
    }
    return next;
  }

  const pane = findPane(next, event.paneId);
  if (!pane) return next;

  switch (event.type) {
    case "message":
    case "tool":
    case "result":
    case "summary":
    case "progress": {
      const progress = event.progress !== false;
      pane.entries.push({
        id: `${pane.id}:${pane.entries.length + 1}`,
        kind: event.type === "progress" ? "summary" : event.type,
        text: event.text,
        time: event.time,
        source: event.source ?? "member",
        progress,
      });
      if (progress) {
        pane.lastProgressAt = event.time;
        pane.status = "running";
      }
      return next;
    }
    case "heartbeat":
      // 心跳只证明连接仍在；不追加进展、不更新 lastProgressAt。
      return next;
    case "scope.denied": {
      // 宿主拒绝是确定事件：追加一条 denial 记录，便于用户区分
      // “成员做错了”和“宿主按范围拦住了”。
      pane.entries.push({
        id: `${pane.id}:${pane.entries.length + 1}`,
        kind: "denial",
        text: [
          `宿主拒绝 ${event.operation} ${event.target}`,
          event.reason,
          event.repeated ? "（同一调用重复上报）" : "",
        ]
          .filter(Boolean)
          .join(" · "),
        time: event.time,
        source: `host:${event.nativeId}`,
        progress: false,
      });
      return next;
    }
    case "permission.request":
      pane.pendingApprovals.push({
        ref: event.requestRef,
        title: event.title,
        ...(event.command !== undefined ? { command: event.command } : {}),
        ...(event.scope !== undefined ? { scope: event.scope } : {}),
      });
      pane.status = "awaiting_permission";
      return next;
    case "permission.decided":
      pane.pendingApprovals = pane.pendingApprovals.filter(
        (approval) => !sameRef(approval.ref, event.requestRef),
      );
      pane.status = "running";
      pane.entries.push({
        id: `${pane.id}:${pane.entries.length + 1}`,
        kind: "summary",
        text: `决定：${event.decision}`,
        time: event.time ?? new Date().toISOString(),
        source: "management",
        progress: true,
      });
      return next;
    case "scroll":
      pane.scrollOffset = Math.max(0, pane.scrollOffset + event.delta);
      return next;
    case "search":
      pane.search = event.query;
      return next;
    case "expand":
      pane.expanded = !pane.expanded;
      return next;
    case "memberInput":
      pane.inputEnabled = event.enabled && pane.canSend;
      return next;
    default:
      return next;
  }
}

export interface Frame {
  lines: string[];
  panes: PaneRect[];
  activePaneId: string;
  pendingApprovals: number;
  width: number;
  height: number;
}

const pad = (value: string, width: number): string =>
  value.length >= width ? value.slice(0, width) : value.padEnd(width, " ");

export function renderView(state: ViewState, size: Size): Frame {
  const width = Math.max(20, size.columns);
  const height = Math.max(6, size.rows);
  const lines = Array.from({ length: height }, () => " ".repeat(width));
  const rects = computeLayout(
    state.panes.map((pane) => pane.id),
    size,
  );
  lines[0] = pad(
    `B-O-S-S  panes=${state.panes.length}  pending=${state.panes.reduce(
      (sum, pane) => sum + pane.pendingApprovals.length,
      0,
    )}`,
    width,
  );

  // 按列叠加，不能把整行 pad 到总宽，否则后一个窗格会覆盖前一个。
  const put = (line: string, x: number, text: string, w: number): string =>
    line.slice(0, x) +
    text.slice(0, w).padEnd(w) +
    line.slice(x + w);

  for (const [index, pane] of state.panes.entries()) {
    const rect = rects[index];
    if (!rect) continue;
    const active = pane.id === state.activePaneId ? "▶" : " ";
    const header = `${active}${pane.role} · ${pane.product} · ${pane.status}`;
    lines[rect.y] = put(lines[rect.y] as string, rect.x, header, rect.width);
    const visible = pane.entries.slice(pane.scrollOffset, pane.scrollOffset + rect.height - 1);
    for (const [row, entry] of visible.entries()) {
      const y = rect.y + 1 + row;
      if (y >= rect.y + rect.height) break;
      const prefix =
        entry.kind === "tool" && !pane.expanded ? "[工具]" : `[${entry.kind}]`;
      lines[y] = put(lines[y] as string, rect.x, `${prefix} ${entry.text}`, rect.width);
    }
    if (pane.pendingApprovals.length > 0) {
      const y = rect.y + rect.height - 1;
      lines[y] = put(
        lines[y] as string,
        rect.x,
        `管理区：${pane.pendingApprovals.length} 个待决定请求`,
        rect.width,
      );
    }
  }

  const footer = Math.max(0, height - 2);
  lines[footer] = pad(
    "浏览：滚动/搜索/展开不改成员输入  管理区：批准/拒绝/停止/撤权",
    width,
  );
  return {
    lines,
    panes: rects,
    activePaneId: state.activePaneId,
    pendingApprovals: state.panes.reduce(
      (sum, pane) => sum + pane.pendingApprovals.length,
      0,
    ),
    width,
    height,
  };
}

export type UiAction =
  | { type: "scroll"; paneId: string; delta: number }
  | { type: "search"; paneId: string; query: string }
  | { type: "expand"; paneId: string }
  | { type: "focusPane"; paneId: string }
  | { type: "approve" | "reject"; requestRef: RequestRef; paneId?: string }
  | { type: "toggleMemberInput"; paneId: string }
  | { type: "sendMember"; paneId: string; text: string }
  | { type: "stop"; paneId: string }
  | { type: "revoke"; paneId: string };

export type UiCommand =
  | {
      kind: "send-decision";
      paneId: string;
      request: RequestRef;
      decision: "approve" | "deny";
    }
  | { kind: "send-member"; paneId: string; text: string }
  | { kind: "set-member-input"; paneId: string; enabled: boolean }
  | { kind: "focus-pane"; paneId: string }
  | { kind: "stop-attempt"; paneId: string }
  | { kind: "revoke"; paneId: string };

export function handleUiAction(
  state: ViewState,
  action: UiAction,
): UiCommand[] {
  switch (action.type) {
    case "scroll":
    case "search":
    case "expand":
      // 浏览动作只在本地改 ViewState，绝不产生成员输入。
      return [];
    case "focusPane":
      return findPane(state, action.paneId)
        ? [{ kind: "focus-pane", paneId: action.paneId }]
        : [];
    case "approve":
    case "reject": {
      const approval = state.panes
        .flatMap((pane) =>
          pane.pendingApprovals.map((pending) => ({ pane, pending })),
        )
        .find(({ pending }) => sameRef(pending.ref, action.requestRef));
      if (!approval) return [];
      return [
        {
          kind: "send-decision",
          paneId: approval.pane.id,
          request: approval.pending.ref,
          decision: action.type === "approve" ? "approve" : "deny",
        },
      ];
    }
    case "toggleMemberInput": {
      const pane = findPane(state, action.paneId);
      if (!pane || !pane.canSend) return [];
      return [
        {
          kind: "set-member-input",
          paneId: pane.id,
          enabled: !pane.inputEnabled,
        },
      ];
    }
    case "sendMember": {
      const pane = findPane(state, action.paneId);
      if (!pane || !pane.canSend || !pane.inputEnabled) return [];
      return [{ kind: "send-member", paneId: pane.id, text: action.text }];
    }
    case "stop":
      return [{ kind: "stop-attempt", paneId: action.paneId }];
    case "revoke":
      return [{ kind: "revoke", paneId: action.paneId }];
    default:
      return [];
  }
}
