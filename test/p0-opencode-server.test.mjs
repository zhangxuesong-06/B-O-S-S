import assert from "node:assert/strict";
import { test, after } from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { OpenCodeServerPort } from "../dist/adapters/opencode-server.js";
import { testTmpRoot } from "./tmp-root.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, "fixtures", "opencode-server-fake.mjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tempDirs = [];
const makeTemp = async (prefix) => {
  const dir = await mkdtemp(path.join(testTmpRoot(), `${prefix}-`));
  tempDirs.push(dir);
  return dir;
};
after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const makeConfig = (env) => ({
  id: "cfg_oc_server_test",
  candidateId: "cand_oc_server_test",
  executable: "fake-opencode",
  argv: ["acp"],
  cwd: null,
  profile: "default",
  version: "2.5.1",
  identityHash: "hash_oc_server_test",
  transport: "opencode-server",
  requestedModel: null,
  env,
});

const makeContext = (root) => {
  const route = {
    projectId: "proj_test",
    runId: "run_test",
    revision: 1,
    nodeId: "impl",
    attemptId: "att_test",
    sessionId: "sess_test",
  };
  return {
    plan: { graphId: "tg_test", revision: 1, hash: "h" },
    route,
    config: makeConfig({}),
    cwd: root,
    permissionProfile: "workspace-write",
    authorizedRoots: [root],
    scopeProof: null,
  };
};

const spawnFake = (spawns) => (_command, args, options) => {
  spawns.push({ args });
  return spawn(process.execPath, [fixture, ...args], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
};

test("opencode_server_resume_reconciles_history_and_pending_permissions", async () => {
  const dir = await makeTemp("p0-oc-resume");
  const logFile = path.join(dir, "requests.log");
  const sessionId = "ses_resume_fixed";
  const spawns = [];
  const port = new OpenCodeServerPort(
    makeConfig({
      FAKE_OC_LOG: logFile,
      FAKE_OC_SESSION: sessionId,
      FAKE_OC_HISTORY: "HISTORY-TEXT",
    }),
    { spawn: spawnFake(spawns) },
  );
  const context = makeContext(dir);
  context.config = makeConfig({});
  const session = await port.resume(context, sessionId);
  try {
    assert.equal(session.nativeSessionId, sessionId);
    assert.deepEqual(session.nativeAttach?.argv, [
      "--server",
      session.nativeAttach.argv[1],
      "--session",
      sessionId,
    ]);
    assert.equal(session.route.sessionId, "sess_test");

    const events = [];
    const iterator = port.events(session)[Symbol.asyncIterator]();
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && events.length < 3) {
      const next = await Promise.race([iterator.next(), sleep(100).then(() => null)]);
      if (next && !next.done) events.push(next.value);
    }
    await iterator.return?.();

    const permissionEvents = events.filter((event) => event.kind === "permission.request");
    assert.equal(
      permissionEvents.filter((event) => event.payload.nativeId === "per_hist_1").length,
      1,
      "replayed pending permission must be emitted once even if SSE repeats it",
    );
    assert.equal(
      permissionEvents.some((event) => event.payload.nativeId === "per_live_1"),
      true,
    );
    const historyPermission = permissionEvents.find(
      (event) => event.payload.nativeId === "per_hist_1",
    );
    assert.equal(historyPermission.payload.requestRef.nativeId, "per_hist_1");
    assert.equal(historyPermission.payload.requestRef.kind, "permit");
    assert.equal(
      events
        .filter((event) => event.kind === "message.delta")
        .map((event) => event.payload.text)
        .join(""),
      "!LIVE",
    );
    const collected = await port.collect(session);
    assert.equal(collected.finalText, "HISTORY-TEXT!LIVE");

    const requests = (await readFile(logFile, "utf8"))
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    assert.ok(requests.some((line) => line.startsWith(`GET /api/session/${sessionId}/message`)));
    assert.ok(requests.some((line) => line.startsWith(`GET /api/session/${sessionId}/permission`)));
    assert.equal(requests.some((line) => /^POST \/api\/session(\s|$)/.test(line)), false);
    assert.equal(requests.some((line) => line.includes("/prompt")), false);
  } finally {
    const report = await port.stop(session);
    assert.equal(report.state, "stopped");
  }
});

test("opencode_server_resume_refuses_missing_session_without_creating", async () => {
  const dir = await makeTemp("p0-oc-missing");
  const logFile = path.join(dir, "requests.log");
  const sessionId = "ses_missing_fixed";
  const port = new OpenCodeServerPort(
    makeConfig({
      FAKE_OC_LOG: logFile,
      FAKE_OC_SESSION: sessionId,
      FAKE_OC_MISSING: "1",
    }),
    { spawn: spawnFake([]) },
  );
  const context = makeContext(dir);
  await assert.rejects(
    port.resume(context, sessionId),
    (error) => /does not exist|refusing to create/.test(error.message),
  );
  const requests = (await readFile(logFile, "utf8"))
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  assert.ok(requests.some((line) => line.startsWith(`GET /api/session/${sessionId} `)));
  assert.equal(requests.some((line) => /^POST \/api\/session(\s|$)/.test(line)), false);
  assert.equal(requests.some((line) => line.includes("/prompt")), false);
});
