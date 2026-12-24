/**
 * Codex app-server 适配器（T04）。
 *
 * 使用本机 codex.exe 的 `app-server` 子命令：thread/start、turn/start、
 * turn/interrupt，订阅 item/agentMessage/delta 与 turn/completed，并把
 * 各 item 的 requestApproval 转成带完整 RequestRef 的许可请求。
 */

import { randomUUID } from "node:crypto";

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

export interface CodexPortOptions {
  transportFactory?: (
    config: LaunchConfig,
    context: StartContext,
  ) => JsonRpcTransport;
}

interface PendingCodexRequest {
  ref: RequestRef;
  method: string;
  params: Record<string, unknown>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface CodexState {
  session: RuntimeSession;
  transport: JsonRpcTransport;
  queue: AsyncEventQueue<AdapterEvent>;
  pending: Map<string, PendingCodexRequest>;
  threadId: string;
  turnId: string | null;
  finalText: string;
}

const now = (): string => new Date().toISOString();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pickThreadId = (value: unknown): string => {
  if (!isRecord(value)) return "";
  const thread = isRecord(value.thread) ? value.thread : null;
  const candidates = [
    thread?.id,
    value.threadId,
    thread?.threadId,
  ];
  const found = candidates.find((candidate) => typeof candidate === "string");
  return typeof found === "string" ? found : "";
};

const pickThreadModel = (value: unknown): string | null => {
  if (!isRecord(value)) return null;
  const thread = isRecord(value.thread) ? value.thread : null;
  const candidate = thread?.model ?? value.model;
  return typeof candidate === "string" ? candidate : null;
};

const pickTurnId = (value: unknown): string | null => {
  if (!isRecord(value)) return null;
  const turn = isRecord(value.turn) ? value.turn : null;
  const candidate = turn?.id ?? value.turnId ?? turn?.turnId;
  return typeof candidate === "string" ? candidate : null;
};

const isApprovalMethod = (method: string): boolean =>
  /requestApproval|Approval$/i.test(method);

export class CodexPort implements RuntimePort {
  readonly #config: LaunchConfig;
  readonly #options: CodexPortOptions;
  readonly #states = new Map<string, CodexState>();

  constructor(config: LaunchConfig, options: CodexPortOptions = {}) {
    this.#config = config;
    this.#options = options;
  }

  async probe(): Promise<CapabilitySet> {
    const evidence = (detail: string) => ({
      state: "unknown" as const,
      source: "protocol-schema",
      version: this.#config.version,
      profile: this.#config.profile,
      checkedAt: now(),
      detail,
    });
    return {
      configId: this.#config.id,
      capabilities: {
        "conversation.read": evidence("app-server handshake pending"),
        "conversation.send": evidence("app-server handshake pending"),
        "conversation.reply": evidence("app-server handshake pending"),
        "permission.native": evidence("approval routing pending live test"),
        cancel: evidence("turn/interrupt pending live test"),
        resume: evidence("thread/resume pending live test"),
        "workspace.read": evidence("workspace scope comes from T17"),
        "workspace.write": evidence("workspace scope comes from T17"),
        "artifact.report": evidence("adapter supplies final text only"),
      },
      scope: null,
      remainingGaps: ["live app-server round trip not yet executed"],
    };
  }

  async start(context: StartContext): Promise<RuntimeSession> {
    return this.#open(context);
  }

  async #open(
    context: StartContext,
    nativeRef?: string,
  ): Promise<RuntimeSession> {
    const transport =
      this.#options.transportFactory?.(this.#config, context) ??
      new ChildJsonRpcTransport(this.#config.executable, this.#config.argv, {
        cwd: context.cwd,
      });

