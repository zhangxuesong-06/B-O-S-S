/**
 * 普通 CLI 适配器（T07）。
 *
 * 程序与参数数组直接启动，任务正文经 stdin 传入；采集 stdout、stderr、
 * 退出码。一次命令只产生最终结果，不把带问号的文本当成待答请求。
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { AdapterEvent, AttemptResult, CapabilitySet, DeliveryReceipt, LaunchConfig, MemberInput, RuntimePort, RuntimeSession, StartContext, StopReport } from "../core/contracts.js";
export interface CommandPortOptions {
    /** 允许测试注入启动器；默认直接使用 config.executable。 */
    spawnFactory?: (config: LaunchConfig, context: StartContext) => ChildProcessWithoutNullStreams;
}
export declare const spawnDirect: (config: LaunchConfig, context: StartContext) => ChildProcessWithoutNullStreams;
export declare class CommandPort implements RuntimePort {
    #private;
    constructor(config: LaunchConfig, options?: CommandPortOptions);
    probe(): Promise<CapabilitySet>;
    start(context: StartContext): Promise<RuntimeSession>;
    send(session: RuntimeSession, input: MemberInput): Promise<DeliveryReceipt>;
    events(session: RuntimeSession): AsyncIterable<AdapterEvent>;
    cancel(session: RuntimeSession): Promise<DeliveryReceipt>;
    resume(): Promise<RuntimeSession>;
    stop(session: RuntimeSession): Promise<StopReport>;
    collect(session: RuntimeSession): Promise<AttemptResult>;
}
export declare function commandPort(config: LaunchConfig, options?: CommandPortOptions): RuntimePort;
