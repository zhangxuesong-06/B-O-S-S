/**
 * 逐行 JSON-RPC 传输（T04/T05 共用）。
 *
 * 每个连接独立分配请求号；服务端请求（许可/澄清）单独走 handler。
 * 协议层只搬运方法名、参数与结果，不解释产品语义。
 */

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { NdjsonFramer } from "../core/validate.js";

const traceRpc = (message: string): void => {
  const file = process.env.BOSS_TEAM_DEBUG_FILE;
  if (!file) return;
  try {
    appendFileSync(
      file,
      `${new Date().toISOString()} [rpc] ${message}\n`,
      "utf8",
    );
  } catch {
    // 诊断失败不影响协议。
  }
};

export interface JsonRpcServerRequest {
  id: string | number;
  method: string;
  params?: unknown;
}

export type JsonRpcRequestHandler = (
  request: JsonRpcServerRequest,
) => Promise<unknown> | unknown;

export type JsonRpcNotificationHandler = (notification: {
  method: string;
  params?: unknown;
}) => void;

export interface JsonRpcTransport {
  request(method: string, params?: unknown): Promise<unknown>;
  notify(method: string, params?: unknown): void;
  onRequest(handler: JsonRpcRequestHandler): () => void;
  onNotification(handler: JsonRpcNotificationHandler): () => void;
  close(): Promise<void> | void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class JsonRpcConnection implements JsonRpcTransport {
  readonly #write: (line: string) => void;
  readonly #onClose: (() => void) | undefined;
  readonly #pending = new Map<number, PendingRequest>();
  readonly #requestHandlers = new Set<JsonRpcRequestHandler>();
  readonly #notificationHandlers = new Set<JsonRpcNotificationHandler>();
  #nextId = 1;
  #closed = false;

  constructor(write: (line: string) => void, onClose?: () => void) {
    this.#write = write;
    this.#onClose = onClose;
  }

  request(method: string, params?: unknown): Promise<unknown> {
    if (this.#closed) {
      return Promise.reject(new Error("JSON-RPC connection is closed"));
    }
    const id = this.#nextId;
    this.#nextId += 1;
    traceRpc(`-> ${id} ${method}`);
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      try {
        this.#write(
          `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
        );
      } catch (error) {
        this.#pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.#closed) return;
    this.#write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  onRequest(handler: JsonRpcRequestHandler): () => void {
    this.#requestHandlers.add(handler);
    return () => this.#requestHandlers.delete(handler);
  }

  onNotification(handler: JsonRpcNotificationHandler): () => void {
    this.#notificationHandlers.add(handler);
    return () => this.#notificationHandlers.delete(handler);
  }

  receive(value: unknown): void {
    if (!isRecord(value)) return;
    const hasId = typeof value.id === "string" || typeof value.id === "number";
    const method = typeof value.method === "string" ? value.method : null;
    traceRpc(
      `<\- id=${String(value.id ?? "")} method=${method ?? ""} error=${
        isRecord(value.error) ? String(value.error.message ?? "") : ""
      }`,
    );

    if (method && hasId) {
      this.#handleServerRequest({
        id: value.id as string | number,
        method,
        params: value.params,
      });
      return;
    }
    if (method) {
      for (const handler of this.#notificationHandlers) {
        handler({ method, params: value.params });
      }
      return;
    }
    if (!hasId) return;

    const pending = this.#pending.get(Number(value.id));
    if (!pending) return;
    this.#pending.delete(Number(value.id));
    if (isRecord(value.error)) {
      const error = new Error(
        typeof value.error.message === "string"
          ? value.error.message
          : "JSON-RPC error",
      );
      pending.reject(error);
      return;
    }
    pending.resolve(value.result);
  }

  #handleServerRequest(request: JsonRpcServerRequest): void {
    void (async () => {
      let result: unknown;
      try {
        if (this.#requestHandlers.size === 0) {
          throw new Error(`no handler for ${request.method}`);
        }
        const responses = await Promise.all(
          [...this.#requestHandlers].map((handler) => handler(request)),
        );
        result = responses[0];
      } catch (error) {
        this.#send({
          jsonrpc: "2.0",
          id: request.id,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        });
        return;
      }
      this.#send({ jsonrpc: "2.0", id: request.id, result });
    })();
  }

  #send(message: unknown): void {
    if (this.#closed) return;
    try {
      this.#write(`${JSON.stringify(message)}\n`);
    } catch {
      // 连接已断开；调用方通过 close 处理。
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) {
      pending.reject(new Error("JSON-RPC connection closed"));
    }
    this.#pending.clear();
    this.#onClose?.();
  }
}

export class ChildJsonRpcTransport implements JsonRpcTransport {
  readonly child: ChildProcessWithoutNullStreams;
  readonly connection: JsonRpcConnection;
  readonly #stderr: string[] = [];

  constructor(
    executable: string,
    argv: string[],
    options: { cwd: string; env?: Record<string, string> },
  ) {
    const shellWrapper = /\.(cmd|bat)$/i.test(executable);
    const quote = (arg: string): string =>
      /[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
    this.child = shellWrapper
      ? spawn(
          `"${executable}" ${argv.map(quote).join(" ")}`.trim(),
          {
            cwd: options.cwd,
            env: { ...process.env, ...options.env },
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
            shell: true,
          },
        )
      : spawn(executable, argv, {
          cwd: options.cwd,
          env: { ...process.env, ...options.env },
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });
    this.connection = new JsonRpcConnection(
      (line) => {
        if (!this.child.stdin.destroyed) this.child.stdin.write(line);
      },
      () => {
        if (!this.child.killed) this.child.kill();
      },
    );
    const framer = new NdjsonFramer((value) => this.connection.receive(value));
    this.child.stdout.on("data", (chunk) => framer.push(chunk));
    this.child.stderr.on("data", (chunk) => {
      this.#stderr.push(Buffer.from(chunk).toString("utf8"));
    });
    this.child.on("exit", () => this.connection.close());
    this.child.on("error", (error) => {
      this.#stderr.push(`spawn error: ${error.message}\n`);
      this.connection.close();
    });
  }

  get stderr(): string {
    return this.#stderr.join("");
  }

  request(method: string, params?: unknown): Promise<unknown> {
    return this.connection.request(method, params);
  }

  notify(method: string, params?: unknown): void {
    this.connection.notify(method, params);
  }

  onRequest(handler: JsonRpcRequestHandler): () => void {
    return this.connection.onRequest(handler);
  }

  onNotification(handler: JsonRpcNotificationHandler): () => void {
    return this.connection.onNotification(handler);
  }

  async close(): Promise<void> {
    this.connection.close();
    if (this.child.pid) {
      spawnSync(
        "taskkill",
        ["/PID", String(this.child.pid), "/T", "/F"],
        { windowsHide: true, timeout: 10_000 },
      );
    }
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.child.stderr.destroy();
    this.child.unref();
  }
}

/** 单消费者事件队列；适配器把协议通知转成 AdapterEvent 后推入。 */
export class AsyncEventQueue<T> implements AsyncIterable<T> {
  readonly #items: T[] = [];
  readonly #waiters: Array<(result: IteratorResult<T>) => void> = [];
  #closed = false;

  push(item: T): void {
    if (this.#closed) return;
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ value: item, done: false });
    else this.#items.push(item);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) {
      waiter({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.#items.length > 0) {
          return Promise.resolve({
            value: this.#items.shift() as T,
            done: false,
          });
        }
        if (this.#closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => this.#waiters.push(resolve));
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}
