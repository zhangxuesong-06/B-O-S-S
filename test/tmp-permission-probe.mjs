import { acpPort } from "../dist/adapters/acp.js";
import { dshPort } from "../dist/adapters/dsh.js";
import {
  LiveBudget,
  budgetedPort,
  loadLiveProfiles,
  profileToConfig,
} from "../dist/app/live-budget.js";
import { nextEvent } from "./fixtures/fake-jsonrpc.mjs";

const product = process.argv[2] ?? "opencode";
const delayMs = Number(process.argv[4] ?? 0);
const prompt =
  process.argv[3] ??
  "在当前目录运行命令 node --check sample.cjs，然后只回复检查结果。";
const profiles = loadLiveProfiles();
const profile = profiles.find((p) =>
  product === "dsh" ? /deepseek|dsh/i.test(p.product) : /opencode/i.test(p.product),
);
if (!profile) throw new Error(`no ${product} profile`);
const config = profileToConfig(profile);
if (product === "dsh") config.env = {};
const cwd = profile.allowedRoots[0];
const budget = new LiveBudget([profile]);
const port = budgetedPort(
  product === "dsh" ? dshPort(config) : acpPort(config),
  config.id,
  budget,
);
const session = await port.start({
  plan: { graphId: "tg_probe", revision: 1, hash: "h" },
  route: {
    projectId: "p",
    runId: "r",
    revision: 1,
    nodeId: "n",
    attemptId: "a",
    sessionId: "s",
  },
  config,
  cwd,
  permissionProfile: "workspace-write",
  authorizedRoots: [cwd],
  scopeProof: null,
});
console.log("SESSION", session.nativeSessionId, "MODEL", session.reportedModel);
const sendPromise = port
  .send(session, { kind: "message", sessionId: session.sessionId, text: prompt })
  .then((receipt) => ({ receipt }))
  .catch((error) => ({ error: String(error) }));
const events = [];
let sawPermission = null;
const deadline = Date.now() + 120000;
while (Date.now() < deadline) {
  let ev;
  try {
    ev = await nextEvent(port.events(session), "ev", 30000);
  } catch {
    break;
  }
  events.push(ev);
  console.log("EVENT", ev.kind, JSON.stringify(ev.payload).slice(0, 500));
  if (ev.kind === "permission.request") {
    sawPermission = ev.payload.requestRef;
    console.log("OPTIONS", JSON.stringify(ev.payload.options));
    if (delayMs > 0) {
      console.log("DELAY_MS", delayMs);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    const decision = await port.send(session, {
      kind: "decision",
      sessionId: session.sessionId,
      decision: "approve",
      request: sawPermission,
    });
    console.log("DECISION", JSON.stringify(decision));
  }
  if (
    sawPermission &&
    ev.kind === "message.delta" &&
    /通过|成功|无错误|没有错误|OK|exit|0|DONE/i.test(ev.payload.text)
  ) {
    break;
  }
}
const outcome = await Promise.race([
  sendPromise,
  new Promise((resolve) =>
    setTimeout(() => resolve({ timeout: true }), 60000),
  ),
]);
console.log("SEND_OUTCOME", JSON.stringify(outcome));
const attempt = await port.collect(session);
console.log("FINAL", JSON.stringify(attempt.finalText));
console.log(
  "SAW_PERMISSION",
  Boolean(sawPermission),
  sawPermission ? JSON.stringify(sawPermission) : "",
);
console.log(
  "EVENTS",
  JSON.stringify(events.map((event) => event.kind)),
);
console.log(
  "BUDGET",
  JSON.stringify({
    used: budget.used(config.id),
    remaining: budget.remaining(config.id),
  }),
);
await Promise.race([
  port.stop(session),
  new Promise((resolve) => setTimeout(resolve, 10000)),
]);
process.exit(0);
