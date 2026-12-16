/**
 * Windows ConPTY 进程封装（前后端架构 Task 7）。
 *
 * 通过原生辅助进程 `boss-conpty.exe`（`native/win/conpty/session.cpp`）在
 * 伪控制台里启动子进程：
 * - 辅助进程把子进程输出以 base64 JSON 行写到 stdout，本模块喂给
 *   `TerminalScreen` 维护屏幕缓冲；
 * - 输入/尺寸/停止通过 stdin 的 JSON 行下达。
 *
 * 这里只负责一个进程的字节转发与屏幕；会话/租约/审计在 `host.ts`。
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TerminalScreen } from "./screen.js";

export interface ConPtyProcessOptions {
  executable: string;
  argv: string[];
  cwd: string;
  env?: Record<string, string>;
  columns: number;
  rows: number;
  /** 测试/打包可显式给出 helper 路径；缺省按候选位置查找。 */
  helperPath?: string;
}

const helperCandidates = (): string[] => {
  const candidates: string[] = [];
  if (process.env.BOSS_CONPTY_HELPER) candidates.push(process.env.BOSS_CONPTY_HELPER);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const roots = [
    here,
    path.resolve(here, ".."),
    path.resolve(here, "..", ".."),
    path.resolve(here, "..", "..", ".."),
    process.cwd(),
  ];
  for (const root of roots) {
    candidates.push(path.join(root, "native", "win", "conpty", "build", "boss-conpty.exe"));
    candidates.push(path.join(root, "native", "win", "conpty", "build", "Release", "boss-conpty.exe"));
    candidates.push(path.join(root, "boss-conpty.exe"));
  }
  return [...new Set(candidates)];
};

export const resolveConptyHelper = (): string | null =>
  helperCandidates().find((candidate) => existsSync(candidate)) ?? null;

export interface ConPtyExit {
  code: number | null;
  signal: string | null;
}

export class ConPtyProcess {
  readonly screen: TerminalScreen;
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #now: () => string;
  #exited = false;
  #exit: ConPtyExit = { code: null, signal: null };
  #exitPromise: Promise<ConPtyExit>;
  #resolveExit: (value: ConPtyExit) => void = () => undefined;
  #stderr = "";
  #lineBuffer = "";

  constructor(options: ConPtyProcessOptions) {
    const helper = options.helperPath ?? resolveConptyHelper();
    if (!helper) {
      throw new Error(
        "ConPTY helper boss-conpty.exe not found; build native/win/conpty (build.cmd) or set BOSS_CONPTY_HELPER",
      );
    }
    const columns = Math.max(1, Math.floor(options.columns));
    const rows = Math.max(1, Math.floor(options.rows));
    this.screen = new TerminalScreen(columns, rows);
    this.#now = () => new Date().toISOString();

    // .cmd/.bat 不能直接 CreateProcess，先经 cmd.exe 解释。
    const args = /\.(cmd|bat)$/i.test(options.executable)
      ? [
          "--cols",
          String(columns),
          "--rows",
          String(rows),
          "--",
          process.env.ComSpec ?? "cmd.exe",
          "/d",
          "/s",
          "/c",
          options.executable,
          ...options.argv,
        ]
      : [
          "--cols",
          String(columns),
          "--rows",
          String(rows),
          "--",
          options.executable,
          ...options.argv,
        ];

    this.#child = spawn(helper, args, {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.#exitPromise = new Promise<ConPtyExit>((resolve) => {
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

  get exit(): ConPtyExit {
    return this.#exit;
  }

  get stderr(): string {
    return this.#stderr;
  }

  /** 写输入字节（调用方已核对接管租约）；返回实际交给伪控制台的字节数。 */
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
      // 写控制行失败不改变已知尺寸：屏幕缓冲已按新尺寸调整。
    }
  }

  /** 等待进程退出（含辅助进程上报的 exit 行或子进程句柄关闭）。 */
  waitExit(timeoutMs = 5_000): Promise<ConPtyExit> {
    if (this.#exited) return Promise.resolve(this.#exit);
    return Promise.race([
      this.#exitPromise,
      new Promise<ConPtyExit>((resolve) =>
        setTimeout(() => resolve({ ...this.#exit, signal: this.#exit.signal ?? "timeout" }), timeoutMs),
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
      // 辅助进程没在时限内收尾：强制结束本地进程树。
      try {
        this.#child.kill();
      } catch {
        // ignore
      }
      result = await this.waitExit(2_000);
      evidence.push("forced-kill");
    }
    evidence.push(
      `conpty:${exitedBeforeStop ? "exited-before-stop" : "stopped"}:${result.code ?? "null"}`,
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
