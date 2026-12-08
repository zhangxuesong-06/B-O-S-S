import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { commandPort } from "../dist/adapters/command.js";
import { RECIPES } from "../dist/adapters/recipes.js";
import { structuredPort } from "../dist/adapters/structured.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const fixture = path.resolve("test/fixtures/structured-cli.mjs");
const config = (argv) => ({
  id: "cfg_structured_fixture",
  candidateId: "cand_structured_fixture",
  executable: process.execPath,
  argv: [fixture, ...argv],
  cwd: null,
  profile: "default",
  version: "test",
  identityHash: "hash-structured-fixture",
  transport: "command",
  requestedModel: null,
});
const context = {
  plan: { graphId: "tg_fixture", revision: 1, hash: "hash-graph" },
  route: {
    projectId: "proj_1",
    runId: "run_1",
    revision: 1,
    nodeId: "cases",
    attemptId: "att_1",
    sessionId: "sess_cmd",
  },
  config: config([]),
  cwd: process.cwd(),
  permissionProfile: "workspace-write",
  authorizedRoots: [process.cwd()],
  scopeProof: null,
};

const collectEvents = async (port, session) => {
  const events = [];
  for await (const event of port.events(session)) events.push(event);
  return events;
};

test("command_is_result_only", async () => {
  const port = commandPort(config(["--mode", "result"]));
  const session = await port.start({ ...context, config: config(["--mode", "result"]) });
  await port.send(session, {
    kind: "message",
    sessionId: session.sessionId,
    text: "run",
  });
  const events = await collectEvents(port, session);
  const attempt = await port.collect(session);

  const pendingRequests = events.filter(
    (event) => event.kind === "permission.request",
  ).length;
  const decodedPublicEvents = events.filter(
    (event) => event.kind === "message.delta",
  ).length;
  const actual = {
    exitCode: attempt.exitCode,
    pendingRequests,
    decodedPublicEvents,
  };
  assert.deepEqual(actual, {
    exitCode: 3,
    pendingRequests: 0,
    decodedPublicEvents: 1,
  });
  // 带问号的文本只是公开输出，不是待答请求。
  assert.match(attempt.finalText, /要运行检查吗/);
  await port.stop(session);

  console.log(
    resultLine(
      "command_is_result_only",
      { exitCode: 3, pendingRequests: 0, decodedPublicEvents: 1 },
      actual,
      { finalText: attempt.finalText },
    ),
  );
});

test("structured_split_utf8", async () => {
  const port = structuredPort(
    config(["--mode", "stream-json", "--split"]),
    RECIPES["generic-ndjson"],
  );
  const session = await port.start({
    ...context,
    config: config(["--mode", "stream-json", "--split"]),
  });
  await port.send(session, {
    kind: "message",
    sessionId: session.sessionId,
    text: "run",
  });
  const events = await collectEvents(port, session);
  const attempt = await port.collect(session);

  const publicEvents = events.filter(
    (event) => event.kind === "message.delta",
  );
  assert.equal(publicEvents.length, 1);
  assert.equal(publicEvents[0].payload.text, "姓名,备注\n王明,\"甲,乙\"\n");
  assert.equal(attempt.exitCode, 0);
  await port.stop(session);
});
