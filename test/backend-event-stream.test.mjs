/**
 * 事件流（Task 3）。
 *
 * 关键性质：序号连续无空洞、请求引用只在 payload.requestRef、未知种类被拒、
 * 缓冲溢出后不假装事件完整、重复 eventId 只算一次。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { EventStream, paneEvent, requestEvent, runEvent, routeOf } from "../dist/backend/event-stream.js";
import { assertBackendEvent } from "../dist/backend/contracts.js";

const now = () => "2026-12-09T10:00:00.000Z";

const ref = (overrides = {}) => ({
  projectId: "proj_1",
  runId: "run_1",
  revision: 1,
  nodeId: "impl",
  attemptId: "att_impl_1",
  sessionId: "sess_impl_1",
  kind: "permit",
  connectionEpoch: 1,
  nativeId: "7",
  ...overrides,
});

let counter = 0;
const stream = (options = {}) =>
  new EventStream({ now, eventId: () => `evt_${++counter}`, ...options });

test("sequence_numbers_are_contiguous_from_one", () => {
  // 客户端靠连续性判断有没有漏事件。空洞会让它以为收全了。
  const s = stream();
  s.append([
    runEvent("run.started", "proj_1", { runId: "run_1" }),
    runEvent("run.status", "proj_1", { runId: "run_1", status: "running" }),
  ]);
  s.appendOne(paneEvent("pane.entry", routeOf(ref()), "pane_impl", { text: "hi" }));

  const { events } = s.readAfter(0);
  assert.deepEqual(events.map((event) => event.seq), [1, 2, 3]);
  assert.equal(s.lastSeq, 3);
});

test("every_event_passes_the_contract_validator", () => {
  // 发出去的事件必须能过 assertBackendEvent，否则前端要么丢弃要么报错。
  const s = stream();
  s.appendOne(runEvent("run.started", "proj_1", { runId: "run_1" }));
  s.appendOne(paneEvent("pane.status", routeOf(ref()), "pane_impl", { status: "running" }));
  s.appendOne(requestEvent("request.created", ref(), { kind: "permit", text: "运行 shell 命令" }, { paneId: "pane_impl" }));

  for (const event of s.snapshotBuffer()) {
    assert.doesNotThrow(() => assertBackendEvent(event), `event ${event.kind} should validate`);
  }
});

test("a_request_event_carries_its_ref_on_payload_requestRef_only", () => {
  const s = stream();
  const event = s.appendOne(
    requestEvent("request.created", ref(), { kind: "permit", text: "写文件" }, { paneId: "pane_impl" }),
  );
  // 唯一字段名。前端读 payload.request 会静默丢掉每条请求。
  assert.equal(event.payload.requestRef.nativeId, "7");
  assert.equal("request" in event.payload, false);
  // 通道路由与引用逐字段一致——校验器会核对。
  assert.deepEqual(event.channel.route, routeOf(ref()));
});

test("a_terminal_source_event_cannot_carry_a_request", () => {
  // 终端画面文字不能伪装成许可；无法解析的提示只体现为人工接管状态。
  const s = stream();
  const event = s.appendOne(
    requestEvent("request.created", ref(), { kind: "permit" }, { paneId: "pane_impl", source: "terminal" }),
  );
  assert.throws(() => assertBackendEvent(event), (error) => error.code === "ERR_PANE_SOURCE");
});

test("reading_after_a_seq_returns_only_what_came_later", () => {
  const s = stream();
  s.appendOne(runEvent("run.started", "proj_1", { runId: "run_1" }));
  s.appendOne(runEvent("run.status", "proj_1", { status: "running" }));
  s.appendOne(runEvent("run.finished", "proj_1", { status: "completed" }));

  // 客户端已经收到 2，只要 3。
  const { events, complete } = s.readAfter(2);
  assert.equal(complete, true);
  assert.deepEqual(events.map((event) => event.seq), [3]);
  // 从 0 读回全部。
  assert.equal(s.readAfter(0).events.length, 3);
  // 读到最后之后没有新东西。
  assert.deepEqual(s.readAfter(3).events, []);
});

test("a_duplicate_eventId_is_counted_once", () => {
  // 重连补读与网络重传会让同一条到达两次；按到达次数累加的客户端会多算。
  const s = stream();
  const first = s.appendOne(runEvent("run.started", "proj_1", { runId: "run_1" }));
  const duplicate = { ...first, seq: 99 };
  const deduped = EventStream.dedupe([first, duplicate, { ...first, eventId: "evt_other" }]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].eventId, first.eventId);
});

test("an_overflowed_buffer_says_the_replay_is_incomplete", () => {
  // 慢客户端不能把内存吃光，也不能被静默丢事件——丢了它会带着错误的
  // "最后序号"继续读，从此一直缺一块。
  const s = stream({ capacity: 3 });
  for (let index = 0; index < 6; index += 1) {
    s.appendOne(runEvent("run.status", "proj_1", { index }));
  }
  assert.equal(s.overflowed, true);
  assert.equal(s.lastSeq, 6);
  // 缓冲里只剩最后 3 条。
  assert.deepEqual(s.snapshotBuffer().map((event) => event.seq), [4, 5, 6]);

  // 请求从头补读：中间那段已经没了，必须说不完整。
  const fromStart = s.readAfter(0);
  assert.equal(fromStart.complete, false);
  // 请求最近的起点：还接得上。
  assert.equal(s.readAfter(3).complete, true);
});

test("a_buffer_that_never_overflowed_always_replays_completely", () => {
  const s = stream({ capacity: 10 });
  s.appendOne(runEvent("run.started", "proj_1", {}));
  const { complete } = s.readAfter(0);
  assert.equal(complete, true);
  assert.equal(s.overflowed, false);
});

test("the_last_seq_matches_what_the_snapshot_reports", () => {
  // 快照的 lastSeq 是客户端订阅的起点；它必须等于流里真实的最大序号，
  // 否则客户端会重复读或漏读。
  const s = stream();
  assert.equal(s.lastSeq, 0);
  s.appendOne(runEvent("run.started", "proj_1", {}));
  s.appendOne(runEvent("run.status", "proj_1", {}));
  assert.equal(s.lastSeq, 2);
});

test("an_unknown_event_kind_is_refused_at_validation_not_silently_dropped", () => {
  // 前端遇到不认识的种类会丢弃。后端能发出去却不报错，那条事件就等于
  // 从未发生——比发错更糟。
  const bad = {
    eventId: "evt_bad",
    channel: { kind: "project", projectId: "proj_1" },
    seq: 1,
    time: now(),
    origin: "host",
    kind: "pane.exploded",
    payload: {},
    source: "backend",
  };
  assert.throws(() => assertBackendEvent(bad), (error) => error.code === "ERR_TYPE" && error.path === "kind");
});
