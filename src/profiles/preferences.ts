/**
 * 偏好导出与换机重绑（T03）。
 *
 * 导入的是项目偏好，不是本机授权。旧机器的授权指纹、凭据与绝对路径
 * 不进入新机器；每个被识别的配置都要重新授予执行范围。
 */

import type { Candidate } from "../core/contracts.js";
import { matchCandidates } from "./catalog.js";

export interface ProjectPreferences {
  concurrency: number;
  delegation: "auto" | "required" | "lead-only";
  memberInput: boolean;
  filePolicy: "auto" | "files" | "git";
  disabledCandidates: string[];
}

export interface ExportedGrant {
  scope: string;
  fingerprint: string;
  grantedAt: string;
}

export interface ExportedConfig {
  id: string;
  product: string;
  executable: string;
  argv?: string[];
  profile: string | null;
  version: string | null;
  requestedModel: string | null;
  identityHash?: string | null;
  grant?: ExportedGrant | null;
}

export interface ExportedPreferences {
  projectId: string;
  preferences: ProjectPreferences;
  configs: ExportedConfig[];
}

export interface RestoredPreferences extends ProjectPreferences {
  sourceProjectId: string;
  /** 明确列出未随偏好导入的本机材料。 */
  discarded: string[];
}

export type BindingStatus = "bound" | "needs-review" | "missing" | "disabled";
export type BindingAuthorization = "none" | "requires-new-grant";

export interface Binding {
  exportedConfigId: string;
  candidateId: string | null;
  product: string;
  status: BindingStatus;
  reasons: string[];
  authorization: BindingAuthorization;
  version: string | null;
}

const normalizePath = (value: string): string =>
  value.replace(/\\/g, "/").toLowerCase();

const basenameOf = (value: string): string => {
  const normalized = normalizePath(value);
  return normalized.slice(normalized.lastIndexOf("/") + 1);
};

/** 只恢复项目偏好；授权、凭据和机器路径被明确丢弃。 */
export function restorePreferences(
  exported: ExportedPreferences,
): RestoredPreferences {
  return {
    sourceProjectId: exported.projectId,
    concurrency: exported.preferences.concurrency,
    delegation: exported.preferences.delegation,
    memberInput: exported.preferences.memberInput,
    filePolicy: exported.preferences.filePolicy,
    disabledCandidates: [...exported.preferences.disabledCandidates],
    discarded: ["credentials", "grants", "machine-paths"],
  };
}

export function rebind(
  exported: ExportedPreferences,
  candidates: Candidate[],
): Binding[] {
  return exported.configs.map((config) => {
    const matches = matchCandidates(config, candidates);
    const executable = basenameOf(config.executable);
    const score = (entry: Candidate): number => {
      let value = 0;
      if (
        executable &&
        (basenameOf(entry.entrypoint ?? "") === executable ||
          basenameOf(entry.launcher ?? "") === executable)
      ) {
        value += 4;
      }
      if (entry.version && config.version && entry.version === config.version) {
        value += 2;
      }
      if (entry.entryState === "present") value += 1;
      return value;
    };
    const ordered = [...matches].sort((left, right) => score(right) - score(left));
    const candidate = ordered[0] ?? null;

    if (!candidate) {
      return {
        exportedConfigId: config.id,
        candidateId: null,
        product: config.product,
        status: "missing" as const,
        reasons: ["no-local-entry"],
        authorization: config.grant
          ? ("requires-new-grant" as const)
          : ("none" as const),
        version: null,
      };
    }

    const reasons: string[] = [];
    if (candidate.entryState !== "present") {
      reasons.push(`entry-${candidate.entryState}`);
    }
    if (
      config.version &&
      candidate.version &&
      config.version !== candidate.version
    ) {
      reasons.push("version-changed");
    }
    if (
      normalizePath(config.executable) !==
      normalizePath(candidate.entrypoint ?? candidate.launcher ?? "")
    ) {
      reasons.push("relocated");
    }
    if (config.grant) {
      // 旧授权只属于旧机器与旧文件指纹。
      reasons.push("old-grant-not-transferable");
    }
    const disabled =
      exported.preferences.disabledCandidates.includes(candidate.id) ||
      exported.preferences.disabledCandidates.includes(candidate.product);
    if (disabled) reasons.push("disabled-by-preference");

    const needsReview =
      disabled ||
      candidate.entryState !== "present" ||
      reasons.includes("version-changed");

    return {
      exportedConfigId: config.id,
      candidateId: candidate.id,
      product: candidate.product,
      status: disabled
        ? ("disabled" as const)
        : needsReview
          ? ("needs-review" as const)
          : ("bound" as const),
      reasons,
      authorization: config.grant
        ? ("requires-new-grant" as const)
        : ("none" as const),
      version: candidate.version,
    };
  });
}
