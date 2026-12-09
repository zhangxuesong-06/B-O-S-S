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
import type { BackendEvent, BackendEventKind, EventSource, RequestRef, Route } from "../core/contracts.js";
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
export declare class EventStream {
    #private;
    constructor(options?: EventBufferOptions);
    /** 已分配的最大序号；快照的 `lastSeq` 用它。 */
    get lastSeq(): number;
    /** 缓冲是否曾经溢出。溢出后 `afterSeq` 重放不再完整。 */
    get overflowed(): boolean;
    /**
     * 追加一批事件，按给出的顺序分配连续序号。
     *
     * 一批里的事件要么都进，要么都不进——中途抛异常会让序号出现空洞，而
     * 客户端靠连续性判断有没有漏。
     */
    append(events: readonly PendingEvent[]): BackendEvent[];
    /** 追加一条。 */
    appendOne(event: PendingEvent): BackendEvent;
    /**
     * 从 `afterSeq` 之后开始读。
     *
     * 缓冲溢出且请求的起点早于保留范围时，返回 `complete: false`：调用方
     * 必须让客户端重取快照，而不是给一段有缺口的事件。
     */
    readAfter(afterSeq: number): {
        events: BackendEvent[];
        complete: boolean;
    };
    /**
     * 去重：客户端重复投递同一个 eventId 时，只保留第一条。
     *
     * 后端自己不会重复发，但重连补读与网络重传会让同一条到达两次；客户端
     * 若按到达次数累加（例如计数消息条数）就会多算。
     */
    static dedupe(events: readonly BackendEvent[]): BackendEvent[];
    /** 当前缓冲里的事件，供测试与诊断。 */
    snapshotBuffer(): BackendEvent[];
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
    subscribe(afterSeq: number, runId?: string): AsyncIterable<BackendEvent>;
}
/**
 * 构造请求事件。
 *
 * 引用放在 `payload.requestRef`，并且必须与通道路由逐字段一致——校验器会
 * 核对。这里把路由直接从引用里取，从源头上避免两者不一致。
 */
export declare const requestEvent: (kind: "request.created" | "request.decided" | "request.expired" | "request.closed", ref: RequestRef, extra?: Record<string, unknown>, options?: {
    paneId?: string;
    origin?: BackendEvent["origin"];
    source?: EventSource;
}) => PendingEvent;
/** 从请求引用取路由：两者必须逐字段一致，所以不另抄一份。 */
export declare const routeOf: (ref: RequestRef) => Route;
/**
 * 构造运行级事件。
 *
 * `run.*` / `node.status` / `snapshot.invalidated` 不属于任何窗格，所以不带
 * `payload.paneId`，通道走项目级。
 */
export declare const runEvent: (kind: "run.started" | "run.status" | "run.finished" | "snapshot.invalidated" | "node.status", projectId: string, payload?: Record<string, unknown>, options?: {
    origin?: BackendEvent["origin"];
    source?: EventSource;
}) => PendingEvent;
/**
 * 构造窗格事件。
 *
 * 窗格事件必须带 `payload.paneId`——前端靠它把事件放进正确的窗格。通道用
 * 该窗格所属的尝试路由。
 */
export declare const paneEvent: (kind: "pane.joined" | "pane.entry" | "pane.status" | "pane.heartbeat" | "pane.attach" | "pane.screen" | "pane.input", route: Route, paneId: string, payload?: Record<string, unknown>, options?: {
    origin?: BackendEvent["origin"];
    source?: EventSource;
}) => PendingEvent;
