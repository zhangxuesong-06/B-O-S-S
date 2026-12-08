/**
 * DeepSeek Harness 适配器（T06）。
 *
 * 按入口与实测能力给出三种视图：双向 ACP 可交互、单向 ACP 只读观察、
 * 只有 headless 时等待最终结果。没有双向证据时不生成可点击批准。
 */

import type { Candidate, LaunchConfig, RuntimePort } from "../core/contracts.js";
import { acpPort, type AcpPortOptions } from "./acp.js";
import { commandPort } from "./command.js";

export type DshTransport = "acp" | "headless";
export type DshView = "interactive" | "observe" | "result";

export interface DshObserved {
  events: boolean;
  bidirectional: boolean;
  approval: boolean;
  cancel: boolean;
  resume: boolean;
}

export interface DshEvidenceRecord {
  entry: string;
  transport: DshTransport;
  version: string | null;
  profile: string | null;
  source: string;
  observed: DshObserved;
}

export interface DshViewCapability {
  view: DshView;
  canSend: boolean;
  canApprove: boolean;
  approvalVisible: boolean;
  reasons: string[];
}

export function dshViewCapability(
  evidence: DshEvidenceRecord,
): DshViewCapability {
  if (
    evidence.transport === "acp" &&
    evidence.observed.events &&
    evidence.observed.bidirectional
  ) {
    return {
      view: "interactive",
      canSend: true,
      canApprove: evidence.observed.approval,
      approvalVisible: evidence.observed.approval,
      reasons: ["ACP 双向公开事件与原生请求已实测"],
    };
  }
  if (evidence.transport === "acp" && evidence.observed.events) {
    return {
      view: "observe",
      canSend: false,
      canApprove: false,
      approvalVisible: false,
      reasons: ["ACP 只有单向输出；不显示输入框或批准"],
    };
  }
  return {
    view: "result",
    canSend: false,
    canApprove: false,
    approvalVisible: false,
    reasons: ["只有 headless/最终结果；等待最终正文与退出状态"],
  };
}

export function dshConfig(
  candidate: Candidate,
  profile: string,
): LaunchConfig {
  const executable = candidate.entrypoint ?? candidate.launcher ?? "";
  if (!executable) {
    throw new Error(`DSH candidate ${candidate.id} has no executable`);
  }
  const transport: DshTransport = profile === "acp" ? "acp" : "headless";
  return {
    id: `cfg_${candidate.id}_${profile}`,
    candidateId: candidate.id,
    executable,
    argv: profile === "acp" ? ["--profile", "acp"] : ["--profile", profile],
    cwd: null,
    profile,
    version: candidate.version,
    identityHash: `${candidate.id}:${profile}`,
    transport: transport === "acp" ? "acp" : "command",
    requestedModel: null,
  };
}

export function dshPort(
  config: LaunchConfig,
  options: AcpPortOptions = {},
): RuntimePort {
  return config.transport === "acp"
    ? acpPort(config, options)
    : commandPort(config);
}
