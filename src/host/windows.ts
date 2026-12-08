/**
 * Windows 受管进程宿主（T11 先行版）。
 *
 * 当前用 Node 子进程 + taskkill /T 提供停止证据；Job Object、受限令牌
 * 与命名管道 DACL 由后续原生宿主补齐。停止报告区分 stopped 与
 * unconfirmed，父进程退出不代表后代已停止。
 */

import { spawn, spawnSync } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

import type { ManagedProcessSpec } from "../core/platform-host.js";
import type { StopReport } from "../core/contracts.js";

export interface ProcessHandle {
  pid: number;
  jobId: string | null;
  exited: Promise<{ exitCode: number | null; signal: string | null }>;
  stop(): Promise<StopReport>;
  descendantsAlive?(): Promise<number>;
}

const now = (): string => new Date().toISOString();

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export function spawnManaged(
  spec: ManagedProcessSpec,
  scope: { cwd: string },
): ProcessHandle {
  const child: ChildProcessWithoutNullStreams = spawn(
    spec.executable,
    spec.argv,
    {
      cwd: spec.cwd || scope.cwd,
      env: { ...process.env, ...(spec.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  const exited = new Promise<{ exitCode: number | null; signal: string | null }>(
    (resolve) => {
      child.on("close", (exitCode, signal) => resolve({ exitCode, signal }));
      child.on("error", () => resolve({ exitCode: null, signal: null }));
    },
  );

  const handle: ProcessHandle = {
    pid: child.pid ?? -1,
    jobId: null,
    exited,
    async stop(): Promise<StopReport> {
      if (handle.pid <= 0) {
        return {
          state: "unconfirmed",
          exitCode: null,
          signal: null,
          descendantStops: [],
          evidence: ["launcher has no pid"],
          stoppedAt: now(),
        };
      }
      // /T 结束整个进程树；随后必须核实根进程是否真的消失。
      spawnSync("taskkill", ["/PID", String(handle.pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 10_000,
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const alive = isAlive(handle.pid);
      return {
        state: alive ? "unconfirmed" : "stopped",
        exitCode: null,
        signal: null,
        descendantStops: [],
        evidence: [
          `taskkill /T /PID ${handle.pid}`,
          alive ? "root process still alive" : "root process gone",
        ],
        stoppedAt: now(),
      };
    },
  };
  return handle;
}

export async function stopManaged(handle: ProcessHandle): Promise<StopReport> {
  return handle.stop();
}
