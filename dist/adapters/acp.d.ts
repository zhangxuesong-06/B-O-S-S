/**
 * Agent Client Protocol 适配器（T05，T06 复用）。
 *
 * 每连接独立 JSON-RPC 请求号；session/update 转公开事件，
 * session/request_permission 转带完整 RequestRef 的许可请求，决定按
 * 原连接、原会话、原选项回传。
 */
import type { AdapterEvent, AttemptResult, CapabilitySet, DeliveryReceipt, LaunchConfig, MemberInput, RuntimePort, RuntimeSession, StartContext, StopReport } from "../core/contracts.js";
import { type JsonRpcTransport } from "./jsonrpc.js";
export interface AcpPortOptions {
    /** 首次 initialize 后等待插件激活的毫秒数（真机连续拉起时使用）。 */
    startDelayMs?: number;
    transportFactory?: (config: LaunchConfig, context: StartContext) => JsonRpcTransport;
}
export interface AcpPermissionOption {
    optionId: string;
    name?: string;
    kind?: string;
}
export declare class AcpPort implements RuntimePort {
    #private;
    constructor(config: LaunchConfig, options?: AcpPortOptions);
    probe(): Promise<CapabilitySet>;
    start(context: StartContext): Promise<RuntimeSession>;
    send(session: RuntimeSession, input: MemberInput): Promise<DeliveryReceipt>;
    events(session: RuntimeSession): AsyncIterable<AdapterEvent>;
    cancel(session: RuntimeSession): Promise<DeliveryReceipt>;
    resume(context: StartContext, nativeRef: string): Promise<RuntimeSession>;
    stop(session: RuntimeSession): Promise<StopReport>;
    collect(session: RuntimeSession): Promise<AttemptResult>;
}
export declare function acpPort(config: LaunchConfig, options?: AcpPortOptions): RuntimePort;
