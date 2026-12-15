/**
 * 事件持久化与重启续接（Task 3 剩余）。
 *
 * 没有日志时事件流只在内存里：重启后序号从 0 重来、旧事件丢失，客户端带着
 * 一个 `afterSeq` 重连会读到另一条时间线。这里钉住：从日志恢复、序号续接、
 * 半截行容错、以及经 `createService` 的接线。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { appendFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { EventLog, EventStream, runEvent } from "../dist/backend/event-stream.js";

const now = () => "2026-12-15T10:00:00.000Z";

test("a_stream_restores_its_sequence_from_the_log", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-evtlog-"));
  try {
    const file = path.join(dir, "events.jsonl");
    const first = new EventStream({ log: new EventLog(file), now, eventId: () => "e1" });
    first.appendOne(runEvent("run.started", "proj_1", { runId: "run_1" }));
    first.appendOne(runEvent("run.status", "proj_1", { runId: "run_1", status: "running" }));
    assert.equal(first.lastSeq, 2);

    // 模拟重启：新的事件流挂同一个日志。
    const second = new EventStream({ log: new EventLog(file), now });
    assert.equal(second.lastSeq, 2, "the sequence must continue, not restart from zero");
    assert.deepEqual(second.readAfter(0).events.map((event) => event.seq), [1, 2]);

    // 续接后新事件的序号接着走。
    const next = second.appendOne(runEvent("run.finished", "proj_1", { runId: "run_1", status: "completed" }));
    assert.equal(next.seq, 3);

    // 再重启一次看第三条在不在。
    const third = new EventStream({ log: new EventLog(file), now });
    assert.equal(third.lastSeq, 3);
    assert.deepEqual(third.readAfter(2).events.map((event) => event.kind), ["run.finished"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a_half_written_trailing_line_is_skipped_not_fatal", async () => {
  // 崩溃时最后一行可能只写了一半。跳过它，前面的事件仍然有效。
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-evtlog2-"));
  try {
    const file = path.join(dir, "events.jsonl");
    const first = new EventStream({ log: new EventLog(file), now });
    first.appendOne(runEvent("run.started", "proj_1", { runId: "run_1" }));
    await appendFile(file, '{"eventId":"broken","seq":2,"kind":"run.st', "utf8");

    const restored = new EventStream({ log: new EventLog(file), now });
    assert.equal(restored.lastSeq, 1);
    assert.equal(restored.readAfter(0).events.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("create_service_with_an_event_log_path_continues_after_restart", async () => {
  const { createService } = await import("../dist/backend/service.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-evtlog3-"));
  try {
    const root = path.join(dir, "proj");
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
    const logPath = path.join(dir, "events.jsonl");

    const first = createService({ root, dataDir: path.join(dir, "data"), eventLogPath: logPath, now });
    const snapshot = await first.snapshot();
    const projectId = snapshot.projectId;
    const created = await first.submit({
      commandId: "c_create",
      type: "task.create",
      projectId,
      payload: { template: "single-edit", goal: "改一处" },
    });
    const graphId = created.result.task.graphId;
    await first.submit({
      commandId: "c_confirm",
      type: "task.confirm",
      projectId,
      payload: { graphId, revision: created.result.task.revision },
    });
    const started = await first.submit({
      commandId: "c_run",
      type: "run.start",
      projectId,
      payload: { graphId, baseFrom: null },
    });
    await first.drain();
    const seqBefore = first.events.lastSeq;
    assert.ok(seqBefore > 0, "the run should have emitted events");
    first.close();

    // 重启：新服务、同一日志文件。
    const second = createService({ root, dataDir: path.join(dir, "data"), eventLogPath: logPath, now });
    assert.equal(second.events.lastSeq, seqBefore, "lastSeq must survive the restart");

    // 快照的 lastSeq 与流一致（客户端从它续订）。
    const after = await second.snapshot();
    assert.equal(after.lastSeq, seqBefore);

    // 重启前的订阅者仍能补读到事件。
    const replay = second.subscribe(0, started.result.runId);
    const iterator = replay[Symbol.asyncIterator]();
    const firstEvent = await iterator.next();
    assert.equal(firstEvent.value.kind, "run.started");
    await iterator.return();
    second.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
