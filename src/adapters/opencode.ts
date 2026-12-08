/**
 * OpenCode 启动配置（T05）。
 *
 * 桌面包内实际 CLI 以 `acp` 子命令启动 ACP 服务；传输层与产品参数分开，
 * T06 的 DSH 复用同一 ACP 传输。
 */

import type { Candidate, LaunchConfig } from "../core/contracts.js";
import { acpPort, type AcpPortOptions } from "./acp.js";

export function openCodeConfig(candidate: Candidate): LaunchConfig {
  const executable = candidate.entrypoint ?? candidate.launcher ?? "";
  if (!executable) {
    throw new Error(`OpenCode candidate ${candidate.id} has no executable`);
  }
  return {
    id: `cfg_${candidate.id}`,
    candidateId: candidate.id,
    executable,
    argv: ["acp"],
    cwd: null,
    profile: "default",
    version: candidate.version,
    identityHash: candidate.id,
    transport: "acp",
    requestedModel: null,
  };
}

export function openCodePort(
  config: LaunchConfig,
  options: AcpPortOptions = {},
) {
  return acpPort(config, options);
}
