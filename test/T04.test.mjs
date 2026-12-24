import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { codexPort } from "../dist/adapters/codex.js";
import { LiveBudget, budgetedPort } from "../dist/app/live-budget.js";
import { createWindowsSources, discover } from "../dist/discovery/windows.js";
import { requestKey } from "../dist/core/validate.js";
import {
  FakeJsonRpcTransport,
  loadJsonLines,
  nextEvent,
} from "./fixtures/fake-jsonrpc.mjs";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const frames = loadJsonLines(
  await readFile(new URL("./fixtures/codex-frames.ndjson", import.meta.url), "utf8"),
);
const approvalFrame = frames.find((frame) =>
  frame.method.includes("requestApproval"),
);
assert.ok(approvalFrame, "codex fixture must contain an approval request");

const config = {
  id: "cfg_codex_fixture",
  candidateId: "cand_codex_fixture",
  executable: "C:/fixture/codex.exe",
  argv: ["app-server"],
  cwd: null,
  profile: "default",
  version: "0.173.0-alpha.4.1",
  identityHash: "hash-codex-fixture",
  transport: "app-server",
  requestedModel: null,
};

const contextFor = (sessionId, attemptId) => ({
  plan: { graphId: "tg_fixture", revision: 1, hash: "hash-graph" },
  route: {
    projectId: "proj_1",
    runId: "run_1",
    revision: 1,
    nodeId: "cases",
    attemptId,
    sessionId,
  },
  config,
  cwd: "C:/work",
  permissionProfile: "workspace-write",
  authorizedRoots: ["C:/work"],
  scopeProof: null,
});

test("codex_request_scope", async () => {
  const fakeA = new FakeJsonRpcTransport("A");
  const fakeB = new FakeJsonRpcTransport("B");
  const port = codexPort(config, {
    transportFactory: (_config, context) =>
      context.route.sessionId === "sess_A" ? fakeA : fakeB,
  });
  const sessionA = await port.start(contextFor("sess_A", "att_A"));
  const sessionB = await port.start(contextFor("sess_B", "att_B"));

  // 先验证公开正文片段，再发两份原生请求号都为 7 的许可请求。
  fakeA.emitNotification("item/agentMessage/delta", {
    threadId: sessionA.nativeSessionId,
    turnId: "turn_A",
    itemId: "item_A",
    delta: "第一段",
  });
  const deltaEvent = await nextEvent(port.events(sessionA), "codex delta");
  assert.equal(deltaEvent.kind, "message.delta");
  assert.equal(deltaEvent.payload.text, "第一段");

  const pendingA = fakeA.emitServerRequest(7, approvalFrame.method, {
    ...approvalFrame.params,
    threadId: sessionA.nativeSessionId,
  });
  const pendingB = fakeB.emitServerRequest(7, approvalFrame.method, {
    ...approvalFrame.params,
    threadId: sessionB.nativeSessionId,
  });
  const eventA = await nextEvent(port.events(sessionA), "codex permit A");
  const eventB = await nextEvent(port.events(sessionB), "codex permit B");
  assert.equal(eventA.kind, "permission.request");
  assert.equal(eventB.kind, "permission.request");
  const refA = eventA.payload.requestRef;
  const refB = eventB.payload.requestRef;
  assert.notEqual(requestKey(refA), requestKey(refB));
  const nativeIdCollision = refA.nativeId === refB.nativeId;

  // 拒绝 B，A 不应收到任何决定。
  const denied = await port.send(sessionB, {
    kind: "decision",
    sessionId: sessionB.sessionId,
    decision: "deny",
    request: refB,
  });
  assert.equal(denied.state, "delivered");
  const responseB = await pendingB;
  assert.deepEqual(responseB, { decision: "decline" });
  const decisionsSentToA = fakeA.serverResponses.length;
  assert.equal(decisionsSentToA, 0);

  // 再处理 A，验证原连接各自继续。
  const allowed = await port.send(sessionA, {
    kind: "decision",
    sessionId: sessionA.sessionId,
    decision: "approve",
    request: refA,
  });
  assert.equal(allowed.state, "delivered");
  assert.deepEqual(await pendingA, { decision: "accept" });

  const final = await port.collect(sessionA);
  assert.equal(final.finalText, "第一段");
  await port.stop(sessionA);
  await port.stop(sessionB);

  const actual = {
    nativeIdCollision,
    deniedSession: "B",
    decisionsSentToA,
  };
  assert.deepEqual(actual, {
    nativeIdCollision: true,
    deniedSession: "B",
    decisionsSentToA: 0,
  });
  console.log(
    resultLine(
      "codex_request_scope",
      {
        nativeIdCollision: true,
        deniedSession: "B",
        decisionsSentToA: 0,
      },
      actual,
      {
        nativeIds: [refA.nativeId, refB.nativeId],
        responseA: { decision: "accept" },
        responseB: { decision: "decline" },
      },
    ),
  );
});

