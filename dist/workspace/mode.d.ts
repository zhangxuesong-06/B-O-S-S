/**
 * 文件管理方式提案（T18）。
 *
 * 判定顺序：本轮明确要求 → 项目偏好 → 本次交付实际需要。分工人数不构成
 * 建仓理由；Git 状态无法核实时不自动建仓。
 */
import type { WorkspaceFacts } from "../core/contracts.js";
export type Deliverable = "answer" | "sources" | "files" | "patch" | "project-history" | "published-branch";
export interface WorkspaceIntent {
    activity: "retrieve" | "answer" | "small-change" | "implement" | "publish";
    deliverables: Deliverable[];
    requiresHistory?: boolean;
    requiresPush?: boolean;
    overlappingWrites?: boolean;
    /** 只用于解释理由，不参与是否建仓的判断。 */
    memberCount?: number;
    fileManagement?: "auto" | "files" | "git";
}
export interface ModePreferences {
    filePolicy: "auto" | "files" | "git";
    projectHistory?: "ask" | "prefer" | "deny";
}
export type WorkspaceMode = "files" | "git-worktree" | "init-project" | "blocked";
export interface ModeProposal {
    mode: WorkspaceMode;
    reasons: string[];
    requiresConfirmation: boolean;
    actions: string[];
    authorizedRoots: string[];
}
export declare function chooseMode(facts: WorkspaceFacts, intent: WorkspaceIntent, preferences: ModePreferences): ModeProposal;
