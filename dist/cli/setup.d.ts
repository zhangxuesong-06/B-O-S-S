/** 首次运行向导（双击入口）。 */
import { type ProjectState } from "./settings.js";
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
/** 从一句目标创建、确认、运行并交付；向导和主界面共用。 */
export declare function runGoalWizard(state: ProjectState, goal: string, prompt: WizardPrompt, autoApprove?: boolean, template?: "single-edit" | "change-and-verify"): Promise<void>;
export declare function runSetup(options?: SetupOptions): Promise<void>;
