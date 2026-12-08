import { mkdir } from "node:fs/promises";

import {
  LiveBudget,
  budgetedPort,
  loadLiveProfiles,
  profileToConfig,
} from "../../dist/app/live-budget.js";
import { nextEvent } from "./fake-jsonrpc.mjs";

const sendWithTimeout = async (promise, timeoutMs, label) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const drainEvents = async (iterable, idleMs = 500) => {
  const events = [];
  for (;;) {
    try {
      events.push(await nextEvent(iterable, "live event", idleMs));
    } catch {
      break;
    }
  }
  return events;
};

export async function runLiveTurn({
  matchProfile,
  portFactory,
  prompt = "只回复 OK，不要修改任何文件。",
  prompts,
}) {
  const turnPrompts = prompts ?? [prompt];
  const profiles = loadLiveProfiles();
  const profile = profiles.find(matchProfile);
  if (!profile) return { blocked: "no matching live profile" };
  if (profile.callLimit <= 0) return { blocked: "profile callLimit is zero" };

  const budget = new LiveBudget([profile]);
  const config = profileToConfig(profile);
  const cwd = profile.allowedRoots[0] ?? process.cwd();
  await mkdir(cwd, { recursive: true });
  const port = budgetedPort(portFactory(config), config.id, budget);
  const route = {
    projectId: "proj_live",
    runId: "run_live",
    revision: 1,
    nodeId: "live",
    attemptId: "att_live",
    sessionId: "sess_live",
  };
  let session;
  try {
    session = await port.start({
      plan: { graphId: "tg_live", revision: 1, hash: "hash-live" },
      route,
      config,
      cwd,
      permissionProfile: "workspace-write",
      authorizedRoots: [cwd],
      scopeProof: null,
    });
    const startedAt = Date.now();
    const turns = [];
    for (const text of turnPrompts) {
      const receipt = await sendWithTimeout(
        port.send(session, {
          kind: "message",
          sessionId: session.sessionId,
          text,
        }),
        profile.timeoutMs,
        "live turn",
      );
      const events = await drainEvents(port.events(session));
      const attempt = await port.collect(session);
      turns.push({
        prompt: text,
        receiptState: receipt.state,
        finalText: attempt.finalText,
        events,
        publicEvents: events.length,
      });
    }
    const last = turns[turns.length - 1];
    return {
      profileId: profile.id,
      configId: config.id,
      nativeSessionId: session.nativeSessionId,
      reportedModel: session.reportedModel ?? null,
      receiptState: last.receiptState,
      finalText: last.finalText,
      publicEvents: turns.reduce((sum, turn) => sum + turn.publicEvents, 0),
      turnMs: Date.now() - startedAt,
      budgetUsed: budget.used(config.id),
      budgetRemaining: budget.remaining(config.id),
      turns,
      events: turns.flatMap((turn) => turn.events),
    };
  } finally {
    if (session) {
      try {
        await port.stop(session);
      } catch {
        // 关闭失败不覆盖原始错误。
      }
    }
  }
}
