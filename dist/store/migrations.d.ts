/**
 * schema 版本与迁移（T08）。
 *
 * v1 建立项目、配置引用、图版本、运行、节点、尝试、会话、请求、决定、
 * outbox、游标与产物表。迁移在单个事务内完成，失败不留半套表。
 */
import type { DatabaseSync } from "node:sqlite";
export declare const SCHEMA_VERSION = 2;
export declare function loadSchema(version?: number): string;
export declare function migrate(db: DatabaseSync): void;
