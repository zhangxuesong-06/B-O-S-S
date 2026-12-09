/**
 * 原生终端窗格（前后端架构 Task 6/7 的前端侧）。
 *
 * 只做三件事：把后端宿主给出的屏幕缓冲画出来、按连接状态决定输入是否
 * 产生命令、把无法解析的提示显示为人工接管。这里不解析终端文字、不合成
 * RequestRef，也不持有任何进程或管道。
 */
import type { Size } from "../ui/layout.js";
import type { BackendCommand, BackendEvent, FrontendCapability, PaneAttach, ScreenBuffer } from "./contracts.js";
/** 建立终端窗格状态所需的最小输入；结构化窗格与视图窗格都能提供。 */
export interface TerminalPaneInput {
    paneId: string;
    runId: string;
    nodeId?: string;
    attemptId?: string;
    agentId?: string;
    attach?: PaneAttach;
    operator?: string | null;
    capabilities?: FrontendCapability[];
    manualTakeover?: boolean;
    screen?: ScreenBuffer | null;
}
export interface TerminalPaneState {
    paneId: string;
    runId: string;
    nodeId: string;
    attemptId: string;
    agentId: string;
    attach: PaneAttach;
    /** 当前租约持有者；没有租约时为 null。 */
    operator: string | null;
    capabilities: FrontendCapability[];
    manualTakeover: boolean;
    screen: ScreenBuffer | null;
}
export type TerminalAction = {
    type: "input";
    data: string;
} | {
    type: "resize";
    columns: number;
    rows: number;
} | {
    type: "takeover";
    operator: string;
} | {
    type: "release";
} | {
    type: "attach";
} | {
    type: "detach";
} | {
    type: "scroll";
    delta: number;
};
export declare const MANUAL_TAKEOVER_NOTICE = "\u4EBA\u5DE5\u63A5\u7BA1\uFF1A\u7EC8\u7AEF\u63D0\u793A\u65E0\u6CD5\u89E3\u6790\uFF0C\u672A\u751F\u6210\u7ED3\u6784\u5316\u8BF7\u6C42";
export declare function createTerminalPane(pane: TerminalPaneInput): TerminalPaneState;
/** 只接受属于本窗格的事件；其他窗格或未知事件原样返回。 */
export declare function reduceTerminalPane(state: TerminalPaneState, event: BackendEvent): TerminalPaneState;
/**
 * 把用户动作翻译成后端命令。没有租约就没有输入字节：只读观察、人工接管
 * 提示、浏览动作都不产生命令。
 */
export declare function terminalCommands(state: TerminalPaneState, action: TerminalAction): BackendCommand[];
/** 屏幕区内容只需要这两项；旧式窗格没有 runId 也能调用。 */
export interface TerminalBodyInput {
    manualTakeover?: boolean;
    screen?: ScreenBuffer | null;
}
/** 屏幕区内容：人工接管提示在前，随后是屏幕缓冲的最近若干行。 */
export declare function terminalBodyLines(pane: TerminalBodyInput, rows: number): string[];
export declare function terminalStatusLine(pane: TerminalPaneInput): string;
export declare function renderTerminalPane(state: TerminalPaneState, size: Size): string[];
