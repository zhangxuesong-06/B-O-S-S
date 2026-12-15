/**
 * Agent Client Protocol 适配器（T05，T06 复用）。
 *
 * 每连接独立 JSON-RPC 请求号；session/update 转公开事件，
 * session/request_permission 转带完整 RequestRef 的许可请求，决定按
 * 原连接、原会话、原选项回传。
 */

import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";

import type {
  AdapterEvent,
  AttemptResult,
  CapabilitySet,
  DeliveryReceipt,
  LaunchConfig,
  MemberInput,
  RequestRef,
  RuntimePort,
  RuntimeSession,
  StartContext,
  StopReport,
} from "../core/contracts.js";
import { requestKey } from "../core/validate.js";
import {
  AsyncEventQueue,
  ChildJsonRpcTransport,
  type JsonRpcServerRequest,
  type JsonRpcTransport,
} from "./jsonrpc.js";

export interface AcpPortOptions {
  /** 首次 initialize 后等待插件激活的毫秒数（真机连续拉起时使用）。 */
  startDelayMs?: number;
  transportFactory?: (
    config: LaunchConfig,
    context: StartContext,
  ) => JsonRpcTransport;
}

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
}

interface PendingAcpRequest {
  ref: RequestRef;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  options: AcpPermissionOption[];
}

interface AcpState {
  session: RuntimeSession;
  transport: JsonRpcTransport;
  queue: AsyncEventQueue<AdapterEvent>;
  pending: Map<string, PendingAcpRequest>;
  nativeSessionId: string;
  finalText: string;
}

const now = (): string => new Date().toISOString();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pickSessionId = (value: unknown): string => {
  if (!isRecord(value)) return "";
  const candidate = value.sessionId ?? value.session_id;
  return typeof candidate === "string" ? candidate : "";
};

const modelFrom = (value: unknown): string | null => {
  if (!isRecord(value) || !Array.isArray(value.configOptions)) return null;
  const model = value.configOptions.find(
    (option) => isRecord(option) && option.id === "model",
  );
  return isRecord(model) && typeof model.currentValue === "string"
    ? model.currentValue
    : null;
};

const normalizeOptions = (value: unknown): AcpPermissionOption[] => {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => isRecord(item))
    .map((item) => ({
      optionId: String(item.optionId ?? item.option_id ?? ""),
      ...(typeof item.name === "string" ? { name: item.name } : {}),
      ...(typeof item.kind === "string" ? { kind: item.kind } : {}),
    }))
    .filter((option) => option.optionId.length > 0);
};

export class AcpPort implements RuntimePort {
  readonly #config: LaunchConfig;
  readonly #options: AcpPortOptions;
  readonly #states = new Map<string, AcpState>();
  #epoch = 0;

  constructor(config: LaunchConfig, options: AcpPortOptions = {}) {
    this.#config = config;
    this.#options = options;
  }

  async probe(): Promise<CapabilitySet> {
    const evidence = (detail: string) => ({
      state: "unknown" as const,
      source: "acp-help",
      version: this.#config.version,
      profile: this.#config.profile,
      checkedAt: now(),
      detail,
    });
    return {
      configId: this.#config.id,
      capabilities: {
        "conversation.read": evidence("ACP handshake pending"),
        "conversation.send": evidence("ACP prompt pending"),
        "conversation.reply": evidence("permission routing pending"),
        "permission.native": evidence("permission routing pending"),
        cancel: evidence("session/cancel pending"),
        resume: evidence("session/load pending"),
        "workspace.read": evidence("workspace scope comes from T17"),
        "workspace.write": evidence("workspace scope comes from T17"),
        "artifact.report": evidence("adapter supplies final text only"),
      },
      scope: null,
      remainingGaps: ["live ACP round trip not yet executed"],
    };
  }

  async start(context: StartContext): Promise<RuntimeSession> {
    return this.#open(context);
  }

