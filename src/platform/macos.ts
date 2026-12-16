/**
 * macOS 平台宿主（Task 10）。
 *
 * 应用数据位于 `~/Library/Application Support/BOSS`；进程停止用进程组信号；
 * 写范围强制边界（sandbox-exec / 沙箱配置）尚未实现，`proveScope` 如实返回
 * `verified: false`。终端会话使用 `src/terminal/pty.ts` 的 POSIX PTY 宿主
 * （`boss-pty` 辅助进程）。
 */

import type { PlatformHost } from "../core/platform-host.js";
import { createPosixHost, type PosixHostOptions } from "./posix.js";

export type MacosHostOptions = Omit<PosixHostOptions, "platform">;

export const createMacosHost = (options: MacosHostOptions = {}): PlatformHost =>
  createPosixHost({ ...options, platform: "darwin" });
