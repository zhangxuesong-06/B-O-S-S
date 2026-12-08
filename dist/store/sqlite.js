/**
 * SQLite 持久化（T08）。
 *
 * 唯一写入方使用同步事务；事件按项目分配单调 seq；请求决定按完整
 * RequestRef 幂等；外部动作先入 outbox，收到回执才确认。
 */
import { DatabaseSync } from "node:sqlite";
import { requestKey } from "../core/validate.js";
import { migrate, SCHEMA_VERSION } from "./migrations.js";
import * as outbox from "./outbox.js";
export class StoreError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = "StoreError";
        this.code = code;
    }
}
const rowToEvent = (row) => {
    const payload = JSON.parse(row.payload_json);
    const projectId = row.project_id;
    const channel = row.channel_kind === "project"
        ? { kind: "project", projectId }
        : {
            kind: "attempt",
            route: {
                projectId,
                runId: row.run_id ?? "",
                revision: Number(row.revision ?? 1),
                nodeId: row.node_id ?? "",
                attemptId: row.attempt_id ?? "",
                sessionId: row.session_id ?? "",
            },
        };
    return {
        eventId: row.event_id,
        channel,
        seq: Number(row.seq),
        time: row.time,
        origin: row.origin,
        kind: row.kind,
        payload,
    };
};
const projectIdOf = (event) => event.channel.kind === "project"
    ? event.channel.projectId
    : event.channel.route.projectId;