  async #open(
    context: StartContext,
    nativeRef?: string,
  ): Promise<RuntimeSession> {
    const trace = (message: string): void => {
      const file = process.env.BOSS_TEAM_DEBUG_FILE;
      if (file) {
        appendFileSync(
          file,
          `${new Date().toISOString()} [acp:${context.route.sessionId}] ${message}\n`,
          "utf8",
        );
      }
    };
    trace(
      `opening ${this.#config.executable} ${this.#config.argv.join(" ")} cwd=${context.cwd}`,
    );
    const transport =
      this.#options.transportFactory?.(this.#config, context) ??
      new ChildJsonRpcTransport(this.#config.executable, this.#config.argv, {
        cwd: context.cwd,
        env: this.#config.env,
      });
    trace("transport constructed; initialize sending");
    try {
    await transport.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    });
    trace("initialize done");
    if (this.#options.startDelayMs && this.#options.startDelayMs > 0) {
      trace(`waiting ${this.#options.startDelayMs}ms for plugin activation`);
      await new Promise((resolve) =>
        setTimeout(resolve, this.#options.startDelayMs),
      );
    }
    const mcpServers = context.mcpServers ?? [];
    trace(`session/new sending with ${mcpServers.length} mcp server(s)`);
    const result = nativeRef
      ? await transport.request("session/load", {
          sessionId: nativeRef,
          cwd: context.cwd,
          mcpServers,
        })
      : await transport.request("session/new", {
          cwd: context.cwd,
          mcpServers,
        });
    trace(`session/new done native=${pickSessionId(result) || nativeRef || ""}`);
    const nativeSessionId = pickSessionId(result) || nativeRef || "";
    if (!nativeSessionId) {
      throw new Error("ACP session/new returned no session id");
    }

    let reportedModel = modelFrom(result);
    let selectedModel = null;
    // ACP 用 config option 选择模型；只在显式请求时覆盖工具默认。
    if (this.#config.requestedModel) {
      const selected = await transport.request("session/set_config_option", {
        sessionId: nativeSessionId,
        configId: "model",
        value: this.#config.requestedModel,
      });
      const modelOption = isRecord(selected)
        ? (Array.isArray(selected.configOptions)
            ? selected.configOptions.find(
                (option) => isRecord(option) && option.id === "model",
              )
            : null)
        : null;
      if (
        isRecord(modelOption) &&
        typeof modelOption.currentValue === "string" &&
        modelOption.currentValue !== this.#config.requestedModel
      ) {
        throw new Error(
          `ACP model selection did not apply: ${modelOption.currentValue}`,
        );
      }
      selectedModel = modelFrom(selected) ?? this.#config.requestedModel;
    }

    this.#epoch += 1;
    const session: RuntimeSession = {
      sessionId: context.route.sessionId,
      route: context.route,
      configId: this.#config.id,
      connectionEpoch: this.#epoch,
      nativeSessionId,
      reportedModel,
      selectedModel,
      state: "running",
    };
    const state: AcpState = {
      session,
      transport,
      queue: new AsyncEventQueue<AdapterEvent>(),
      pending: new Map(),
      nativeSessionId,
      finalText: "",
    };
    this.#states.set(session.sessionId, state);
    transport.onNotification((notification) => {
      this.#onNotification(state, notification.method, notification.params);
    });
    transport.onRequest((request) => this.#onServerRequest(state, request));
    return session;
    } catch (error) {
      // 启动阶段失败也要关闭传输，避免遗留子进程与管道。
      await Promise.resolve(transport.close()).catch(() => {});
      throw error;
    }
  }

  #event(
    state: AcpState,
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

  #onNotification(
    state: AcpState,
    method: string,
    params: unknown,
  ): void {
    if (method !== "session/update") return;
    const data = isRecord(params) ? params : {};
    const update = isRecord(data.update) ? data.update : {};
    const updateKind =
      typeof update.sessionUpdate === "string"
        ? update.sessionUpdate
        : typeof update.session_update === "string"
          ? update.session_update
          : "";

    if (updateKind === "agent_message_chunk") {
      const content = isRecord(update.content) ? update.content : {};
      const text = typeof content.text === "string" ? content.text : "";
      state.finalText += text;
      state.queue.push(
        this.#event(state, "message.delta", {
          text,
          sessionId: data.sessionId ?? state.nativeSessionId,
          updateKind,
        }),
      );
      return;
    }
    if (
      updateKind === "tool_call" ||
      updateKind === "tool_call_update" ||
      updateKind === "plan"
    ) {
      state.queue.push(
        this.#event(state, "tool.update", {
          updateKind,
          update,
          sessionId: data.sessionId ?? state.nativeSessionId,
        }),
      );
    }
  }

  #onServerRequest(
    state: AcpState,
    request: JsonRpcServerRequest,
  ): Promise<unknown> | unknown {
    if (request.method !== "session/request_permission") {
      return { outcome: { outcome: "cancelled" } };
    }
    const params = isRecord(request.params) ? request.params : {};
    const ref: RequestRef = {
      ...state.session.route,
      kind: "permit",
      connectionEpoch: state.session.connectionEpoch,
      nativeId: String(request.id),
    };
    const key = requestKey(ref);
    const options = normalizeOptions(params.options);
    const promise = new Promise<unknown>((resolve, reject) => {
      state.pending.set(key, { ref, resolve, reject, options });
    });
    state.queue.push(
      this.#event(state, "permission.request", {
        requestRef: ref,
        nativeId: String(request.id),
        sessionId: params.sessionId ?? state.nativeSessionId,
        toolCall: params.toolCall ?? null,
        options,
      }),
    );
    return promise;
  }

  #chooseOption(
    pending: PendingAcpRequest,
    decision: "approve" | "deny",
    nativeOptionId?: string,
  ): string | null {
    if (
      nativeOptionId &&
      pending.options.some((option) => option.optionId === nativeOptionId)
    ) {
      return nativeOptionId;
    }
    // 优先一次性选项（allow_once / reject_once），避免用"始终允许/始终拒绝"
    // 这类长期选项替用户做持久决定。没有一次性选项才退回同前缀的任意项。
    const kindOf = (option: AcpPermissionOption): string =>
      (option.kind ?? "").toLowerCase();
    const prefix = decision === "approve" ? "allow" : "reject";
    const once = pending.options.find(
      (option) =>
        kindOf(option) === `${prefix}_once` ||
        (kindOf(option).includes(prefix) && kindOf(option).includes("once")),
    );
    const any = pending.options.find((option) =>
      kindOf(option).startsWith(prefix),
    );
    return (once ?? any)?.optionId ?? null;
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
    if (input.kind === "message") {
      await state.transport.request("session/prompt", {
        sessionId: state.nativeSessionId,
        prompt: [{ type: "text", text: input.text }],
      });
      return {
        state: "delivered",
        request: null,
        deliveryId: randomUUID(),
        sentAt: now(),
      };
    }

    const key = requestKey(input.request);
    const pending = state.pending.get(key);
    if (input.kind === "answer") {
      if (pending) {
        return {
          state: "unsupported",
          request: input.request,
          deliveryId: null,
          sentAt: now(),
          detail: "ACP permission requests use decisions, not text answers",
        };
      }
      // 无原生 ask 通道时的回退：把澄清答复作为同会话后续消息送回，
      // 调用仍绑定原会话与原 RequestRef，但不声称是原生提问回执。
      await state.transport.request("session/prompt", {
        sessionId: state.nativeSessionId,
        prompt: [{ type: "text", text: input.text }],
      });
      return {
        state: "delivered",
        request: input.request,
        deliveryId: randomUUID(),
        sentAt: now(),
        detail: "answered as same-session message; no native ask channel",
      };
    }
    if (!pending) {
      return {
        state: "unknown",
        request: input.request,
        deliveryId: null,
        sentAt: now(),
        detail: "request is not pending on this connection",
      };
    }
    const optionId = this.#chooseOption(
      pending,
      input.decision,
      input.nativeOptionId,
    );
    if (!optionId) {
      return {
        state: "unsupported",
        request: input.request,
        deliveryId: null,
        sentAt: now(),
        detail: `no ${input.decision} option offered by the agent`,
      };
    }
    pending.resolve({
      outcome: { outcome: "selected", optionId },
    });
    state.pending.delete(key);
    return {
      state: "delivered",
      request: input.request,
      deliveryId: randomUUID(),
      sentAt: now(),
    };
  }

  events(session: RuntimeSession): AsyncIterable<AdapterEvent> {
    const state = this.#states.get(session.sessionId);
    if (!state) throw new Error("unknown ACP session");
    return state.queue;
  }

  async cancel(session: RuntimeSession): Promise<DeliveryReceipt> {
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
    state.transport.notify("session/cancel", {
      sessionId: state.nativeSessionId,
    });
    return {
      state: "delivered",
      request: null,
      deliveryId: randomUUID(),
      sentAt: now(),
    };
  }

  async resume(
    context: StartContext,
    nativeRef: string,
  ): Promise<RuntimeSession> {
    return this.#open(context, nativeRef);
  }

  async stop(session: RuntimeSession): Promise<StopReport> {
    const state = this.#states.get(session.sessionId);
    if (!state) {
      return {
        state: "unconfirmed",
        exitCode: null,
        signal: null,
        descendantStops: [],
        evidence: ["unknown session"],
        stoppedAt: now(),
      };
    }
    state.session.state = "closed";
    state.queue.close();
    await state.transport.close();
    this.#states.delete(session.sessionId);
    return {
      state: "stopped",
      exitCode: null,
      signal: null,
      descendantStops: [],
      evidence: ["ACP transport closed"],
      stoppedAt: now(),
    };
  }

  async collect(session: RuntimeSession): Promise<AttemptResult> {
    const state = this.#states.get(session.sessionId);
    return {
      attemptId: session.route.attemptId,
      exitCode: null,
      finalText: state?.finalText || null,
      artifacts: [],
      verification: [],
      completedAt: now(),
    };
  }
}

export function acpPort(
  config: LaunchConfig,
  options: AcpPortOptions = {},
): RuntimePort {
  return new AcpPort(config, options);
}
