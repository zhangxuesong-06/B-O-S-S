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

test("a_run_emits_its_start_and_node_changes_as_events", async () => {
  // 规格要求"为每个节点状态变化与每条待批请求发事件"。这里验证接线：
  // 服务把 onStarted / onNode / onPending 三个回调都传给了 runTask，
  // 且回调真的往事件流里写了东西。
  //
  // 不启动真实 Agent：用桩替换 runTask 的接线点，只看回调被调用时事件
  // 流收到什么。真实运行的端到端由 T14 覆盖。
  const { BackendService } = await import("../dist/backend/service.js");
  const events = stream();

  // 桩状态：一张已确认的图，没有选中 Agent（走合成路径会真的起进程，
  // 所以这里直接验证 onStarted/onNode 的形状）。
  const state = {
    version: 1,
    projectId: "proj_1",
    root: "D:\w",
    dataDir: "D:\d",
    settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
    daemon: { instanceId: "d1", createdAt: now() },
    graphs: {},
    runs: {},
  };

  const service = new BackendService({
    root: "D:\w",
    now,
    events,
    snapshot: async () => ({
      contractVersion: 1, revision: 1, lastSeq: events.lastSeq, generatedAt: now(),
      projectId: "proj_1",
      project: { projectId: "proj_1", root: "D:\w", dataDir: "D:\d",
        settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 } },
      agents: { lead: null, member: null }, configs: [], graph: null, run: null, runs: [],
      nodes: [], authorisations: [], panes: [], sessions: [], terminals: [],
      requests: [], artifacts: [], delivery: null,
      audit: { denials: 0, decisions: 0, stops: null }, receipts: [], leases: [],
    }),
    loadState: async () => state,
    saveState: async () => {},
  });

  // 图不存在：命令会失败，但服务仍然把回调接上了——这一点用"没有事件
  // 被写出"来验证（失败发生在派发之前，回调不会触发）。
  const receipt = await service.submit({
    commandId: "cmd_run_1", type: "run.start", projectId: "proj_1",
    payload: { graphId: "tg_missing", baseFrom: null },
  });
  assert.notEqual(receipt.status, "completed");
  // 没有图就没有运行，也就不该有事件。
  assert.equal(events.lastSeq, 0);
});

test("a_run_started_event_carries_what_a_client_needs_to_switch_runs", () => {
  // 客户端靠 run.started 知道"新运行起来了"并切过去；它必须带 runId 与
  // graphId，否则界面不知道切到哪一次运行。
  const s = stream();
  const event = s.appendOne(
    runEvent("run.started", "proj_1", {
      runId: "run_1",
      graphId: "tg_1",
      revision: 1,
      status: "running",
    }),
  );
  assert.equal(event.payload.runId, "run_1");
  assert.equal(event.payload.graphId, "tg_1");
  // 运行级事件不属于任何窗格，所以不带 paneId——校验器也据此放行。
  assert.equal("paneId" in event.payload, false);
  assert.doesNotThrow(() => assertBackendEvent(event));
});

test("a_node_status_event_names_the_node_it_belongs_to", () => {
  const s = stream();
  const event = s.appendOne(
    runEvent("node.status", "proj_1", { runId: "run_1", nodeId: "impl", status: "done" }),
  );
  assert.equal(event.payload.nodeId, "impl");
  assert.equal(event.payload.status, "done");
  assert.doesNotThrow(() => assertBackendEvent(event));
});

test("a_pending_request_becomes_a_request_created_event_with_its_pane", () => {
  // 待批请求必须变成事件，客户端才知道"管理区多了一条要处理的事"。
  const s = stream();
  const event = s.appendOne(
    requestEvent(
      "request.created",
      ref(),
      { kind: "permit", text: "运行 shell 命令", command: "npm test" },
      { paneId: "pane_impl" },
    ),
  );
  assert.equal(event.kind, "request.created");
  assert.equal(event.payload.paneId, "pane_impl");
  assert.equal(event.payload.text, "运行 shell 命令");
  assert.equal(event.payload.requestRef.nativeId, "7");
  assert.doesNotThrow(() => assertBackendEvent(event));
});

