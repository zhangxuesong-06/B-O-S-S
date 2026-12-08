import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  resetDaemonRegistry,
  startDaemon,
} from "../dist/daemon/main.js";
import { stopManaged } from "../dist/host/windows.js";
import { nextEvent } from "./fixtures/fake-jsonrpc.mjs";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const root = process.env.BOSS_TEST_ROOT
  ? path.resolve(process.env.BOSS_TEST_ROOT)
  : await mkdtemp(path.join(os.tmpdir(), "boss-t11-"));
const dataDir = path.join(root, "daemon");
await mkdir(dataDir, { recursive: true });

const event = (eventId, text) => ({
  eventId,
  projectId: "proj_1",
  time: new Date().toISOString(),
  origin: "user",
  kind: "message",
  payload: { text },
});

test("launcher_exits_first", async () => {
  resetDaemonRegistry();
  const first = await startDaemon(dataDir, { transport: "memory" });
  const second = await startDaemon(dataDir, { transport: "memory" });
  const secondDaemonCreated = second.created;
  assert.equal(secondDaemonCreated, false);
  assert.equal(second.instanceId, first.instanceId);

  const admin = await first.connect("proj_1", 0, {
    role: "admin",
    token: first.authToken,
  });
  const reader = await first.connect("proj_1", 0, {
    role: "frontend",
    token: first.authToken,
  });
  const firstEvent = first.publish(event("evt_1", "第一"));
  const [adminFirst, readerFirst] = await Promise.all([
    nextEvent(admin.events, "admin first"),
    nextEvent(reader.events, "reader first"),
  ]);
  assert.equal(firstEvent.seq, 1);
  assert.equal(adminFirst.eventId, "evt_1");
  assert.equal(readerFirst.eventId, "evt_1");

  // 断开后用 afterSeq=1 重连，只补后续事件，不重复旧事件。
  admin.disconnect();
  const adminAgain = await first.connect("proj_1", 1, {
    role: "admin",
    token: first.authToken,
  });
  first.publish(event("evt_2", "第二"));
  const resumed = await nextEvent(adminAgain.events, "admin resumed");
  assert.equal(resumed.eventId, "evt_2");
  const duplicateVisibleEvents = [resumed].filter(
    (candidate) => candidate.eventId === firstEvent.eventId,
  ).length;
  assert.equal(duplicateVisibleEvents, 0);

  // attempt 通道不能发管理命令；frontend 也不能冒充 attempt。
  const attempt = await first.connect("proj_1", 0, {
    role: "attempt",
    token: first.authToken,
  });
  const deniedAdmin = await attempt.admin("stop-run");
  assert.equal(deniedAdmin.ok, false);
  assert.equal(deniedAdmin.code, "ERR_FORBIDDEN");
  const deniedAttempt = await reader.sendAttempt(event("evt_forged", "伪造"));
  assert.equal(deniedAttempt.ok, false);
  assert.equal(deniedAttempt.code, "ERR_FORBIDDEN");

  // 父进程已退出但后代仍活，不能报 stopped；后代退出后再次停止才成立。
  let descendantAlive = true;
  const fakeHandle = {
    pid: 424242,
    jobId: null,
    exited: Promise.resolve({ exitCode: 0, signal: null }),
    async stop() {
      return {
        state: descendantAlive ? "unconfirmed" : "stopped",
        exitCode: null,
        signal: null,
        descendantStops: [],
        evidence: ["fake launcher with descendant"],
        stoppedAt: new Date().toISOString(),
      };
    },
  };
  const firstStop = await stopManaged(fakeHandle);
  const orphanStillAliveMeansStopped = firstStop.state === "stopped";
  assert.equal(orphanStillAliveMeansStopped, false);
  descendantAlive = false;
  assert.equal((await stopManaged(fakeHandle)).state, "stopped");

  const actual = {
    orphanStillAliveMeansStopped,
    secondDaemonCreated,
    duplicateVisibleEvents,
  };
  assert.deepEqual(actual, {
    orphanStillAliveMeansStopped: false,
    secondDaemonCreated: false,
    duplicateVisibleEvents: 0,
  });

  attempt.disconnect();
  adminAgain.disconnect();
  reader.disconnect();
  first.close();
  resetDaemonRegistry();

  console.log(
    resultLine(
      "launcher_exits_first",
      {
        orphanStillAliveMeansStopped: false,
        secondDaemonCreated: false,
        duplicateVisibleEvents: 0,
      },
      actual,
      {
        instanceId: first.instanceId,
        firstSeq: firstEvent.seq,
        resumedSeq: resumed.seq,
        deniedAdmin: deniedAdmin.code,
      },
    ),
  );
});
