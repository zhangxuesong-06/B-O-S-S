/** 首次运行向导（双击入口）。 */
import { FrontendClient } from "../frontend/client.js";
export interface SetupOptions {
    /** 无人值守：所有提示取默认值，权限与交付自动批准（仅供自动化验收）。 */
    yes?: boolean;
    agentId?: string;
    leadId?: string;
    model?: string | null;
    workspace?: string;
    goal?: string;
    autoApprove?: boolean;
}
export type WizardPrompt = (question: string, fallback: string) => Promise<string>;
/**
 * 从一句目标创建、确认、运行并交付；向导和主界面共用。
 *
 * 全程只经前端客户端发命令：建图、确认、启动、逐个决定、交付。运行中冒出的
 * 请求由 `createDecisionPrompter` 逐个问一次；交付前重新取快照，看后端给出的
 * 交付状态再决定是否写回。
 */
export declare function runGoalWizard(client: FrontendClient, goal: string, prompt: WizardPrompt, autoApprove?: boolean, template?: "single-edit" | "change-and-verify"): Promise<void>;
export declare function runSetup(options?: SetupOptions): Promise<void>;