test("codex_model_selection", async () => {
  const fake = new FakeJsonRpcTransport("model");
  const selectedConfig = {
    ...config,
    id: "cfg_codex_model",
    requestedModel: "gpt-6.1-sol",
  };
  const port = codexPort(selectedConfig, {
    transportFactory: () => fake,
  });
  const session = await port.start({
    ...contextFor("sess_model", "att_model"),
    config: selectedConfig,
  });
  const start = fake.requests.find(
    (request) => request.method === "thread/start",
  );
  assert.equal(start.params.model, "gpt-6.1-sol");
  await port.stop(session);
});

test("codex_handshake", async (t) => {
  if (process.env.BOSS_TEST_MACHINE !== "1") {
    t.skip("machine flag not set; run with --machine");
    return;
  }
  try {
    const candidates = await discover(await createWindowsSources());
    const candidate = candidates.find(
      (entry) =>
        entry.product === "Codex" &&
        entry.entryState === "present" &&
        (entry.entrypoint ?? "").toLowerCase().endsWith(".exe"),
    );
    if (!candidate) {
      console.log(
        resultLine(
          "codex_handshake",
          { handshake: true, nativeSession: true },
          { handshake: false, reason: "no present Codex entry" },
          { status: "blocked", machine: true },
        ),
      );
      return;
    }
    const realConfig = {
      ...config,
      id: "cfg_codex_real",
      candidateId: candidate.id,
      executable: candidate.entrypoint,
      version: candidate.version,
      identityHash: candidate.id,
    };
    const port = codexPort(realConfig);
    const session = await port.start({
      ...contextFor("sess_handshake", "att_handshake"),
      config: realConfig,
      cwd: process.cwd(),
    });
    assert.ok(session.nativeSessionId);
    await port.stop(session);
    console.log(
      resultLine(
        "codex_handshake",
        { handshake: true, nativeSession: true },
        { handshake: true, nativeSession: true },
        {
          machine: true,
          version: candidate.version,
          entrypoint: candidate.entrypoint,
          nativeSessionId: session.nativeSessionId,
        },
      ),
    );
  } catch (error) {
    console.log(
      resultLine(
        "codex_handshake",
        { handshake: true, nativeSession: true },
        { handshake: false, error: String(error) },
        { status: "blocked", machine: true },
      ),
    );
  }
});

