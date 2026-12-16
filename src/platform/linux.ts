/**
 * Linux 平台宿主（Task 10）。
 *
 * 目录遵循 XDG（`$XDG_DATA_HOME` / `$XDG_STATE_HOME`，缺省 `~/.local/share`、
 * `~/.local/state`）；进程停止用进程组信号；写范围强制边界尚未实现，
 * `proveScope` 如实返回 `verified: false`。终端会话使用 `src/terminal/pty.ts`
 * 的 POSIX PTY 宿主（`boss-pty` 辅助进程）。
 */

import type { PlatformHost } from "../core/platform-host.js";
import { createPosixHost, type PosixHostOptions } from "./posix.js";

export type LinuxHostOptions = Omit<PosixHostOptions, "platform">;

export const createLinuxHost = (options: LinuxHostOptions = {}): PlatformHost =>
  createPosixHost({ ...options, platform: "linux" });
