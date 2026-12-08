/** Agent 模型与思考强度发现（向导用，只读查询）。 */
import type { SelectedAgent } from "../app/solo-run.js";
export interface ModelChoice {
    /** 传给工具的完整 ID，例如 magpie/group/deepseek-v4-1-flash。 */
    id: string;
    name: string;
    variants: string[];
    reasoning: string[];
}
export interface ModelProvider {
    id: string;
    name: string;
    models: ModelChoice[];
}
/** 目前只对 OpenCode 有稳定的 models/debug config；其他产品返回空表。 */
export declare function discoverModels(agent: Pick<SelectedAgent, "product" | "executable">): Promise<ModelProvider[]>;
