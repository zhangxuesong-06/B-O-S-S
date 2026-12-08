/**
 * v0.1 验收场景清单（设计附录 A）。
 *
 * 只登记标题与是否属于必需岗位；证据由 T26 实跑后填入。
 */
export interface AcceptanceScenario {
    id: number;
    title: string;
    required: boolean;
    /** 该项依赖的能力来源，用于解释缺口归属。 */
    owner: string;
}
export declare const ACCEPTANCE_SCENARIOS: AcceptanceScenario[];
export declare function scenarioTitle(id: number): string;
