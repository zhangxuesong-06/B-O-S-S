/**
 * SQLite 持久化（T08）。
 *
 * 唯一写入方使用同步事务；事件按项目分配单调 seq；请求决定按完整
 * RequestRef 幂等；外部动作先入 outbox，收到回执才确认。
 */

import { DatabaseSync } from "node:sqlite";

import type {
  EventOrigin,
  PublicEvent,
  RequestRef,
  Route,
} from "../core/contracts.js";
import { requestKey } from "../core/validate.js";
import { migrate, SCHEMA_VERSION } from "./migrations.js";
import * as outbox from "./outbox.js";

export class StoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "StoreError";
    this.code = code;
  }
}

export type AppendEventInput = Omit<PublicEvent, "seq"> & { seq?: number };

export type DecisionKind = "approve" | "deny" | "answer";

export interface DecisionInput {
  decision: DecisionKind;
  text?: string;
  nativeOptionId?: string;
}

export interface DecisionResult {
  created: boolean;
  decision: DecisionKind;
  outboxId: number;
  mismatch: boolean;
}

export interface ReserveResult {
  created: boolean;
  requestKey: string;
}

interface EventRow {
  event_id: string;
  project_id: string;
  seq: number | bigint;
  time: string;
  origin: string;
  kind: string;
  channel_kind: "project" | "attempt";
  run_id: string | null;
  revision: number | bigint | null;
  node_id: string | null;
  attempt_id: string | null;
  session_id: string | null;
  payload_json: string;
}

const rowToEvent = (row: EventRow): PublicEvent => {
  const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  const projectId = row.project_id;
  const channel =
    row.channel_kind === "project"
      ? { kind: "project" as const, projectId }
      : {
          kind: "attempt" as const,
          route: {
            projectId,
            runId: row.run_id ?? "",
            revision: Number(row.revision ?? 1),
            nodeId: row.node_id ?? "",
            attemptId: row.attempt_id ?? "",
            sessionId: row.session_id ?? "",
          } satisfies Route,
        };
  return {
    eventId: row.event_id,
    channel,
    seq: Number(row.seq),
    time: row.time,
    origin: row.origin as EventOrigin,
    kind: row.kind,
    payload,
  };
};

const projectIdOf = (event: AppendEventInput): string =>
  event.channel.kind === "project"
    ? event.channel.projectId
    : event.channel.route.projectId;

