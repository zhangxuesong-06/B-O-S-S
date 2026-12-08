/** Git 任务基线（T20）。 */
import type { BaseRef, WorkspaceFacts } from "../core/contracts.js";
export interface BaseSelection {
    files: string[];
}
export declare function captureBase(facts: WorkspaceFacts, selection: BaseSelection): Promise<BaseRef>;
