/**
 * 宿主提问桥（T12/T23）。
 *
 * 每次尝试启动一个仅当前用户可连的命名管道。宿主 MCP `ask_user`
 * 子进程通过它把原始 question/callId 送进来，宿主再用同一个
 * tools/call 的 callId 形成 RequestRef(kind=ask)，等待用户答案后
 * 把文本作为该工具调用的结果送回。桥本身不生成决定。
 */
import type { McpServerConfig, Route } from "../core/contracts.js";
export interface AskInvocation {
    callId: string;
    question: string;
}
export type AskHandler = (invocation: AskInvocation) => Promise<string>;
export declare class AskBridge {
    #private;
    readonly pipeName: string;
    readonly token: `${string}-${string}-${string}-${string}-${string}`;
    readonly mcpServer: McpServerConfig;
    private constructor();
    static start(): Promise<AskBridge>;
    bind(route: Route, connectionEpoch: number, handler: AskHandler): void;
    close(): void;
}
