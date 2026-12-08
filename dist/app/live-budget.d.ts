/**
 * 逐配置 live 预算（T04/T05/T23）。
 *
 * 每次模型回合发送前先预留；重试重新预留；预算耗尽时适配器不被调用，
 * 因此新增模型回合数为零。
 */
import type { LaunchConfig, RuntimePort } from "../core/contracts.js";
export interface LiveProfile {
    id: string;
    configId: string;
    product: string;
    executable: string;
    argv: string[];
    roles: string[];
    allowedRoots: string[];
    callLimit: number;
    timeoutMs: number;
    requestedModel: string | null;
    version: string | null;
    /** 已消耗的模型回合；预算从 callLimit 中扣除。 */
    consumed?: number;
    /** 工具内部 profile；缺省用配置 id。 */
    profile?: string;
    /** 启动环境变量；只放权限/行为开关，不放凭据。 */
    env?: Record<string, string>;
}
export declare function loadLiveProfiles(file?: string | undefined): LiveProfile[];
export declare function profileToConfig(profile: LiveProfile): LaunchConfig;
export interface BudgetReservation {
    configId: string;
    reservedAt: string;
}
export declare class LiveBudget {
    #private;
    constructor(profiles: LiveProfile[]);
    reserve(configId: string): BudgetReservation | null;
    remaining(configId: string): number;
    used(configId: string): number;
}
/** 包装 RuntimePort：只有普通消息（模型回合）消耗预算。 */
export declare function budgetedPort(port: RuntimePort, configId: string, budget: LiveBudget): RuntimePort;
