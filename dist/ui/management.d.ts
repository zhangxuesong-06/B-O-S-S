/**
 * 管理区：待决定请求与副作用命令（Task 6）。
 *
 * 这里只把用户在管理区的动作翻译成后端命令。每个决定都带完整 RequestRef，
 * 每个副作用命令都带运行、节点、尝试与窗格归属；路由不完整、请求不在
 * 管理区、动作与请求种类不符、窗格能力不允许时，一律不产生命令。
 */
import type { RequestRef } from "../core/contracts.js";
import type { BackendCommand } from "../frontend/contracts.js";
import type { UiAction, ViewState } from "./transcript.js";
export interface ApprovalView {
    /** 归属的窗格；不属于任何窗格时为 null。 */
    paneId: string | null;
    role: string;
    title: string;
    command: string | null;
    scope: string | null;
    request: RequestRef;
}
export type ManagementAction = UiAction | {
    type: "answer";
    requestRef: RequestRef;
    text: string;
} | {
    type: "retry";
    paneId: string;
};
export declare function listApprovals(state: ViewState): ApprovalView[];
/**
 * 按完整路由找请求。原生编号与连接代次都不跨会话唯一，所以只比较会话、
 * 编号与代次会把请求错路由到别的运行或尝试上。
 */
export declare function findApproval(state: ViewState, ref: RequestRef): ApprovalView | null;
export declare function managementCommands(state: ViewState, action: ManagementAction): BackendCommand[];
