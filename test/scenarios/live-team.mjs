import { spawn } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";

import { attachLivePorts } from "../../dist/app/live-bindings.js";
import {
  LiveBudget,
  budgetedPort,
  loadLiveProfiles,
  profileToConfig,
} from "../../dist/app/live-budget.js";
import { runLiveTeam } from "../../dist/app/team-run.js";
import { acpPort } from "../../dist/adapters/acp.js";
import { dshPort } from "../../dist/adapters/dsh.js";
import { AskBridge } from "../../dist/messaging/ask-bridge.js";
import { makeRequestRef } from "../../dist/messaging/ask-user.js";
import { LeadMailbox } from "../../dist/messaging/lead-mailbox.js";
import { MemberChannel } from "../../dist/messaging/member-channel.js";
import { RequestRouter } from "../../dist/messaging/router.js";
import { createViewState, handleUiAction } from "../../dist/ui/transcript.js";
import { nextEvent } from "../fixtures/fake-jsonrpc.mjs";

const route = (attemptId, sessionId, nodeId) => ({
  projectId: "proj_live_fixture",
  runId: "run_live_fixture",
  revision: 1,
  nodeId,
  attemptId,
  sessionId,
});

export async function runFixedTeamScenario() {
  const lead = new LeadMailbox();
  const members = new MemberChannel();
  const sentA = [];
  const sentB = [];
  const receipt = (request) => ({
    state: "delivered",
    request: request ?? null,
    deliveryId: "fixture",
    sentAt: new Date().toISOString(),
  });
  members.register("sess_A", (message) => {
    sentA.push(message);
    return receipt(message.kind === "message" ? null : message.request);
  });
  members.register("sess_B", (message) => {
    sentB.push(message);
    return receipt(message.kind === "message" ? null : message.request);
  });
  const router = new RequestRouter({ lead, members });

  const routeA = route("att_A", "sess_A", "spec");
  const routeB = route("att_B", "sess_B", "cases");
  const refA = makeRequestRef(routeA, "ask", 1, "7");
  const refB = makeRequestRef(routeB, "permit", 2, "7");
  router.receiveRequest(refA, {
    kind: "ask",
    text: "要保留文件末尾换行吗？",
  });
  router.receiveRequest(refB, {
    kind: "permit",
    text: "运行一次语法检查",
    command: "node --check test/csv.test.cjs",
    scope: "C:/work",
  });
  const overlapObserved =
    router.getState(refA) === "pending" && router.getState(refB) === "pending";

  await router.sendMember(routeB, "补充：只检查测试文件");
  const ordinaryTextKeptPending =
    router.getState(refB) === "pending" && router.getState(refA) === "pending";

  // 固定应答的 Lead 场景：先决定 B 的许可，再回答 A 的澄清。
  await router.answer(refB, { kind: "deny" });
  await router.answer(refA, { kind: "answer", text: "保留末尾换行" });
  const matchedNativeReceipts =
    members.countFor(refB, "decision") + members.countFor(refA, "reply");
  const realLeadForwardedBoth =
    lead.records.length === 2 &&
    lead.records.some((record) => record.ref.sessionId === "sess_A") &&
    lead.records.some((record) => record.ref.sessionId === "sess_B");

  const configs = [
    {
      id: "cfg_codex",
      candidateId: "cand_codex",
      executable: "C:/fixture/codex.exe",
      argv: ["app-server"],
      cwd: null,
      profile: "default",
      version: "fixture",
      identityHash: "hash-codex",
      transport: "app-server",
      requestedModel: null,
    },
    {
      id: "cfg_opencode",
      candidateId: "cand_opencode",
      executable: "C:/fixture/opencode-cli.exe",
      argv: ["acp"],
      cwd: null,
      profile: "default",
      version: "fixture",
      identityHash: "hash-opencode",
      transport: "acp",
      requestedModel: null,
    },
  ];
  const fakePort = {
    probe: async () => ({ configId: "fixture", capabilities: {} }),
    start: async () => {
      throw new Error("fixed scenario does not start a live port");
    },
    send: async () => receipt(null),
    events: async function* () {},
    cancel: async () => receipt(null),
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
      attemptId: "fixture",
      exitCode: null,
      finalText: null,
      artifacts: [],
      verification: [],
      completedAt: new Date().toISOString(),
    }),
  };
  const ports = attachLivePorts(configs, {}, { portFactory: () => fakePort });
  const toolsAtLeastTwo = ports.size >= 2;

  return {
    toolsAtLeastTwo,
    overlapObserved,
    realLeadForwardedBoth,
    matchedNativeReceipts,
    ordinaryTextKeptPending,
    audit: router.audit,
    leadSources: lead.records.map((record) => record.source),
    sentA,
    sentB,
  };
}

