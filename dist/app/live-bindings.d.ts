/** 真实适配器绑定（T23）。 */
import type { CapabilitySet, LaunchConfig, RuntimePort } from "../core/contracts.js";
import { type LiveBudget } from "./live-budget.js";
export interface AttachOptions {
    budget?: LiveBudget;
    portFactory?: (config: LaunchConfig) => RuntimePort;
}
export declare function attachLivePorts(configs: LaunchConfig[], _capabilities: Record<string, CapabilitySet>, options?: AttachOptions): Map<string, RuntimePort>;
