/**
 * POSIX PTY 终端宿主（前后端架构 Task 10）。
 *
 * 与 Windows 的 ConPTY 实现共用同一套 JSON 行协议与 `TerminalHost` 语义：
 * 原生辅助进程（`native/posix/pty/pty.c` 编译出的 `boss-pty`）在伪终端里
 * 启动子进程，Node 侧只负责屏幕缓冲（`TerminalScreen`）与会话/租约/审计
 * （`ConPtyTerminalHost` 的同一份实现）。平台差异只在进程创建上：
 * - Linux/macOS：`boss-pty`（`forkpty` + 进程组信号）；
 * - 本机（Windows）不会走到这里；测试可用注入的 `spawn` 验证宿主语义。
 *
 * 说明：POSIX 辅助进程未在 Windows 本机编译/实跑，`resolvePosixPtyHelper`
 * 找不到它时会给出明确错误，不伪装可用。
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { ConPtyProcessOptions } from "./conpty.js";
import { TerminalScreen } from "./screen.js";
import {
  ConPtyTerminalHost,
  type ConPtyTerminalHostOptions,
  type TerminalProcess,
} from "./host.js";

const helperCandidates = (): string[] => {
  const candidates: string[] = [];
  if (process.env.BOSS_PTY_HELPER) candidates.push(process.env.BOSS_PTY_HELPER);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const roots = [
    here,
    path.resolve(here, ".."),
    path.resolve(here, "..", ".."),
    path.resolve(here, "..", "..", ".."),
    process.cwd(),
  ];
  for (const root of roots) {
    candidates.push(path.join(root, "native", "posix", "pty", "build", "boss-pty"));
    candidates.push(path.join(root, "native", "posix", "pty", "boss-pty"));
    candidates.push(path.join(root, "boss-pty"));
  }
  return [...new Set(candidates)];
};

export const resolvePosixPtyHelper = (): string | null =>
  helperCandidates().find((candidate) => existsSync(candidate)) ?? null;

/** 构造辅助进程的参数（纯函数，便于测试协议形状）。 */
export const posixPtyArgs = (options: {
  executable: string;
  argv: string[];
  columns: number;
  rows: number;
}): string[] => [
  "--cols",
  String(Math.max(1, Math.floor(options.columns))),
  "--rows",
  String(Math.max(1, Math.floor(options.rows))),
  "--",
  options.executable,
  ...options.argv,
];

export class PosixPtyProcess implements TerminalProcess {
  readonly screen: TerminalScreen;
  readonly #child: ChildProcessWithoutNullStreams;
  #exited = false;
  #exit: { code: number | null; signal: string | null } = { code: null, signal: null };
  #exitPromise: Promise<{ code: number | null; signal: string | null }>;
  #resolveExit: (value: { code: number | null; signal: string | null }) => void = () => undefined;
  #stderr = "";
  #lineBuffer = "";

  constructor(options: ConPtyProcessOptions) {
    const helper = options.helperPath ?? resolvePosixPtyHelper();
    if (!helper) {
      throw new Error(
        "POSIX PTY helper boss-pty not found; build native/posix/pty (cc pty.c -lutil -o build/boss-pty) or set BOSS_PTY_HELPER",
      );
    }
    const columns = Math.max(1, Math.floor(options.columns));
    const rows = Math.max(1, Math.floor(options.rows));
    this.screen = new TerminalScreen(columns, rows);
    this.#child = spawn(
      helper,
      posixPtyArgs({
        executable: options.executable,
        argv: [...options.argv],
        columns,
        rows,
      }),
      {
        cwd: options.cwd,
        env: { ...process.env, ...(options.env ?? {}) },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    this.#exitPromise = new Promise((resolve) => {
      this.#resolveExit = resolve;
    });

