/**
 * OpenCode 启动配置（T05）。
 *
 * 桌面包内实际 CLI 以 `acp` 子命令启动 ACP 服务；传输层与产品参数分开，
 * T06 的 DSH 复用同一 ACP 传输。
 */
import { acpPort } from "./acp.js";
export function openCodeConfig(candidate) {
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
export function openCodePort(config, options = {}) {
    return acpPort(config, options);
}
//# sourceMappingURL=opencode.js.map