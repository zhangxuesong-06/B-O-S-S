/**
 * 普通 CLI 适配器（T07）。
 *
 * 程序与参数数组直接启动，任务正文经 stdin 传入；采集 stdout、stderr、
 * 退出码。一次命令只产生最终结果，不把带问号的文本当成待答请求。
 */

import { randomUUID } from "node:crypto";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawn } from "node:child_process";

import type {
  AdapterEvent,
  AttemptResult,
  CapabilitySet,
  DeliveryReceipt,
  LaunchConfig,
  MemberInput,
  RuntimePort,
  RuntimeSession,
  StartContext,
  StopReport,
} from "../core/contracts.js";
import { AsyncEventQueue } from "./jsonrpc.js";

export interface CommandPortOptions {
  /** 允许测试注入启动器；默认直接使用 config.executable。 */
  spawnFactory?: (
    config: LaunchConfig,
    context: StartContext,
  ) => ChildProcessWithoutNullStreams;
}

interface CommandState {
  session: RuntimeSession;
  context: StartContext;
  queue: AsyncEventQueue<AdapterEvent>;
  child: ChildProcessWithoutNullStreams | null;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  finalText: string;
  closed: boolean;
}

const now = (): string => new Date().toISOString();

export const spawnDirect = (
  config: LaunchConfig,
  context: StartContext,
): ChildProcessWithoutNullStreams => {
  if (/\.(cmd|bat)$/i.test(config.executable)) {
    const comspec = process.env.ComSpec ?? "cmd.exe";
    return spawn(
      comspec,
      ["/d", "/s", "/c", config.executable, ...config.argv],
      {
        cwd: context.cwd,
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
  }
  return spawn(config.executable, config.argv, {
    cwd: context.cwd,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
};

export class CommandPort implements RuntimePort {
  readonly #config: LaunchConfig;
  readonly #options: CommandPortOptions;
  readonly #states = new Map<string, CommandState>();

  constructor(config: LaunchConfig, options: CommandPortOptions = {}) {
    this.#config = config;
    this.#options = options;
  }

  async probe(): Promise<CapabilitySet> {
    const evidence = (detail: string) => ({
      state: "unknown" as const,
      source: "command-help",
      version: this.#config.version,
      profile: this.#config.profile,
      checkedAt: now(),
      detail,
    });
    return {
      configId: this.#config.id,
      capabilities: {
        "conversation.read": evidence("only final output is captured"),
        "conversation.send": evidence("one-shot stdin"),
        "conversation.reply": evidence("no native request channel"),
        "permission.native": evidence("command has no native permission channel"),
        cancel: evidence("process kill"),
        resume: evidence("one-shot commands do not resume"),
        "workspace.read": evidence("workspace scope comes from T17"),
        "workspace.write": evidence("workspace scope comes from T17"),
        "artifact.report": evidence("stdout/stderr/exit captured"),
      },
      scope: null,
      remainingGaps: ["result-only command; no live conversation"],
    };
  }

  async start(context: StartContext): Promise<RuntimeSession> {
    const session: RuntimeSession = {
      sessionId: context.route.sessionId,
      route: context.route,
      configId: this.#config.id,
      connectionEpoch: 1,
      nativeSessionId: null,
      state: "running",
    };
    this.#states.set(session.sessionId, {
      session,
      context,
      queue: new AsyncEventQueue<AdapterEvent>(),
      child: null,
      exitCode: null,
      stdout: "",
      stderr: "",
      finalText: "",
      closed: false,
    });
    return session;
  }

  #event(
    state: CommandState,
    kind: string,
    payload: Record<string, unknown>,
  ): AdapterEvent {
    return {
      eventId: randomUUID(),
      channel: { kind: "attempt", route: state.session.route },
      time: now(),
      origin: "member",
      kind,
      payload,
    };
  }

  async send(
    session: RuntimeSession,
    input: MemberInput,
  ): Promise<DeliveryReceipt> {
    const state = this.#states.get(session.sessionId);
    if (!state) {
      return {
        state: "unknown",
        request: null,
        deliveryId: null,
        sentAt: now(),
        detail: "unknown session",
      };
    }
    if (input.kind !== "message") {
      return {
        state: "unsupported",
        request: input.kind === "decision" || input.kind === "answer" ? input.request : null,
        deliveryId: null,
        sentAt: now(),
        detail: "command entries only accept ordinary messages",
      };
    }

    const child =
      this.#options.spawnFactory?.(this.#config, state.context) ??
      spawnDirect(this.#config, state.context);
    state.child = child;
    child.stdout.on("data", (chunk) => {
      state.stdout += Buffer.from(chunk).toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      state.stderr += Buffer.from(chunk).toString("utf8");
    });
    child.stdin.end(input.text);

    await new Promise<void>((resolve) => {
      child.on("close", (code, signal) => {
        state.exitCode = code;
        state.finalText = state.stdout;
        state.closed = true;
        if (state.stdout.length > 0) {
          state.queue.push(
            this.#event(state, "message.delta", { text: state.stdout }),
          );
        }
        state.queue.push(
          this.#event(state, "turn.completed", {
            exitCode: code,
            signal,
            stderr: state.stderr,
          }),
        );
        state.queue.close();
        resolve();
      });
      child.on("error", (error) => {
        state.exitCode = 127;
        state.finalText = "";
        state.stderr += String(error);
        state.queue.push(
          this.#event(state, "turn.completed", {
            exitCode: 127,
            signal: null,
            stderr: state.stderr,
          }),
        );
        state.queue.close();
        resolve();
      });
    });

    return {
      state: "delivered",
      request: null,
      deliveryId: randomUUID(),
      sentAt: now(),
    };
  }

  events(session: RuntimeSession): AsyncIterable<AdapterEvent> {
    const state = this.#states.get(session.sessionId);
    if (!state) throw new Error("unknown command session");
    return state.queue;
  }

  async cancel(session: RuntimeSession): Promise<DeliveryReceipt> {
    const state = this.#states.get(session.sessionId);
    if (state?.child && state.child.exitCode === null) {
      state.child.kill();
      return {
        state: "delivered",
        request: null,
        deliveryId: randomUUID(),
        sentAt: now(),
      };
    }
    return {
      state: "unsupported",
      request: null,
      deliveryId: null,
      sentAt: now(),
      detail: "no running child process",
    };
  }

  async resume(): Promise<RuntimeSession> {
    throw new Error("one-shot command entries do not resume");
  }

  async stop(session: RuntimeSession): Promise<StopReport> {
    const state = this.#states.get(session.sessionId);
    if (state?.child && state.child.exitCode === null) {
      state.child.kill();
    }
    state?.queue.close();
    this.#states.delete(session.sessionId);
    return {
      state: "stopped",
      exitCode: state?.exitCode ?? null,
      signal: null,
      descendantStops: [],
      evidence: ["command process closed"],
      stoppedAt: now(),
    };
  }

  async collect(session: RuntimeSession): Promise<AttemptResult> {
    const state = this.#states.get(session.sessionId);
    return {
      attemptId: session.route.attemptId,
      exitCode: state?.exitCode ?? null,
      finalText: state?.finalText || null,
      artifacts: [],
      verification: [],
      completedAt: now(),
    };
  }
}

export function commandPort(
  config: LaunchConfig,
  options: CommandPortOptions = {},
): RuntimePort {
  return new CommandPort(config, options);
}
