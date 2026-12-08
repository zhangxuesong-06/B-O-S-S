/**
 * SQLite 持久化（T08）。
 *
 * 唯一写入方使用同步事务；事件按项目分配单调 seq；请求决定按完整
 * RequestRef 幂等；外部动作先入 outbox，收到回执才确认。
 */
import { DatabaseSync } from "node:sqlite";
import type { PublicEvent, RequestRef } from "../core/contracts.js";
import * as outbox from "./outbox.js";
export declare class StoreError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
export type AppendEventInput = Omit<PublicEvent, "seq"> & {
    seq?: number;
};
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
declare class SqliteStore {
    #private;
    readonly db: DatabaseSync;
    readonly schemaVersion = 2;
    constructor(db: DatabaseSync);
    transact<T>(fn: () => T): T;
    appendEvent(event: AppendEventInput): PublicEvent;
    readAfter(projectId: string, seq: number): PublicEvent[];
    reserveRequest(ref: RequestRef): ReserveResult;
    decideOnce(ref: RequestRef, input: DecisionInput): DecisionResult;
    getRequestState(ref: RequestRef): string | null;
    countDecisions(ref: RequestRef): number;
    countOutbox(state?: outbox.OutboxState): number;
    nextOutbox(limit?: number): outbox.OutboxItem[];
    markOutboxSent(outboxId: number): void;
    markOutboxConfirmed(outboxId: number): void;
    recoverOutbox(): outbox.RecoveryResult;
    hasSideEffect(idempotencyKey: string): boolean;
    recordSideEffect(idempotencyKey: string, state: "confirmed" | "unknown", result: Record<string, unknown> | null): boolean;
    close(): void;
}
export type Store = SqliteStore;
export interface OpenStoreOptions {
    /** 默认 5000ms；测试可缩短以模拟数据库繁忙。 */
    busyTimeoutMs?: number;
}
export declare function openStore(dbPath: string, options?: OpenStoreOptions): Store;
export {};
