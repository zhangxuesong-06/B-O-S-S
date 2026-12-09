/**
 * 事件流（前后端架构 Task 3）。
 *
 * 后端把状态变化推成有序事件；客户端先取一份快照，再从快照的 `lastSeq`
 * 之后订阅。断线重连时带 `afterSeq` 补读，重复投递靠 `eventId` 去重。
 *
 * ## 三条不变式
 *
 * 1. **序号单调且连续。** 同一项目里 `seq` 从 1 开始逐个加一，不留空洞。
 *    客户端靠"我收到的最后一个 seq"判断有没有漏，空洞会让它误以为收全了。
 * 2. **请求事件的原调用引用只在 `payload.requestRef`。** 这是与
 *    `assertEnvelope` 共用的唯一字段名，写错字段的客户端会静默丢掉每条请求。
 * 3. **事件种类必须在 `BACKEND_EVENT_KINDS` 里。** 前端遇到不认识的种类会
 *    丢弃；后端多发一个名字，那条事件就等于没发生。
 *
 * ## 为什么事件由状态变化产生，而不是由命令产生
 *
 * 命令可能失败、可能被重放、可能什么都不改。按命令发事件会让客户端看到
 * "命令被接受了"却看不到状态到底变没变。这里按**状态的前后差异**发事件：
 * 只有真的变了才发。
 */

import { randomUUID } from "node:crypto";

import type {
  BackendEvent,
  BackendEventKind,
  EventSource,
  RequestRef,
  Route,
} from "../core/contracts.js";

/** 尚未分配序号的候选事件。 */
export interface PendingEvent {
  kind: BackendEventKind;
  origin: BackendEvent["origin"];
  source: EventSource;
  channel: BackendEvent["channel"];
  payload: Record<string, unknown>;
  time?: string;
}

/**
 * 有界事件缓冲。
 *
 * 慢客户端不能把后端的内存吃光，也不能被静默丢事件——丢了它就会带着一个
 * 错误的"最后序号"继续读，从此一直缺一块。所以缓冲满了之后**标记溢出**，
 * 客户端下次订阅时后端直接要求它重取快照（`snapshot.invalidated`），
 * 而不是假装事件还在。
 */
export interface EventBufferOptions {
  /** 最多保留多少条；默认 2000。 */
  capacity?: number;
  now?: () => string;
  /** 生成 eventId；默认随机 UUID。测试可注入固定值。 */
  eventId?: () => string;
}

export class EventStream {
  readonly #capacity: number;
  readonly #now: () => string;
  readonly #eventId: () => string;
  readonly #events: BackendEvent[] = [];
  #lastSeq = 0;
  #overflowed = false;

  constructor(options: EventBufferOptions = {}) {
    this.#capacity = Math.max(1, options.capacity ?? 2000);
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#eventId = options.eventId ?? (() => `evt_${randomUUID()}`);
  }

  /** 已分配的最大序号；快照的 `lastSeq` 用它。 */
  get lastSeq(): number {
    return this.#lastSeq;
  }

  /** 缓冲是否曾经溢出。溢出后 `afterSeq` 重放不再完整。 */
  get overflowed(): boolean {
    return this.#overflowed;
  }

  /**
   * 追加一批事件，按给出的顺序分配连续序号。
   *
   * 一批里的事件要么都进，要么都不进——中途抛异常会让序号出现空洞，而
   * 客户端靠连续性判断有没有漏。
   */
  append(events: readonly PendingEvent[]): BackendEvent[] {
    if (events.length === 0) return [];
    const time = this.#now();
    const stamped = events.map((event) => {
      const seq = this.#lastSeq + 1;
      this.#lastSeq = seq;
      return {
        eventId: this.#eventId(),
        channel: event.channel,
        seq,
        time: event.time ?? time,
        origin: event.origin,
        kind: event.kind,
        payload: event.payload,
        source: event.source,
      } satisfies BackendEvent;
    });
    for (const event of stamped) this.#events.push(event);
    this.#trim();
    return stamped;
  }

  /** 追加一条。 */
  appendOne(event: PendingEvent): BackendEvent {
    // append 对非空输入一定返回同样长度的数组，所以这里取得到。
    const [stamped] = this.append([event]);
    return stamped as BackendEvent;
  }

