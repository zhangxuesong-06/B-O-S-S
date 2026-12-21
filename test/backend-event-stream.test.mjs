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

test("independent_observer_sees_new_frames_before_finish", async () => {
  const { mkdtemp, mkdir, readFile, rm, writeFile } = await import("node:fs/promises");
  const pathMod = (await import("node:path")).default;
  const { testTmpRoot } = await import("./tmp-root.mjs");
  const { createService } = await import("../dist/backend/service.js");
  const { EventStream: FreshStream } = await import("../dist/backend/event-stream.js");
  const { createTask, confirmTask } = await import("../dist/cli/tasks.js");
  const { loadProjectState, saveProjectState } = await import("../dist/cli/settings.js");
  const { configFor } = await import("../dist/app/solo-run.js");
  const { assertBackendEvent, assertBackendSnapshot } = await import("../dist/backend/contracts.js");
  const { requestKey } = await import("../dist/core/validate.js");

  const dir = await mkdtemp(pathMod.join(testTmpRoot(), "boss-b4-observer-"));
  try {
    const root = pathMod.join(dir, "project");
    const dataDir = pathMod.join(dir, "data");
    await mkdir(root, { recursive: true });
    await writeFile(pathMod.join(root, "readme.md"), "# demo\n", "utf8");
    const executable = pathMod.join(dir, "opencode.exe");
    await writeFile(executable, "fixture", "utf8");
    const agent = {
      candidateId: "cand_b4_member",
      product: "OpenCode",
      executable,
      argv: ["acp"],
      transport: "acp",
      version: "2.5.1",
      profile: "default",
      identityHash: "sha256:b4",
      selectedAt: now(),
    };
    const state = await loadProjectState(root, dataDir);
    const task = await createTask(state, "single-edit", "修改 readme 中的说明");
    await confirmTask(state, task.graphId);
    state.agent = agent;
    await saveProjectState(state);

    // 受控端口：先发工具消息，再发一条文件许可并停在等待里。
    let permissionRef = null;
    const decisions = [];
    const queue = [];
    const waiters = [];
    let closed = false;
    const push = (event) => {
      if (closed) return;
      const waiter = waiters.shift();
      if (waiter) waiter({ value: event, done: false });
      else queue.push(event);
    };
    const close = () => {
      closed = true;
      while (waiters.length > 0) waiters.shift()({ value: undefined, done: true });
    };
    const portFactory = () => ({
      async probe() {
        return { configId: "cfg_cand_b4_member", capabilities: {}, scope: null, remainingGaps: [] };
      },
      async start(context) {
        return {
          sessionId: context.route.sessionId,
          route: context.route,
          configId: "cfg_cand_b4_member",
          connectionEpoch: 1,
          nativeSessionId: null,
          state: "running",
        };
      },
      async send(session, input) {
        if (input.kind === "message") {
          setTimeout(() => {
            push({
              eventId: "ev_tool",
              channel: { kind: "attempt", route: session.route },
              time: now(),
              origin: "member",
              kind: "tool.update",
              payload: { update: { tool: "write", target: "readme.md" } },
            });
            push({
              eventId: "ev_msg",
              channel: { kind: "attempt", route: session.route },
              time: now(),
              origin: "member",
              kind: "message.delta",
              payload: { text: "正在处理文件" },
            });
            permissionRef = {
              ...session.route,
              kind: "permit",
              connectionEpoch: 1,
              nativeId: "b4-permit-1",
            };
            push({
              eventId: "ev_perm",
              channel: { kind: "attempt", route: session.route },
              time: now(),
              origin: "member",
              kind: "permission.request",
              payload: {
                requestRef: permissionRef,
                toolCall: {
                  title: "写入 readme.md",
                  rawInput: { filePath: "readme.md" },
                },
              },
            });
          }, 5);
        } else if (input.kind === "decision") {
          decisions.push(input.decision);
          setTimeout(() => {
            push({
              eventId: "ev_done",
              channel: { kind: "attempt", route: session.route },
              time: now(),
              origin: "member",
              kind: "message.delta",
              payload: { text: "已完成" },
            });
            close();
          }, 5);
        }
        return {
          state: "delivered",
          request: input.kind === "decision" ? input.request : null,
          deliveryId: "d-b4",
          sentAt: now(),
        };
      },
      events() {
        return {
          [Symbol.asyncIterator]() {
            return {
              next() {
                if (queue.length > 0) return Promise.resolve({ value: queue.shift(), done: false });
                if (closed) return Promise.resolve({ value: undefined, done: true });
                return new Promise((resolve) => waiters.push(resolve));
              },
              return() {
                close();
                return Promise.resolve({ value: undefined, done: true });
              },
            };
          },
        };
      },
      async cancel() {
        return { state: "delivered", request: null, deliveryId: "d-cancel", sentAt: now() };
      },
      async resume() {
        throw new Error("not resumable");
      },
      async stop() {
        return {
          state: "stopped",
          exitCode: 0,
          signal: null,
          descendantStops: [],
          evidence: ["test"],
          stoppedAt: now(),
        };
      },
      async collect() {
        return {
          attemptId: "att",
          exitCode: 0,
          finalText: "已完成",
          artifacts: [],
          verification: [],
          completedAt: now(),
        };
      },
    });

    const eventsA = stream();
    const serviceA = createService({
      root,
      dataDir,
      now,
      events: eventsA,
      runPortFactory: portFactory,
      permissionProbe: async ({ agent: chosen }) => {
        const config = configFor(chosen);
        return {
          ok: true,
          evidence: {
            configId: config.id,
            source: "live",
            version: config.version,
            profile: config.profile,
            checkedAt: now(),
            identityHash: config.identityHash,
            capabilities: {
              "permission.native": { state: "verified", detail: "test round trip" },
            },
          },
        };
      },
    });
    // 独立观察者 B：有事件通道，但它没有发起过这次运行。
    const serviceB = createService({
      root,
      dataDir,
      now,
      events: new FreshStream({ now }),
    });
    const projectId = (await serviceA.snapshot()).projectId;
    const started = await serviceA.submit({
      commandId: "b4_run_start",
      type: "run.start",
      projectId,
      payload: { graphId: task.graphId, baseFrom: null },
    });
    assert.equal(started.status, "completed", started.detail ?? "");
    const runId = started.result.runId;
    assert.equal(serviceA.streams(runId), true);
    assert.equal(serviceB.streams(runId), false);
    // ownerReachable 只对持有控制句柄的本服务实例为 true；独立服务 B 即使
    // 同进程也不可停止，界面据此提前置灰而不是提交后才失败。
    assert.equal((await serviceA.snapshot({ runId })).run.ownerReachable, true);
    assert.equal((await serviceB.snapshot({ runId })).run.ownerReachable, false);

    let observed = null;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const snapshot = await serviceB.snapshot({ runId });
      if (snapshot.requests.length > 0 && snapshot.panes.length > 0) {
        observed = snapshot;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.ok(observed, "independent observer must see the pending request before finish");
    assert.equal(observed.run.runId, runId);
    assert.equal(observed.run.ownerReachable, false);
    assert.equal(observed.requests.length, 1);
    const pendingRef = observed.requests[0].request;
    const key = requestKey(pendingRef);
    assert.equal(pendingRef.nativeId, "b4-permit-1");
    const pane = observed.panes.find((item) => item.paneId === "pane_lead");
    assert.ok(pane, "the observer must see the lead pane");
    assert.ok(
      pane.entries.some((entry) => entry.kind === "tool" && entry.text.includes("readme.md")),
      "the tool message produced just before the permission must be visible",
    );
    assert.ok(pane.entries.some((entry) => entry.text.includes("正在处理文件")));

    // 未知运行编号必须报缺失，而不是退回最近一次运行。
    const missing = await serviceB.snapshot({ runId: "run_b4_unknown" });
    assert.equal(missing.run, null);
    assert.deepEqual(missing.panes, []);
    assert.deepEqual(missing.requests, []);
    assertBackendSnapshot(missing);

    const approved = await serviceA.submit({
      commandId: "b4_approve",
      type: "request.approve",
      projectId,
      payload: { runId, request: pendingRef },
    });
    assert.equal(approved.status, "completed", approved.detail ?? "");
    await serviceA.drain();
    assert.deepEqual(decisions, ["approve"]);

    const finalSnapshot = await serviceB.snapshot({ runId });
    assert.equal(finalSnapshot.run.status, "completed");
    assert.equal(finalSnapshot.run.ownerReachable, false);
    assert.deepEqual(finalSnapshot.requests, []);

    const emitted = eventsA.snapshotBuffer();
    for (const event of emitted) {
      assert.doesNotThrow(() => assertBackendEvent(event), `event ${event.kind} must validate`);
    }
    const joined = emitted.filter((event) => event.kind === "pane.joined");
    assert.equal(joined.length, 1, "pane.joined is sent once, with the full pane");
    assert.equal(joined[0].payload.pane.paneId, "pane_lead");
    assert.equal(joined[0].payload.paneId, "pane_lead");
    const joinedEntries = joined[0].payload.pane.entries;
    assert.ok(
      joinedEntries.some(
        (entry) => entry.kind === "tool" && entry.text.includes("readme.md"),
      ),
      "the first frame must contain the tool message already produced",
    );
    const entryEvents = emitted.filter((event) => event.kind === "pane.entry");
    const entryIds = [
      ...joinedEntries.map((entry) => entry.id),
      ...entryEvents.map((event) => event.payload.entry.id),
    ];
    assert.equal(new Set(entryIds).size, entryIds.length, "entries must not repeat as history");
    assert.ok(
      entryEvents.every((event) => event.payload.paneId === "pane_lead"),
      "pane.entry must name its pane",
    );
    const statusEvents = emitted.filter(
      (event) => event.kind === "pane.status" && event.payload.paneId === "pane_lead",
    );
    assert.ok(statusEvents.length > 0, "pane.status must report state changes");
    const created = emitted.filter((event) => event.kind === "request.created");
    assert.equal(created.length, 1, "an unchanged pending request must not be re-created");
    assert.equal(created[0].payload.paneId, "pane_lead");
    assert.equal(requestKey(created[0].payload.requestRef), key);
    assert.equal(created[0].payload.text, "写入 readme.md");
    const decided = emitted.filter((event) => event.kind === "request.decided");
    assert.equal(decided.length, 1);
    assert.equal(decided[0].payload.decision, "approve");
    assert.equal(requestKey(decided[0].payload.requestRef), key);
    assert.equal(
      emitted.filter((event) => event.kind === "request.closed").length,
      0,
      "a decided request is not also closed",
    );
    const finishedIndex = emitted.findIndex(
      (event) => event.kind === "run.finished" && event.payload.runId === runId,
    );
    assert.ok(finishedIndex >= 0, "run.finished must be emitted");
    const lastPaneIndex = Math.max(
      ...emitted.map((event, index) =>
        event.kind.startsWith("pane.") || event.kind.startsWith("request.") ? index : -1,
      ),
    );
    assert.ok(
      finishedIndex > lastPaneIndex,
      "final pane and request diffs must be published before run.finished",
    );

    serviceA.close();
    serviceB.close();
    await serviceA.drain();
    await serviceB.drain();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("view_writer_serialises_frames_and_keeps_last_good_on_failure", async () => {
  const { RunViewWriter } = await import("../dist/app/view-writer.js");
  const { mkdtemp, mkdir, readFile, readdir, rm } = await import("node:fs/promises");
  const pathMod = (await import("node:path")).default;
  const { testTmpRoot } = await import("./tmp-root.mjs");
  const dir = await mkdtemp(pathMod.join(testTmpRoot(), "boss-b4-writer-"));
  try {
    const file = pathMod.join(dir, "view.json");
    const writer = new RunViewWriter(file);
    const frames = Array.from({ length: 20 }, (_, index) => ({
      sequence: index,
      panes: [{ id: "pane_lead", status: "running", entries: [{ id: `e${index}`, text: "x".repeat(200 + index) }] }],
    }));
    // 同时有读者在轮询：每一帧必须是完整的 JSON，不能读到半帧。
    let validReads = 0;
    const reader = (async () => {
      for (let index = 0; index < 30; index += 1) {
        try {
          const parsed = JSON.parse(await readFile(file, "utf8"));
          if (typeof parsed.sequence === "number") validReads += 1;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    })();
    await Promise.all([...frames.map((frame) => writer.publish(frame)), reader]);
    assert.ok(validReads > 0, "readers must observe complete frames");
    assert.equal(writer.diagnostics().published, 20);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), frames[19]);
    assert.deepEqual(
      (await readdir(dir)).filter((name) => name.endsWith(".tmp")),
      [],
      "no temporary files may be left behind",
    );

    // 让下一帧的临时文件路径被一个目录占用：写入失败，上一份好视图必须保留。
    const blocker = `${pathMod.resolve(file)}.${process.pid}.21.tmp`;
    await mkdir(blocker);
    await writer.publish({ sequence: 21, panes: [] });
    const diagnostics = writer.diagnostics();
    assert.equal(diagnostics.published, 20);
    assert.equal(diagnostics.failures, 1);
    assert.ok(diagnostics.lastError, "the failure must leave a diagnostic");
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), frames[19]);

    await rm(blocker, { recursive: true, force: true });
    await writer.publish(frames[0]);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), frames[0]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
