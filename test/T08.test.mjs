import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { requestKey } from "../dist/core/validate.js";
import { loadSchema, SCHEMA_VERSION } from "../dist/store/migrations.js";
import { openStore } from "../dist/store/sqlite.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const root = process.env.BOSS_TEST_ROOT
  ? path.resolve(process.env.BOSS_TEST_ROOT)
  : await mkdtemp(path.join(os.tmpdir(), "boss-t08-"));
const dbDir = path.join(root, "store");
await mkdir(dbDir, { recursive: true });
const dbPath = path.join(dbDir, "boss.db");

const ref = {
  projectId: "proj_1",
  runId: "run_1",
  revision: 1,
  nodeId: "cases",
  attemptId: "att_1",
  sessionId: "sess_A",
  kind: "permit",
  connectionEpoch: 1,
  nativeId: "7",
};

const projectEvent = (eventId, text) => ({
  eventId,
  channel: { kind: "project", projectId: "proj_1" },
  time: new Date().toISOString(),
  origin: "user",
  kind: "message",
  payload: { text },
});

test("approve_once_after_restart", () => {
  let store = openStore(dbPath);
  assert.equal(store.schemaVersion, SCHEMA_VERSION);
  assert.equal(store.schemaVersion, 2);

  store.reserveRequest(ref);
  const first = store.decideOnce(ref, { decision: "deny", nativeOptionId: "opt-deny" });
  const second = store.decideOnce(ref, { decision: "deny", nativeOptionId: "opt-deny" });
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.decision, "deny");

  const localDecisions = store.countDecisions(ref);
  const outboxItems = store.countOutbox();
  assert.equal(localDecisions, 1);
  assert.equal(outboxItems, 1);

  // 外部动作已执行、回执尚未记入时进程退出。
  const [item] = store.nextOutbox();
  assert.ok(item);
  store.markOutboxSent(item.outboxId);
  const externalExecutions = 1;
  assert.equal(store.hasSideEffect(`decision:${item.outboxId}`), false);
  store.close();

  // 重启：sent 条目不再重发，保留为待核实；只有 pending 条目可安全重试。
  store = openStore(dbPath);
  const recovery = store.recoverOutbox();
  const replayedUnconfirmedSideEffects = recovery.toSend.filter(
    (pending) => pending.outboxId === item.outboxId,
  ).length;
  assert.equal(replayedUnconfirmedSideEffects, 0);
  assert.equal(recovery.unresolved, 1);
  // 第二次恢复仍必须报告同一条待核实，而不是因为已转 unknown 就归零。
  assert.equal(store.recoverOutbox().unresolved, 1);
  assert.equal(store.countOutbox(), 1);
  assert.equal(store.decideOnce(ref, { decision: "deny" }).created, false);
  assert.equal(store.countDecisions(ref), 1);
  assert.equal(store.countOutbox(), 1);
  assert.equal(externalExecutions, 1);

  // 同一 eventId 重复写入只保留一条；事务回滚不留半条。
  const event1 = store.appendEvent(projectEvent("evt_1", "第一"));
  const duplicate = store.appendEvent(projectEvent("evt_1", "第一"));
  assert.equal(duplicate.seq, event1.seq);
  assert.throws(() =>
    store.transact(() => {
      store.appendEvent(projectEvent("evt_rollback", "不应留下"));
      throw new Error("boom");
    }),
  );
  const seqsBeforeRestart = store
    .readAfter("proj_1", 0)
    .map((event) => event.seq);
  store.close();

  store = openStore(dbPath);
  const seqsAfterRestart = store
    .readAfter("proj_1", 0)
    .map((event) => event.seq);
  assert.deepEqual(seqsAfterRestart, seqsBeforeRestart);
  assert.deepEqual(seqsAfterRestart, [1]);

  // 数据库繁忙：另一个连接持有写事务时，短 busy_timeout 以 busy 报错，
  // 不把未提交的半条状态当作成功。
  const competing = openStore(dbPath, { busyTimeoutMs: 50 });
  assert.throws(
    () =>
      store.transact(() => {
        competing.transact(() => {
          competing.appendEvent(projectEvent("evt_busy", "不应写入"));
        });
      }),
    /busy|locked/i,
  );
  competing.close();

  const actual = {
    localDecisions: store.countDecisions(ref),
    outboxItems: store.countOutbox(),
    replayedUnconfirmedSideEffects,
  };
  assert.deepEqual(actual, {
    localDecisions: 1,
    outboxItems: 1,
    replayedUnconfirmedSideEffects: 0,
  });
  console.log(
    resultLine(
      "approve_once_after_restart",
      {
        localDecisions: 1,
        outboxItems: 1,
        replayedUnconfirmedSideEffects: 0,
      },
      actual,
      {
        schemaVersion: store.schemaVersion,
        unresolvedOutbox: recovery.unresolved,
        cursorOrder: seqsAfterRestart,
      },
    ),
  );
  store.close();
});

