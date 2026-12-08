/** 按授权在原目录建仓（T22）。 */
import type { WorkspaceFacts } from "../core/contracts.js";
export interface InitProposal {
    root: string;
    branch?: string;
}
export interface InitApproval {
    init: boolean;
    firstCommit?: boolean;
}
export declare function initProject(proposal: InitProposal, approval: InitApproval): Promise<WorkspaceFacts>;
