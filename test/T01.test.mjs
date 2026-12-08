import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ContractError,
  NdjsonFramer,
  assertEnvelope,
  requestKey,
} from "../dist/core/validate.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const timeout = (ms, label) =>
  new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout: ${label}`)), ms);
    timer.unref?.();
  });

const waitForFile = async (file, ms) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (existsSync(file)) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
};

test("route_required", () => {
  const now = new Date().toISOString();

  // 尚无运行的首条项目消息：只有 projectId，不伪造 runId。
  const projectEvent = assertEnvelope({
    eventId: "evt_project_1",
    channel: { kind: "project", projectId: "proj_1" },
    seq: 1,
    time: now,
    origin: "user",
    kind: "message",
    payload: { text: "给这个项目增加 CSV 导出" },
  });
  const projectMessageSaved =
    projectEvent.channel.kind === "project" &&
    projectEvent.channel.projectId === "proj_1" &&
    !("runId" in projectEvent.channel);

  // 缺少 attemptId 的许可事件必须被拒绝：路由没有完整到可绑定原调用。
  let missingAttemptRejected = false;
  try {
    assertEnvelope({
      eventId: "evt_permit_missing_attempt",
      channel: {
        kind: "attempt",
        route: {
          projectId: "proj_1",
          runId: "run_1",
          revision: 1,
          nodeId: "cases",
          sessionId: "sess_B",
        },
      },
      seq: 2,
      time: now,
      origin: "member",
      kind: "permission.request",
      payload: {
        requestRef: {
          projectId: "proj_1",
          runId: "run_1",
          revision: 1,
          nodeId: "cases",
          sessionId: "sess_B",
          kind: "permit",
          connectionEpoch: 1,
          nativeId: "7",
        },
      },
    });
  } catch (error) {
    missingAttemptRejected =
      error instanceof ContractError &&
      error.code === "ERR_REQUIRED_FIELD" &&
      error.path.includes("attemptId");
  }
  assert.equal(missingAttemptRejected, true);

  // 两条连接上的原生请求号都为 7，但会话不同，引用必须可区分。
  const refFor = (sessionId) => ({
    projectId: "proj_1",
    runId: "run_1",
    revision: 1,
    nodeId: "cases",
    attemptId: "att_1",
    sessionId,
    kind: "permit",
    connectionEpoch: 1,
    nativeId: "7",
  });
  const keys = new Set([requestKey(refFor("sess_A")), requestKey(refFor("sess_B"))]);
  assert.equal(keys.size, 2);
  const distinctRequestKeys = keys.size;

  // 同一 UTF-8 消息分两块写入（切在“甲”的字节中间），只产生一个事件。
  const raw =
    JSON.stringify({
      eventId: "evt_split",
      channel: { kind: "project", projectId: "proj_1" },
      seq: 2,
      time: now,
      origin: "user",
      kind: "message",
      payload: { text: "姓名,备注\n王明,\"甲,乙\"\n李华,\n" },
    }) + "\n";
  const bytes = Buffer.from(raw, "utf8");
  const splitAt = bytes.indexOf(Buffer.from("甲", "utf8")) + 1;
  assert.ok(splitAt > 1 && splitAt < bytes.length);
  const decoded = [];
  const framer = new NdjsonFramer((value) => decoded.push(value));
  framer.push(bytes.subarray(0, splitAt));
  framer.push(bytes.subarray(splitAt));
  framer.end();
  assert.equal(decoded.length, 1);
  assert.equal(
    decoded[0].payload.text,
    "姓名,备注\n王明,\"甲,乙\"\n李华,\n",
  );

  const actual = {
    projectMessageSaved,
    missingAttemptRejected,
    distinctRequestKeys,
  };
  assert.deepEqual(actual, {
    projectMessageSaved: true,
    missingAttemptRejected: true,
    distinctRequestKeys: 2,
  });
  console.log(
    resultLine(
      "route_required",
      {
        projectMessageSaved: true,
        missingAttemptRejected: true,
        distinctRequestKeys: 2,
      },
      actual,
      { decodedEvents: decoded.length },
    ),
  );
});

test("scripted_agent_lifecycle", async (t) => {
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT)
    : await mkdtemp(path.join(os.tmpdir(), "boss-t01-"));
  const fixtureDir = path.join(root, "fixture-agent");
  await mkdir(fixtureDir, { recursive: true });
  const marker = path.join(fixtureDir, "child-marker.txt");
  const fixture = path.resolve("test/fixtures/scripted-agent.mjs");

  const child = spawn(
    process.execPath,
    [fixture, "--child-marker", marker, "--native-id", "7"],
    { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });

  const events = [];
  let resolveRequest;
  const requestSeen = new Promise((resolve) => {
    resolveRequest = resolve;
  });
  const framer = new NdjsonFramer((value) => {
    events.push(value);
    if (value.type === "request") resolveRequest(value);
  });
  let stderr = "";
  child.stdout.on("data", (chunk) => framer.push(chunk));
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });
  const closed = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal }));
  });

  await Promise.race([requestSeen, timeout(5000, "scripted agent request")]);
  child.stdin.write(
    JSON.stringify({ type: "answer", nativeId: "7", text: "保留末尾换行" }) + "\n",
  );

  const { code } = await Promise.race([closed, timeout(5000, "scripted agent exit")]);
  framer.end();
  assert.equal(code, 0, `fixture stderr: ${stderr}`);

  const types = events.map((event) => event.type);
  assert.deepEqual(types.slice(0, 4), ["body", "body", "request", "child"]);
  assert.ok(types.includes("final"));
  assert.equal(
    events.filter((event) => event.source === "fixture").length,
    events.length,
  );
  const childEvent = events.find((event) => event.type === "child");
  assert.ok(Number.isInteger(childEvent.pid) && childEvent.pid > 0);
  const childObserved = await waitForFile(marker, 5000);
  assert.equal(childObserved, true);
  assert.equal(await readFile(marker, "utf8"), "child-observed");

  const actual = {
    source: "fixture",
    bodyFragments: types.filter((type) => type === "body").length,
    requestRaised: types.includes("request"),
    exitCode: code,
    childObserved,
  };
  assert.deepEqual(actual, {
    source: "fixture",
    bodyFragments: 2,
    requestRaised: true,
    exitCode: 0,
    childObserved: true,
  });
  console.log(
    resultLine(
      "scripted_agent_lifecycle",
      {
        source: "fixture",
        bodyFragments: 2,
        requestRaised: true,
        exitCode: 0,
        childObserved: true,
      },
      actual,
    ),
  );
});

test("wire_errors_are_explicit", () => {
  // BOM 允许出现在首个分片；坏 JSON 以契约错误返回，而不是静默丢弃。
  const values = [];
  const framer = new NdjsonFramer((value) => values.push(value));
  framer.push(Buffer.from("\uFEFF", "utf8"));
  framer.push(Buffer.from('{"ok":true}\n', "utf8"));
  framer.end();
  assert.deepEqual(values, [{ ok: true }]);

  const broken = new NdjsonFramer(() => {});
  assert.throws(
    () => broken.push(Buffer.from("{not json}\n", "utf8")),
    (error) =>
      error instanceof ContractError &&
      error.code === "ERR_EVENT_JSON" &&
      error.path === "line 1",
  );
});