test("legacy_v1_upgrade", async () => {
  const legacyPath = path.join(dbDir, "legacy.db");
  await rm(legacyPath, { force: true });
  const legacy = new DatabaseSync(legacyPath);
  const now = new Date().toISOString();
  legacy.exec(`
    CREATE TABLE projects (
      project_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );
    CREATE TABLE requests (
      request_key TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      node_id TEXT NOT NULL,
      attempt_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      connection_epoch INTEGER NOT NULL,
      native_id TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL
    );
    CREATE TABLE decisions (
      request_key TEXT PRIMARY KEY,
      decision TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      decided_at TEXT NOT NULL
    );
    CREATE TABLE outbox (
      outbox_id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      request_key TEXT,
      payload_json TEXT NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    PRAGMA user_version = 1;
  `);
  const legacyRef = {
    ...ref,
    attemptId: "att_legacy",
    sessionId: "sess_legacy",
    nativeId: "11",
  };
  const legacyKey = requestKey(legacyRef);
  legacy
    .prepare("INSERT INTO projects (project_id, created_at) VALUES (?, ?)")
    .run("proj_1", now);
  legacy
    .prepare(
      `INSERT INTO requests
        (request_key, project_id, run_id, revision, node_id, attempt_id,
         session_id, kind, connection_epoch, native_id, state, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
    )
    .run(
      legacyKey,
      legacyRef.projectId,
      legacyRef.runId,
      legacyRef.revision,
      legacyRef.nodeId,
      legacyRef.attemptId,
      legacyRef.sessionId,
      legacyRef.kind,
      legacyRef.connectionEpoch,
      legacyRef.nativeId,
      now,
    );
  legacy
    .prepare(
      `INSERT INTO decisions
        (request_key, decision, payload_json, decided_at)
       VALUES (?, 'deny', ?, ?)`,
    )
    .run(legacyKey, JSON.stringify({ decision: "deny" }), now);
  legacy
    .prepare(
      `INSERT INTO outbox
        (idempotency_key, kind, request_key, payload_json, state, attempts,
         created_at, updated_at)
       VALUES (?, 'decision', ?, ?, 'confirmed', 0, ?, ?)`,
    )
    .run(
      `decision:${legacyKey}:deny`,
      legacyKey,
      JSON.stringify({ legacy: true }),
      now,
      now,
    );
  legacy.close();

  const store = openStore(legacyPath);
  assert.equal(store.schemaVersion, 2);
  const requestColumns = store.db
    .prepare("PRAGMA table_info(requests)")
    .all()
    .map((column) => column.name);
  const decisionColumns = store.db
    .prepare("PRAGMA table_info(decisions)")
    .all()
    .map((column) => column.name);
  assert.ok(requestColumns.includes("decided_at"));
  assert.ok(decisionColumns.includes("outbox_id"));
  // 旧库里已确认投递的决定按 outbox 恢复为 delivered。
  assert.equal(store.getRequestState(legacyRef), "delivered");
  assert.equal(store.countDecisions(legacyRef), 1);
  assert.equal(store.countOutbox(), 1);

  // 迁移后的库可以正常登记和答复新请求。
  const freshRef = {
    ...ref,
    attemptId: "att_after_migration",
    sessionId: "sess_after_migration",
    kind: "ask",
    nativeId: "12",
  };
  store.reserveRequest(freshRef);
  assert.equal(
    store.decideOnce(freshRef, { decision: "answer", text: "迁移后" }).created,
    true,
  );
  const [item] = store.nextOutbox();
  assert.ok(item);
  store.markOutboxSent(item.outboxId);
  store.markOutboxConfirmed(item.outboxId);
  assert.equal(store.getRequestState(freshRef), "delivered");
  store.close();

  // 复开两次，决定、投递与游标数量不重复。
  for (let round = 0; round < 2; round += 1) {
    const reopened = openStore(legacyPath);
    assert.equal(reopened.countDecisions(legacyRef), 1);
    assert.equal(reopened.countDecisions(freshRef), 1);
    assert.equal(reopened.countOutbox(), 2);
    assert.equal(reopened.getRequestState(legacyRef), "delivered");
    reopened.close();
  }
});

test("v1_with_new_columns_upgrades", async () => {
  const currentV1Path = path.join(dbDir, "current-v1.db");
  await rm(currentV1Path, { force: true });
  const db = new DatabaseSync(currentV1Path);
  db.exec(loadSchema(1));
  db.exec("PRAGMA user_version = 1");
  db.close();

  const store = openStore(currentV1Path);
  assert.equal(store.schemaVersion, 2);
  const askRef = {
    ...ref,
    attemptId: "att_v1_new",
    sessionId: "sess_v1_new",
    kind: "ask",
    nativeId: "13",
  };
  store.reserveRequest(askRef);
  assert.equal(
    store.decideOnce(askRef, { decision: "answer", text: "ok" }).created,
    true,
  );
  store.close();
});

test("request_state_and_mismatch", () => {
  const store = openStore(path.join(dbDir, "requests.db"));
  const askRef = {
    ...ref,
    attemptId: "att_2",
    sessionId: "sess_B",
    kind: "ask",
    nativeId: "8",
  };

  // 没有先登记的原请求，不能凭空产生决定。
  assert.throws(
    () => store.decideOnce(askRef, { decision: "answer", text: "A" }),
    (error) => error.code === "ERR_REQUEST_NOT_RESERVED",
  );

  store.reserveRequest(askRef);
  assert.throws(
    () => store.decideOnce(askRef, { decision: "approve" }),
    (error) => error.code === "ERR_DECISION_KIND",
  );
  assert.equal(store.getRequestState(askRef), "open");

  const first = store.decideOnce(askRef, { decision: "answer", text: "A" });
  assert.equal(first.created, true);
  assert.equal(store.getRequestState(askRef), "decided");

  const same = store.decideOnce(askRef, { decision: "answer", text: "A" });
  assert.equal(same.created, false);
  assert.equal(same.mismatch, false);

  const different = store.decideOnce(askRef, {
    decision: "answer",
    text: "B",
  });
  assert.equal(different.created, false);
  assert.equal(different.mismatch, true);
  assert.equal(store.countDecisions(askRef), 1);
  assert.equal(store.countOutbox(), 1);

  const [item] = store.nextOutbox();
  assert.ok(item);
  store.markOutboxSent(item.outboxId);
  store.markOutboxConfirmed(item.outboxId);
  assert.equal(store.getRequestState(askRef), "delivered");

  const permitRef = {
    ...ref,
    attemptId: "att_3",
    sessionId: "sess_C",
    nativeId: "9",
  };
  store.reserveRequest(permitRef);
  assert.throws(
    () => store.decideOnce(permitRef, { decision: "answer", text: "no" }),
    (error) => error.code === "ERR_DECISION_KIND",
  );

  store.close();
});