    this.#child.stdout.setEncoding("utf8");
    this.#child.stdout.on("data", (chunk: string) => {
      this.#lineBuffer += chunk;
      let index = this.#lineBuffer.indexOf("\n");
      while (index >= 0) {
        const line = this.#lineBuffer.slice(0, index).trim();
        this.#lineBuffer = this.#lineBuffer.slice(index + 1);
        if (line) this.#handleLine(line);
        index = this.#lineBuffer.indexOf("\n");
      }
    });
    this.#child.stderr.setEncoding("utf8");
    this.#child.stderr.on("data", (chunk: string) => {
      if (this.#stderr.length < 16_000) this.#stderr += chunk;
    });
    this.#child.on("error", (error) => {
      this.#stderr += `\n${String(error)}`;
      if (!this.#exited) {
        this.#exited = true;
        this.#exit = { code: null, signal: null };
        this.#resolveExit(this.#exit);
      }
    });
    this.#child.on("exit", (code, signal) => {
      if (!this.#exited) {
        this.#exited = true;
        this.#exit = { code, signal };
        this.#resolveExit(this.#exit);
      }
    });
  }

  #handleLine(line: string): void {
    let parsed: { type?: unknown; data?: unknown; code?: unknown };
    try {
      parsed = JSON.parse(line) as typeof parsed;
    } catch {
      return;
    }
    if (parsed.type === "output" && typeof parsed.data === "string") {
      this.screen.feed(Buffer.from(parsed.data, "base64"));
    } else if (parsed.type === "exit") {
      if (!this.#exited) {
        this.#exited = true;
        this.#exit = {
          code: typeof parsed.code === "number" ? parsed.code : null,
          signal: null,
        };
        this.#resolveExit(this.#exit);
      }
    }
  }

  get exited(): boolean {
    return this.#exited;
  }

  get exit(): { code: number | null; signal: string | null } {
    return this.#exit;
  }

  get stderr(): string {
    return this.#stderr;
  }

  writeInput(data: Buffer | string): number {
    if (this.#exited) return 0;
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    try {
      this.#child.stdin.write(
        `${JSON.stringify({ type: "input", data: bytes.toString("base64") })}\n`,
      );
      return bytes.length;
    } catch {
      return 0;
    }
  }

  resize(columns: number, rows: number): void {
    const cols = Math.max(1, Math.floor(columns));
    const rws = Math.max(1, Math.floor(rows));
    this.screen.resize(cols, rws);
    if (this.#exited) return;
    try {
      this.#child.stdin.write(
        `${JSON.stringify({ type: "resize", columns: cols, rows: rws })}\n`,
      );
    } catch {
      // 屏幕尺寸已按新值调整；控制行写失败不改变这一点。
    }
  }

  waitExit(timeoutMs = 5_000): Promise<{ code: number | null; signal: string | null }> {
    if (this.#exited) return Promise.resolve(this.#exit);
    return Promise.race([
      this.#exitPromise,
      new Promise<{ code: number | null; signal: string | null }>((resolve) =>
        setTimeout(
          () => resolve({ ...this.#exit, signal: this.#exit.signal ?? "timeout" }),
          timeoutMs,
        ),
      ),
    ]);
  }

  async stop(timeoutMs = 5_000): Promise<{
    exitCode: number | null;
    signal: string | null;
    exitedBeforeStop: boolean;
    evidence: string[];
    stderr: string;
  }> {
    const exitedBeforeStop = this.#exited;
    const evidence: string[] = [];
    if (!exitedBeforeStop) {
      try {
        this.#child.stdin.write(`${JSON.stringify({ type: "stop" })}\n`);
        evidence.push("stop-request-sent");
      } catch {
        evidence.push("stop-request-write-failed");
      }
    }
    let result = await this.waitExit(timeoutMs);
    if (!this.#exited && result.signal === "timeout") {
      try {
        this.#child.kill("SIGKILL");
      } catch {
        // ignore
      }
      result = await this.waitExit(2_000);
      evidence.push("forced-kill");
    }
    evidence.push(
      `pty:${exitedBeforeStop ? "exited-before-stop" : "stopped"}:${result.code ?? "null"}`,
    );
    return {
      exitCode: result.code,
      signal: result.signal,
      exitedBeforeStop,
      evidence,
      stderr: this.#stderr,
    };
  }
}

/** POSIX 终端宿主：同一套会话/租约/审计，进程换成 `boss-pty`。 */
export class PosixTerminalHost extends ConPtyTerminalHost {
  constructor(options: ConPtyTerminalHostOptions = {}) {
    super({
      ...options,
      spawn: options.spawn ?? ((processOptions) => new PosixPtyProcess(processOptions)),
    });
  }
}