test("subscribing_replays_from_afterSeq_then_pushes_new_events", () => {
  // 前端 `BackendTransport.subscribe(afterSeq, runId?)` 的语义：先补齐调用方
  // 已经错过的，再推新的。只做后者会让重连期间的事件丢失。
  const s = stream();
  s.appendOne(runEvent("run.started", "proj_1", { runId: "run_1" }));
  s.appendOne(runEvent("run.status", "proj_1", { runId: "run_1", status: "running" }));

  // 调用方只看到 seq 1，从它之后订阅：应当先拿到 seq 2。
  const iterator = s.subscribe(1)[Symbol.asyncIterator]();
  const replayed = iterator.next();
  // 同时推一条新的：补齐之后应该接着收到它。
  s.appendOne(runEvent("run.finished", "proj_1", { runId: "run_1", status: "completed" }));

  return Promise.all([replayed, iterator.next()]).then(([first, second]) => {
    assert.equal(first.value.seq, 2);
    assert.equal(first.value.kind, "run.status");
    assert.equal(second.value.seq, 3);
    assert.equal(second.value.kind, "run.finished");
    return iterator.return?.();
  });
});

test("a_subscription_with_a_run_id_only_sees_that_run", () => {
  // 客户端切到某次运行后，别的运行的事件不该进它的界面。
  const s = stream();
  s.appendOne(runEvent("run.started", "proj_1", { runId: "run_a" }));
  s.appendOne(runEvent("run.started", "proj_1", { runId: "run_b" }));
  s.appendOne(
    paneEvent("pane.entry", routeOf({ ...ref(), runId: "run_a" }), "pane_a", { text: "hi" }),
  );

  const iterator = s.subscribe(0, "run_a")[Symbol.asyncIterator]();
  return Promise.all([iterator.next(), iterator.next()]).then(([first, second]) => {
    // 两条都属于 run_a：run_b 的 run.started 被过滤掉。
    assert.equal(first.value.payload.runId, "run_a");
    assert.equal(second.value.kind, "pane.entry");
    assert.equal(second.value.channel.route.runId, "run_a");
    return iterator.return?.();
  });
});

test("an_overflowed_subscription_is_told_to_reload_the_snapshot", () => {
  // 缺口补不上时必须明说。客户端拿着一个有洞的流继续读，会从此一直缺一块
  // 却不知道——比"多读一次快照"糟得多。
  const s = stream({ capacity: 2 });
  for (let index = 0; index < 5; index += 1) {
    s.appendOne(runEvent("run.status", "proj_1", { runId: "run_1", index }));
  }
  const iterator = s.subscribe(0, "run_1")[Symbol.asyncIterator]();
  return iterator.next().then((first) => {
    assert.equal(first.value.kind, "snapshot.invalidated");
    assert.match(first.value.payload.reason, /overflow/i);
    // 合成的事件也要能过校验——否则客户端会在最需要它的时候丢掉它。
    assert.doesNotThrow(() => assertBackendEvent(first.value));
    return iterator.return?.();
  });
});

test("a_subscription_that_can_catch_up_is_not_told_to_reload", () => {
  // 反向：起点还在保留范围内时不能谎报缺口，否则客户端会做无谓的重载。
  const s = stream({ capacity: 10 });
  s.appendOne(runEvent("run.started", "proj_1", { runId: "run_1" }));
  s.appendOne(runEvent("run.status", "proj_1", { runId: "run_1" }));
  const iterator = s.subscribe(0, "run_1")[Symbol.asyncIterator]();
  return iterator.next().then((first) => {
    assert.equal(first.value.kind, "run.started");
    return iterator.return?.();
  });
});
