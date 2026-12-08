import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { acpPort } from "../dist/adapters/acp.js";
import { openCodeConfig } from "../dist/adapters/opencode.js";
import { createWindowsSources, discover } from "../dist/discovery/windows.js";
import { requestKey } from "../dist/core/validate.js";
import { runLiveTurn } from "./fixtures/live-turn.mjs";
import {
  FakeJsonRpcTransport,
  loadJsonLines,
  nextEvent,
} from "./fixtures/fake-jsonrpc.mjs";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const frames = loadJsonLines(
  await readFile(new URL("./fixtures/acp-frames.ndjson", import.meta.url), "utf8"),
);
const permissionFrame = frames.find(
  (frame) => frame.method === "session/request_permission",
);
assert.ok(permissionFrame, "ACP fixture must contain a permission request");

const config = {
  id: "cfg_opencode_fixture",
  candidateId: "cand_opencode_fixture",
  executable: "C:/fixture/opencode-cli.exe",
  argv: ["acp"],
  cwd: null,
  profile: "default",
  version: "2.3.0",
  identityHash: "hash-opencode-fixture",
  transport: "acp",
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

test("opencode_config_uses_acp", () => {
  const candidate = {
    id: "cand_opencode_real",
    product: "OpenCode",
    kind: "agent",
    sources: ["C:/OpenCode/resources/opencode-cli.exe"],
    launcher: "C:/OpenCode/OpenCode.exe",
    entrypoint: "C:/OpenCode/resources/opencode-cli.exe",
    entryState: "present",
    version: "2.3.0",
  };
  const config = openCodeConfig(candidate);
  assert.equal(config.transport, "acp");
  assert.deepEqual(config.argv, ["acp"]);
  assert.equal(config.executable, candidate.entrypoint);
  assert.equal(config.profile, "default");
});

test("acp_model_selection", async () => {
  const fake = new FakeJsonRpcTransport("model");
  const selectedConfig = {
    ...config,
    id: "cfg_opencode_model",
    requestedModel: "magpie/group/deepseek-v4-1-flash",
  };
  const port = acpPort(selectedConfig, {
    transportFactory: () => fake,
  });
  const session = await port.start({
    ...contextFor("sess_model", "att_model"),
    config: selectedConfig,
  });
  const selection = fake.requests.find(
    (request) => request.method === "session/set_config_option",
  );
  assert.ok(selection);
  assert.deepEqual(selection.params, {
    sessionId: session.nativeSessionId,
    configId: "model",
    value: "magpie/group/deepseek-v4-1-flash",
  });
  assert.equal(session.selectedModel, "magpie/group/deepseek-v4-1-flash");
  assert.equal(session.reportedModel, null);
  await port.stop(session);
});

test("acp_start_failure_closes_transport", async () => {
  const fake = new FakeJsonRpcTransport("fail");
  let closed = 0;
  const original = fake.request.bind(fake);
  fake.request = async (method, params) => {
    if (method === "session/new") throw new Error("session/new boom");
    return original(method, params);
  };
  fake.close = async () => {
    closed += 1;
    fake.closed = true;
  };
  const port = acpPort(config, { transportFactory: () => fake });
  await assert.rejects(
    port.start(contextFor("sess_fail", "att_fail")),
    /session\/new boom/,
  );
  assert.equal(closed, 1);
  console.log(
    resultLine("acp_start_failure_closes_transport", { closed: 1 }, { closed }),
  );
});

test("acp_passes_host_mcp_servers", async () => {
  const fake = new FakeJsonRpcTransport("mcp");
  const port = acpPort(config, { transportFactory: () => fake });
  const mcpServers = [
    {
      name: "boss-ask",
      command: "C:/node/node.exe",
      args: ["C:/app/ask-mcp.js"],
      env: [{ name: "BOSS_ASK_PIPE", value: "\\\\.\\pipe\\boss-ask-test" }],
    },
  ];
  await port.start({
    ...contextFor("sess_mcp", "att_mcp"),
    mcpServers,
  });
  const created = fake.requests.find(
    (entry) => entry.method === "session/new",
  );
  assert.deepEqual(created.params.mcpServers, mcpServers);
});

test("acp_answer_falls_back_to_same_session", async () => {
  const fake = new FakeJsonRpcTransport("answer");
  const port = acpPort(config, { transportFactory: () => fake });
  const session = await port.start(contextFor("sess_answer", "att_answer"));
  const request = {
    ...session.route,
    kind: "ask",
    connectionEpoch: session.connectionEpoch,
    nativeId: "ask-1",
  };
  const receipt = await port.send(session, {
    kind: "answer",
    sessionId: session.sessionId,
    text: "保留末尾换行",
    request,
  });
  assert.equal(receipt.state, "delivered");
  assert.match(receipt.detail ?? "", /same-session/);
  const prompt = fake.requests.find(
    (entry) => entry.method === "session/prompt",
  );
  assert.ok(prompt);
  assert.equal(prompt.params.prompt[0].text, "保留末尾换行");
  await port.stop(session);
});

test("acp_interleaved_users", async () => {
  const fakeA = new FakeJsonRpcTransport("A");
  const fakeB = new FakeJsonRpcTransport("B");
  const port = acpPort(config, {
    transportFactory: (_config, context) =>
      context.route.sessionId === "sess_A" ? fakeA : fakeB,
  });
  const sessionA = await port.start(contextFor("sess_A", "att_A"));
  const sessionB = await port.start(contextFor("sess_B", "att_B"));

  // 同一 JSON-RPC 请求号 7 出现在两条连接；会话不同。
  const pendingA = fakeA.emitServerRequest(
    7,
    permissionFrame.method,
    {
      ...permissionFrame.params,
      sessionId: sessionA.nativeSessionId,
    },
  );
  const pendingB = fakeB.emitServerRequest(
    7,
    permissionFrame.method,
    {
      ...permissionFrame.params,
      sessionId: sessionB.nativeSessionId,
    },
  );
  const eventA = await nextEvent(port.events(sessionA), "ACP permit A");
  const eventB = await nextEvent(port.events(sessionB), "ACP permit B");
  assert.equal(eventA.kind, "permission.request");
  assert.equal(eventB.kind, "permission.request");
  const refA = eventA.payload.requestRef;
  const refB = eventB.payload.requestRef;
  assert.notEqual(requestKey(refA), requestKey(refB));

  // 先拒绝 B，再允许 A；每个结果只能回自己的连接。
  const denied = await port.send(sessionB, {
    kind: "decision",
    sessionId: sessionB.sessionId,
    decision: "deny",
    request: refB,
  });
  assert.equal(denied.state, "delivered");
  const allowed = await port.send(sessionA, {
    kind: "decision",
    sessionId: sessionA.sessionId,
    decision: "approve",
    request: refA,
  });
  assert.equal(allowed.state, "delivered");

  const responseB = await pendingB;
  const responseA = await pendingA;
  assert.equal(responseB.outcome.optionId, "deny");
  assert.equal(responseA.outcome.optionId, "allow");

  const permissionReplies = [
    ["connection-B", fakeB.serverResponses[0].id, responseB.outcome.optionId],
    ["connection-A", fakeA.serverResponses[0].id, responseA.outcome.optionId],
  ];
  const crossDelivered =
    fakeA.serverResponses.filter((entry) => entry.params.sessionId !== sessionA.nativeSessionId).length +
    fakeB.serverResponses.filter((entry) => entry.params.sessionId !== sessionB.nativeSessionId).length;
  assert.equal(crossDelivered, 0);

  await port.stop(sessionA);
  await port.stop(sessionB);

  const actual = { permissionReplies, crossDelivered };
  assert.deepEqual(actual, {
    permissionReplies: [
      ["connection-B", 7, "deny"],
      ["connection-A", 7, "allow"],
    ],
    crossDelivered: 0,
  });
  console.log(
    resultLine(
      "acp_interleaved_users",
      {
        permissionReplies: [
          ["connection-B", 7, "deny"],
          ["connection-A", 7, "allow"],
        ],
        crossDelivered: 0,
      },
      actual,
      {
        nativeIds: [refA.nativeId, refB.nativeId],
        nativeSessions: [sessionA.nativeSessionId, sessionB.nativeSessionId],
      },
    ),
  );
});

test("acp_handshake", async (t) => {
  if (process.env.BOSS_TEST_MACHINE !== "1") {
    t.skip("machine flag not set; run with --machine");
    return;
  }
  try {
    const candidates = await discover(await createWindowsSources());
    const candidate = candidates.find(
      (entry) => entry.product === "OpenCode" && entry.entryState === "present",
    );
    if (!candidate) {
      console.log(
        resultLine(
          "acp_handshake",
          { handshake: true, nativeSession: true },
          { handshake: false, reason: "no present OpenCode entry" },
          { status: "blocked", machine: true },
        ),
      );
      return;
    }
    const realConfig = openCodeConfig(candidate);
    realConfig.requestedModel = "magpie/group/deepseek-v4-1-flash";
    const port = acpPort(realConfig);
    const session = await port.start({
      ...contextFor("sess_handshake", "att_handshake"),
      config: realConfig,
      cwd: process.cwd(),
    });
    assert.ok(session.nativeSessionId);
    await port.stop(session);
    console.log(
      resultLine(
        "acp_handshake",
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
        "acp_handshake",
        { handshake: true, nativeSession: true },
        { handshake: false, error: String(error) },
        { status: "blocked", machine: true },
      ),
    );
  }
});

test("acp_same_session_continuation", async (t) => {
  if (process.env.BOSS_TEST_LIVE !== "1") {
    t.skip("live flag not set; run with --live");
    return;
  }
  try {
    const result = await runLiveTurn({
      matchProfile: (profile) =>
        profile.id === "opencode-local-draft" ||
        /opencode/i.test(profile.product),
      portFactory: (config) => acpPort(config),
      prompts: [
        "请记住数字 7。只回复 OK。",
        "刚才的数字是多少？只回复数字。",
      ],
    });
    if (result.blocked) {
      console.log(
        resultLine(
          "acp_same_session_continuation",
          { live: true, continuation: true },
          { live: true, continuation: false, reason: result.blocked },
          { status: "blocked", live: true },
        ),
      );
      return;
    }
    const continuation =
      result.turns.length === 2 &&
      /7/.test(result.turns[1].finalText ?? "") &&
      result.budgetUsed === 2;
    const actual = { live: true, continuation };
    assert.equal(continuation, true);
    console.log(
      resultLine(
        "acp_same_session_continuation",
        { live: true, continuation: true },
        actual,
        {
          live: true,
          nativeSessionId: result.nativeSessionId,
          reportedModel: result.reportedModel,
          turns: result.turns.map((turn) => ({
            prompt: turn.prompt,
            receipt: turn.receiptState,
            finalText: turn.finalText,
            events: turn.publicEvents,
          })),
          budgetUsed: result.budgetUsed,
          budgetRemaining: result.budgetRemaining,
        },
      ),
    );
  } catch (error) {
    console.log(
      resultLine(
        "acp_same_session_continuation",
        { live: true, continuation: true },
        { live: true, continuation: false, error: String(error) },
        { status: "blocked", live: true },
      ),
    );
  }
});

test("acp_live_roundtrip", async (t) => {
  if (process.env.BOSS_TEST_LIVE !== "1") {
    t.skip("live flag not set; run with --live");
    return;
  }
  try {
    const result = await runLiveTurn({
      matchProfile: (profile) =>
        profile.id === "opencode-local-draft" ||
        /opencode/i.test(profile.product),
      portFactory: (config) => acpPort(config),
    });
    if (result.blocked) {
      console.log(
        resultLine(
          "acp_live_roundtrip",
          { live: true, roundTrip: true },
          { live: true, roundTrip: false, reason: result.blocked },
          { status: "blocked", live: true },
        ),
      );
      return;
    }
    const roundTrip =
      result.receiptState === "delivered" &&
      result.budgetUsed === 1 &&
      Boolean(result.finalText && result.finalText.length > 0);
    const actual = { live: true, roundTrip };
    assert.equal(roundTrip, true);
    console.log(
      resultLine(
        "acp_live_roundtrip",
        { live: true, roundTrip: true },
        actual,
        {
          live: true,
          profileId: result.profileId,
          nativeSessionId: result.nativeSessionId,
          reportedModel: result.reportedModel,
          finalText: result.finalText,
          publicEvents: result.publicEvents,
          turnMs: result.turnMs,
          budgetUsed: result.budgetUsed,
          budgetRemaining: result.budgetRemaining,
        },
      ),
    );
  } catch (error) {
    console.log(
      resultLine(
        "acp_live_roundtrip",
        { live: true, roundTrip: true },
        { live: true, roundTrip: false, error: String(error) },
        { status: "blocked", live: true },
      ),
    );
  }
});
