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

const verified = (entry: LeadPoolEntry, capability: string): boolean =>
  entry.capabilities.capabilities[capability as keyof typeof entry.capabilities.capabilities]
    ?.state === "verified";

export const isLeadCapable = (entry: LeadPoolEntry): boolean =>
  entry.capacity > 0 &&
  verified(entry, "conversation.read") &&
  verified(entry, "conversation.reply") &&
  verified(entry, "artifact.report");

const capabilityCount = (entry: LeadPoolEntry): number =>
  Object.values(entry.capabilities.capabilities).filter(
    (capability) => capability?.state === "verified",
  ).length;

export function chooseLead(
  pool: LeadPoolEntry[],
  preference: LeadPreference,
  history: LeadHistory,
): LeadSelection {
  const eligible = pool.filter(isLeadCapable);

  if (preference.mode === "fixed") {
    const fixedId = preference.configId ?? "";
    const fixed = eligible.find((entry) => entry.configId === fixedId);
    if (fixed) {
      return {
        configId: fixed.configId,
        mode: "fixed",
        reasons: ["fixed Lead is available"],
        replaced: false,
      };
    }
    return {
      configId: null,
      mode: "fixed",
      reasons: ["fixed Lead is unavailable"],
      replaced: false,
      blockedReason: "fixed Lead unavailable; waiting for the original config",
    };
  }

  if (eligible.length === 0) {
    return {
      configId: null,
      mode: "auto",
      reasons: ["no verified Lead in the approved pool"],
      replaced: false,
      blockedReason: "no qualified Lead",
    };
  }

  const previous = history.lastLeadConfigId
    ? eligible.find((entry) => entry.configId === history.lastLeadConfigId)
    : null;
  if (previous) {
    return {
      configId: previous.configId,
      mode: "auto",
      reasons: ["continue with the previous qualified Lead"],
      replaced: false,
    };
  }

  const ranked = [...eligible].sort((left, right) => {
    const leftScore =
      history.acceptanceByConfig?.[left.configId] ?? left.acceptanceScore ?? 0;
    const rightScore =
      history.acceptanceByConfig?.[right.configId] ?? right.acceptanceScore ?? 0;
    return (
      rightScore - leftScore ||
      capabilityCount(right) - capabilityCount(left) ||
      left.configId.localeCompare(right.configId)
    );
  });
  const chosen = ranked[0];
  return {
    configId: chosen?.configId ?? null,
    mode: "auto",
    reasons: [
      "selected by verified capability, acceptance history and stable order",
    ],
    replaced: false,
  };
}