    await transport.request("initialize", {
      clientInfo: { name: "boss", version: "0.1.0" },
      capabilities: {},
    });
    const threadResult = nativeRef
      ? await transport.request("thread/resume", { threadId: nativeRef })
      : await transport.request("thread/start", {
          cwd: context.cwd,
          ...(this.#config.requestedModel
            ? { model: this.#config.requestedModel }
            : {}),
          approvalPolicy: "on-request",
        });
    const threadId = pickThreadId(threadResult);
    if (!threadId) throw new Error("codex thread/start returned no thread id");

    const session: RuntimeSession = {
      sessionId: context.route.sessionId,
      route: context.route,
      configId: this.#config.id,
      connectionEpoch: 1,
      nativeSessionId: threadId,
      reportedModel: pickThreadModel(threadResult),
      selectedModel: this.#config.requestedModel,
      state: "running",
    };
    const state: CodexState = {
      session,
      transport,
      queue: new AsyncEventQueue<AdapterEvent>(),
      pending: new Map(),
      threadId,
      turnId: null,
      finalText: "",
    };
    this.#states.set(session.sessionId, state);
    transport.onNotification((notification) => {
      this.#onNotification(state, notification.method, notification.params);
    });
    transport.onRequest((request) => this.#onServerRequest(state, request));
    return session;
  }

  #event(
    state: CodexState,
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
    state: CodexState,
    method: string,
    params: unknown,
  ): void {
    const data = isRecord(params) ? params : {};
    if (method === "item/agentMessage/delta") {
      const delta = typeof data.delta === "string" ? data.delta : "";
      state.finalText += delta;
      state.queue.push(
        this.#event(state, "message.delta", {
          text: delta,
          itemId: data.itemId ?? null,
          threadId: data.threadId ?? state.threadId,
          turnId: data.turnId ?? state.turnId,
        }),
      );
      return;
    }
    if (method === "turn/completed") {
      state.queue.push(
        this.#event(state, "turn.completed", {
          threadId: data.threadId ?? state.threadId,
          turnId: data.turnId ?? state.turnId,
          turn: data.turn ?? null,
        }),
      );
      return;
    }
    if (method.startsWith("item/") || method.startsWith("turn/")) {
      state.queue.push(
        this.#event(state, "tool.update", {
          method,
          params: data,
        }),
      );
    }
  }

  #onServerRequest(
    state: CodexState,
    request: JsonRpcServerRequest,
  ): Promise<unknown> | unknown {
    if (!isApprovalMethod(request.method)) {
      return { decision: "decline" };
    }
    const params = isRecord(request.params) ? request.params : {};
    const ref: RequestRef = {
      ...state.session.route,
      kind: "permit",
      connectionEpoch: state.session.connectionEpoch,
      nativeId: String(request.id),
    };
    const key = requestKey(ref);
    const promise = new Promise<unknown>((resolve, reject) => {
      state.pending.set(key, { ref, method: request.method, params, resolve, reject });
    });
    state.queue.push(
      this.#event(state, "permission.request", {
        requestRef: ref,
        nativeId: String(request.id),
        method: request.method,
        toolCall: params,
        availableDecisions: params.availableDecisions ?? null,
      }),
    );
    return promise;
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
      const result = await state.transport.request("turn/start", {
        threadId: state.threadId,
        input: [{ type: "text", text: input.text }],
      });
      state.turnId = pickTurnId(result) ?? state.turnId;
      return {
        state: "delivered",
        request: null,
        deliveryId: randomUUID(),
        sentAt: now(),
      };
    }

    const key = requestKey(input.request);
    const pending = state.pending.get(key);
    if (!pending) {
      return {
        state: "unknown",
        request: input.request,
        deliveryId: null,
        sentAt: now(),
        detail: "request is not pending on this connection",
      };
    }
    if (input.kind === "answer") {
      return {
        state: "unsupported",
        request: input.request,
        deliveryId: null,
        sentAt: now(),
        detail: "codex approval requests use decisions, not text answers",
      };
    }
    const approved = input.decision === "approve";
    let response: Record<string, unknown>;
    if (/permissions\/requestApproval$/i.test(pending.method)) {
      // item/permissions/requestApproval 的响应是授予的权限档案，不是 decision。
      response = approved
        ? {
            permissions: isRecord(pending.params.permissions)
              ? pending.params.permissions
              : {},
          }
        : { permissions: { fileSystem: null, network: null }, scope: "turn" };
    } else if (/^(execCommandApproval|applyPatchApproval)$/i.test(pending.method)) {
      // 旧版 ReviewDecision 使用 approved / abort，而不是 accept / decline。
      response = { decision: approved ? "approved" : "abort" };
    } else {
      response = { decision: approved ? "accept" : "decline" };
    }
    pending.resolve(response);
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
    if (!state) throw new Error("unknown codex session");
    return state.queue;
  }

  async cancel(session: RuntimeSession): Promise<DeliveryReceipt> {
    const state = this.#states.get(session.sessionId);
    if (!state || !state.turnId) {
      return {
        state: "unsupported",
        request: null,
        deliveryId: null,
        sentAt: now(),
        detail: "no active turn to interrupt",
      };
    }
    await state.transport.request("turn/interrupt", {
      threadId: state.threadId,
      turnId: state.turnId,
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
      evidence: ["app-server transport closed"],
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

export function codexPort(
  config: LaunchConfig,
  options: CodexPortOptions = {},
): RuntimePort {
  return new CodexPort(config, options);
}
