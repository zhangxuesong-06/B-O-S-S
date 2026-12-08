/**
 * 待投递事件（T08）。
 *
 * 先写 pending，再记录 sent；收到回执才 confirmed。重启时 sent 不自动
 * 重发，转为 unknown 等待对账；只有 pending 可以安全重试。
 */

import type { DatabaseSync } from "node:sqlite";

export type OutboxState =
  | "pending"
  | "sent"
  | "confirmed"
  | "unknown"
  | "failed";

export interface OutboxItem {
  outboxId: number;
  idempotencyKey: string;
  kind: string;
  requestKey: string | null;
  payload: Record<string, unknown>;
  state: OutboxState;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

interface OutboxRow {
  outbox_id: number | bigint;
  idempotency_key: string;
  kind: string;
  request_key: string | null;
  payload_json: string;
  state: OutboxState;
  attempts: number | bigint;
  created_at: string;
  updated_at: string;
}

const rowToItem = (row: OutboxRow): OutboxItem => ({
  outboxId: Number(row.outbox_id),
  idempotencyKey: row.idempotency_key,
  kind: row.kind,
  requestKey: row.request_key,
  payload: JSON.parse(row.payload_json) as Record<string, unknown>,
  state: row.state,
  attempts: Number(row.attempts),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export interface EnqueueInput {
  idempotencyKey: string;
  kind: string;
  requestKey: string | null;
  payload: Record<string, unknown>;
}

export function enqueue(db: DatabaseSync, input: EnqueueInput): OutboxItem {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO outbox
       (idempotency_key, kind, request_key, payload_json, state, attempts, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`,
  ).run(
    input.idempotencyKey,
    input.kind,
    input.requestKey,
    JSON.stringify(input.payload),
    now,
    now,
  );
  const row = db
    .prepare("SELECT * FROM outbox WHERE idempotency_key = ?")
    .get(input.idempotencyKey) as OutboxRow | undefined;
  if (!row) throw new Error("outbox insert failed");
  return rowToItem(row);
}

export function getByKey(
  db: DatabaseSync,
  idempotencyKey: string,
): OutboxItem | null {
  const row = db
    .prepare("SELECT * FROM outbox WHERE idempotency_key = ?")
    .get(idempotencyKey) as OutboxRow | undefined;
  return row ? rowToItem(row) : null;
}

export function nextPending(db: DatabaseSync, limit = 10): OutboxItem[] {
  const rows = db
    .prepare(
      "SELECT * FROM outbox WHERE state = 'pending' ORDER BY outbox_id LIMIT ?",
    )
    .all(limit) as unknown as OutboxRow[];
  return rows.map(rowToItem);
}

export function markState(
  db: DatabaseSync,
  outboxId: number,
  state: OutboxState,
): void {
  db.prepare(
    `UPDATE outbox SET state = ?,
       attempts = attempts + CASE WHEN ? = 'sent' THEN 1 ELSE 0 END,
       updated_at = ?
     WHERE outbox_id = ?`,
  ).run(state, state, new Date().toISOString(), outboxId);
}

export function count(db: DatabaseSync, state?: OutboxState): number {
  const row = state
    ? (db
        .prepare("SELECT COUNT(*) AS total FROM outbox WHERE state = ?")
        .get(state) as { total: number | bigint })
    : (db.prepare("SELECT COUNT(*) AS total FROM outbox").get() as {
        total: number | bigint;
      });
  return Number(row.total);
}

export interface RecoveryResult {
  toSend: OutboxItem[];
  unresolved: number;
}

/**
 * 重启恢复：sent 条目说明外部动作可能已执行而回执未到，不能再发；
 * pending 条目可以安全重试。调用方须在事务内运行。
 */
export function recover(db: DatabaseSync): RecoveryResult {
  const sent = db
    .prepare("SELECT COUNT(*) AS total FROM outbox WHERE state = 'sent'")
    .get() as { total: number | bigint };
  const unknown = db
    .prepare("SELECT COUNT(*) AS total FROM outbox WHERE state = 'unknown'")
    .get() as { total: number | bigint };
  db.prepare(
    "UPDATE outbox SET state = 'unknown', updated_at = ? WHERE state = 'sent'",
  ).run(new Date().toISOString());
  return {
    toSend: nextPending(db, 1000),
    // unknown 会跨重启保留；反复恢复也必须继续报告待核实数量。
    unresolved: Number(sent.total) + Number(unknown.total),
  };
}