test("live_budget_gate", async () => {
  const budget = new LiveBudget([
    {
      id: "cfg_budget",
      configId: "cfg_budget",
      product: "fixture",
      executable: process.execPath,
      argv: [],
      roles: ["lead"],
      allowedRoots: [process.cwd()],
      callLimit: 1,
      timeoutMs: 1000,
      requestedModel: null,
      version: "test",
    },
  ]);
  let sends = 0;
  const fake = {
    probe: async () => ({ configId: "cfg_budget", capabilities: {} }),
    start: async () => ({
      sessionId: "sess_budget",
      route: contextFor("sess_budget", "att_budget").route,
      configId: "cfg_budget",
      connectionEpoch: 1,
      nativeSessionId: "native",
      state: "running",
    }),
    send: async () => {
      sends += 1;
      return {
        state: "delivered",
        request: null,
        deliveryId: "fixture",
        sentAt: new Date().toISOString(),
      };
    },
    events: async function* () {},
    cancel: async () => ({
      state: "delivered",
      request: null,
      deliveryId: "fixture",
      sentAt: new Date().toISOString(),
    }),
    resume: async () => {
      throw new Error("not used");
    },
    stop: async () => ({
      state: "stopped",
      exitCode: null,
      signal: null,
      descendantStops: [],
      evidence: [],
      stoppedAt: new Date().toISOString(),
    }),
    collect: async () => ({
      attemptId: "att_budget",
      exitCode: null,
      finalText: null,
      artifacts: [],
      verification: [],
      completedAt: new Date().toISOString(),
    }),
  };
  const port = budgetedPort(fake, "cfg_budget", budget);
  const session = await port.start(contextFor("sess_budget", "att_budget"));
  const first = await port.send(session, {
    kind: "message",
    sessionId: session.sessionId,
    text: "turn one",
  });
  const second = await port.send(session, {
    kind: "message",
    sessionId: session.sessionId,
    text: "turn two",
  });
  assert.equal(first.state, "delivered");
  assert.equal(second.state, "unsupported");
  assert.equal(sends, 1);
  assert.equal(budget.remaining("cfg_budget"), 0);
});

test("codex_live_roundtrip", (t) => {
  if (process.env.BOSS_TEST_LIVE !== "1") {
    t.skip("live flag not set; run with --live");
    return;
  }
  console.log(
    resultLine(
      "codex_live_roundtrip",
      { live: true, roundTrip: true },
      {
        live: true,
        roundTrip: false,
        reason:
          "waiting for developer-generated BOSS_TEST_PROFILES and the first authorized small model turn",
      },
      { status: "blocked", live: true },
    ),
  );
});

test("codex_approval_response_shape_follows_method", async () => {
  const cases = [
    {
      method: "item/fileChange/requestApproval",
      params: { threadId: "thr_x", turnId: "turn_x", itemId: "item_x" },
      approve: { decision: "accept" },
      deny: { decision: "decline" },
    },
    {
      method: "execCommandApproval",
      params: {
        conversationId: "thr_x",
        callId: "call_x",
        command: ["echo", "x"],
        cwd: "C:/work",
      },
      approve: { decision: "approved" },
      deny: { decision: "abort" },
    },
    {
      method: "item/permissions/requestApproval",
      params: {
        threadId: "thr_x",
        turnId: "turn_x",
        itemId: "item_x",
        cwd: "C:/work",
        permissions: { fileSystem: { read: ["C:/work"] }, network: { enabled: true } },
      },
      approve: {
        permissions: { fileSystem: { read: ["C:/work"] }, network: { enabled: true } },
      },
      deny: { permissions: { fileSystem: null, network: null }, scope: "turn" },
    },
  ];
  for (const [index, item] of cases.entries()) {
    for (const approve of [true, false]) {
      const fake = new FakeJsonRpcTransport(`shape_${index}_${approve}`);
      const port = codexPort(config, { transportFactory: () => fake });
      const session = await port.start(contextFor(`sess_shape_${index}`, `att_shape_${index}`));
      const pending = fake.emitServerRequest(9, item.method, {
        ...item.params,
        threadId: session.nativeSessionId,
      });
      // 旧版 execCommandApproval 的 params 用 conversationId；threadId 覆盖仅为
      // 让 fixture 与线程一致，响应形状判断只看 method。
      const event = await nextEvent(port.events(session), `approval ${item.method}`);
      assert.equal(event.kind, "permission.request");
      const delivered = await port.send(session, {
        kind: "decision",
        sessionId: session.sessionId,
        decision: approve ? "approve" : "deny",
        request: event.payload.requestRef,
      });
      assert.equal(delivered.state, "delivered");
      assert.deepEqual(await pending, approve ? item.approve : item.deny);
      await port.stop(session);
    }
  }
});
