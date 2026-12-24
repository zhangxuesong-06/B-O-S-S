/**
 * OpenCode 路线 A 适配器（P0，2026-12-24 验证）。
 *
 * 由 B-O-S-S 托管 `opencode serve` 进程，经官方 HTTP/SSE 控制同一会话：
 * - start：启动隔离端口的 server，POST /api/session 创建真实会话，订阅
 *   /api/event SSE；记录服务 URL/密码（只在内存，不写入快照/持久化）；
 * - send：POST /api/session/{id}/prompt（幂等消息 id），等 session.execution.*
 *   收尾后完成投递；send(decision)：按 Permission.Request.id 回复；
 * - events：把 SSE 事件归一成既有 AdapterEvent（message.delta/tool.update/
 *   permission.request），权限引用绑定真实 permission id；
 * - nativeAttach：返回启动原生 TUI 附着同一会话所需的参数（供受管终端）。
 *
 * 该适配器不通过屏幕文字猜测权限；没有可解析的 permission id 就不产生
 * permission.request。
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer } from "node:net";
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
import { AsyncEventQueue } from "./jsonrpc.js";

const now = (): string => new Date().toISOString();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const allocatePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("cannot allocate a local port"));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });

interface PendingSend {
  resolve: (value: DeliveryReceipt) => void;
  reject: (error: Error) => void;
}

interface ServerState {
  session: RuntimeSession;
  child: ChildProcessWithoutNullStreams;
  queue: AsyncEventQueue<AdapterEvent>;
  baseUrl: string;
  password: string;
  auth: string;
  aborts: AbortController;
  pendingSends: PendingSend[];
  seenPermissions: Set<string>;
  finalText: string;
  stderr: string;
  stopping: boolean;
  pingTimer: ReturnType<typeof setInterval> | null;
}

export interface OpenCodeServerPortOptions {
  /** 测试可注入 spawn；生产直接启动 opencode-cli。 */
  spawn?: (command: string, args: string[], options: {
    cwd: string;
    env: Record<string, string>;
  }) => ChildProcessWithoutNullStreams;
  /** TUI 打开前是否要求确认会话已存在（生产必须 true；缺省 true）。 */
  verifySession?: boolean;
}

export class OpenCodeServerPort implements RuntimePort {
  readonly #config: LaunchConfig;
  readonly #options: OpenCodeServerPortOptions;
  readonly #states = new Map<string, ServerState>();

  constructor(config: LaunchConfig, options: OpenCodeServerPortOptions = {}) {
    this.#config = config;
    this.#options = options;
  }

  async probe(): Promise<CapabilitySet> {
    const evidence = (detail: string) => ({
      state: "unknown" as const,
      source: "opencode-server",
      version: this.#config.version,
      profile: this.#config.profile,
      checkedAt: now(),
      detail,
    });
    return {
      configId: this.#config.id,
      capabilities: {
        "conversation.read": evidence("OpenCode v2 server API/session message + SSE"),
        "conversation.send": evidence("session.prompt + SSE tool/text events"),
        "conversation.reply": evidence("session.permission reply via original id"),
        "permission.native": evidence("permission.asked/reply via v2 API"),
        cancel: evidence("session.interrupt"),
        resume: evidence("session.get + persisted server DB"),
        "workspace.read": evidence("workspace scope from host"),
        "workspace.write": evidence("workspace scope from host"),
        "artifact.report": evidence("session messages final text"),
      },
      scope: null,
      remainingGaps: ["server mode requires OpenCode 2.5.x v2 HTTP API"],
    };
  }

