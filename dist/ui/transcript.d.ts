/**
 * 同屏会话视图状态与渲染（T13；Task 6/8 前端侧）。
 *
 * 滚动、搜索、展开、焦点切换只改本地 ViewState；只有管理区决定会生成
 * 外部命令，且命令携带原 RequestRef。心跳不推进有效进展。
 *
 * 视图可以从后端快照建立（`viewFromSnapshot`）并按后端事件归并
 * （`applyBackendEvent`）。窗格的来源、连接状态、路由与能力是可选字段：
 * 后端生产者补齐之前，旧式窗格一律显示为"未知"，不伪造身份。
 */
import type { RequestRef } from "../core/contracts.js";
import { type BackendEvent, type BackendSnapshot, type FrontendCapability, type PaneAttach, type PaneEntry, type PaneSource, type PaneStatus, type RunHeader, type ScreenBuffer } from "../frontend/contracts.js";
import { type PaneRect, type Size } from "./layout.js";
export type { PaneSource, PaneAttach, PaneStatus, FrontendCapability, ScreenBuffer, PaneEntry };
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
    /** 所属运行；旧式窗格没有这一项。 */
    runId?: string;
    /** 尝试标识；每次重试都换新的。 */
    attemptId?: string;
    sessionId?: string;
    /** 实际启动会话的 Agent 标识。 */
    agentId?: string;
    /** 数据来源：结构化会话、仅结果、原生终端；旧式窗格未知。 */
    source?: PaneSource;
    /** 连接状态：未连接、只读观察、已接管。 */
    attach?: PaneAttach;
    /** 前端在该窗格上被允许的动作；缺省表示未登记，按完整路由交给后端复核。 */
    capabilities?: FrontendCapability[];
    /** 原生终端的屏幕缓冲。 */
    screen?: ScreenBuffer | null;
    /** 无法解析的终端提示：只显示人工接管状态。 */
    manualTakeover?: boolean;
    /** 当前持有接管租约的操作者。 */
    operator?: string | null;
}
export interface ViewState {
    panes: UiPane[];
    activePaneId: string;
    focus: "transcript" | "management";
    revision: number;
    /** 运行头部：状态、工作区、Lead、成员模型与未决请求数。 */
    run?: RunHeader | null;
    /** 视图最后一次应用的后端事件序号。 */
    lastSeq?: number;
    /**
     * 不属于任何窗格的待决请求（Lead 转发、仅结果运行、未选 Agent 的合成运行）。
     * 它们只能在管理区决定；视图不为它们伪造窗格。
     * 可选：后端生产者构造的视图字面量可能还没有这一项，读取时按空列表处理。
     */
    unowned?: PendingApproval[];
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
    /** 后端给出的条目标识；缺省时按窗格内序号生成。 */
    entryId?: string;
} | {
    /** 后端已定性的宿主拒绝条目；来源必须可归属。 */
    type: "denial";
    paneId: string;
    text: string;
    time: string;
    source: string;
    entryId?: string;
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
    /** 请求已过期或连接已断：移出管理区并留下可归属记录。 */
    type: "request.expired";
    paneId: string;
    requestRef: RequestRef;
    reason: string;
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
    /** 后端关闭了一个请求（已由其他客户端处理等）；不再可决定。 */
    type: "request.closed";
    paneId: string | null;
    requestRef: RequestRef;
    reason: string;
    time?: string;
} | {
    type: "pane.status";
    paneId: string;
    status: PaneStatus;
    time?: string;
} | {
    type: "pane.attach";
    paneId: string;
    attach: PaneAttach;
    operator?: string | null;
} | {
    type: "terminal.takeover" | "terminal.released";
    paneId: string;
    operator: string;
    time?: string;
} | {
    type: "terminal.detached";
    paneId: string;
} | {
    type: "pane.screen";
    paneId: string;
    screen: ScreenBuffer;
} | {
    type: "run.status";
    status: string;
    unresolvedRequests?: number;
    reason?: string | null;
} | {
    /** 一次新运行被后端启动；头部由后端给出，前端只登记未决请求。 */
    type: "run.started";
    runId: string;
    graphId?: string;
    revision?: number;
    status: string;
    pendingRequests: Array<{
        request: RequestRef;
        text: string;
        command: string | null;
    }>;
    createdAt?: string;
    mode?: "live" | "synthetic" | "team";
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
export declare function createViewState(panes: UiPane[], run?: RunHeader | null): ViewState;
/** 从后端快照建立视图；窗格的本地滚动、搜索、展开状态从空开始。 */
export declare function viewFromSnapshot(snapshot: BackendSnapshot): ViewState;
export declare function reduceView(state: ViewState, event: ViewEvent): ViewState;
/**
 * 把后端事件归并进视图。无法识别、载荷不完整或不属于任何窗格的事件原样
 * 返回（连本地修订号都不变）；绝不凭窗格文字合成请求或决定。调用方仍需
 * 处理序号缺口。
 */
export declare function applyBackendEvent(state: ViewState, event: BackendEvent): ViewState;
export interface Frame {
    lines: string[];
    panes: PaneRect[];
    activePaneId: string;
    pendingApprovals: number;
    width: number;
    height: number;
}
/** 窗格头部：来源、角色、状态与能力限制；旧式窗格不编造身份。 */
export declare function paneHeader(pane: UiPane): string;
/** 窗格身份行：runId、nodeId、attemptId、agentId；缺项显示"未知"。 */
export declare function paneIdentity(pane: UiPane): string;
/** 视图头部：运行状态、工作区、Lead、成员模型与未决请求数。 */
export declare function renderHeader(state: ViewState, width: number): string[];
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
/** 未使用但保留给窗格条目的窄化工具。 */
export declare function isPaneEntry(value: unknown): value is UiEntry;
