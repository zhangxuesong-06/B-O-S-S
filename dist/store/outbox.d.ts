/**
 * 待投递事件（T08）。
 *
 * 先写 pending，再记录 sent；收到回执才 confirmed。重启时 sent 不自动
 * 重发，转为 unknown 等待对账；只有 pending 可以安全重试。
 */
import type { DatabaseSync } from "node:sqlite";
export type OutboxState = "pending" | "sent" | "confirmed" | "unknown" | "failed";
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
export interface EnqueueInput {
    idempotencyKey: string;
    kind: string;
    requestKey: string | null;
    payload: Record<string, unknown>;
}
export declare function enqueue(db: DatabaseSync, input: EnqueueInput): OutboxItem;
export declare function getByKey(db: DatabaseSync, idempotencyKey: string): OutboxItem | null;
export declare function nextPending(db: DatabaseSync, limit?: number): OutboxItem[];
export declare function markState(db: DatabaseSync, outboxId: number, state: OutboxState): void;
export declare function count(db: DatabaseSync, state?: OutboxState): number;
export interface RecoveryResult {
    toSend: OutboxItem[];
    unresolved: number;
}
/**
 * 重启恢复：sent 条目说明外部动作可能已执行而回执未到，不能再发；
 * pending 条目可以安全重试。调用方须在事务内运行。
 */
export declare function recover(db: DatabaseSync): RecoveryResult;
