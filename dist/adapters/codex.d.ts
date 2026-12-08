/**
 * Codex app-server 适配器（T04）。
 *
 * 使用本机 codex.exe 的 `app-server` 子命令：thread/start、turn/start、
 * turn/interrupt，订阅 item/agentMessage/delta 与 turn/completed，并把
 * 各 item 的 requestApproval 转成带完整 RequestRef 的许可请求。
 */
import type { AdapterEvent, AttemptResult, CapabilitySet, DeliveryReceipt, LaunchConfig, MemberInput, RuntimePort, RuntimeSession, StartContext, StopReport } from "../core/contracts.js";
import { type JsonRpcTransport } from "./jsonrpc.js";
export interface CodexPortOptions {
    transportFactory?: (config: LaunchConfig, context: StartContext) => JsonRpcTransport;
}
export declare class CodexPort implements RuntimePort {
    #private;
    constructor(config: LaunchConfig, options?: CodexPortOptions);
    probe(): Promise<CapabilitySet>;
    start(context: StartContext): Promise<RuntimeSession>;
    send(session: RuntimeSession, input: MemberInput): Promise<DeliveryReceipt>;
    events(session: RuntimeSession): AsyncIterable<AdapterEvent>;
    cancel(session: RuntimeSession): Promise<DeliveryReceipt>;
    resume(context: StartContext, nativeRef: string): Promise<RuntimeSession>;
    stop(session: RuntimeSession): Promise<StopReport>;
    collect(session: RuntimeSession): Promise<AttemptResult>;
}
export declare function codexPort(config: LaunchConfig, options?: CodexPortOptions): RuntimePort;