const withTimeout = (promise, timeoutMs, label) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );
    }),
  ]).finally(() => clearTimeout(timer));
};

async function waitForPermission(port, session, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const events = [];
  while (Date.now() < deadline) {
    let event;
    try {
      event = await nextEvent(port.events(session), "permission", 30000);
    } catch {
      return { events, permission: null };
    }
    events.push(event);
    if (event.kind === "permission.request") {
      return { events, permission: event.payload };
    }
  }
  return { events, permission: null };
}

const unique = (values) => [...new Set(values.filter(Boolean))];

/**
 * 真实三会话：OpenCode 成员 A/B（不同原生会话）+ DSH Lead。
 *
 * B 通过项目级 OpenCode 权限策略产生原生 permission.request；A 的提问
 * 在该入口没有原生 ask 通道，答复按同一原生会话的后续消息回传（明确
 * 标记为 fallback，不冒充原生提问回执）。
 */
export async function runRealTeamScenario() {
  const profiles = loadLiveProfiles();
  const memberProfile = profiles.find((profile) =>
    /opencode/i.test(profile.product),
  );
  const leadProfile = profiles.find(
    (profile) => /deepseek|dsh/i.test(profile.product),
  );
  if (!memberProfile || !leadProfile) {
    return { blocked: "need one OpenCode member profile and one DSH lead profile" };
  }
  const budget = new LiveBudget([memberProfile, leadProfile]);
  const sourceRoot = memberProfile.allowedRoots[0] ?? process.cwd();
  const stamp = Date.now();
  const baseRoot = path.join(sourceRoot, `.team-base-${stamp}`);
  const attemptRoot = path.join(sourceRoot, `.team-attempts-${stamp}`);
  await mkdir(baseRoot, { recursive: true });
  for (const file of ["sample.cjs", "opencode.json"]) {
    try {
      await copyFile(path.join(sourceRoot, file), path.join(baseRoot, file));
    } catch {
      // 缺少的文件由下面补最小夹具。
    }
  }
  try {
    await writeFile(
      path.join(baseRoot, "sample.cjs"),
      "const x = 1;\nconsole.log(x);\n",
      { encoding: "utf8", flag: "wx" },
    );
  } catch {
    // 已复制。
  }
  try {
    await writeFile(
      path.join(baseRoot, "opencode.json"),
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          permissions: [{ action: "shell", resource: "*", effect: "ask" }],
        },
        null,
        2,
      ),
      { encoding: "utf8", flag: "wx" },
    );
  } catch {
    // 已复制。
  }
  return runLiveTeam({
    profiles,
    budget,
    cwd: sourceRoot,
    baseRoot,
    attemptRoot,
    decide: async () => ({
      permit: "approve",
      answer: "保留末尾换行",
      source: "simulated-user-management",
    }),
  });
}

async function callAskUser(bridge, question) {
  const env = Object.fromEntries(
    (bridge.mcpServer.env ?? []).map((entry) => [entry.name, entry.value]),
  );
  const child = spawn(
    bridge.mcpServer.command,
    bridge.mcpServer.args ?? [],
    {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const queue = [];
  const waiters = [];
  reader.on("line", (raw) => {
    const message = JSON.parse(raw);
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });
  const next = () =>
    new Promise((resolve, reject) => {
      if (queue.length > 0) {
        resolve(queue.shift());
        return;
      }
      const timer = setTimeout(
        () => reject(new Error("MCP response timed out")),
        10000,
      );
      waiters.push((message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  const send = (message) =>
    child.stdin.write(`${JSON.stringify(message)}\n`);
  try {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "strict-team", version: "0" },
      },
    });
    await next();
    send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "ask_user", arguments: { question } },
    });
    const response = await next();
    return response.result?.content?.[0]?.text ?? "";
  } finally {
    reader.close();
    child.kill();
  }
}

/**
 * 无模型严格场景：A 的 ask 走宿主 MCP tools/call，B 的 permit 走原生
 * 通道；用户未决定前命令执行数必须为 0，决定只从管理区/Lead 入口来。
 */
