/**
 * OpenCode 启动配置（T05）。
 *
 * 桌面包内实际 CLI 以 `acp` 子命令启动 ACP 服务；传输层与产品参数分开，
 * T06 的 DSH 复用同一 ACP 传输。
 */
import type { Candidate, LaunchConfig } from "../core/contracts.js";
import { type AcpPortOptions } from "./acp.js";
export declare function openCodeConfig(candidate: Candidate): LaunchConfig;
export declare function openCodePort(config: LaunchConfig, options?: AcpPortOptions): import("../core/contracts.js").RuntimePort;
