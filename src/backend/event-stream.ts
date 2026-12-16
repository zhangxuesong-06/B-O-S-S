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
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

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
  /**
   * 持久化日志。给出时：启动时从它恢复（序号续接），每条新事件追加进去。
   *
   * 没有它时事件流只在内存里——重启后序号从 0 重来、旧事件丢失，客户端带着
   * 一个 `afterSeq` 重连会读到另一条时间线。
   */
  log?: EventLog;
  /** 恢复时最多保留多少条（缺省用 capacity）。 */
  restoreLimit?: number;
}

/**
 * 事件持久化日志：JSONL 追加文件。
 *
 * 同步写：`EventStream.append` 本身是同步的，异步落盘会让"已分配序号"与
 * "已落盘"之间出现窗口——崩溃时那条事件没了，但序号已经跳过，客户端从此
 * 缺一块。写失败不抛（调用方是事件路径）：抛会让一次状态变化因为磁盘问题
 * 整体失败。
 */
export class EventLog {
  readonly path: string;

  constructor(filePath: string) {
    this.path = filePath;
  }

  /** 读回全部事件；坏行跳过（崩溃时最后一行可能只写了一半）。 */
  load(): BackendEvent[] {
    try {
      const text = readFileSync(this.path, "utf8");
      const events: BackendEvent[] = [];
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          events.push(JSON.parse(line) as BackendEvent);
        } catch {
          // 半截行：崩溃时最后一行没写完。跳过它，前面的事件仍然有效。
        }
      }
      return events.sort((left, right) => left.seq - right.seq);
    } catch {
      return [];
    }
  }

  append(event: BackendEvent): void {
    try {
      mkdirSync(path.dirname(this.path), { recursive: true });
      appendFileSync(this.path, `${JSON.stringify(event)}\n`, "utf8");
    } catch {
      // 写日志失败不改变事件流的结果：内存里的事件仍然有效，
      // 调用方（状态变化路径）不该因为磁盘问题整条失败。
    }
  }
}

export class EventStream {
  readonly #capacity: number;
  readonly #now: () => string;
  readonly #eventId: () => string;
  readonly #events: BackendEvent[] = [];
  #lastSeq = 0;
  #overflowed = false;
  /**
   * 等待新事件的订阅者。
   *
   * 每个订阅者一个唤醒函数：有新事件时叫醒所有等待者，它们各自按自己的
   * `afterSeq` 从缓冲里取。这样订阅者不需要轮询，也不会互相抢事件。
   */
  #waiters = new Set<() => void>();

  readonly #log: EventLog | undefined;

