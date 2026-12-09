/**
 * 传输无关的前端客户端（前后端架构 Task 6）。
 *
 * 打开时先取当前快照，再从快照的 lastSeq 订阅后续事件。事件按 eventId
 * 去重、按 seq 排序；发现序号缺口就丢弃本地增量并重新取快照。命令一律带
 * commandId：同一个 commandId 只发送一次。传输失败一律报告为 unknown，
 * 客户端不改本地视图去"猜"结果。
 */
import type { ViewState } from "../ui/transcript.js";
import { type ManagementAction } from "../ui/management.js";
import { type BackendCommand, type BackendSnapshot, type BackendTransport, type CommandReceipt, type SnapshotQuery } from "./contracts.js";
import { type TerminalAction } from "./terminal-pane.js";
export interface ClientStats {
    /** 已应用的唯一事件数。 */
    events: number;
    /** 因 eventId 重复而丢弃的事件数。 */
    duplicates: number;
    /** 序号不晚于已处理位置而丢弃的事件数（重放或迟到）。 */
    stale: number;
    /** 因序号缺口而触发的快照重载次数。 */
    reloads: number;
    /** 因订阅断开而触发的重连次数。 */
    reconnects: number;
    /** 重载快照失败的次数；失败时保持当前视图。 */
    reloadFailures: number;
    /** 结构不合法或载荷不完整而被忽略的事件数。 */
    rejected: number;
}
type Subscriber = (snapshot: BackendSnapshot, view: ViewState) => void;
export declare class FrontendClient {
    #private;
    constructor(transport: BackendTransport);
    get snapshot(): BackendSnapshot;
    get view(): ViewState;
    get stats(): ClientStats;
    /** 后端报告运行结束时带上运行标识；否则为 null。 */
    get finished(): {
        runId: string;
        status: string;
        reason?: string;
    } | null;
    get runId(): string | undefined;
    /** 快照是否已过期（重载失败后为 true，直到重新取到快照）。 */
    get stale(): boolean;
    /**
     * 取快照并开始订阅。快照不可信时拒绝打开：契约版本不符、路由不完整、
     * 请求与窗格归属不一致都不允许显示成可控会话。
     */
    open(query?: SnapshotQuery): Promise<BackendSnapshot>;
    /** 已到达的事件是否都处理完了。 */
    get settled(): boolean;
    /**
     * 等订阅把已经到达的事件取完并处理完。
     *
     * 命令回执之前发布的事件按约定先于回执送达；回执到手时它们可能还在
     * 传输的队列里。这里空转到"一轮之内没有新事件到达也没有事件在处理"为止。
     */
    sync(turns?: number): Promise<void>;
    /** 重新取快照并从新快照的 lastSeq 重新订阅。 */
    reload(query?: SnapshotQuery): Promise<BackendSnapshot>;
    onChange(subscriber: Subscriber): () => void;
    /** 等到条件成立或超时；超时返回 false，不抛错。 */
    waitFor(check: () => boolean, timeoutMs?: number): Promise<boolean>;
    /** 浏览动作：只改本地视图，永远不发送命令。 */
    browse(action: ManagementAction): void;
    /** 管理区动作：先在本地确认能产生命令，再发送并返回回执。 */
    act(action: ManagementAction): Promise<CommandReceipt[]>;
    /** 终端动作：没有租约就没有输入命令。 */
    terminal(paneId: string, action: TerminalAction): Promise<CommandReceipt[]>;
    /** 发送一条命令；同一 commandId 只发送一次。 */
    send(command: BackendCommand): Promise<CommandReceipt>;
    close(): Promise<void>;
}
export {};