class SqliteStore {
    db;
    schemaVersion = SCHEMA_VERSION;
    #depth = 0;
    constructor(db) {
        this.db = db;
    }
    transact(fn) {
        const nested = this.#depth > 0;
        const savepoint = `sp_${this.#depth}`;
        if (nested)
            this.db.exec(`SAVEPOINT ${savepoint}`);
        else
            this.db.exec("BEGIN IMMEDIATE");
        this.#depth += 1;
        try {
            const result = fn();
            this.#depth -= 1;
            if (nested)
                this.db.exec(`RELEASE ${savepoint}`);
            else
                this.db.exec("COMMIT");
            return result;
        }
        catch (error) {
            this.#depth -= 1;
            try {
                if (nested)
                    this.db.exec(`ROLLBACK TO ${savepoint}`);
                else
                    this.db.exec("ROLLBACK");
            }
            catch {
                // 保留原始错误。
            }
            throw error;
        }
    }
    #ensureProject(projectId) {
        this.db
            .prepare("INSERT OR IGNORE INTO projects (project_id, created_at) VALUES (?, ?)")
            .run(projectId, new Date().toISOString());
    }
    appendEvent(event) {
        const projectId = projectIdOf(event);
        return this.transact(() => {
            this.#ensureProject(projectId);
            const existing = this.db
                .prepare("SELECT * FROM events WHERE event_id = ?")
                .get(event.eventId);
            if (existing)
                return rowToEvent(existing);
            const next = this.db
                .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM events WHERE project_id = ?")
                .get(projectId);
            const seq = Number(next.next);
            const channel = event.channel;
            this.db
                .prepare(`INSERT INTO events
            (event_id, project_id, seq, time, origin, kind, channel_kind,
             run_id, revision, node_id, attempt_id, session_id, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                .run(event.eventId, projectId, seq, event.time, event.origin, event.kind, channel.kind, channel.kind === "attempt" ? channel.route.runId : null, channel.kind === "attempt" ? channel.route.revision : null, channel.kind === "attempt" ? channel.route.nodeId : null, channel.kind === "attempt" ? channel.route.attemptId : null, channel.kind === "attempt" ? channel.route.sessionId : null, JSON.stringify(event.payload));
            this.db
                .prepare(`INSERT INTO event_cursors (project_id, last_seq) VALUES (?, ?)
           ON CONFLICT(project_id) DO UPDATE SET last_seq = excluded.last_seq`)
                .run(projectId, seq);
            return { ...event, seq };
        });
    }
    readAfter(projectId, seq) {
        const rows = this.db
            .prepare("SELECT * FROM events WHERE project_id = ? AND seq > ? ORDER BY seq")
            .all(projectId, seq);
        return rows.map(rowToEvent);
    }
    reserveRequest(ref) {
        const key = requestKey(ref);
        return this.transact(() => {
            this.#ensureProject(ref.projectId);
            const result = this.db
                .prepare(`INSERT OR IGNORE INTO requests
            (request_key, project_id, run_id, revision, node_id, attempt_id,
             session_id, kind, connection_epoch, native_id, state, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`)
                .run(key, ref.projectId, ref.runId, ref.revision, ref.nodeId, ref.attemptId, ref.sessionId, ref.kind, ref.connectionEpoch, ref.nativeId, new Date().toISOString());
            return { created: Number(result.changes) === 1, requestKey: key };
        });
    }
    decideOnce(ref, input) {
        const key = requestKey(ref);
        return this.transact(() => {
            this.#ensureProject(ref.projectId);
            const request = this.db
                .prepare("SELECT kind, state FROM requests WHERE request_key = ?")
                .get(key);
            if (!request) {
                throw new StoreError("ERR_REQUEST_NOT_RESERVED", "decision requires a previously reserved request");
            }
            if (request.state === "expired" || request.state === "rejected") {
                throw new StoreError("ERR_REQUEST_CLOSED", `request is ${request.state}; a late decision is not accepted`);
            }
            if (request.kind === "permit" && input.decision === "answer") {
                throw new StoreError("ERR_DECISION_KIND", "a permit request requires approve or deny, not answer");
            }
            if (request.kind === "ask" && input.decision !== "answer") {
                throw new StoreError("ERR_DECISION_KIND", "an ask request requires an answer");
            }
            const existing = this.db
                .prepare("SELECT decision, payload_json, outbox_id FROM decisions WHERE request_key = ?")
                .get(key);
            if (existing) {
                const previous = JSON.parse(existing.payload_json);
                // 第二个不同答案不能被当成重复批准静默吞掉。
                const mismatch = existing.decision !== input.decision ||
                    previous.text !== input.text ||
                    previous.nativeOptionId !== input.nativeOptionId;
                return {
                    created: false,
                    decision: existing.decision,
                    outboxId: Number(existing.outbox_id ?? 0),
                    mismatch,
                };
            }
            if (request.state !== "open") {
                throw new StoreError("ERR_REQUEST_CLOSED", `request is ${request.state} without a recorded decision`);
            }
            const item = outbox.enqueue(this.db, {
                idempotencyKey: `decision:${key}:${input.decision}`,
                kind: "decision",
                requestKey: key,
                payload: { request: ref, decision: input },
            });
            const now = new Date().toISOString();
            this.db
                .prepare(`INSERT INTO decisions
            (request_key, decision, payload_json, outbox_id, decided_at)
           VALUES (?, ?, ?, ?, ?)`)
                .run(key, input.decision, JSON.stringify(input), item.outboxId, now);
            this.db
                .prepare(`UPDATE requests SET state = 'decided', decided_at = ?
           WHERE request_key = ? AND state = 'open'`)
                .run(now, key);
            return {
                created: true,
                decision: input.decision,
                outboxId: item.outboxId,
                mismatch: false,
            };
        });
    }
    getRequestState(ref) {
        const row = this.db
            .prepare("SELECT state FROM requests WHERE request_key = ?")
            .get(requestKey(ref));
        return row?.state ?? null;
    }
    countDecisions(ref) {
        const row = this.db
            .prepare("SELECT COUNT(*) AS total FROM decisions WHERE request_key = ?")
            .get(requestKey(ref));
        return Number(row.total);
    }
    countOutbox(state) {
        return outbox.count(this.db, state);
    }
    nextOutbox(limit = 10) {
        return outbox.nextPending(this.db, limit);
    }
    markOutboxSent(outboxId) {
        outbox.markState(this.db, outboxId, "sent");
    }
    markOutboxConfirmed(outboxId) {
        this.transact(() => {
            outbox.markState(this.db, outboxId, "confirmed");
            const row = this.db
                .prepare("SELECT request_key FROM outbox WHERE outbox_id = ?")
                .get(outboxId);
            if (row?.request_key) {
                this.db
                    .prepare(`UPDATE requests SET state = 'delivered'
             WHERE request_key = ? AND state IN ('open', 'decided')`)
                    .run(row.request_key);
            }
        });
    }
    recoverOutbox() {
        return this.transact(() => outbox.recover(this.db));
    }
    hasSideEffect(idempotencyKey) {
        return Boolean(this.db
            .prepare("SELECT 1 FROM side_effects WHERE idempotency_key = ?")
            .get(idempotencyKey));
    }
    recordSideEffect(idempotencyKey, state, result) {
        const inserted = this.db
            .prepare(`INSERT OR IGNORE INTO side_effects
           (idempotency_key, state, result_json, recorded_at)
         VALUES (?, ?, ?, ?)`)
            .run(idempotencyKey, state, result ? JSON.stringify(result) : null, new Date().toISOString());
        return Number(inserted.changes) === 1;
    }
    close() {
        this.db.close();
    }
}
export function openStore(dbPath, options = {}) {
    const db = new DatabaseSync(dbPath);
    db.prepare("PRAGMA journal_mode = WAL").get();
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, options.busyTimeoutMs ?? 5000)}`);
    migrate(db);
    return new SqliteStore(db);
}
//# sourceMappingURL=sqlite.js.map