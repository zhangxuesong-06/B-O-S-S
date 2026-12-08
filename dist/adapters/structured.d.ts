/**
 * 结构化 CLI 适配器（T07）。
 *
 * 逐行解码 stream-json / NDJSON；分片与多字节 UTF-8 由 NdjsonFramer 保留。
 * 未知帧保留为工具更新，不伪造成公开正文或待答请求。
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { AdapterEvent, AttemptResult, CapabilitySet, DeliveryReceipt, LaunchConfig, MemberInput, RuntimePort, RuntimeSession, StartContext, StopReport } from "../core/contracts.js";
import type { StructuredRecipe } from "./recipes.js";
export interface StructuredPortOptions {
    spawnFactory?: (config: LaunchConfig, context: StartContext) => ChildProcessWithoutNullStreams;
}
export declare class StructuredPort implements RuntimePort {
    #private;
    constructor(config: LaunchConfig, recipe: StructuredRecipe, options?: StructuredPortOptions);
    probe(): Promise<CapabilitySet>;
    start(context: StartContext): Promise<RuntimeSession>;
    send(session: RuntimeSession, input: MemberInput): Promise<DeliveryReceipt>;
    events(session: RuntimeSession): AsyncIterable<AdapterEvent>;
    cancel(session: RuntimeSession): Promise<DeliveryReceipt>;
    resume(): Promise<RuntimeSession>;
    stop(session: RuntimeSession): Promise<StopReport>;
    collect(session: RuntimeSession): Promise<AttemptResult>;
}
export declare function structuredPort(config: LaunchConfig, recipe: StructuredRecipe, options?: StructuredPortOptions): RuntimePort;
