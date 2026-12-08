/**
 * 当前用户后台与本地 IPC（T11 先行版）。
 *
 * 单实例按 dataDir 复用；连接带版本、请求令牌、角色与项目游标。事件按
 * 项目单调 seq，重连从 afterSeq 补齐且按 eventId 去重；管理动作只在
 * admin 角色开放，attempt 通道不能发管理命令。
 *
 * 真实 Windows 命名管道 DACL 与原生 Job Object 由后续宿主补齐；本模块
 * 先固定协议与客户端语义，供 T12/T13 使用。
 */

import { randomUUID } from "node:crypto";
import path from "node:path";

import { AsyncEventQueue } from "../adapters/jsonrpc.js";

export const IPC_PROTOCOL_VERSION = 1;

export type DaemonRole = "admin" | "attempt" | "frontend";

export interface DaemonEventInput {
  eventId: string;
  projectId: string;
  time: string;
  origin: string;
  kind: string;
  payload: Record<string, unknown>;
}

export interface DaemonEvent extends DaemonEventInput {
  seq: number;
}

export interface ConnectOptions {
  role: DaemonRole;
  token: string;
  afterSeq?: number;
}

export interface AdminResult {
  ok: boolean;
  action?: string;
  code?: string;
  detail?: string;
}

export interface DaemonClient {
  readonly projectId: string;
  readonly role: DaemonRole;
  readonly events: AsyncIterable<DaemonEvent>;
  admin(action: string): Promise<AdminResult>;
  sendAttempt(event: DaemonEventInput): Promise<AdminResult>;
  disconnect(): void;
}

export interface DaemonHandle {
  dataDir: string;
  instanceId: string;
  authToken: string;
  created: boolean;
  connect(
    projectId: string,
    afterSeq: number,
    options: ConnectOptions,
  ): Promise<DaemonClient>;
  publish(event: DaemonEventInput): DaemonEvent;
  close(): void;
}

export class DaemonAuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DaemonAuthError";
    this.code = code;
  }
}

class MemoryDaemonClient implements DaemonClient {
  readonly projectId: string;
  readonly role: DaemonRole;
  readonly events: AsyncIterable<DaemonEvent>;
  readonly #queue = new AsyncEventQueue<DaemonEvent>();
  readonly #daemon: MemoryDaemon;
  readonly #seen = new Set<string>();
  #cursor: number;

  constructor(
    daemon: MemoryDaemon,
    projectId: string,
    afterSeq: number,
    role: DaemonRole,
  ) {
    this.#daemon = daemon;
    this.projectId = projectId;
    this.role = role;
    this.#cursor = afterSeq;
    this.events = this.#queue;
  }

  get cursor(): number {
    return this.#cursor;
  }

  deliver(event: DaemonEvent): void {
    if (event.seq <= this.#cursor) return;
    if (this.#seen.has(event.eventId)) return;
    this.#seen.add(event.eventId);
    this.#cursor = event.seq;
    this.#queue.push(event);
  }

  async admin(action: string): Promise<AdminResult> {
    if (this.role !== "admin") {
      return {
        ok: false,
        code: "ERR_FORBIDDEN",
        detail: "admin actions require the admin channel",
      };
    }
    return { ok: true, action };
  }

  async sendAttempt(event: DaemonEventInput): Promise<AdminResult> {
    if (this.role !== "attempt") {
      return {
        ok: false,
        code: "ERR_FORBIDDEN",
        detail: "attempt events require the attempt channel",
      };
    }
    this.#daemon.publish({ ...event, projectId: this.projectId });
    return { ok: true };
  }

  disconnect(): void {
    this.#daemon.remove(this);
    this.#queue.close();
  }
}

class MemoryDaemon implements DaemonHandle {
  readonly dataDir: string;
  readonly instanceId = randomUUID();
  readonly authToken = randomUUID();
  readonly created: boolean;
  readonly #events = new Map<string, DaemonEvent[]>();
  readonly #clients = new Set<MemoryDaemonClient>();

  constructor(dataDir: string, created: boolean) {
    this.dataDir = dataDir;
    this.created = created;
  }

  async connect(
    projectId: string,
    afterSeq: number,
    options: ConnectOptions,
  ): Promise<DaemonClient> {
    if (options.token !== this.authToken) {
      throw new DaemonAuthError("ERR_UNAUTHORIZED", "invalid local token");
    }
    if (
      options.role !== "admin" &&
      options.role !== "attempt" &&
      options.role !== "frontend"
    ) {
      throw new DaemonAuthError("ERR_ROLE", "unknown client role");
    }
    const client = new MemoryDaemonClient(
      this,
      projectId,
      Math.max(0, afterSeq),
      options.role,
    );
    this.#clients.add(client);
    for (const event of this.#events.get(projectId) ?? []) {
      client.deliver(event);
    }
    return client;
  }

  publish(event: DaemonEventInput): DaemonEvent {
    const list = this.#events.get(event.projectId) ?? [];
    const seq =
      list.reduce((max, candidate) => Math.max(max, candidate.seq), 0) + 1;
    const stored: DaemonEvent = { ...event, seq };
    list.push(stored);
    this.#events.set(event.projectId, list);
    for (const client of this.#clients) {
      if (client.projectId === event.projectId) client.deliver(stored);
    }
    return stored;
  }

  remove(client: MemoryDaemonClient): void {
    this.#clients.delete(client);
  }

  close(): void {
    for (const client of this.#clients) client.disconnect();
    this.#clients.clear();
  }
}

const daemons = new Map<string, MemoryDaemon>();

export interface StartDaemonOptions {
  /** 真实命名管道传输由后续原生宿主接入；当前先固定内存 IPC 语义。 */
  transport?: "memory" | "pipe";
}

const asHandle = (daemon: MemoryDaemon, created: boolean): DaemonHandle => ({
  dataDir: daemon.dataDir,
  instanceId: daemon.instanceId,
  authToken: daemon.authToken,
  created,
  connect: (projectId, afterSeq, options) =>
    daemon.connect(projectId, afterSeq, options),
  publish: (event) => daemon.publish(event),
  close: () => daemon.close(),
});

export async function startDaemon(
  dataDir: string,
  _options: StartDaemonOptions = {},
): Promise<DaemonHandle> {
  const key = path.resolve(dataDir);
  const existing = daemons.get(key);
  if (existing) return asHandle(existing, false);
  const daemon = new MemoryDaemon(key, true);
  daemons.set(key, daemon);
  return asHandle(daemon, true);
}

/** 仅测试使用：清空单实例表。 */
export function resetDaemonRegistry(): void {
  daemons.clear();
}
