/**
 * 偏好导出/导入与手工补录（T03/T26 验收 9）。
 *
 * 导出只含项目偏好与配置描述，不带凭据、授权和本机绝对路径以外的材料；
 * 导入后按本机候选重新绑定，旧授权不随偏好迁移。
 */
import type { Candidate } from "../core/contracts.js";
import { restorePreferences, type Binding, type ExportedPreferences } from "../profiles/preferences.js";
import type { SelectedAgent } from "../app/solo-run.js";
import type { ProjectState } from "./settings.js";
export declare function exportPreferences(state: ProjectState): ExportedPreferences;
export interface ImportResult {
    restored: ReturnType<typeof restorePreferences>;
    bindings: Binding[];
    applied: Array<{
        role: "member" | "lead";
        candidateId: string;
        product: string;
    }>;
}
export declare function writePreferences(state: ProjectState, file: string): Promise<string>;
export declare function importPreferences(state: ProjectState, file: string, candidates: Candidate[]): Promise<ImportResult>;
/** 手工补录：用户指定的便携入口（验收 9 的“便携程序补录”）。 */
export declare function addManualAgent(state: ProjectState, options: {
    executable: string;
    product?: string | null;
    model?: string | null;
    role?: "member" | "lead";
}): Promise<SelectedAgent>;
