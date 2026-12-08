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
export class DaemonAuthError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = "DaemonAuthError";
        this.code = code;
    }
}
class MemoryDaemonClient {
    projectId;
    role;
    events;
    #queue = new AsyncEventQueue();
    #daemon;
    #seen = new Set();
    #cursor;
    constructor(daemon, projectId, afterSeq, role) {
        this.#daemon = daemon;
        this.projectId = projectId;
        this.role = role;
        this.#cursor = afterSeq;
        this.events = this.#queue;
    }
    get cursor() {
        return this.#cursor;
    }
    deliver(event) {
        if (event.seq <= this.#cursor)
            return;
        if (this.#seen.has(event.eventId))
            return;
        this.#seen.add(event.eventId);
        this.#cursor = event.seq;
        this.#queue.push(event);
    }
    async admin(action) {
        if (this.role !== "admin") {
            return {
                ok: false,
                code: "ERR_FORBIDDEN",
                detail: "admin actions require the admin channel",
            };
        }
        return { ok: true, action };
    }
    async sendAttempt(event) {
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
    disconnect() {
        this.#daemon.remove(this);
        this.#queue.close();
    }
}
class MemoryDaemon {
    dataDir;
    instanceId = randomUUID();
    authToken = randomUUID();
    created;
    #events = new Map();
    #clients = new Set();
    constructor(dataDir, created) {
        this.dataDir = dataDir;
        this.created = created;
    }
    async connect(projectId, afterSeq, options) {
        if (options.token !== this.authToken) {
            throw new DaemonAuthError("ERR_UNAUTHORIZED", "invalid local token");
        }
        if (options.role !== "admin" &&
            options.role !== "attempt" &&
            options.role !== "frontend") {
            throw new DaemonAuthError("ERR_ROLE", "unknown client role");
        }
        const client = new MemoryDaemonClient(this, projectId, Math.max(0, afterSeq), options.role);
        this.#clients.add(client);
        for (const event of this.#events.get(projectId) ?? []) {
            client.deliver(event);
        }
        return client;
    }
    publish(event) {
        const list = this.#events.get(event.projectId) ?? [];
        const seq = list.reduce((max, candidate) => Math.max(max, candidate.seq), 0) + 1;
        const stored = { ...event, seq };
        list.push(stored);
        this.#events.set(event.projectId, list);
        for (const client of this.#clients) {
            if (client.projectId === event.projectId)
                client.deliver(stored);
        }
        return stored;
    }
    remove(client) {
        this.#clients.delete(client);
    }
    close() {
        for (const client of this.#clients)
            client.disconnect();
        this.#clients.clear();
    }
}
const daemons = new Map();
const asHandle = (daemon, created) => ({
    dataDir: daemon.dataDir,
    instanceId: daemon.instanceId,
    authToken: daemon.authToken,
    created,
    connect: (projectId, afterSeq, options) => daemon.connect(projectId, afterSeq, options),
    publish: (event) => daemon.publish(event),
    close: () => daemon.close(),
});
export async function startDaemon(dataDir, _options = {}) {
    const key = path.resolve(dataDir);
    const existing = daemons.get(key);
    if (existing)
        return asHandle(existing, false);
    const daemon = new MemoryDaemon(key, true);
    daemons.set(key, daemon);
    return asHandle(daemon, true);
}
/** 仅测试使用：清空单实例表。 */
export function resetDaemonRegistry() {
    daemons.clear();
}
//# sourceMappingURL=ipc.js.map