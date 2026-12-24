/**
 * Codex app-server WebSocket 托管适配器（P0 路线 A，2026-12-24 验证）。
 *
 * 复用既有 `CodexPort` 的 JSON-RPC 语义（thread/start|resume、turn/start、
 * 审批请求绑定原始请求），只把传输改为 `codex app-server --listen ws://`：
 * - 每个会话由 BOSS 托管一个本机限定 app-server（capability token 鉴权）；
 * - 原生 Codex TUI 通过 `resume <threadId> --remote ws://...` 附着同一线程；
 * - 凭据只存在内存与停止时清理的临时文件，不进入快照/状态。
 */

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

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
import { CodexPort, type CodexPortOptions } from "./codex.js";
import type {
  JsonRpcNotificationHandler,
  JsonRpcRequestHandler,
  JsonRpcServerRequest,
  JsonRpcTransport,
} from "./jsonrpc.js";

const now = (): string => new Date().toISOString();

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

interface MinimalWebSocket {
  addEventListener(
    type: string,
    listener: (event: { data?: unknown; message?: string; type?: string }) => void,
    options?: unknown,
  ): void;
  send(data: string): void;
  close(): void;
}

type WebSocketCtor = new (
  url: string,
  options?: Record<string, unknown>,
) => MinimalWebSocket;

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** Node 全局 WebSocket 上的最小 JSON-RPC 传输（与 stdio 传输同接口）。 */
export class WebSocketJsonRpcTransport implements JsonRpcTransport {
  readonly #ws: MinimalWebSocket;
  readonly #pending = new Map<number, PendingRpc>();
  readonly #requestHandlers = new Set<JsonRpcRequestHandler>();
  readonly #notificationHandlers = new Set<JsonRpcNotificationHandler>();
  readonly opened: Promise<void>;
  #nextId = 1;
  #closed = false;

  constructor(url: string, headers: Record<string, string>) {
    const Ctor = (globalThis as unknown as { WebSocket?: WebSocketCtor }).WebSocket;
    if (!Ctor) throw new Error("WebSocket is not available in this Node runtime");
    this.#ws = new Ctor(url, { headers });
    this.opened = new Promise<void>((resolve, reject) => {
      let settled = false;
      this.#ws.addEventListener("open", () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      this.#ws.addEventListener("error", () => {
        if (settled) return;
        settled = true;
        reject(new Error(`Codex WebSocket connect failed: ${url}`));
      });
      this.#ws.addEventListener("close", () => {
        if (!settled) {
          settled = true;
          reject(new Error(`Codex WebSocket closed before open: ${url}`));
        }
        this.#closed = true;
        for (const pending of this.#pending.values()) {
          pending.reject(new Error("Codex WebSocket connection closed"));
        }
        this.#pending.clear();
      });
    });
    this.#ws.addEventListener("message", (event) => {
      const data = event.data;
      const text =
        typeof data === "string"
          ? data
          : data instanceof ArrayBuffer
            ? Buffer.from(data).toString("utf8")
            : data instanceof Uint8Array
              ? Buffer.from(data).toString("utf8")
              : "";
      if (!text) return;
      for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let message: unknown;
        try {
          message = JSON.parse(trimmed);
        } catch {
          continue;
        }
        this.#receive(message);
      }
    });
  }

  static async connect(
    url: string,
    headers: Record<string, string>,
    timeoutMs = 8_000,
  ): Promise<WebSocketJsonRpcTransport> {
    const transport = new WebSocketJsonRpcTransport(url, headers);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        transport.opened,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`WebSocket connect timed out: ${url}`)),
            timeoutMs,
          );
        }),
      ]);
    } catch (error) {
      transport.close();
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
    return transport;
  }

  #send(message: unknown): void {
    if (this.#closed) throw new Error("Codex WebSocket is closed");
    this.#ws.send(JSON.stringify(message));
  }

  #receive(value: unknown): void {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    const record = value as Record<string, unknown>;
    const method = typeof record.method === "string" ? record.method : null;
    const hasId = typeof record.id === "string" || typeof record.id === "number";
    if (method && hasId) {
      void this.#handleServerRequest({
        id: record.id as string | number,
        method,
        params: record.params,
      });
      return;
    }
    if (method) {
      for (const handler of this.#notificationHandlers) {
        handler({ method, params: record.params });
      }
      return;
    }
    if (!hasId) return;
    const pending = this.#pending.get(Number(record.id));
    if (!pending) return;
    this.#pending.delete(Number(record.id));
    if (
      typeof record.error === "object" &&
      record.error !== null &&
      !Array.isArray(record.error)
    ) {
      const errorRecord = record.error as Record<string, unknown>;
      pending.reject(
        new Error(
          typeof errorRecord.message === "string"
            ? errorRecord.message
            : "Codex JSON-RPC error",
        ),
      );
      return;
    }
    pending.resolve(record.result);
  }

  async #handleServerRequest(request: JsonRpcServerRequest): Promise<void> {
    try {
      if (this.#requestHandlers.size === 0) {
        throw new Error(`no handler for ${request.method}`);
      }
      const responses = await Promise.all(
        [...this.#requestHandlers].map((handler) => handler(request)),
      );
      this.#send({ jsonrpc: "2.0", id: request.id, result: responses[0] });
    } catch (error) {
      try {
        this.#send({
          jsonrpc: "2.0",
          id: request.id,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        });
      } catch {
        // connection closed
      }
    }
  }

  request(method: string, params?: unknown): Promise<unknown> {
    if (this.#closed) return Promise.reject(new Error("Codex WebSocket is closed"));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      try {
        this.#send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.#pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.#closed) return;
    this.#send({ jsonrpc: "2.0", method, params });
  }

  onRequest(handler: JsonRpcRequestHandler): () => void {
    this.#requestHandlers.add(handler);
    return () => this.#requestHandlers.delete(handler);
  }

  onNotification(handler: JsonRpcNotificationHandler): () => void {
    this.#notificationHandlers.add(handler);
    return () => this.#notificationHandlers.delete(handler);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#ws.close();
    } catch {
      // ignore
    }
    for (const pending of this.#pending.values()) {
      pending.reject(new Error("Codex WebSocket closed"));
    }
    this.#pending.clear();
  }
}