  /**
   * 从 `afterSeq` 之后开始读。
   *
   * 缓冲溢出且请求的起点早于保留范围时，返回 `complete: false`：调用方
   * 必须让客户端重取快照，而不是给一段有缺口的事件。
   */
  readAfter(afterSeq: number): { events: BackendEvent[]; complete: boolean } {
    const oldest = this.#events[0]?.seq ?? this.#lastSeq + 1;
    // 请求的起点在保留范围之前：中间那段已经没了。
    const complete = !this.#overflowed || afterSeq >= oldest - 1;
    const events = this.#events.filter((event) => event.seq > afterSeq);
    return { events, complete };
  }

  /**
   * 去重：客户端重复投递同一个 eventId 时，只保留第一条。
   *
   * 后端自己不会重复发，但重连补读与网络重传会让同一条到达两次；客户端
   * 若按到达次数累加（例如计数消息条数）就会多算。
   */
  static dedupe(events: readonly BackendEvent[]): BackendEvent[] {
    const seen = new Set<string>();
    const out: BackendEvent[] = [];
    for (const event of events) {
      if (seen.has(event.eventId)) continue;
      seen.add(event.eventId);
      out.push(event);
    }
    return out;
  }

  /** 当前缓冲里的事件，供测试与诊断。 */
  snapshotBuffer(): BackendEvent[] {
    return [...this.#events];
  }

  #trim(): void {
    while (this.#events.length > this.#capacity) {
      this.#events.shift();
      this.#overflowed = true;
    }
  }
}

/**
 * 构造请求事件。
 *
 * 引用放在 `payload.requestRef`，并且必须与通道路由逐字段一致——校验器会
 * 核对。这里把路由直接从引用里取，从源头上避免两者不一致。
 */
export const requestEvent = (
  kind: "request.created" | "request.decided" | "request.expired" | "request.closed",
  ref: RequestRef,
  extra: Record<string, unknown> = {},
  options: { paneId?: string; origin?: BackendEvent["origin"]; source?: EventSource } = {},
): PendingEvent => ({
  kind,
  origin: options.origin ?? "member",
  source: options.source ?? "structured",
  channel: { kind: "attempt", route: routeOf(ref) },
  payload: {
    ...(options.paneId ? { paneId: options.paneId } : {}),
    requestRef: ref,
    ...extra,
  },
});

/** 从请求引用取路由：两者必须逐字段一致，所以不另抄一份。 */
export const routeOf = (ref: RequestRef): Route => ({
  projectId: ref.projectId,
  runId: ref.runId,
  revision: ref.revision,
  nodeId: ref.nodeId,
  attemptId: ref.attemptId,
  sessionId: ref.sessionId,
});

/**
 * 构造运行级事件。
 *
 * `run.*` / `node.status` / `snapshot.invalidated` 不属于任何窗格，所以不带
 * `payload.paneId`，通道走项目级。
 */
export const runEvent = (
  kind: "run.started" | "run.status" | "run.finished" | "snapshot.invalidated" | "node.status",
  projectId: string,
  payload: Record<string, unknown> = {},
  options: { origin?: BackendEvent["origin"]; source?: EventSource } = {},
): PendingEvent => ({
  kind,
  origin: options.origin ?? "scheduler",
  source: options.source ?? "backend",
  channel: { kind: "project", projectId },
  payload,
});

/**
 * 构造窗格事件。
 *
 * 窗格事件必须带 `payload.paneId`——前端靠它把事件放进正确的窗格。通道用
 * 该窗格所属的尝试路由。
 */
export const paneEvent = (
  kind:
    | "pane.joined"
    | "pane.entry"
    | "pane.status"
    | "pane.heartbeat"
    | "pane.attach"
    | "pane.screen"
    | "pane.input",
  route: Route,
  paneId: string,
  payload: Record<string, unknown> = {},
  options: { origin?: BackendEvent["origin"]; source?: EventSource } = {},
): PendingEvent => ({
  kind,
  origin: options.origin ?? "member",
  source: options.source ?? "structured",
  channel: { kind: "attempt", route },
  payload: { paneId, ...payload },
});
