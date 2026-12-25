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
import { requestKey } from "../core/validate.js";
import {
  isCompleteRequestRef,
  type BackendEvent,
  type BackendSnapshot,
  type FrontendCapability,
  type PaneAttach,
  type PaneEntry,
  type PaneSnapshot,
  type PaneSource,
  type PaneStatus,
  type RunSnapshot,
  type RunStatus,
  type ScreenBuffer,
} from "../frontend/contracts.js";
import { cloneScreen, terminalBodyLines } from "../frontend/terminal-pane.js";
import { computeLayout, type PaneRect, type Size } from "./layout.js";
import { fitColumns, sliceColumns } from "./text-width.js";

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
  run?: RunSnapshot | null;
  /** 视图最后一次应用的后端事件序号。 */
  lastSeq?: number;
  /**
   * 不属于任何窗格的待决请求（Lead 转发、仅结果运行、未选 Agent 的合成运行）。
   * 它们只能在管理区决定；视图不为它们伪造窗格。
   * 可选：后端生产者构造的视图字面量可能还没有这一项，读取时按空列表处理。
   */
  unowned?: PendingApproval[];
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
      /** 后端给出的条目标识；缺省时按窗格内序号生成。 */
      entryId?: string;
    }
  | {
      /** 后端已定性的宿主拒绝条目；来源必须可归属。 */
      type: "denial";
      paneId: string;
      text: string;
      time: string;
      source: string;
      entryId?: string;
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
      /** 请求已过期或连接已断：移出管理区并留下可归属记录。 */
      type: "request.expired";
      paneId: string;
      requestRef: RequestRef;
      reason: string;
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
  | {
      /** 后端关闭了一个请求（已由其他客户端处理等）；不再可决定。 */
      type: "request.closed";
      paneId: string | null;
      requestRef: RequestRef;
      reason: string;
      time?: string;
    }
  | { type: "pane.status"; paneId: string; status: PaneStatus; time?: string }
  | { type: "pane.attach"; paneId: string; attach: PaneAttach; operator?: string | null }
  | {
      type: "terminal.takeover" | "terminal.released";
      paneId: string;
      operator: string;
      time?: string;
    }
  | { type: "terminal.detached"; paneId: string }
  | { type: "pane.screen"; paneId: string; screen: ScreenBuffer }
  | { type: "run.status"; status: RunStatus; unresolvedRequests?: number; reason?: string | null }
    | {
      /** 一次新运行被后端启动；头部由后端给出，前端只登记未决请求。 */
      type: "run.started";
      runId: string;
      graphId?: string;
      revision?: number;
      status: RunStatus;
      pendingRequests: Array<{ request: RequestRef; text: string; command: string | null }>;
      createdAt?: string;
      mode?: "live" | "synthetic" | "team";
    }
  | { type: "focus"; paneId: string; focus?: "transcript" | "management" }
  | { type: "scroll"; paneId: string; delta: number }
  | { type: "search"; paneId: string; query: string }
  | { type: "expand"; paneId: string }
  | { type: "memberInput"; paneId: string; enabled: boolean };

export function createViewState(
  panes: UiPane[],
  run: RunSnapshot | null = null,
): ViewState {
  return {
    panes,
    activePaneId: panes[0]?.id ?? "",
    focus: "transcript",
    revision: 1,
    run,
    unowned: [],
  };
}

/** 从后端快照建立视图；窗格的本地滚动、搜索、展开状态从空开始。 */
export function viewFromSnapshot(snapshot: BackendSnapshot): ViewState {
  return {
    panes: snapshot.panes.map(paneFromSnapshot),
    activePaneId: snapshot.panes[0]?.paneId ?? "",
    focus: "transcript",
    revision: snapshot.revision,
    run: snapshot.run,
    lastSeq: snapshot.lastSeq,
    unowned: snapshot.requests
      .filter((request) => request.paneId === null && request.status === "pending")
      .map((request) => ({
        ref: request.request,
        title: request.text,
        command: request.command,
        scope: request.scope,
      })),
  };
}

function paneFromSnapshot(pane: PaneSnapshot): UiPane {
  return {
    id: pane.paneId,
    role: pane.role,
    product: pane.product,
    nodeId: pane.nodeId,
    status: pane.status,
    entries: pane.entries.map((entry) => ({ ...entry })),
    lastProgressAt: pane.lastProgressAt,
    pendingApprovals: pane.pendingApprovals.map((approval) => ({
      ref: approval.ref,
      title: approval.title,
      ...(approval.command !== undefined ? { command: approval.command } : {}),
      ...(approval.scope !== undefined ? { scope: approval.scope } : {}),
    })),
    // "当前允许发送"由后端给出并原样镜像；后端不允许发送时不能显示为开启。
    inputEnabled: pane.inputEnabled && pane.capabilities.includes("send"),
    canSend: pane.capabilities.includes("send"),
    scrollOffset: 0,
    search: "",
    expanded: false,
    runId: pane.runId,
    attemptId: pane.attemptId,
    sessionId: pane.sessionId,
    agentId: pane.agentId,
    source: pane.source,
    attach: pane.attach,
    capabilities: [...pane.capabilities],
    screen: pane.screen ? cloneScreen(pane.screen) : null,
    manualTakeover: pane.manualTakeover,
    operator: pane.operator,
  };
}

const findPane = (state: ViewState, paneId: string): UiPane | undefined =>
  state.panes.find((pane) => pane.id === paneId);

const sameRef = (left: RequestRef, right: RequestRef): boolean =>
  requestKey(left) === requestKey(right);

/** 未归属请求列表；没有登记过时按空列表读。 */
const unownedOf = (state: ViewState): PendingApproval[] => state.unowned ?? [];

/** 视图里实际登记的未决请求数：窗格内的加上没有归属的。 */
const totalPending = (state: ViewState): number =>
  state.panes.reduce((sum, pane) => sum + pane.pendingApprovals.length, 0) +
  unownedOf(state).length;

/**
 * 事件里的窗格载荷是否完整到可以入视图。
 *
 * `pane.joined` 的 `payload.pane` 来自网络，客户端的 `validateEvent` 只查事件
 * 外壳，不查载荷内部；`applyBackendEvent` 外面也没有 try/catch。所以这里挡的
 * 每一处都是 `paneFromSnapshot` 会解引用的地方——漏掉任何一处，畸形事件就会
 * 抛错并打断订阅循环，此后整条事件流都不再前进。
 */
const isPaneSnapshotShaped = (value: unknown): value is PaneSnapshot => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const pane = value as Record<string, unknown>;
  return (
    nonEmpty(pane.paneId) &&
    typeof pane.role === "string" &&
    typeof pane.product === "string" &&
    typeof pane.nodeId === "string" &&
    PANE_STATUSES.has(pane.status as string) &&
    Array.isArray(pane.entries) &&
    Array.isArray(pane.pendingApprovals) &&
    pane.pendingApprovals.every(
      (approval) => typeof approval === "object" && approval !== null,
    ) &&
    Array.isArray(pane.capabilities) &&
    typeof pane.inputEnabled === "boolean" &&
    // 屏幕缓冲要么没有，要么是完整的；半截缓冲会在展开 lines 时抛错。
    (pane.screen === null || pane.screen === undefined || isScreenBuffer(pane.screen))
  );
};