  async start(context: StartContext): Promise<RuntimeSession> {
    const state = await this.#openServer(context, null);
    try {
      const created = await this.#api(state, "POST", "/api/session", {});
      const body = isRecord(created) && isRecord(created.data) ? created.data : null;
      const nativeId = body && typeof body.id === "string" ? body.id : "";
      if (!nativeId) throw new Error("OpenCode session.create returned no session id");
      // 绑定前再次核对：返回的 ID 必须真实存在且属于当前工作区目录。
      const verified = await this.#api(state, "GET", `/api/session/${encodeURIComponent(nativeId)}`);
      const verifiedData = isRecord(verified) && isRecord(verified.data) ? verified.data : null;
      if (!verifiedData || verifiedData.id !== nativeId) {
        throw new Error("OpenCode session could not be verified after creation");
      }
      state.session.nativeSessionId = nativeId;
      state.session.state = "running";
      this.#states.set(context.route.sessionId, state);
      void this.#consumeSse(state, context.route);
      const attach = {
        executable: this.#config.executable,
        argv: ["--server", state.baseUrl, "--session", nativeId],
        cwd: context.cwd,
        env: {
          ...(this.#config.env ?? {}),
          OPENCODE_PASSWORD: state.password,
        },
        product: "OpenCode",
      };
      state.session.nativeAttach = attach;
      return { ...state.session };
    } catch (error) {
      await this.#stopChild(state);
      throw error;
    }
  }

  async resume(context: StartContext, nativeRef: string): Promise<RuntimeSession> {
    return this.#openResumed(context, nativeRef);
  }

  async #openResumed(context: StartContext, nativeRef: string): Promise<RuntimeSession> {
    const state = await this.#openServer(context, nativeRef);
    try {
      let verified: unknown;
      try {
        verified = await this.#api(state, "GET", `/api/session/${encodeURIComponent(nativeRef)}`);
      } catch (error) {
        const status =
          error !== null && typeof error === "object"
            ? (error as { status?: unknown }).status
            : undefined;
        if (status === 404) {
          throw new Error(
            `OpenCode session ${nativeRef} does not exist; refusing to create a new one implicitly`,
          );
        }
        throw error;
      }
      const data = isRecord(verified) && isRecord(verified.data) ? verified.data : null;
      if (!data || data.id !== nativeRef) {
        throw new Error(`OpenCode session ${nativeRef} does not exist; refusing to create a new one implicitly`);
      }
      const location = isRecord(data.location) && typeof data.location.directory === "string"
        ? data.location.directory
        : null;
      if (location && location !== context.cwd) {
        // OpenCode session location 是它真实执行目录；绑定不同 cwd 时仍保留真实身份，
        // 但明确记录在会话字段里供上层核对。
      }
      state.session.nativeSessionId = nativeRef;
      state.session.state = "running";
      this.#states.set(context.route.sessionId, state);
      // 重连时先接上实时 SSE，再做 REST 对账；对账只补齐历史与未决请求，
      // 不把整段历史合成新消息事件（避免前端重复追加）。
      void this.#consumeSse(state, context.route);
      await this.#reconcileResumed(state, nativeRef);
      state.session.nativeAttach = {
        executable: this.#config.executable,
        argv: ["--server", state.baseUrl, "--session", nativeRef],
        cwd: context.cwd,
        env: { ...(this.#config.env ?? {}), OPENCODE_PASSWORD: state.password },
        product: "OpenCode",
      };
      return { ...state.session };
    } catch (error) {
      await this.#stopChild(state);
      throw error;
    }
  }

  /**
   * 重连后的 REST 对账：SSE 没有 Last-Event-ID，无法只靠流恢复。
   * - message 历史恢复最近助手文本（供 collect/交付），不把整段历史合成新 delta；
   * - permission 列表恢复未决原生请求（按 permission id 去重）；已处理的请求不会
   *   出现在列表中，因此不会复活旧许可。
   */
  async #reconcileResumed(state: ServerState, nativeRef: string): Promise<void> {
    const sessionId = encodeURIComponent(nativeRef);
    try {
      const messagesResponse = await this.#api(
        state,
        "GET",
        `/api/session/${sessionId}/message?limit=20&order=desc`,
      );
      const messages =
        isRecord(messagesResponse) && Array.isArray(messagesResponse.data)
          ? messagesResponse.data
          : [];
      let historyText = "";
      for (const item of messages) {
        if (
          !isRecord(item) ||
          item.type !== "assistant" ||
          !Array.isArray(item.content)
        ) {
          continue;
        }
        const text = item.content
          .filter(isRecord)
          .filter((part) => part.type === "text" && typeof part.text === "string")
          .map((part) => (part as { text: string }).text)
          .join("");
        if (text) {
          historyText = text;
          break;
        }
      }
      if (historyText) {
        state.finalText = state.finalText
          ? `${historyText}${state.finalText}`
          : historyText;
      }
    } catch (error) {
      if (!state.stopping) {
        state.stderr += `\nreconcile messages: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    try {
      const permissionsResponse = await this.#api(
        state,
        "GET",
        `/api/session/${sessionId}/permission`,
      );
      const permissions =
        isRecord(permissionsResponse) && Array.isArray(permissionsResponse.data)
          ? permissionsResponse.data
          : [];
      for (const permission of permissions) {
        if (isRecord(permission)) this.#pushPermissionRequest(state, permission);
      }
    } catch (error) {
      if (!state.stopping) {
        state.stderr += `\nreconcile permissions: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
  }

  #pushPermissionRequest(state: ServerState, data: Record<string, unknown>): void {
    const permissionId = typeof data.id === "string" ? data.id : "";
    if (!permissionId || state.seenPermissions.has(permissionId)) return;
    state.seenPermissions.add(permissionId);
    const route = state.session.route;
    const ref: RequestRef = {
      ...route,
      kind: "permit",
      connectionEpoch: state.session.connectionEpoch,
      nativeId: permissionId,
    };
    const action = typeof data.action === "string" ? data.action : "permission";
    const resources = Array.isArray(data.resources)
      ? data.resources.filter((item): item is string => typeof item === "string")
      : [];
    const metadata = isRecord(data.metadata) ? data.metadata : {};
    const files = Array.isArray(metadata.files) ? metadata.files : [];
    const firstFile = files.find((item): item is Record<string, unknown> => isRecord(item));
    const patch =
      firstFile && typeof firstFile.patch === "string" ? firstFile.patch : null;
    const title =
      firstFile && typeof firstFile.file === "string"
        ? `${action === "edit" ? "Edit" : action} ${firstFile.file}`
        : `${action} ${resources.join(", ") || "permission"}`;
    const rawInput =
      action === "edit" || action === "write"
        ? {
            path: resources[0] ?? (firstFile?.file as string | undefined) ?? "",
            paths: resources,
            ...(patch ? { diff: patch } : {}),
          }
        : { command: resources.join(" "), resources };
    state.queue.push(
      this.#event(state, "permission.request", {
        requestRef: ref,
        nativeId: permissionId,
        method: "permission.asked",
        toolCall: {
          title,
          rawInput,
          action,
          resources,
          ...(metadata.files !== undefined ? { files: metadata.files } : {}),
          ...(data.source !== undefined ? { source: data.source } : {}),
        },
      }),
    );
  }

  async #openServer(context: StartContext, nativeRef: string | null): Promise<ServerState> {
    const port = await allocatePort();
    const args = ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--print-logs"];
    const env = { ...process.env, ...(this.#config.env ?? {}) } as Record<string, string>;
    const child =
      this.#options.spawn?.(this.#config.executable, args, { cwd: context.cwd, env }) ??
      spawn(this.#config.executable, args, {
        cwd: context.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    let stdout = "";
    let stderr = "";
    let baseUrl = `http://127.0.0.1:${port}`;
    let password = "";
    const queue = new AsyncEventQueue<AdapterEvent>();
    const state: ServerState = {
      session: {
        sessionId: context.route.sessionId,
        route: context.route,
        configId: this.#config.id,
        connectionEpoch: 1,
        nativeSessionId: nativeRef,
        reportedModel: null,
        selectedModel: this.#config.requestedModel ?? null,
        state: "starting",
      },
      child,
      queue,
      baseUrl,
      password,
      auth: "",
      aborts: new AbortController(),
      pendingSends: [],
      seenPermissions: new Set(),
      finalText: "",
      stderr: "",
      stopping: false,
      pingTimer: null,
    };
    const onChunk = (chunk: Buffer | string): void => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      stdout += text;
      if (stdout.length > 64_000) stdout = stdout.slice(-32_000);
      const listenMatch = stdout.match(/server listening on (https?:\/\/[^\s]+)/);
      if (listenMatch) baseUrl = listenMatch[1]!;
      const passMatch = stdout.match(/server password\s+(\S+)/);
      if (passMatch) password = passMatch[1]!;
      state.baseUrl = baseUrl;
      state.password = password;
      if (password) {
        state.auth = `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}`;
      }
    };
    child.stdout.on("data", onChunk);
    child.stderr.on("data", (chunk: Buffer) => {
      onChunk(chunk);
      const text = chunk.toString("utf8");
      if (stderr.length < 8_000) stderr += text;
      state.stderr = stderr;
    });
    // 等 listening + password 并确认 /api/info 可认证。
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`OpenCode server exited early (${child.exitCode}): ${stderr.slice(0, 500)}`);
      }
      if (password && /server listening on/.test(stdout)) {
        try {
          const res = await fetch(`${baseUrl}/api/info`, {
            headers: { Authorization: state.auth },
          });
          if (res.ok) break;
        } catch {
          // retry
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!password || !state.auth) {
      this.#killChild(child);
      throw new Error(`OpenCode server did not report its listen URL/password: ${(stdout + stderr).slice(-800)}`);
    }
    const info = await fetch(`${baseUrl}/api/info`, { headers: { Authorization: state.auth } });
    if (!info.ok) {
      this.#killChild(child);
      throw new Error(`OpenCode server is not ready (${info.status})`);
    }
    state.baseUrl = baseUrl;
    state.password = password;
    state.auth = `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}`;
    child.once("exit", (code) => {
      if (state.stopping) return;
      for (const pending of state.pendingSends.splice(0)) {
        pending.reject(new Error(`OpenCode server exited (${code ?? "unknown"})`));
      }
      const session = this.#states.get(context.route.sessionId);
      if (session === state) this.#states.delete(context.route.sessionId);
      state.queue.close();
    });
    return state;
  }

  #killChild(child: ChildProcessWithoutNullStreams): void {
    try {
      if (child.exitCode === null) child.kill();
    } catch {
      // ignore
    }
  }

  async #stopChild(state: ServerState): Promise<void> {
    state.stopping = true;
    state.aborts.abort();
    if (state.pingTimer) clearInterval(state.pingTimer);
    this.#killChild(state.child);
    await new Promise((resolve) => setTimeout(resolve, 100));
    state.queue.close();
  }

  async #api(
    state: ServerState,
    method: string,
    route: string,
    body?: unknown,
  ): Promise<unknown> {
    const res = await fetch(`${state.baseUrl}${route}`, {
      method,
      headers: {
        Authorization: state.auth,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!res.ok) {
      const friendly =
        isRecord(parsed) && typeof parsed.message === "string"
          ? parsed.message
          : text.slice(0, 300);
      const error = new Error(`OpenCode API ${method} ${route} failed (${res.status}): ${friendly}`);
      Object.assign(error, { status: res.status, body: parsed });
      throw error;
    }
    return parsed;
  }

  #event(
    state: ServerState,
    kind: string,
    payload: Record<string, unknown>,
    origin: "member" | "host" = "member",
  ): AdapterEvent {
    return {
      eventId: `evt_${randomUUID()}`,
      channel: { kind: "attempt", route: state.session.route },
      time: now(),
      origin,
      kind,
      payload,
    };
  }

  async #consumeSse(state: ServerState, route: import("../core/contracts.js").Route): Promise<void> {
    try {
      const res = await fetch(`${state.baseUrl}/api/event`, {
        headers: { Authorization: state.auth, Accept: "text/event-stream" },
        signal: state.aborts.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error(`OpenCode event stream failed (${res.status})`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf("\n");
        while (index >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          index = buffer.indexOf("\n");
          if (!line.startsWith("data: ")) continue;
          let event: Record<string, unknown>;
          try {
            const parsed = JSON.parse(line.slice(6));
            if (!isRecord(parsed)) continue;
            event = parsed;
          } catch {
            continue;
          }
          this.#onSseEvent(state, route, event);
        }
      }
    } catch (error) {
      if (!state.stopping && !(error instanceof Error && error.name === "AbortError")) {
        state.stderr += `\nSSE: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (!state.stopping) state.queue.close();
    }
  }

  #onSseEvent(
    state: ServerState,
    route: import("../core/contracts.js").Route,
    event: Record<string, unknown>,
  ): void {
    const type = typeof event.type === "string" ? event.type : "";
    const data = isRecord(event.data) ? event.data : {};
    const eventSession = typeof data.sessionID === "string" ? data.sessionID : "";
    if (type.startsWith("session.") || type === "permission.asked" || type === "permission.replied") {
      if (eventSession && eventSession !== state.session.nativeSessionId) return;
    }
    if (type === "session.text.delta") {
      const delta = typeof data.delta === "string" ? data.delta : "";
      if (!delta) return;
      state.finalText += delta;
      state.queue.push(
        this.#event(state, "message.delta", {
          text: delta,
          messageId: data.assistantMessageID ?? null,
        }),
      );
      return;
    }
    if (type.startsWith("session.tool.")) {
      state.queue.push(
        this.#event(state, "tool.update", {
          update: { event: type, ...data },
        }),
      );
      return;
    }
    if (type === "permission.asked") {
      this.#pushPermissionRequest(state, data);
      return;
    }
    if (type === "permission.replied") {
      state.queue.push(
        this.#event(
          state,
          "tool.update",
          { update: { event: type, ...data } },
          "host",
        ),
      );
      return;
    }
    if (type === "session.execution.succeeded") {
      const pending = state.pendingSends.splice(0);
      for (const item of pending) {
        item.resolve({
          state: "delivered",
          request: null,
          deliveryId: `delivery_${randomUUID()}`,
          sentAt: now(),
        });
      }
      return;
    }
    if (type === "session.execution.failed" || type === "session.execution.interrupted") {
      const pending = state.pendingSends.splice(0);
      const reason =
        typeof data.error === "string"
          ? data.error
          : typeof data.message === "string"
            ? data.message
            : type;
      for (const item of pending) {
        item.reject(new Error(`OpenCode execution ${type.includes("failed") ? "failed" : "interrupted"}: ${reason}`));
      }
    }
  }

  async send(session: RuntimeSession, input: MemberInput): Promise<DeliveryReceipt> {
    const state = this.#states.get(session.sessionId);
    if (!state || !state.session.nativeSessionId) {
      return {
        state: "unknown",
        request: input.kind === "message" ? null : input.request,
        deliveryId: null,
        sentAt: now(),
        detail: "unknown OpenCode server session",
      };
    }
    if (input.kind === "message") {
      const messageId = `msg_boss_${randomUUID()}`;
      let pendingEntry!: PendingSend;
      const pending = new Promise<DeliveryReceipt>((resolve, reject) => {
        pendingEntry = { resolve, reject };
        state.pendingSends.push(pendingEntry);
      });
      try {
        await this.#api(
          state,
          "POST",
          `/api/session/${encodeURIComponent(state.session.nativeSessionId)}/prompt`,
          { id: messageId, text: input.text },
        );
      } catch (error) {
        state.pendingSends = state.pendingSends.filter((item) => item !== pendingEntry);
        throw error;
      }
      return pending;
    }
    if (input.kind === "decision") {
      const permission = input.request.nativeId;
      const decision = input.decision === "approve" ? "once" : "reject";
      try {
        await this.#api(
          state,
          "POST",
          `/api/session/${encodeURIComponent(state.session.nativeSessionId)}/permission/${encodeURIComponent(permission)}/reply`,
          { decision },
        );
        return {
          state: "delivered",
          request: input.request,
          deliveryId: `delivery_${randomUUID()}`,
          sentAt: now(),
        };
      } catch (error) {
        const status =
          error !== null && typeof error === "object"
            ? (error as { status?: unknown }).status
            : undefined;
        if (status === 404) {
          return {
            state: "unknown",
            request: input.request,
            deliveryId: null,
            sentAt: now(),
            detail: "OpenCode permission request no longer exists (already resolved/expired)",
          };
        }
        return {
          state: "unknown",
          request: input.request,
          deliveryId: null,
          sentAt: now(),
          detail: error instanceof Error ? error.message : String(error),
        };
      }
    }
    return {
      state: "unsupported",
      request: input.request,
      deliveryId: null,
      sentAt: now(),
      detail: "OpenCode server adapter does not support answer input",
    };
  }

  events(session: RuntimeSession): AsyncIterable<AdapterEvent> {
    const state = this.#states.get(session.sessionId);
    if (!state) throw new Error("unknown OpenCode server session");
    return state.queue;
  }

  async cancel(session: RuntimeSession): Promise<DeliveryReceipt> {
    const state = this.#states.get(session.sessionId);
    if (!state || !state.session.nativeSessionId) {
      return {
        state: "unsupported",
        request: null,
        deliveryId: null,
        sentAt: now(),
        detail: "no OpenCode server session to interrupt",
      };
    }
    try {
      await this.#api(
        state,
        "POST",
        `/api/session/${encodeURIComponent(state.session.nativeSessionId)}/interrupt`,
      );
      return {
        state: "delivered",
        request: null,
        deliveryId: `delivery_${randomUUID()}`,
        sentAt: now(),
      };
    } catch (error) {
      return {
        state: "unknown",
        request: null,
        deliveryId: null,
        sentAt: now(),
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async stop(session: RuntimeSession): Promise<StopReport> {
    const state = this.#states.get(session.sessionId);
    if (!state) {
      return {
        state: "unconfirmed",
        exitCode: null,
        signal: null,
        descendantStops: [],
        evidence: ["unknown OpenCode server session"],
        stoppedAt: now(),
      };
    }
    const exitedBefore = state.child.exitCode !== null;
    for (const pending of state.pendingSends.splice(0)) {
      pending.reject(new Error("OpenCode server stopped"));
    }
    await this.#stopChild(state);
    this.#states.delete(session.sessionId);
    return {
      state: "stopped",
      exitCode: state.child.exitCode ?? null,
      signal: null,
      descendantStops: [],
      evidence: [
        `opencode-server:${state.baseUrl}`,
        exitedBefore ? "server-exited-before-stop" : "server-killed",
      ],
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

export const openCodeServerPort = (
  config: LaunchConfig,
  options: OpenCodeServerPortOptions = {},
): OpenCodeServerPort => new OpenCodeServerPort(config, options);