export interface CodexServerPortOptions {
  transportFactory?: CodexPortOptions["transportFactory"];
  /** 临时 token/log 目录；缺省 os.tmpdir 下唯一目录，停止时清理。 */
  stateDir?: string;
  /** 测试注入的 app-server 启动函数。 */
  spawn?: (
    command: string,
    args: string[],
    options: { cwd: string; env: Record<string, string> },
  ) => ChildProcess;
}

interface HostedCodex {
  inner: CodexPort;
  transport: WebSocketJsonRpcTransport;
  child: ChildProcess;
  stateDir: string;
  wsUrl: string;
  token: string;
}

const tokenFor = (): string => randomBytes(24).toString("base64url");

const waitReady = async (
  url: string,
  child: ChildProcess,
  timeoutMs = 15_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    if (stderr.length < 4000) stderr += chunk.toString("utf8");
  });
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Codex app-server exited early (${child.exitCode}): ${stderr.slice(0, 500)}`,
      );
    }
    try {
      const res = await fetch(`${url}/readyz`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Codex app-server not ready after ${timeoutMs}ms: ${stderr.slice(0, 500)}`);
};

export class CodexServerPort implements RuntimePort {
  readonly #config: LaunchConfig;
  readonly #options: CodexServerPortOptions;
  readonly #hosts = new Map<string, HostedCodex>();

  constructor(config: LaunchConfig, options: CodexServerPortOptions = {}) {
    this.#config = config;
    this.#options = options;
  }

  async probe(): Promise<CapabilitySet> {
    const evidence = (detail: string) => ({
      state: "unknown" as const,
      source: "codex-server",
      version: this.#config.version,
      profile: this.#config.profile,
      checkedAt: now(),
      detail,
    });
    return {
      configId: this.#config.id,
      capabilities: {
        "conversation.read": evidence("codex app-server WebSocket notifications"),
        "conversation.send": evidence("turn/start over app-server WebSocket"),
        "conversation.reply": evidence("item/*/requestApproval over WebSocket"),
        "permission.native": evidence("item/commandExecution|fileChange|permissions requestApproval"),
        cancel: evidence("turn/interrupt"),
        resume: evidence("thread/resume"),
        "workspace.read": evidence("workspace scope from host"),
        "workspace.write": evidence("workspace scope from host"),
        "artifact.report": evidence("item/agentMessage/delta"),
      },
      scope: null,
      remainingGaps: ["app-server WebSocket mode requires local capability token"],
    };
  }

  async start(context: StartContext): Promise<RuntimeSession> {
    return this.#open(context, null);
  }

  async resume(context: StartContext, nativeRef: string): Promise<RuntimeSession> {
    return this.#open(context, nativeRef);
  }

