/**
 * Lead 选择（T10）。
 *
 * 只从已验证持续对话与转问能力的配置中选择。自动模式优先沿用前任；
 * 固定模式缺席时保留原因，不自动换人。
 */
import type { CapabilitySet } from "../core/contracts.js";
export interface LeadPoolEntry {
    configId: string;
    product: string;
    capacity: number;
    capabilities: CapabilitySet;
    acceptanceScore?: number;
}
export interface LeadPreference {
    mode: "auto" | "fixed";
    configId?: string;
}
export interface LeadHistory {
    lastLeadConfigId?: string | null;
    acceptanceByConfig?: Record<string, number>;
}
export interface LeadSelection {
    configId: string | null;
    mode: "auto" | "fixed";
    reasons: string[];
    replaced: boolean;
    blockedReason?: string;
}
export declare const isLeadCapable: (entry: LeadPoolEntry) => boolean;
export declare function chooseLead(pool: LeadPoolEntry[], preference: LeadPreference, history: LeadHistory): LeadSelection;
