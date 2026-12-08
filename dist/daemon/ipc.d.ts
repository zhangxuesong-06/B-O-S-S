/**
 * 当前用户后台与本地 IPC（T11 先行版）。
 *
 * 单实例按 dataDir 复用；连接带版本、请求令牌、角色与项目游标。事件按
 * 项目单调 seq，重连从 afterSeq 补齐且按 eventId 去重；管理动作只在
 * admin 角色开放，attempt 通道不能发管理命令。
 *
 * 真实 Windows 命名管道 DACL 与原生 Job Object 由后续宿主补齐；本模块
 * 先固定协议与客户端语义，供 T12/T13 使用。
 */
export declare const IPC_PROTOCOL_VERSION = 1;
export type DaemonRole = "admin" | "attempt" | "frontend";
export interface DaemonEventInput {
    eventId: string;
    projectId: string;
    time: string;
    origin: string;
    kind: string;
    payload: Record<string, unknown>;
}
export interface DaemonEvent extends DaemonEventInput {
    seq: number;
}
export interface ConnectOptions {
    role: DaemonRole;
    token: string;
    afterSeq?: number;
}
export interface AdminResult {
    ok: boolean;
    action?: string;
    code?: string;
    detail?: string;
}
export interface DaemonClient {
    readonly projectId: string;
    readonly role: DaemonRole;
    readonly events: AsyncIterable<DaemonEvent>;
    admin(action: string): Promise<AdminResult>;
    sendAttempt(event: DaemonEventInput): Promise<AdminResult>;
    disconnect(): void;
}
export interface DaemonHandle {
    dataDir: string;
    instanceId: string;
    authToken: string;
    created: boolean;
    connect(projectId: string, afterSeq: number, options: ConnectOptions): Promise<DaemonClient>;
    publish(event: DaemonEventInput): DaemonEvent;
    close(): void;
}
export declare class DaemonAuthError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
export interface StartDaemonOptions {
    /** 真实命名管道传输由后续原生宿主接入；当前先固定内存 IPC 语义。 */
    transport?: "memory" | "pipe";
}
export declare function startDaemon(dataDir: string, _options?: StartDaemonOptions): Promise<DaemonHandle>;
/** 仅测试使用：清空单实例表。 */
export declare function resetDaemonRegistry(): void;
