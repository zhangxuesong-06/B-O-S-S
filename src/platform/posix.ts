/**
 * POSIX 平台宿主的共享实现（Task 10）。
 *
 * Linux 与 macOS 共用同一套语义，差异只在目录约定与平台标签。这里**不**
 * 假装拥有 Windows AppContainer 等价的写入围栏：`proveScope` 明确返回
 * `verified: false` 并列出原因（验收要求"不支持的强制边界标为未验证/阻塞，
 * 不能悄悄当成已验证"）。进程停止用进程组信号（SIGTERM → 宽限 → SIGKILL）
 * 并核实根进程是否真的消失。
 */

import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { access, lstat, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import os from "node:os";
import path from "node:path";

import type {
  FileOperations,
  FileStat,
  IpcEndpoint,
  ManagedProcess,
  ManagedProcessSpec,
  PlatformDirs,
  PlatformHost,
  UserIdentity,
} from "../core/platform-host.js";
import type { ScopeProof, StopReport } from "../core/contracts.js";

export type PosixFlavor = "linux" | "darwin";

export interface PosixHostOptions {
  /** 平台标签；测试可在任意宿主上构造 linux/darwin 宿主。 */
  platform: PosixFlavor;
  /** 注入环境变量；缺省 `process.env`。 */
  env?: Record<string, string | undefined>;
  /** 注入家目录；缺省 `os.homedir()`。 */
  home?: string;
  /** 注入时钟。 */
  now?: () => string;
}

const defaultNow = (): string => new Date().toISOString();

const sha256 = (data: Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

const isAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** 向整个进程组发信号；Windows 上构造 POSIX 宿主（合成测试）时退化为单进程。 */
const signalTarget = (pid: number, signal: NodeJS.Signals): boolean => {
  try {
    // 负数 pid 在 POSIX 上表示进程组（detached: true 让子进程成为组长）。
    process.kill(-pid, signal);
    return true;
  } catch {
    try {
      process.kill(pid, signal);
      return true;
    } catch {
      return false;
    }
  }
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const filesOperations = (): FileOperations => ({
  async stat(target: string): Promise<FileStat> {
    try {
      const info = await lstat(target);
      let readable = true;
      try {
        await access(target, fsConstants.R_OK);
      } catch {
        readable = false;
      }
      let digest: string | null = null;
      if (info.isFile() && readable) {
        try {
          digest = sha256(await readFile(target));
        } catch {
          digest = null;
        }
      }
      return {
        path: target,
        exists: true,
        isFile: info.isFile(),
        size: info.size,
        sha256: digest,
      };
    } catch {
      return { path: target, exists: false, isFile: false, size: 0, sha256: null };
    }
  },
  readFile: async (target: string): Promise<Uint8Array> => readFile(target),
  async writeAtomic(
    target: string,
    data: Uint8Array,
  ): Promise<{ path: string; sha256: string }> {
    await mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, data);
    await rename(temp, target);
    return { path: target, sha256: sha256(data) };
  },
  async list(dir: string): Promise<string[]> {
    try {
      return [...(await readdir(dir))].sort();
    } catch {
      return [];
    }
  },
});

/** 计算某平台约定的目录；只依赖传入的 env/home，便于在任意宿主上验证。 */
export const posixDirs = (
  platform: PosixFlavor,
  env: Record<string, string | undefined>,
  home: string,
): PlatformDirs => {
  // 路径约定本身属于 POSIX 目标：即使测试在 Windows 上构造 darwin/linux
  // 宿主，也按 `/` 拼，不能用宿主平台的 `path.join`（会得到反斜杠）。
  if (platform === "darwin") {
    const base = path.posix.join(home, "Library", "Application Support", "BOSS");
    return {
      appData: base,
      userData: base,
      temp: env.TMPDIR && env.TMPDIR.length > 0 ? env.TMPDIR : "/tmp",
    };
  }
  const xdgData =
    env.XDG_DATA_HOME && env.XDG_DATA_HOME.length > 0
      ? env.XDG_DATA_HOME
      : path.posix.join(home, ".local", "share");
  const xdgState =
    env.XDG_STATE_HOME && env.XDG_STATE_HOME.length > 0
      ? env.XDG_STATE_HOME
      : path.posix.join(home, ".local", "state");
  return {
    appData: path.posix.join(xdgData, "boss"),
    userData: path.posix.join(xdgState, "boss"),
    temp: env.TMPDIR && env.TMPDIR.length > 0 ? env.TMPDIR : "/tmp",
  };
};

const spawnManagedProcess = (
  spec: ManagedProcessSpec,
  scope: { cwd: string },
  now: () => string,
  graceMs = 3_000,
) => {
  const child: ChildProcessWithoutNullStreams = nodeSpawn(spec.executable, spec.argv, {
    cwd: spec.cwd || scope.cwd,
    env: { ...process.env, ...(spec.env ?? {}) },
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  const exited = new Promise<{ exitCode: number | null; signal: string | null }>((resolve) => {
    child.on("close", (exitCode, signal) => resolve({ exitCode, signal }));
    child.on("error", () => resolve({ exitCode: null, signal: null }));
  });
  const pid = child.pid ?? -1;
  const handle: ManagedProcess = {
    pid,
    // POSIX 上 detached 子进程是新会话/进程组的组长；没有独立 Job Object。
    jobId: pid > 0 ? `pgid:${pid}` : null,
    exited,
    async stop(): Promise<StopReport> {
      if (pid <= 0) {
        return {
          state: "unconfirmed",
          exitCode: null,
          signal: null,
          descendantStops: [],
          evidence: ["launcher has no pid"],
          stoppedAt: now(),
        };
      }
      const evidence: string[] = [];
      const termSent = signalTarget(pid, "SIGTERM");
      evidence.push(termSent ? `SIGTERM sent to process group ${pid}` : "SIGTERM send failed");
      const deadline = Date.now() + graceMs;
      while (Date.now() < deadline && isAlive(pid)) {
        await sleep(50);
      }
      let killed = false;
      if (isAlive(pid)) {
        killed = signalTarget(pid, "SIGKILL");
        evidence.push(killed ? `SIGKILL sent to process group ${pid}` : "SIGKILL send failed");
        await sleep(100);
      }
      const alive = isAlive(pid);
      return {
        state: alive ? "unconfirmed" : "stopped",
        exitCode: null,
        signal: alive ? null : termSent ? "SIGTERM" : killed ? "SIGKILL" : null,
        descendantStops: [],
        evidence: [...evidence, alive ? "root process still alive" : "root process gone"],
        stoppedAt: now(),
      };
    },
  };
  return handle;
};

export const createPosixHost = (options: PosixHostOptions): PlatformHost => {
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  const now = options.now ?? defaultNow;
  const dirs = posixDirs(options.platform, env, home);
  return {
    async currentUser(): Promise<UserIdentity> {
      const info = os.userInfo();
      return {
        userId: String(info.uid ?? 0),
        accountName: info.username,
      };
    },
    async openIpc(name: string): Promise<IpcEndpoint> {
      const safe = name.replace(/[^a-zA-Z0-9._-]/g, "_");
      // 只有属主可进入的目录里放 Unix 域套接字；实际监听由调用方新建并设 0600。
      await mkdir(dirs.userData, { recursive: true, mode: 0o700 });
      return {
        path: path.join(dirs.userData, `${safe}.sock`),
        acl: "unix-socket:owner-only-dir-0700 (socket file must be chmod 0600 by the listener)",
      };
    },
    async spawnManaged(spec: ManagedProcessSpec): Promise<ManagedProcess> {
      return spawnManagedProcess(spec, { cwd: process.cwd() }, now);
    },
    async proveScope(request: { roots: string[]; policy: string }): Promise<ScopeProof> {
      // 没有 OS 级沙箱（Linux 的 bwrap/landlock、macOS 的 sandbox-exec）实测
      // 就不声称已验证：写范围在这个平台上目前只是策略声明，交付阶段会因
      // 没有 verified 证明而拒绝直接把改动写回用户目录。
      return {
        writableRoots: [...request.roots],
        policy: request.policy,
        enforcedBy: `unverified:${options.platform}`,
        parentChildTested: false,
        evidence: [
          `${options.platform}: no OS write sandbox implemented; write scopes are advisory`,
        ],
        checkedAt: now(),
        verified: false,
        unverifiedReasons: [
          `POSIX write enforcement (process groups + file permissions) is not implemented or proven on ${options.platform}`,
        ],
      };
    },
    files: filesOperations(),
    dirs: () => ({ ...dirs }),
  };
};
