/**
 * 启动配置的能力评估（T03）。
 *
 * 能力按配置、版本与 profile 归属。帮助/元数据/夹具证据不能授予真实
 * 能力；只有握手与现场回合可以。写入能力另需父子进程实测的作用域证明。
 */

import {
  CAPABILITY_NAMES,
  type CapabilityEvidence,
  type CapabilityName,
  type CapabilitySet,
  type CapabilityState,
  type LaunchConfig,
  type ScopeProof,
} from "../core/contracts.js";

export type ProbeSource = "metadata" | "help" | "handshake" | "live" | "fixture";

export interface CapabilityClaim {
  state: CapabilityState;
  detail?: string;
}

export interface ProbeEvidence {
  configId: string;
  source: ProbeSource;
  version: string | null;
  profile: string | null;
  checkedAt: string;
  capabilities: Partial<Record<CapabilityName, CapabilityClaim>>;
  /** 本回合实际报告的模型；未报告时保持 null，不猜测。 */
  reportedModel?: string | null;
  /** 被探测的实际文件指纹；缺失时不沿用旧配置的能力。 */
  identityHash?: string | null;
  scope?: ScopeProof | null;
}

export interface ConfigAssessment extends CapabilitySet {
  configId: string;
  source: ProbeSource;
  requestedModel: string | null;
  reportedModel: string | null;
  reportedModelLabel: string;
}

const TRUSTED_SOURCES: ReadonlySet<ProbeSource> = new Set([
  "handshake",
  "live",
]);

export const REPORTED_MODEL_MISSING = "模型未报告";

export function assess(
  config: LaunchConfig,
  evidence: ProbeEvidence,
): ConfigAssessment {
  const gaps: string[] = [];
  const sameConfig = evidence.configId === config.id;
  // 版本、profile、身份指纹必须被明确固定并一致；两端都为空说明配置
  // 还没有可归属的身份，不能把证据算到某个具体启动配置上。
  const pinnedVersion =
    typeof config.version === "string" && config.version.length > 0;
  const pinnedProfile =
    typeof config.profile === "string" && config.profile.length > 0;
  const pinnedIdentity =
    typeof config.identityHash === "string" && config.identityHash.length > 0;
  const sameVersion = pinnedVersion && config.version === evidence.version;
  const sameProfile = pinnedProfile && config.profile === evidence.profile;
  const sameIdentity =
    pinnedIdentity && config.identityHash === (evidence.identityHash ?? null);
  const trusted = TRUSTED_SOURCES.has(evidence.source);

  if (!sameConfig) gaps.push("evidence belongs to another config");
  if (!pinnedVersion) gaps.push("config version is not pinned");
  else if (!sameVersion) gaps.push("evidence version differs from config");
  if (!pinnedProfile) gaps.push("config profile is not pinned");
  else if (!sameProfile) gaps.push("evidence profile differs from config");
  if (!pinnedIdentity) gaps.push("config identity hash is not pinned");
  else if (!sameIdentity) gaps.push("evidence identity hash differs from config");

  const capabilities: Partial<
    Record<CapabilityName, CapabilityEvidence>
  > = {};
  for (const name of CAPABILITY_NAMES) {
    const claim = evidence.capabilities[name];
    let state: CapabilityState = claim?.state ?? "unknown";
    let detail = claim?.detail;

    if (state === "verified") {
      if (!trusted) {
        state = "unknown";
        detail = `${evidence.source} evidence does not grant a real capability`;
        gaps.push(`${name}: ${evidence.source} evidence`);
      } else if (!sameConfig || !sameVersion || !sameProfile || !sameIdentity) {
        state = "unknown";
        detail =
          "evidence does not match this config/version/profile/identity";
        gaps.push(`${name}: evidence scope mismatch`);
      }
    }

    if (name === "workspace.write" && state === "verified") {
      const scope = evidence.scope;
      if (!scope || !scope.parentChildTested || scope.writableRoots.length === 0) {
        state = "unknown";
        detail = "scope proof missing or parent/child write not tested";
        gaps.push("workspace.write: scope proof");
      }
    }

    capabilities[name] = {
      state,
      source: evidence.source,
      version: evidence.version,
      profile: evidence.profile,
      checkedAt: evidence.checkedAt,
      ...(detail ? { detail } : {}),
    };
  }

  return {
    configId: config.id,
    source: evidence.source,
    capabilities,
    scope: evidence.scope ?? null,
    remainingGaps: [...new Set(gaps)],
    requestedModel: config.requestedModel,
    reportedModel: evidence.reportedModel ?? null,
    reportedModelLabel: evidence.reportedModel ?? REPORTED_MODEL_MISSING,
  };
}