/**
 * 重试或重连后同一个 `paneId` 重新入列：后端掌管的字段整体换新，窗格在
 * 数组里的位置与用户的本地浏览状态保留。
 *
 * 旧尝试的条目、待决请求与能力不能挂在新尝试上——`attemptId` 已经换了，
 * 留着它们会让界面显示过期的能力和一条路由对不上的请求。
 */
const replacePane = (state: ViewState, pane: UiPane): ViewState => {
  const index = state.panes.findIndex((entry) => entry.id === pane.id);
  if (index < 0) return state;
  const previous = state.panes[index] as UiPane;
  const next = structuredClone(state);
  next.panes[index] = {
    ...pane,
    // 用户翻到哪里、搜了什么、展没展开，是这个窗格的身份的一部分。
    scrollOffset: previous.scrollOffset,
    search: previous.search,
    expanded: previous.expanded,
  };
  return next;
};

/** 还没有运行头部时的占位头部；启动事件会补上标识、状态与图信息。 */
const emptyRunSnapshot = (): RunSnapshot => ({
  runId: "",
  graphId: "",
  revision: 0,
  // 还没有运行：状态用契约允许的最早一档，未决数从 0 起，workspace 无证据。
  // 契约的 RunStatus 不接受空串，unresolvedRequests 也不接受 null。
  status: "starting",
  workspace: null,
  lead: null,
  member: null,
  unresolvedRequests: 0,
  mode: "live",
  // 契约的 RunSnapshot 这六项也是必填；还没有运行时按"无证据"填。
  graphRevision: 0,
  createdAt: "",
  viewPath: null,
  verification: null,
  // 还没有运行：没有控制句柄可谈，按"不可触达"给，不省略键。
  ownerReachable: false,
  reason: null,
  team: null,
});

