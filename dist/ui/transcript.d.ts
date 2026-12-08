/**
 * 同屏会话视图状态与渲染（T13）。
 *
 * 滚动、搜索、展开、焦点切换只改本地 ViewState；只有管理区决定会生成
 * 外部命令，且命令携带原 RequestRef。心跳不推进有效进展。
 */
import type { RequestRef } from "../core/contracts.js";
import { type PaneRect, type Size } from "./layout.js";
export type PaneStatus = "running" | "waiting" | "awaiting_user" | "awaiting_permission" | "done";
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
export type ViewEvent = {
    type: "session.joined";
    pane: UiPane;
} | {
    type: "message" | "tool" | "result" | "summary" | "progress";
    paneId: string;
    text: string;
    time: string;
    source?: string;
    progress?: boolean;
} | {
    type: "heartbeat";
    paneId: string;
    time: string;
} | {
    type: "permission.request";
    paneId: string;
    requestRef: RequestRef;
    title: string;
    command?: string | null;
    scope?: string | null;
    time?: string;
} | {
    type: "permission.decided";
    paneId: string;
    requestRef: RequestRef;
    decision: "approve" | "deny" | "answer";
    time?: string;
} | {
    /** 宿主按范围拒绝：可归属到具体成员与原生调用。 */
    type: "scope.denied";
    paneId: string;
    nativeId: string;
    operation: string;
    target: string;
    reason: string;
    repeated?: boolean;
    time: string;
} | {
    type: "focus";
    paneId: string;
    focus?: "transcript" | "management";
} | {
    type: "scroll";
    paneId: string;
    delta: number;
} | {
    type: "search";
    paneId: string;
    query: string;
} | {
    type: "expand";
    paneId: string;
} | {
    type: "memberInput";
    paneId: string;
    enabled: boolean;
};
export declare function createViewState(panes: UiPane[]): ViewState;
export declare function reduceView(state: ViewState, event: ViewEvent): ViewState;
export interface Frame {
    lines: string[];
    panes: PaneRect[];
    activePaneId: string;
    pendingApprovals: number;
    width: number;
    height: number;
}
export declare function renderView(state: ViewState, size: Size): Frame;
export type UiAction = {
    type: "scroll";
    paneId: string;
    delta: number;
} | {
    type: "search";
    paneId: string;
    query: string;
} | {
    type: "expand";
    paneId: string;
} | {
    type: "focusPane";
    paneId: string;
} | {
    type: "approve" | "reject";
    requestRef: RequestRef;
    paneId?: string;
} | {
    type: "toggleMemberInput";
    paneId: string;
} | {
    type: "sendMember";
    paneId: string;
    text: string;
} | {
    type: "stop";
    paneId: string;
} | {
    type: "revoke";
    paneId: string;
};
export type UiCommand = {
    kind: "send-decision";
    paneId: string;
    request: RequestRef;
    decision: "approve" | "deny";
} | {
    kind: "send-member";
    paneId: string;
    text: string;
} | {
    kind: "set-member-input";
    paneId: string;
    enabled: boolean;
} | {
    kind: "focus-pane";
    paneId: string;
} | {
    kind: "stop-attempt";
    paneId: string;
} | {
    kind: "revoke";
    paneId: string;
};
export declare function handleUiAction(state: ViewState, action: UiAction): UiCommand[];