export async function runStrictTeamScenario() {
  const routeA = {
    projectId: "proj_strict",
    runId: "run_strict",
    revision: 1,
    nodeId: "spec",
    attemptId: "att_strict_A",
    sessionId: "sess_strict_A",
  };
  const routeB = {
    projectId: "proj_strict",
    runId: "run_strict",
    revision: 1,
    nodeId: "cases",
    attemptId: "att_strict_B",
    sessionId: "sess_strict_B",
  };
  const lead = new LeadMailbox();
  const members = new MemberChannel();
  const router = new RequestRouter({ lead, members });
  let executions = 0;
  let askRef = null;
  let markAskStarted;
  const askStarted = new Promise((resolve) => {
    markAskStarted = resolve;
  });
  const bridge = await AskBridge.start();

  members.register(routeA.sessionId, (message) => {
    if (message.kind === "message") {
      return {
        state: "delivered",
        request: null,
        deliveryId: "strict-a-message",
        sentAt: new Date().toISOString(),
      };
    }
    if (message.kind === "reply") {
      return {
        state: "delivered",
        request: message.request,
        deliveryId: "strict-a-reply",
        sentAt: new Date().toISOString(),
        detail: "answer delivered as the original ask_user tool result",
      };
    }
    return {
      state: "unsupported",
      request: message.request,
      deliveryId: null,
      sentAt: new Date().toISOString(),
      detail: "A has no permission channel",
    };
  });
  members.register(routeB.sessionId, (message) => {
    if (message.kind === "message") {
      return {
        state: "delivered",
        request: null,
        deliveryId: "strict-b-message",
        sentAt: new Date().toISOString(),
      };
    }
    if (message.kind === "decision") {
      if (message.decision === "approve") executions += 1;
      return {
        state: "delivered",
        request: message.request,
        deliveryId: "strict-b-decision",
        sentAt: new Date().toISOString(),
      };
    }
    return {
      state: "unsupported",
      request: message.request,
      deliveryId: null,
      sentAt: new Date().toISOString(),
      detail: "B has no text clarification channel",
    };
  });

  bridge.bind(routeA, 1, async ({ callId, question }) => {
    const ref = {
      ...routeA,
      kind: "ask",
      connectionEpoch: 1,
      nativeId: callId,
    };
    askRef = ref;
    router.receiveRequest(ref, { kind: "ask", text: question });
    markAskStarted();
    const decision = await router.waitForDecision(ref);
    if (decision.kind !== "answer") {
      throw new Error("ask_user requires a text answer");
    }
    return decision.text;
  });

  const refB = makeRequestRef(routeB, "permit", 1, "7");
  router.receiveRequest(refB, {
    kind: "permit",
    text: "运行一次语法检查",
    command: "node --check test/csv.test.cjs",
    scope: "C:/work",
  });

  try {
    const toolPromise = callAskUser(bridge, "文件末尾要不要保留换行？");
    await askStarted;
    const bothPending =
      router.getState(askRef) === "pending" &&
      router.getState(refB) === "pending";

    await router.sendMember(routeB, "补充：只检查测试文件");
    const ordinaryTextKeptPending =
      router.getState(askRef) === "pending" &&
      router.getState(refB) === "pending";

    const beforeDecision = {
      executions,
      nativeDecisions: members.countFor(refB, "decision"),
      askPending: router.getState(askRef),
      permitPending: router.getState(refB),
    };

    const view = createViewState([
      {
        id: "pane_B",
        role: "cases",
        product: "OpenCode",
        nodeId: "cases",
        status: "awaiting_permission",
        entries: [],
        lastProgressAt: null,
        pendingApprovals: [
          {
            ref: refB,
            title: "运行一次语法检查",
            command: "node --check test/csv.test.cjs",
            scope: "C:/work",
          },
        ],
        inputEnabled: false,
        canSend: false,
        scrollOffset: 0,
        search: "",
        expanded: false,
      },
    ]);
    const commands = handleUiAction(view, {
      type: "approve",
      requestRef: refB,
    });
    const decisionCommand = commands.find(
      (command) => command.kind === "send-decision",
    );
    const bAnswer = decisionCommand
      ? await router.answer(refB, {
          kind: decisionCommand.decision,
        })
      : null;
    const afterDecision = {
      executions,
      nativeDecisions: members.countFor(refB, "decision"),
      bAnswer,
    };

    const aAnswer = await router.answer(askRef, {
      kind: "answer",
      text: "保留末尾换行",
    });
    const toolAnswer = await toolPromise;

    const matchedNativeReceipts =
      members.countFor(refB, "decision") + members.countFor(askRef, "reply");

    return {
      bothPending,
      ordinaryTextKeptPending,
      beforeDecision,
      afterDecision,
      managementCommand: decisionCommand?.kind ?? null,
      aAnswer,
      toolAnswer,
      matchedNativeReceipts,
      leadForwardedBoth:
        lead.records.length === 2 &&
        lead.records.some((record) => record.ref.sessionId === routeA.sessionId) &&
        lead.records.some((record) => record.ref.sessionId === routeB.sessionId),
      routerAudit: router.audit,
    };
  } finally {
    bridge.close();
  }
}