  constructor(options: EventBufferOptions = {}) {
    this.#capacity = Math.max(1, options.capacity ?? 2000);
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#eventId = options.eventId ?? (() => `evt_${randomUUID()}`);
    this.#log = options.log;
    if (this.#log) {
      const restored = this.#log.load();
      const limit = Math.max(1, options.restoreLimit ?? this.#capacity);
      if (restored.length > limit) this.#overflowed = true;
      const keep = restored.slice(-limit);
      this.#events.push(...keep);
      this.#lastSeq = keep.length > 0 ? keep[keep.length - 1]!.seq : 0;
    }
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
    // 先分配序号再落盘（同一处同步完成）：崩溃后重启时序号接着走，
    // 客户端不会看到"序号跳了一块"。
    if (this.#log) for (const event of stamped) this.#log.append(event);
    // 有新事件：叫醒订阅者。
    this.#wake();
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

  /**
   * 订阅事件：先补齐 `afterSeq` 之后的，再等新的。
   *
   * 这是前端 `BackendTransport.subscribe(afterSeq, runId?)` 的实现。三点：
   *
   * - **先补后推**：调用方给 `afterSeq` 说明它已经看到哪里了，缓冲里还有
   *   的必须补上，否则重连期间的事件就丢了。
   * - **`runId` 过滤**：只发该运行的事件。客户端切到某次运行后，别的运行的
   *   事件不该进它的界面。
   * - **缓冲溢出时**先发 `snapshot.invalidated`：缺口已经补不上了，让客户端
   *   重取快照，而不是给一段有洞的流。
   *
   * 返回的迭代器在调用方 `break` 或 `return()` 时注销等待者，不会泄漏。
   */
  subscribe(afterSeq: number, runId?: string): AsyncIterable<BackendEvent> {
    const self = this;
    const belongs = (event: BackendEvent): boolean => {
      if (runId === undefined) return true;
      const channel = event.channel;
      if (channel.kind === "project") {
        // 运行级事件的 runId 在 payload 里；没有的话说明它不属于任何一次
        // 运行（如 snapshot.invalidated），对任何订阅都该发。
        const eventRunId = channel.projectId ? event.payload.runId : undefined;
        return eventRunId === undefined || eventRunId === runId;
      }
      return channel.route.runId === runId;
    };

    return {
      [Symbol.asyncIterator](): AsyncIterator<BackendEvent> {
        let cursor = afterSeq;
        let started = false;
        let done = false;
        const buffered: BackendEvent[] = [];

        const drainBuffered = (): BackendEvent[] => {
          const out = buffered.splice(0, buffered.length);
          return out;
        };

        return {
          async next(): Promise<IteratorResult<BackendEvent>> {
            if (done) return { value: undefined, done: true };
            // 第一次取：补齐缓冲里已有的。
            if (!started) {
              started = true;
              const { events, complete } = self.readAfter(afterSeq);
              if (!complete) {
                // 缺口补不上：先告诉客户端重取快照。
                //
                // 这条 `snapshot.invalidated` 是**现场合成**的，不是从缓冲里
                // 找的——缓冲里通常没有它，而"补不上"这个事实本身就需要通知。
                // 不通知的话客户端会拿着一个有洞的流继续读，从此一直缺一块
                // 却不知道。
                return {
                  value: {
                    eventId: self.#eventId(),
                    channel: { kind: "project", projectId: self.#projectId() },
                    seq: self.#lastSeq,
                    time: self.#now(),
                    origin: "scheduler",
                    kind: "snapshot.invalidated",
                    payload: { reason: "event buffer overflowed; reload the snapshot" },
                    source: "backend",
                  },
                  done: false,
                };
              }
              for (const event of events) {
                if (event.seq > cursor && belongs(event)) {
                  cursor = event.seq;
                  return { value: event, done: false };
                }
              }
            }
            // 之后：等新事件。
            while (true) {
              if (done) return { value: undefined, done: true };
              const pending = drainBuffered();
              if (pending.length > 0) return { value: pending[0]!, done: false };
              const { events } = self.readAfter(cursor);
              const next = events.find(belongs);
              if (next) {
                cursor = next.seq;
                return { value: next, done: false };
              }
              // 没有新的：挂起等唤醒。
              await new Promise<void>((resolve) => {
                const wake = () => {
                  self.#waiters.delete(wake);
                  resolve();
                };
                self.#waiters.add(wake);
              });
            }
          },
          async return(): Promise<IteratorResult<BackendEvent>> {
            done = true;
            return { value: undefined, done: true };
          },
        };
      },
    };
  }

  /**
   * 项目编号。
   *
   * 事件流不持有项目身份——它是按项目建的，调用方知道是哪个。合成的
   * `snapshot.invalidated` 需要一个 projectId 才能通过校验，所以从缓冲里
   * 取最近一条事件的项目；缓冲为空时用一个明确的占位。
   */
  #projectId(): string {
    for (let index = this.#events.length - 1; index >= 0; index -= 1) {
      const channel = this.#events[index]!.channel;
      if (channel.kind === "project") return channel.projectId;
      return channel.route.projectId;
    }
    return "project";
  }

  /** 叫醒所有等待者；有新事件时调用。 */
  #wake(): void {
    const waiters = [...this.#waiters];
    this.#waiters.clear();
    for (const wake of waiters) wake();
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

/**
 * 构造终端事件（Task 7）：接管、释放、分离。
 *
 * 来源恒为 terminal，通道是该终端窗格的尝试路由，载荷带 `paneId`。
 * 终端事件永远不带请求引用——无法解析的提示只体现为人工接管状态。
 */
export const terminalEvent = (
  kind: "terminal.takeover" | "terminal.released" | "terminal.detached",
  route: Route,
  paneId: string,
  payload: Record<string, unknown> = {},
  options: { origin?: BackendEvent["origin"] } = {},
): PendingEvent => ({
  kind,
  origin: options.origin ?? "user",
  source: "terminal",
  channel: { kind: "attempt", route },
  payload: { paneId, ...payload },
});