/** 未决请求的归属：某个窗格，或管理区里没有窗格的条目。 */
const ownerOf = (
  state: ViewState,
  ref: RequestRef,
): { pane: UiPane | null; approval: PendingApproval } | null => {
  for (const pane of state.panes) {
    const approval = pane.pendingApprovals.find((entry) => sameRef(entry.ref, ref));
    if (approval) return { pane, approval };
  }
  const approval = unownedOf(state).find((entry) => sameRef(entry.ref, ref));
  return approval ? { pane: null, approval } : null;
};

/** 从管理区移除一个请求并记账；返回是否确实移除。 */
const removePending = (state: ViewState, ref: RequestRef): boolean => {
  const owner = ownerOf(state, ref);
  if (!owner) return false;
  if (owner.pane) {
    owner.pane.pendingApprovals = owner.pane.pendingApprovals.filter(
      (entry) => !sameRef(entry.ref, ref),
    );
    owner.pane.status = "running";
  } else {
    state.unowned = unownedOf(state).filter((entry) => !sameRef(entry.ref, ref));
  }
  if (state.run && state.run.unresolvedRequests !== null) {
    state.run.unresolvedRequests = Math.max(0, state.run.unresolvedRequests - 1);
  }
  return true;
};

const isScreenBuffer = (value: unknown): value is ScreenBuffer => {
  if (typeof value !== "object" || value === null) return false;
  const screen = value as Record<string, unknown>;
  return (
    typeof screen.columns === "number" &&
    typeof screen.rows === "number" &&
    Array.isArray(screen.lines) &&
    screen.lines.every((line) => typeof line === "string")
  );
};

/**
 * 契约的 `PaneStatus` 七档，缺一不可。
 *
 * `failed` / `blocked` 是后端后来补进契约的两档：失败必须能与成功区分，不得
 * 折叠成 `done`，也不得折叠成 `running`（那样用户会看到成员"还在跑"）。少
 * 认这两档时 `pane.status` 事件会被整条丢弃，窗格永远停在上一个状态。
 */
const PANE_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "waiting",
  "awaiting_user",
  "awaiting_permission",
  "done",
  "failed",
  "blocked",
]);

