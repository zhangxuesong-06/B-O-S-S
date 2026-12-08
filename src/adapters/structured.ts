/**
 * 结构化 CLI 适配器（T07）。
 *
 * 逐行解码 stream-json / NDJSON；分片与多字节 UTF-8 由 NdjsonFramer 保留。
 * 未知帧保留为工具更新，不伪造成公开正文或待答请求。
 */

import { randomUUID } from "node:crypto";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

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
import { NdjsonFramer } from "../core/validate.js";
import { spawnDirect } from "./command.js";
import { AsyncEventQueue } from "./jsonrpc.js";
import type { StructuredRecipe } from "./recipes.js";

export interface StructuredPortOptions {
  spawnFactory?: (
    config: LaunchConfig,
    context: StartContext,
  ) => ChildProcessWithoutNullStreams;
}

interface StructuredState {
  session: RuntimeSession;
  context: StartContext;
  queue: AsyncEventQueue<AdapterEvent>;
  child: ChildProcessWithoutNullStreams | null;
  exitCode: number | null;
  stderr: string;
  finalText: string;
  closed: boolean;
}

const now = (): string => new Date().toISOString();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const extractText = (value: unknown): string => {
  if (!isRecord(value)) return "";
  const direct = [value.text, value.delta, value.result];
  for (const candidate of direct) {
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  for (const nested of [value.content, value.message]) {
    if (!isRecord(nested)) continue;
    if (typeof nested.text === "string") return nested.text;
    if (typeof nested.content === "string") return nested.content;
    if (Array.isArray(nested.content)) {
      return nested.content
        .map((item) => extractText(item))
        .join("");
    }
  }
  return "";
};

export class StructuredPort implements RuntimePort {
  readonly #config: LaunchConfig;
  readonly #recipe: StructuredRecipe;
  readonly #options: StructuredPortOptions;
  readonly #states = new Map<string, StructuredState>();

  constructor(
    config: LaunchConfig,
    recipe: StructuredRecipe,
    options: StructuredPortOptions = {},
  ) {
    this.#config = config;
    this.#recipe = recipe;
    this.#options = options;
  }

  async probe(): Promise<CapabilitySet> {
    const evidence = (detail: string) => ({
      state: "unknown" as const,
      source: `recipe:${this.#recipe.id}`,
      version: this.#config.version,
      profile: this.#config.profile,
      checkedAt: now(),
      detail,
    });
    return {
      configId: this.#config.id,
      capabilities: {
        "conversation.read": evidence("structured output pending live handshake"),
        "conversation.send": evidence("one-shot structured input"),
        "conversation.reply": evidence("no native request channel yet"),
        "permission.native": evidence("recipe does not grant approval"),
        cancel: evidence("process kill"),
        resume: evidence(this.#recipe.format),
        "workspace.read": evidence("workspace scope comes from T17"),
        "workspace.write": evidence("workspace scope comes from T17"),
        "artifact.report": evidence("stdout/stderr/exit captured"),
      },
      scope: null,
      remainingGaps: ["live structured handshake not yet executed"],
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
      stderr: "",
      finalText: "",
      closed: false,
    });
    return session;
  }

  #event(
    state: StructuredState,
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

  #mapValue(state: StructuredState, value: unknown): void {
    const record = isRecord(value) ? value : {};
    const type = typeof record.type === "string" ? record.type : "";
    const text = extractText(record);
    if (/result|final/i.test(type)) {
      if (text) state.finalText += text;
      state.queue.push(
        this.#event(state, "message.final", { text, value }),
      );
      return;
    }
    if (/error/i.test(type)) {
      state.queue.push(
        this.#event(state, "tool.update", { type, value }),
      );
      return;
    }
    if (text) {
      state.finalText += text;
      state.queue.push(
        this.#event(state, "message.delta", {
          text,
          type,
          value,
        }),
      );
      return;
    }
    state.queue.push(this.#event(state, "tool.update", { type, value }));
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
        detail: "structured entries only accept ordinary messages",
      };
    }

    const effectiveConfig =
      this.#config.requestedModel && this.#recipe.modelFlag
        ? {
            ...this.#config,
            argv: [
              ...this.#config.argv,
              this.#recipe.modelFlag,
              this.#config.requestedModel,
            ],
          }
        : this.#config;
    const child =
      this.#options.spawnFactory?.(effectiveConfig, state.context) ??
      spawnDirect(effectiveConfig, state.context);
    state.child = child;
    const framer = new NdjsonFramer((value) => this.#mapValue(state, value));
    child.stdout.on("data", (chunk) => framer.push(chunk));
    child.stderr.on("data", (chunk) => {
      state.stderr += Buffer.from(chunk).toString("utf8");
    });
    child.stdin.end(input.text);

    await new Promise<void>((resolve) => {
      child.on("close", (code, signal) => {
        state.exitCode = code;
        try {
          framer.end();
        } catch (error) {
          state.queue.push(
            this.#event(state, "tool.update", {
              decodeError: String(error),
            }),
          );
        }
        state.closed = true;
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
    if (!state) throw new Error("unknown structured session");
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
    throw new Error("one-shot structured entries do not resume");
  }

  async stop(session: RuntimeSession): Promise<StopReport> {
    const state = this.#states.get(session.sessionId);
    if (state?.child && state.child.exitCode === null) state.child.kill();
    state?.queue.close();
    this.#states.delete(session.sessionId);
    return {
      state: "stopped",
      exitCode: state?.exitCode ?? null,
      signal: null,
      descendantStops: [],
      evidence: ["structured process closed"],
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

export function structuredPort(
  config: LaunchConfig,
  recipe: StructuredRecipe,
  options: StructuredPortOptions = {},
): RuntimePort {
  return new StructuredPort(config, recipe, options);
}
