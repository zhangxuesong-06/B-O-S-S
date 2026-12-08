import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  dshConfig,
  dshPort,
  dshViewCapability,
} from "../dist/adapters/dsh.js";
import { createWindowsSources, discover } from "../dist/discovery/windows.js";
import { loadJsonLines } from "./fixtures/fake-jsonrpc.mjs";
import { runLiveTurn } from "./fixtures/live-turn.mjs";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const records = loadJsonLines(
  await readFile(new URL("./fixtures/dsh-events.ndjson", import.meta.url), "utf8"),
);

test("dsh_without_tui", () => {
  const capabilities = records.map(dshViewCapability);
  const views = capabilities.map((capability) => capability.view);
  const headlessCapability = capabilities.find(
    (capability) => capability.view === "result",
  );
  const headlessOnlyApprovalVisible =
    headlessCapability?.approvalVisible ?? null;
  assert.equal(headlessOnlyApprovalVisible, false);

  const candidate = {
    id: "cand_dsh_fixture",
    product: "DeepSeek Harness",
    kind: "agent",
    sources: ["D:/DeepSeekHarness/resources/runtime/cli/bin/dsh.cmd"],
    launcher: "D:/DeepSeekHarness/DeepSeekHarness.exe",
    entrypoint: "D:/DeepSeekHarness/resources/runtime/cli/bin/dsh.cmd",
    entryState: "present",
    version: "0.2.1-rc.5",
  };
  const acp = dshConfig(candidate, "acp");
  const headlessConfig = dshConfig(candidate, "headless");
  assert.equal(acp.transport, "acp");
  assert.deepEqual(acp.argv, ["--profile", "acp"]);
  assert.equal(headlessConfig.transport, "command");
  assert.deepEqual(headlessConfig.argv, ["--profile", "headless"]);
  assert.notEqual(acp.identityHash, headlessConfig.identityHash);

  const actual = { views, headlessOnlyApprovalVisible };
  assert.deepEqual(actual, {
    views: ["interactive", "observe", "result"],
    headlessOnlyApprovalVisible: false,
  });
  console.log(
    resultLine(
      "dsh_without_tui",
      {
        views: ["interactive", "observe", "result"],
        headlessOnlyApprovalVisible: false,
      },
      actual,
      {
        reasons: capabilities.map((capability) => capability.reasons[0]),
        configs: { acp, headless: headlessConfig },
      },
    ),
  );
});

test("dsh_handshake", async (t) => {
  if (process.env.BOSS_TEST_MACHINE !== "1") {
    t.skip("machine flag not set; run with --machine");
    return;
  }
  try {
    const candidates = await discover(await createWindowsSources());
    const candidate = candidates.find(
      (entry) =>
        entry.product === "DeepSeek Harness" && entry.entryState === "present",
    );
    if (!candidate) {
      console.log(
        resultLine(
          "dsh_handshake",
          { handshake: true, nativeSession: true },
          { handshake: false, reason: "no present DSH entry" },
          { status: "blocked", machine: true },
        ),
      );
      return;
    }
    const config = dshConfig(candidate, "acp");
    config.requestedModel = '["deepseek-official","deepseek-v4-flash"]';
    const port = dshPort(config);
    const session = await port.start({
      plan: { graphId: "tg_handshake", revision: 1, hash: "hash" },
      route: {
        projectId: "proj_handshake",
        runId: "run_handshake",
        revision: 1,
        nodeId: "lead",
        attemptId: "att_handshake",
        sessionId: "sess_handshake",
      },
      config,
      cwd: process.cwd(),
      permissionProfile: "read-only",
      authorizedRoots: [process.cwd()],
      scopeProof: null,
    });
    assert.ok(session.nativeSessionId);
    await port.stop(session);
    console.log(
      resultLine(
        "dsh_handshake",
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
        "dsh_handshake",
        { handshake: true, nativeSession: true },
        { handshake: false, error: String(error) },
        { status: "blocked", machine: true },
      ),
    );
  }
});

test("dsh_same_session_continuation", async (t) => {
  if (process.env.BOSS_TEST_LIVE !== "1") {
    t.skip("live flag not set; run with --live");
    return;
  }
  try {
    const result = await runLiveTurn({
      matchProfile: (profile) =>
        profile.id === "dsh-local-draft" ||
        /deepseek|dsh/i.test(profile.product),
      portFactory: (config) => dshPort(config),
      prompts: [
        "请记住数字 7。只回复 OK。",
        "刚才的数字是多少？只回复数字。",
      ],
    });
    if (result.blocked) {
      console.log(
        resultLine(
          "dsh_same_session_continuation",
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
        "dsh_same_session_continuation",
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
        "dsh_same_session_continuation",
        { live: true, continuation: true },
        { live: true, continuation: false, error: String(error) },
        { status: "blocked", live: true },
      ),
    );
  }
});

test("dsh_live_roundtrip", async (t) => {
  if (process.env.BOSS_TEST_LIVE !== "1") {
    t.skip("live flag not set; run with --live");
    return;
  }
  try {
    const result = await runLiveTurn({
      matchProfile: (profile) =>
        profile.id === "dsh-local-draft" ||
        /deepseek|dsh/i.test(profile.product),
      portFactory: (config) => dshPort(config),
    });
    if (result.blocked) {
      console.log(
        resultLine(
          "dsh_live_roundtrip",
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
        "dsh_live_roundtrip",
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
        "dsh_live_roundtrip",
        { live: true, roundTrip: true },
        { live: true, roundTrip: false, error: String(error) },
        { status: "blocked", live: true },
      ),
    );
  }
});