export function reduceView(state: ViewState, event: ViewEvent): ViewState {
  const next = structuredClone(state);
  next.revision += 1;
  if (event.type === "session.joined") {
    if (!findPane(next, event.pane.id)) {
      next.panes.push(event.pane);
      if (!next.activePaneId) next.activePaneId = event.pane.id;
    }
    return next;
  }

  if (event.type === "focus") {
    if (findPane(next, event.paneId)) {
      next.activePaneId = event.paneId;
      next.focus = event.focus ?? "transcript";
    }
    return next;
  }

  if (event.type === "run.status") {
    if (next.run) {
      next.run.status = event.status;
      if (event.unresolvedRequests !== undefined) {
        next.run.unresolvedRequests = event.unresolvedRequests;
      }
      if (event.reason !== undefined) next.run.reason = event.reason;
    }
    return next;
  }

  if (event.type === "run.started") {
    // 新运行开始：别的运行的窗格与未归属请求不再属于当前视图；同一运行的
    // 窗格保留（重放同一事件不能把已经收到的窗格抹掉）。
    next.panes = next.panes.filter(
      (pane) => pane.runId !== undefined && pane.runId === event.runId,
    );
    next.activePaneId = next.panes[0]?.id ?? "";
    const kept = unownedOf(next).filter(
      (approval) => approval.ref.runId === event.runId,
    );
    const registered = new Set(kept.map((approval) => requestKey(approval.ref)));
    for (const pending of event.pendingRequests) {
      const key = requestKey(pending.request);
      if (registered.has(key) || ownerOf(next, pending.request)) continue;
      registered.add(key);
      kept.push({
        ref: pending.request,
        title: pending.text,
        command: pending.command,
      });
    }
    next.unowned = kept;
    next.run = {
      ...(next.run ?? emptyRunSnapshot()),
      runId: event.runId,
      status: event.status,
      ...(event.graphId !== undefined ? { graphId: event.graphId } : {}),
      ...(event.revision !== undefined ? { revision: event.revision } : {}),
      ...(event.createdAt !== undefined ? { createdAt: event.createdAt } : {}),
      ...(event.mode !== undefined ? { mode: event.mode } : {}),
    };
    // 启动事件不带权威未决数：按视图里实际登记的请求计，重放不会重复累加。
    next.run.unresolvedRequests = totalPending(next);
    return next;
  }

  // 不属于任何窗格的请求：只在管理区登记，不伪造窗格。
  if (event.type === "permission.request" && !findPane(next, event.paneId)) {
    if (!next.run || ownerOf(next, event.requestRef)) return next;
    next.unowned = [
      ...unownedOf(next),
      {
        ref: event.requestRef,
        title: event.title,
        ...(event.command !== undefined ? { command: event.command } : {}),
        ...(event.scope !== undefined ? { scope: event.scope } : {}),
      },
    ];
    if (next.run.unresolvedRequests !== null) next.run.unresolvedRequests += 1;
    return next;
  }
  if (
    (event.type === "permission.decided" ||
      event.type === "request.expired" ||
      event.type === "request.closed") &&
    !findPane(next, event.paneId ?? "")
  ) {
    // 未归属请求离开管理区时不留条目：没有窗格可以承载记录。
    removePending(next, event.requestRef);
    return next;
  }

  const pane = findPane(next, event.paneId ?? "");
  if (!pane) return next;

  switch (event.type) {
    case "message":
    case "tool":
    case "result":
    case "summary":
    case "progress": {
      const progress = event.progress !== false;
      pane.entries.push({
        id: event.entryId ?? `${pane.id}:${pane.entries.length + 1}`,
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
    case "denial":
      // 宿主拒绝不推进进展，也不改变窗格状态。
      pane.entries.push({
        id: event.entryId ?? `${pane.id}:${pane.entries.length + 1}`,
        kind: "denial",
        text: event.text,
        time: event.time,
        source: event.source,
        progress: false,
      });
      return next;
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
    case "permission.request": {
      // 同一请求重复登记：管理区只出现一次，未决计数只加一次。
      const exists = pane.pendingApprovals.some((approval) =>
        sameRef(approval.ref, event.requestRef),
      );
      if (exists) return next;
      pane.pendingApprovals.push({
        ref: event.requestRef,
        title: event.title,
        ...(event.command !== undefined ? { command: event.command } : {}),
        ...(event.scope !== undefined ? { scope: event.scope } : {}),
      });
      pane.status = "awaiting_permission";
      if (next.run && next.run.unresolvedRequests !== null) {
        next.run.unresolvedRequests += 1;
      }
      return next;
    }
    case "permission.decided":
    case "request.expired":
    case "request.closed": {
      // 只有确实在管理区里的请求才会离开；否则不重复记账。
      if (!removePending(next, event.requestRef)) return next;
      pane.entries.push({
        id: `${pane.id}:${pane.entries.length + 1}`,
        kind: "summary",
        text:
          event.type === "request.expired"
            ? `请求已过期：${event.reason}`
            : event.type === "request.closed"
              ? `请求已关闭：${event.reason}`
              : `决定：${event.decision}`,
        time: event.time ?? new Date().toISOString(),
        source: event.type === "permission.decided" ? "management" : "host",
        progress: event.type === "permission.decided",
      });
      return next;
    }
    case "pane.status":
      if (PANE_STATUSES.has(event.status)) pane.status = event.status;
      return next;
    case "pane.attach":
      pane.attach = event.attach;
      if (event.operator !== undefined) pane.operator = event.operator;
      return next;
    case "terminal.takeover":
      pane.attach = "taken-over";
      pane.operator = event.operator;
      return next;
    case "terminal.released":
      // 租约释放后回到只读观察；只有断开连接才变成未连接。
      pane.attach = "observing";
      pane.operator = null;
      return next;
    case "terminal.detached":
      pane.attach = "detached";
      pane.operator = null;
      return next;
    case "pane.screen":
      // 整份透传：逐字段重建会把 cursor / cells / scrollback 丢掉，
      // 事件路径画出的屏幕就没有样式，与快照路径不一致。
      pane.screen = cloneScreen(event.screen);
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

/** 契约的运行状态；事件 payload 里的状态是未知来源，先收窄再写进视图。 */
const RUN_STATUSES: ReadonlySet<string> = new Set([
  "starting",
  "running",
  "awaiting_user",
  "paused",
  "completed",
  "failed",
  "blocked",
  "cancelled",
]);

const asRunStatus = (value: unknown): RunStatus | null =>
  typeof value === "string" && RUN_STATUSES.has(value) ? (value as RunStatus) : null;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

const asText = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

/**
 * 把后端事件归并进视图。无法识别、载荷不完整或不属于任何窗格的事件原样
 * 返回（连本地修订号都不变）；绝不凭窗格文字合成请求或决定。调用方仍需
 * 处理序号缺口。
 */
export function applyBackendEvent(
  state: ViewState,
  event: BackendEvent,
): ViewState {
  const payload = event.payload;
  const paneId = asText(payload.paneId);
  switch (event.kind) {
    case "run.status": {
      // 状态来自未知来源的 payload：先收窄到契约允许的值，认不出就不改。
      const status = asRunStatus(payload.status);
      if (!state.run || status === null) return state;
      return reduceView(state, {
        type: "run.status",
        status,
        ...(typeof payload.unresolvedRequests === "number"
          ? { unresolvedRequests: payload.unresolvedRequests }
          : {}),
        ...("reason" in payload ? { reason: payload.reason as string | null } : {}),
      });
    }
    case "run.finished": {
      // 运行结束不改管理区：未决请求只由决定或过期事件移出。
      const status = asRunStatus(payload.status);
      if (!state.run || status === null) return state;
      return reduceView(state, { type: "run.status", status });
    }
    case "run.started": {
      // 两种形状都认：真服务发扁平的 { runId, graphId, revision, status }，
      // 过渡桥接与既有夹具发嵌套的 { run: {...} }。只认一种会让另一种的
      // 起始行永远到不了视图，startRun 一直等到超时。
      const nested = payload.run;
      const started = (
        typeof nested === "object" && nested !== null ? nested : payload
      ) as Record<string, unknown>;
      // 状态必须收窄到契约允许的值：认不出就不产生起始行，而不是把任意字符串
      // 写进视图。
      const status = asRunStatus(started.status);
      if (!nonEmpty(started.runId) || status === null) return state;
      const pendingRequests = Array.isArray(started.pendingRequests)
        ? started.pendingRequests.filter(
            (entry): entry is { request: RequestRef; text: string; command: string | null } =>
              isRecord(entry) &&
              isCompleteRequestRef(entry.request) &&
              typeof entry.text === "string",
          )
        : [];
      const mode = started.mode;
      return reduceView(state, {
        type: "run.started",
        runId: started.runId,
        status,
        pendingRequests,
        ...(typeof started.graphId === "string" ? { graphId: started.graphId } : {}),
        ...(typeof started.revision === "number" ? { revision: started.revision } : {}),
        ...(typeof started.createdAt === "string" ? { createdAt: started.createdAt } : {}),
        ...(mode === "live" || mode === "synthetic" || mode === "team" ? { mode } : {}),
      });
    }
    case "pane.joined": {
      const pane = payload.pane;
      // 载荷不完整时原样返回：不凭半截窗格编造身份，也不让 paneFromSnapshot 抛错。
      if (!isPaneSnapshotShaped(pane)) return state;
      const fresh = paneFromSnapshot(pane);
      // 重试与重连用同一个 paneId 回来：原地换掉后端掌管的字段，位置与
      // 本地浏览状态保留。丢弃它会让窗格永远停在上一个尝试上。
      const existing = findPane(state, fresh.id);
      if (existing) return replacePane(state, fresh);
      return reduceView(state, { type: "session.joined", pane: fresh });
    }
    default:
      break;
  }

  // 以下事件归属于某个窗格，或者是不属于任何窗格的请求事件。
  // 请求事件带后端要求的非空 paneId；它匹配不到窗格时按未归属处理，
  // 命令仍带完整 RequestRef，由后端复核归属。
  const hasPane = findPane(state, paneId) !== undefined;
  const isRequestEvent =
    event.kind === "request.created" ||
    event.kind === "request.decided" ||
    event.kind === "request.expired" ||
    event.kind === "request.closed";
  if (!hasPane && !isRequestEvent) return state;

  switch (event.kind) {
    case "pane.entry": {
      const entry = payload.entry;
      if (typeof entry !== "object" || entry === null) return state;
      const value = entry as Partial<PaneEntry>;
      if (typeof value.text !== "string") return state;
      const kind = value.kind ?? "message";
      const entryId =
        typeof value.id === "string" && value.id ? value.id : undefined;
      if (kind === "heartbeat") {
        return reduceView(state, { type: "heartbeat", paneId, time: event.time });
      }
      if (kind === "denial") {
        // 拒绝条目只接受宿主已经定性、来源可归属的记录；不从前端文字反推。
        if (typeof value.source !== "string" || !value.source) return state;
        return reduceView(state, {
          type: "denial",
          paneId,
          text: value.text,
          time: value.time ?? event.time,
          source: value.source,
          ...(entryId ? { entryId } : {}),
        });
      }
      if (!["message", "tool", "result", "summary"].includes(kind)) return state;
      return reduceView(state, {
        type: kind as "message" | "tool" | "result" | "summary",
        paneId,
        text: value.text,
        time: value.time ?? event.time,
        source: value.source,
        progress: value.progress,
        ...(entryId ? { entryId } : {}),
      });
    }
    case "pane.status": {
      const status = payload.status;
      if (typeof status !== "string" || !PANE_STATUSES.has(status)) return state;
      return reduceView(state, {
        type: "pane.status",
        paneId,
        status: status as PaneStatus,
        time: event.time,
      });
    }
    case "pane.heartbeat":
      return reduceView(state, { type: "heartbeat", paneId, time: event.time });
    case "pane.attach": {
      const attach = payload.attach;
      if (attach !== "detached" && attach !== "observing" && attach !== "taken-over") {
        return state;
      }
      return reduceView(state, {
        type: "pane.attach",
        paneId,
        attach,
        ...("operator" in payload ? { operator: payload.operator as string | null } : {}),
      });
    }
    case "pane.screen":
      if (!isScreenBuffer(payload.screen)) return state;
      return reduceView(state, { type: "pane.screen", paneId, screen: payload.screen });
    case "pane.input":
      return reduceView(state, {
        type: "memberInput",
        paneId,
        enabled: payload.enabled === true,
      });
    case "request.created": {
      // 路由不完整的请求不能进管理区：没有完整 RequestRef 就无法回到原调用。
      // 原调用引用在 payload.requestRef（与后端事件校验一致）；命令与快照里才叫 request。
      if (!isCompleteRequestRef(payload.requestRef)) return state;
      return reduceView(state, {
        type: "permission.request",
        paneId,
        requestRef: payload.requestRef,
        title: asText(payload.text, "成员请求执行一次操作"),
        ...("command" in payload ? { command: payload.command as string | null } : {}),
        ...("scope" in payload ? { scope: payload.scope as string | null } : {}),
        time: event.time,
      });
    }
    case "request.decided": {
      if (!isCompleteRequestRef(payload.requestRef)) return state;
      const decision = payload.decision;
      if (decision !== "approve" && decision !== "deny" && decision !== "answer") {
        return state;
      }
      return reduceView(state, {
        type: "permission.decided",
        paneId,
        requestRef: payload.requestRef,
        decision,
        time: event.time,
      });
    }
    case "request.expired": {
      if (!isCompleteRequestRef(payload.requestRef)) return state;
      return reduceView(state, {
        type: "request.expired",
        paneId,
        requestRef: payload.requestRef,
        reason: asText(payload.reason, "连接已断开"),
        time: event.time,
      });
    }
    case "request.closed": {
      if (!isCompleteRequestRef(payload.requestRef)) return state;
      return reduceView(state, {
        type: "request.closed",
        paneId: hasPane ? paneId : null,
        requestRef: payload.requestRef,
        reason: asText(payload.reason, "请求已关闭"),
        time: event.time,
      });
    }
    case "scope.denied":
      if (
        typeof payload.operation !== "string" ||
        typeof payload.target !== "string"
      ) {
        return state;
      }
      return reduceView(state, {
        type: "scope.denied",
        paneId,
        nativeId: asText(payload.nativeId, "unknown"),
        operation: payload.operation,
        target: payload.target,
        reason: asText(payload.reason),
        repeated: payload.repeated === true,
        time: event.time,
      });
    case "terminal.takeover": {
      // 没有操作者的租约不生效：接管必须能归属到人。
      const operator = payload.operator;
      if (typeof operator !== "string" || operator.length === 0) return state;
      return reduceView(state, {
        type: "terminal.takeover",
        paneId,
        operator,
        time: event.time,
      });
    }
    case "terminal.released": {
      const operator = payload.operator;
      if (typeof operator !== "string" || operator.length === 0) return state;
      return reduceView(state, {
        type: "terminal.released",
        paneId,
        operator,
        time: event.time,
      });
    }
    case "terminal.detached":
      return reduceView(state, { type: "terminal.detached", paneId });
    default:
      return state;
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

const pad = (value: string, width: number): string => fitColumns(value, width);

const SOURCE_LABEL: Record<PaneSource, string> = {
  structured: "结构化",
  "result-only": "仅结果",
  terminal: "终端",
};

const ATTACH_LABEL: Record<PaneAttach, string> = {
  detached: "未连接",
  observing: "只读观察",
  "taken-over": "已接管",
};

/** 窗格头部：来源、角色、状态与能力限制；旧式窗格不编造身份。 */
export function paneHeader(pane: UiPane): string {
  const source = pane.source ? SOURCE_LABEL[pane.source] : "未知来源";
  const parts = [source, pane.role, pane.product, pane.status];
  if (pane.source === "terminal" || pane.attach) {
    parts.push(pane.attach ? ATTACH_LABEL[pane.attach] : "未知连接");
  }
  if (pane.manualTakeover) parts.push("人工接管");
  if (pane.source === "result-only") parts.push("不可审批");
  return parts.join(" · ");
}

/** 窗格身份行：runId、nodeId、attemptId、agentId；缺项显示"未知"。 */
export function paneIdentity(pane: UiPane): string {
  return [
    `run ${pane.runId ?? "未知"}`,
    `node ${pane.nodeId || "未知"}`,
    `attempt ${pane.attemptId ?? "未知"}`,
    `agent ${pane.agentId ?? "未知"}`,
  ].join(" · ");
}

/** 视图头部：运行状态、工作区、Lead、成员模型与未决请求数。 */
export function renderHeader(state: ViewState, width: number): string[] {
  const run = state.run;
  const pending = state.panes.reduce(
    (sum, pane) => sum + pane.pendingApprovals.length,
    0,
  );
  if (!run) {
    return [pad(`B-O-S-S  panes=${state.panes.length}  pending=${pending}`, width)];
  }
  const first = [
    `B-O-S-S  run ${run.runId}`,
    run.status,
    // 有后端头部时以它为准；后端没给才退回窗格里的待办数。
    `未决请求 ${run.unresolvedRequests ?? pending}`,
    `panes=${state.panes.length}`,
  ].join("  ");
  const lead = run.lead ? `${run.lead.product}${run.lead.model ? ` · ${run.lead.model}` : ""}` : "未选择";
  const member = run.member
    ? `${run.member.product}${run.member.model ? ` · ${run.member.model}` : ""}`
    : "未选择";
  const second = `工作区 ${run.workspace}  Lead ${lead}  成员 ${member}`;
  return [pad(first, width), pad(second, width)];
}

export function renderView(state: ViewState, size: Size): Frame {
  const width = Math.max(20, size.columns);
  const height = Math.max(6, size.rows);
  const lines = Array.from({ length: height }, () => " ".repeat(width));
  const header = renderHeader(state, width);
  const rects = computeLayout(
    state.panes.map((pane) => pane.id),
    size,
    header.length,
  );
  header.forEach((line, index) => {
    lines[index] = line;
  });

  // 按列叠加，不能把整行 pad 到总宽，否则后一个窗格会覆盖前一个。
  // 每一段都按显示宽度算：窗格里的 CJK 占 2 列，按码元切会让叠加位置错位，
  // 整行也就超出终端宽度。
  const put = (line: string, x: number, text: string, w: number): string =>
    sliceColumns(line, 0, x) +
    fitColumns(text, w) +
    sliceColumns(line, x + w, width);

  for (const [index, pane] of state.panes.entries()) {
    const rect = rects[index];
    if (!rect) continue;
    const active = pane.id === state.activePaneId ? "▶" : " ";
    const bodyRows = Math.max(0, rect.height - 2);
    const showIdentity = rect.height >= 3 && rect.width >= 24;
    const rows: string[] = [paneHeader(pane)];
    if (showIdentity) rows.push(paneIdentity(pane));
    const footer = pane.pendingApprovals.length > 0
      ? `管理区：${pane.pendingApprovals.length} 个待决定请求`
      : "";
    const room = bodyRows - (footer ? 1 : 0);
    if (pane.source === "terminal") {
      // 终端窗格显示宿主给出的屏幕缓冲，而不是结构化条目；按窗格列数渲染，
      // 往回翻走 scrollback（结构化窗格的 scrollOffset 翻的是条目）。
      rows.push(
        ...terminalBodyLines(pane, room, {
          columns: Math.max(1, rect.width - 1),
          scrollOffset: pane.scrollOffset,
        }),
      );
    } else {
      const visible = pane.entries.slice(pane.scrollOffset, pane.scrollOffset + room);
      for (const entry of visible) {
        const prefix =
          entry.kind === "tool" && !pane.expanded ? "[工具]" : `[${entry.kind}]`;
        rows.push(`${prefix} ${entry.text}`);
      }
    }
    if (footer) rows.push(footer);
    const visibleRows = rows.slice(0, rect.height);
    visibleRows.forEach((text, row) => {
      const y = rect.y + row;
      if (y >= rect.y + rect.height) return;
      lines[y] = put(lines[y] as string, rect.x, `${row === 0 ? active : " "}${text}`, rect.width);
    });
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
  /**
   * 切到管理区（或回到窗格）。
   *
   * `ViewEvent` 早就支持这个，但 `UiAction` 没有对应动作——同屏界面想切到
   * 管理区就没有入口，只能停在窗格上。
   */
  | { type: "focus"; paneId: string; focus?: "transcript" | "management" }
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

/** 未使用但保留给窗格条目的窄化工具。 */
export function isPaneEntry(value: unknown): value is UiEntry {
  if (!isRecord(value)) return false;
  return typeof value.text === "string" && typeof value.kind === "string";
}
