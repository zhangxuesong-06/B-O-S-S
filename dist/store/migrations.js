/**
 * schema 版本与迁移（T08）。
 *
 * v1 建立项目、配置引用、图版本、运行、节点、尝试、会话、请求、决定、
 * outbox、游标与产物表。迁移在单个事务内完成，失败不留半套表。
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
export const SCHEMA_VERSION = 2;
const schemaCandidates = (version) => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const name = `schema-v${version}.sql`;
    return [
        path.resolve(here, name),
        path.resolve(here, "../../src/store", name),
        path.resolve(process.cwd(), "src/store", name),
    ];
};
export function loadSchema(version = 1) {
    const found = schemaCandidates(version).find((candidate) => {
        try {
            readFileSync(candidate);
            return true;
        }
        catch {
            return false;
        }
    });
    if (!found)
        throw new Error(`schema v${version} not found`);
    return readFileSync(found, "utf8");
}
const currentVersion = (db) => {
    const row = db.prepare("PRAGMA user_version").get();
    return Number(row?.user_version ?? 0);
};
const tableColumns = (db, table) => {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all();
    return new Set(rows.map((row) => row.name));
};
const addColumnIfMissing = (db, table, column, definition) => {
    if (!tableColumns(db, table).has(column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
    }
};
/**
 * v1 曾有两个同版本形态：回修前没有 requests.decided_at 与
 * decisions.outbox_id，回修后已带两列。迁移必须按实际列判断，不能只看
 * user_version。
 */
const upgradeV1ToV2 = (db) => {
    // 先补齐旧库可能缺少的其余表；已有表不会被改动。
    db.exec(loadSchema(1));
    addColumnIfMissing(db, "requests", "decided_at", "decided_at TEXT");
    addColumnIfMissing(db, "decisions", "outbox_id", "outbox_id INTEGER");
    // 已有决定关联到对应投递记录；没有投递记录的保持 decided。
    db.exec(`
    UPDATE decisions
    SET outbox_id = (
      SELECT o.outbox_id FROM outbox o
      WHERE o.request_key = decisions.request_key AND o.kind = 'decision'
      ORDER BY o.outbox_id LIMIT 1
    )
    WHERE outbox_id IS NULL
  `);
    db.exec(`
    UPDATE requests SET state = 'decided'
    WHERE state = 'open'
      AND request_key IN (SELECT request_key FROM decisions)
  `);
    // 已确认投递的决定恢复为 delivered；sent/unknown 仍保持待核实。
    db.exec(`
    UPDATE requests SET state = 'delivered'
    WHERE request_key IN (
      SELECT d.request_key
      FROM decisions d
      JOIN outbox o ON o.outbox_id = d.outbox_id
      WHERE o.state = 'confirmed'
    )
  `);
    db.exec("CREATE INDEX IF NOT EXISTS decisions_outbox ON decisions(outbox_id)");
};
export function migrate(db) {
    let version = currentVersion(db);
    if (version >= SCHEMA_VERSION)
        return;
    if (version < 1) {
        db.exec("BEGIN IMMEDIATE");
        try {
            db.exec(loadSchema(1));
            db.exec("PRAGMA user_version = 1");
            db.exec("COMMIT");
            version = 1;
        }
        catch (error) {
            try {
                db.exec("ROLLBACK");
            }
            catch {
                // 保留原始错误。
            }
            throw error;
        }
    }
    if (version < 2) {
        db.exec("BEGIN IMMEDIATE");
        try {
            upgradeV1ToV2(db);
            db.exec("PRAGMA user_version = 2");
            db.exec("COMMIT");
        }
        catch (error) {
            try {
                db.exec("ROLLBACK");
            }
            catch {
                // 保留原始错误。
            }
            throw error;
        }
    }
}
//# sourceMappingURL=migrations.js.map