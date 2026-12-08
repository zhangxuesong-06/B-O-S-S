/** 管理区许可视图（T13）。 */
import type { RequestRef } from "../core/contracts.js";
import type { ViewState } from "./transcript.js";
export interface ApprovalView {
    paneId: string;
    role: string;
    title: string;
    command: string | null;
    scope: string | null;
    request: RequestRef;
}
export declare function listApprovals(state: ViewState): ApprovalView[];
export declare function findApproval(state: ViewState, ref: RequestRef): ApprovalView | null;