class SqliteStore {
  readonly db: DatabaseSync;
  readonly schemaVersion = SCHEMA_VERSION;
  #depth = 0;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  transact<T>(fn: () => T): T {
    const nested = this.#depth > 0;
    const savepoint = `sp_${this.#depth}`;
    if (nested) this.db.exec(`SAVEPOINT ${savepoint}`);
    else this.db.exec("BEGIN IMMEDIATE");
    this.#depth += 1;
    try {
      const result = fn();
      this.#depth -= 1;
      if (nested) this.db.exec(`RELEASE ${savepoint}`);
      else this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#depth -= 1;
      try {
        if (nested) this.db.exec(`ROLLBACK TO ${savepoint}`);
        else this.db.exec("ROLLBACK");
      } catch {
        // 保留原始错误。
      }
      throw error;
    }
  }

  #ensureProject(projectId: string): void {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO projects (project_id, created_at) VALUES (?, ?)",
      )
      .run(projectId, new Date().toISOString());
  }

  appendEvent(event: AppendEventInput): PublicEvent {
    const projectId = projectIdOf(event);
    return this.transact(() => {
      this.#ensureProject(projectId);
      const existing = this.db
        .prepare("SELECT * FROM events WHERE event_id = ?")
        .get(event.eventId) as EventRow | undefined;
      if (existing) return rowToEvent(existing);

      const next = this.db
        .prepare(
          "SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM events WHERE project_id = ?",
        )
        .get(projectId) as { next: number | bigint };
      const seq = Number(next.next);
      const channel = event.channel;
      this.db
        .prepare(
          `INSERT INTO events
            (event_id, project_id, seq, time, origin, kind, channel_kind,
             run_id, revision, node_id, attempt_id, session_id, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.eventId,
          projectId,
          seq,
          event.time,
          event.origin,
          event.kind,
          channel.kind,
          channel.kind === "attempt" ? channel.route.runId : null,
          channel.kind === "attempt" ? channel.route.revision : null,
          channel.kind === "attempt" ? channel.route.nodeId : null,
          channel.kind === "attempt" ? channel.route.attemptId : null,
          channel.kind === "attempt" ? channel.route.sessionId : null,
          JSON.stringify(event.payload),
        );
      this.db
        .prepare(
          `INSERT INTO event_cursors (project_id, last_seq) VALUES (?, ?)
           ON CONFLICT(project_id) DO UPDATE SET last_seq = excluded.last_seq`,
        )
        .run(projectId, seq);
      return { ...event, seq } as PublicEvent;
    });
  }

  readAfter(projectId: string, seq: number): PublicEvent[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM events WHERE project_id = ? AND seq > ? ORDER BY seq",
      )
      .all(projectId, seq) as unknown as EventRow[];
    return rows.map(rowToEvent);
  }

  reserveRequest(ref: RequestRef): ReserveResult {
    const key = requestKey(ref);
    return this.transact(() => {
      this.#ensureProject(ref.projectId);
      const result = this.db
        .prepare(
          `INSERT OR IGNORE INTO requests
            (request_key, project_id, run_id, revision, node_id, attempt_id,
             session_id, kind, connection_epoch, native_id, state, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
        )
        .run(
          key,
          ref.projectId,
          ref.runId,
          ref.revision,
          ref.nodeId,
          ref.attemptId,
          ref.sessionId,
          ref.kind,
          ref.connectionEpoch,
          ref.nativeId,
          new Date().toISOString(),
        );
      return { created: Number(result.changes) === 1, requestKey: key };
    });
  }

  decideOnce(ref: RequestRef, input: DecisionInput): DecisionResult {
    const key = requestKey(ref);
    return this.transact(() => {
      this.#ensureProject(ref.projectId);
      const request = this.db
        .prepare("SELECT kind, state FROM requests WHERE request_key = ?")
        .get(key) as
        | { kind: "ask" | "permit"; state: string }
        | undefined;
      if (!request) {
        throw new StoreError(
          "ERR_REQUEST_NOT_RESERVED",
          "decision requires a previously reserved request",
        );
      }
      if (request.state === "expired" || request.state === "rejected") {
        throw new StoreError(
          "ERR_REQUEST_CLOSED",
          `request is ${request.state}; a late decision is not accepted`,
        );
      }
      if (request.kind === "permit" && input.decision === "answer") {
        throw new StoreError(
          "ERR_DECISION_KIND",
          "a permit request requires approve or deny, not answer",
        );
      }
      if (request.kind === "ask" && input.decision !== "answer") {
        throw new StoreError(
          "ERR_DECISION_KIND",
          "an ask request requires an answer",
        );
      }

      const existing = this.db
        .prepare(
          "SELECT decision, payload_json, outbox_id FROM decisions WHERE request_key = ?",
        )
        .get(key) as
        | {
            decision: DecisionKind;
            payload_json: string;
            outbox_id: number | bigint | null;
          }
        | undefined;
      if (existing) {
        const previous = JSON.parse(existing.payload_json) as DecisionInput;
        // 第二个不同答案不能被当成重复批准静默吞掉。
        const mismatch =
          existing.decision !== input.decision ||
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
        throw new StoreError(
          "ERR_REQUEST_CLOSED",
          `request is ${request.state} without a recorded decision`,
        );
      }

      const item = outbox.enqueue(this.db, {
        idempotencyKey: `decision:${key}:${input.decision}`,
        kind: "decision",
        requestKey: key,
        payload: { request: ref, decision: input },
      });
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO decisions
            (request_key, decision, payload_json, outbox_id, decided_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(key, input.decision, JSON.stringify(input), item.outboxId, now);
      this.db
        .prepare(
          `UPDATE requests SET state = 'decided', decided_at = ?
           WHERE request_key = ? AND state = 'open'`,
        )
        .run(now, key);
      return {
        created: true,
        decision: input.decision,
        outboxId: item.outboxId,
        mismatch: false,
      };
    });
  }

  getRequestState(ref: RequestRef): string | null {
    const row = this.db
      .prepare("SELECT state FROM requests WHERE request_key = ?")
      .get(requestKey(ref)) as { state: string } | undefined;
    return row?.state ?? null;
  }

  countDecisions(ref: RequestRef): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS total FROM decisions WHERE request_key = ?")
      .get(requestKey(ref)) as { total: number | bigint };
    return Number(row.total);
  }

  countOutbox(state?: outbox.OutboxState): number {
    return outbox.count(this.db, state);
  }

  nextOutbox(limit = 10): outbox.OutboxItem[] {
    return outbox.nextPending(this.db, limit);
  }

  markOutboxSent(outboxId: number): void {
    outbox.markState(this.db, outboxId, "sent");
  }

  markOutboxConfirmed(outboxId: number): void {
    this.transact(() => {
      outbox.markState(this.db, outboxId, "confirmed");
      const row = this.db
        .prepare("SELECT request_key FROM outbox WHERE outbox_id = ?")
        .get(outboxId) as { request_key: string | null } | undefined;
      if (row?.request_key) {
        this.db
          .prepare(
            `UPDATE requests SET state = 'delivered'
             WHERE request_key = ? AND state IN ('open', 'decided')`,
          )
          .run(row.request_key);
      }
    });
  }

  recoverOutbox(): outbox.RecoveryResult {
    return this.transact(() => outbox.recover(this.db));
  }

  hasSideEffect(idempotencyKey: string): boolean {
    return Boolean(
      this.db
        .prepare("SELECT 1 FROM side_effects WHERE idempotency_key = ?")
        .get(idempotencyKey),
    );
  }

  recordSideEffect(
    idempotencyKey: string,
    state: "confirmed" | "unknown",
    result: Record<string, unknown> | null,
  ): boolean {
    const inserted = this.db
      .prepare(
        `INSERT OR IGNORE INTO side_effects
           (idempotency_key, state, result_json, recorded_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        idempotencyKey,
        state,
        result ? JSON.stringify(result) : null,
        new Date().toISOString(),
      );
    return Number(inserted.changes) === 1;
  }

  close(): void {
    this.db.close();
  }
}

export type Store = SqliteStore;

export interface OpenStoreOptions {
  /** 默认 5000ms；测试可缩短以模拟数据库繁忙。 */
  busyTimeoutMs?: number;
}

export function openStore(
  dbPath: string,
  options: OpenStoreOptions = {},
): Store {
  const db = new DatabaseSync(dbPath);
  db.prepare("PRAGMA journal_mode = WAL").get();
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`PRAGMA busy_timeout = ${Math.max(0, options.busyTimeoutMs ?? 5000)}`);
  migrate(db);
  return new SqliteStore(db);
}