  async #open(context: StartContext, nativeRef: string | null): Promise<RuntimeSession> {
    const port = await allocatePort();
    const last = this.#hosts.get(context.route.sessionId);
    if (last) await this.#teardown(last);
    const ownsStateDir = this.#options.stateDir === undefined;
    const stateDir =
      this.#options.stateDir ??
      (await mkdtemp(path.join(os.tmpdir(), "boss-codex-server-")));
    const token = tokenFor();
    const tokenFile = path.join(stateDir, "ws-token.txt");
    const logDir = path.join(stateDir, "logs");
    const wsUrl = `ws://127.0.0.1:${port}`;
    const env = { ...process.env, ...(this.#config.env ?? {}) } as Record<string, string>;
    const args = [
      "app-server",
      "--listen",
      wsUrl,
      "--ws-auth",
      "capability-token",
      "--ws-token-file",
      tokenFile,
      "--log-dir",
      logDir,
    ];
    await mkdir(stateDir, { recursive: true });
    await writeFile(tokenFile, token, "utf8");
    let child: ChildProcess | null = null;
    try {
      child =
        this.#options.spawn?.(this.#config.executable, args, { cwd: context.cwd, env }) ??
        spawn(this.#config.executable, args, {
          cwd: context.cwd,
          env,
          stdio: ["ignore", "ignore", "pipe"],
          windowsHide: true,
        });
      await waitReady(`http://127.0.0.1:${port}`, child);
      const transport = await WebSocketJsonRpcTransport.connect(wsUrl, {
        Authorization: `Bearer ${token}`,
      });
      const inner = new CodexPort(this.#config, {
        transportFactory: () => transport,
      });
      const session = nativeRef
        ? await inner.resume(context, nativeRef)
        : await inner.start(context);
      const threadId = session.nativeSessionId ?? "";
      if (!threadId) throw new Error("Codex app-server returned no thread id");
      session.nativeAttach = {
        executable: this.#config.executable,
        argv: [
          "resume",
          threadId,
          "--remote",
          wsUrl,
          "--remote-auth-token-env",
          "BOSS_CODEX_TOKEN",
          "--no-alt-screen",
        ],
        cwd: context.cwd,
        env: { ...(this.#config.env ?? {}), BOSS_CODEX_TOKEN: token },
        product: "Codex",
      };
      this.#hosts.set(context.route.sessionId, {
        inner,
        transport,
        child,
        stateDir,
        wsUrl,
        token,
      });
      return session;
    } catch (error) {
      try {
        if (child && child.exitCode === null) child.kill();
      } catch {
        // ignore
      }
      if (ownsStateDir) {
        await rm(stateDir, { recursive: true, force: true }).catch(() => undefined);
      } else {
        await rm(tokenFile, { force: true }).catch(() => undefined);
      }
      throw error;
    }
  }

  #require(session: RuntimeSession): HostedCodex {
    const host = this.#hosts.get(session.sessionId);
    if (!host) throw new Error("unknown Codex server session");
    return host;
  }

  async send(session: RuntimeSession, input: MemberInput): Promise<DeliveryReceipt> {
    const host = this.#hosts.get(session.sessionId);
    if (!host) {
      return {
        state: "unknown",
        request: input.kind === "message" ? null : input.request,
        deliveryId: null,
        sentAt: now(),
        detail: "unknown Codex server session",
      };
    }
    return host.inner.send(session, input);
  }

  events(session: RuntimeSession): AsyncIterable<AdapterEvent> {
    return this.#require(session).inner.events(session);
  }

  async cancel(session: RuntimeSession): Promise<DeliveryReceipt> {
    const host = this.#hosts.get(session.sessionId);
    if (!host) {
      return { state: "unsupported", request: null, deliveryId: null, sentAt: now() };
    }
    return host.inner.cancel(session);
  }

  async collect(session: RuntimeSession): Promise<AttemptResult> {
    const host = this.#hosts.get(session.sessionId);
    if (!host) {
      return {
        attemptId: session.route.attemptId,
        exitCode: null,
        finalText: null,
        artifacts: [],
        verification: [],
        completedAt: now(),
      };
    }
    return host.inner.collect(session);
  }

  async #teardown(host: HostedCodex): Promise<void> {
    try {
      host.transport.close();
    } catch {
      // ignore
    }
    try {
      if (host.child.exitCode === null) host.child.kill();
    } catch {
      // ignore
    }
    await rm(host.stateDir, { recursive: true, force: true }).catch(() => undefined);
  }

  async stop(session: RuntimeSession): Promise<StopReport> {
    const host = this.#hosts.get(session.sessionId);
    if (!host) {
      return {
        state: "unconfirmed",
        exitCode: null,
        signal: null,
        descendantStops: [],
        evidence: ["unknown Codex server session"],
        stoppedAt: now(),
      };
    }
    let report: StopReport;
    try {
      report = await host.inner.stop(session);
    } catch {
      report = {
        state: "unconfirmed",
        exitCode: null,
        signal: null,
        descendantStops: [],
        evidence: ["inner stop failed"],
        stoppedAt: now(),
      };
    }
    await this.#teardown(host);
    this.#hosts.delete(session.sessionId);
    return {
      ...report,
      evidence: [...report.evidence, `codex-app-server:${host.wsUrl}`, "server-killed"],
    };
  }
}

export const codexServerPort = (
  config: LaunchConfig,
  options: CodexServerPortOptions = {},
): CodexServerPort => new CodexServerPort(config, options);
