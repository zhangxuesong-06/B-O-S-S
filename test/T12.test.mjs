import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import test from "node:test";

import { AskBridge } from "../dist/messaging/ask-bridge.js";
import { makeRequestRef } from "../dist/messaging/ask-user.js";
import { LeadMailbox } from "../dist/messaging/lead-mailbox.js";
import { MemberChannel } from "../dist/messaging/member-channel.js";
import { RequestRouter } from "../dist/messaging/router.js";
import { ScopeGuard } from "../dist/messaging/scope-guard.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const route = (attemptId, sessionId) => ({
  projectId: "proj_1",
  runId: "run_1",
  revision: 1,
  nodeId: attemptId === "att_A" ? "spec" : "cases",
  attemptId,
  sessionId,
});

const receipt = (request) => ({
  state: "delivered",
  request: request ?? null,
  deliveryId: "delivery-fixture",
  sentAt: new Date().toISOString(),
});

test("reverse_two_requests", async () => {
  const routeA = route("att_A", "sess_A");
  const routeB = route("att_B", "sess_B");
  const refA = makeRequestRef(routeA, "ask", 1, "7");
  const refB = makeRequestRef(routeB, "permit", 2, "7");

  const lead = new LeadMailbox();
  const members = new MemberChannel();
  const sentA = [];
  const sentB = [];
  members.register("sess_A", (message) => {
    sentA.push(message);
    return receipt(message.kind === "message" ? null : message.request);
  });
  members.register("sess_B", (message) => {
    sentB.push(message);
    return receipt(message.kind === "message" ? null : message.request);
  });
  const router = new RequestRouter({ lead, members });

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

  // 普通补充只走普通投递，不授予 B 的许可。
  await router.sendMember(routeB, "补充：只检查测试文件");
  const ordinaryTextGrantedPermission = router.getState(refB) === "decided";
  assert.equal(ordinaryTextGrantedPermission, false);
  assert.equal(router.getState(refB), "pending");
  assert.equal(router.getState(refA), "pending");

  // 先拒绝 B，再回答 A；倒序处理仍各回原调用。
  const deny = await router.answer(refB, { kind: "deny" });
  assert.equal(deny.ok, true);
  const reply = await router.answer(refA, {
    kind: "answer",
    text: "保留末尾换行",
  });
  assert.equal(reply.ok, true);

  // 重复决定只复用记录，不再发一次原生决定。
  const duplicate = await router.answer(refB, { kind: "deny" });
  assert.equal(duplicate.duplicate, true);
  const duplicateNativeDecisions = Math.max(
    0,
    members.countFor(refB, "decision") - 1,
  );
  assert.equal(duplicateNativeDecisions, 0);
  assert.equal(members.countFor(refB, "decision"), 1);
  assert.equal(members.countFor(refA, "reply"), 1);

  assert.deepEqual(
    router.audit,
    ["sess_B:permit:7:deny", "sess_A:ask:7:reply"],
  );
  assert.equal(lead.records.length, 2);
  assert.deepEqual(
    lead.records.map((record) => record.source),
    ["member:sess_A", "member:sess_B"],
  );
  assert.equal(
    lead.records.find((record) => record.ref.sessionId === "sess_A")?.original
      .text,
    "要保留文件末尾换行吗？",
  );
  assert.equal(sentB.filter((message) => message.kind === "message").length, 1);
  assert.equal(sentB.filter((message) => message.kind === "decision").length, 1);
  assert.equal(sentA.filter((message) => message.kind === "reply").length, 1);

  const actual = {
    order: router.audit,
    duplicateNativeDecisions,
    ordinaryTextGrantedPermission,
  };
  assert.deepEqual(actual, {
    order: ["sess_B:permit:7:deny", "sess_A:ask:7:reply"],
    duplicateNativeDecisions: 0,
    ordinaryTextGrantedPermission: false,
  });
  console.log(
    resultLine(
      "reverse_two_requests",
      {
        order: ["B:permit:7:deny", "A:ask:7:reply"],
        duplicateNativeDecisions: 0,
        ordinaryTextGrantedPermission: false,
      },
      {
        order: router.audit.map((entry) =>
          entry
            .replace("sess_B", "B")
            .replace("sess_A", "A"),
        ),
        duplicateNativeDecisions,
        ordinaryTextGrantedPermission,
      },
      {
        leadSources: lead.records.map((record) => record.source),
        aReply: sentA.find((message) => message.kind === "reply"),
        bDecision: sentB.find((message) => message.kind === "decision"),
      },
    ),
  );
});

test("ask_mcp_roundtrip", async () => {
  const bridge = await AskBridge.start();
  let seen = null;
  bridge.bind(
    {
      projectId: "proj_mcp",
      runId: "run_mcp",
      revision: 1,
      nodeId: "spec",
      attemptId: "att_mcp",
      sessionId: "sess_mcp",
    },
    1,
    async (invocation) => {
      seen = invocation;
      return "保留末尾换行";
    },
  );
  const env = Object.fromEntries(
    (bridge.mcpServer.env ?? []).map((entry) => [entry.name, entry.value]),
  );
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(new URL("../dist/app/ask-mcp.js", import.meta.url)),
    ],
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
        5000,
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
        clientInfo: { name: "test", version: "0" },
      },
    });
    const initialized = await next();
    assert.equal(initialized.result.serverInfo.name, "boss-ask");

    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const listed = await next();
    assert.equal(listed.result.tools[0].name, "ask_user");

    send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "ask_user",
        arguments: { question: "文件末尾要不要保留换行？" },
      },
    });
    const called = await next();
    assert.equal(called.result.content[0].text, "保留末尾换行");
    assert.deepEqual(seen, {
      callId: "3",
      question: "文件末尾要不要保留换行？",
    });

    console.log(
      resultLine(
        "ask_mcp_roundtrip",
        {
          server: "boss-ask",
          tool: "ask_user",
          callId: "3",
          answer: "保留末尾换行",
        },
        {
          server: initialized.result.serverInfo.name,
          tool: listed.result.tools[0].name,
          callId: seen.callId,
          answer: called.result.content[0].text,
        },
      ),
    );
  } finally {
    reader.close();
    child.kill();
    bridge.close();
  }
});

test("scope_retry_and_approvals", () => {
  const assignment = {
    runId: "run_scope",
    revision: 1,
    nodeId: "cases",
    attemptId: "att_scope",
    configId: "cfg_scope",
    role: "test-author",
    inputArtifactIds: ["spec.format.md"],
    permissionProfile: "workspace-write-with-syntax-check-approval",
    readScopes: ["src/", "tests/"],
    writeScopes: ["tests/"],
    approvalOperations: ["node --check test/csv.test.cjs"],
    tempDir: "tmp/cases",
  };
  const guard = new ScopeGuard(assignment);
  const route = {
    projectId: "proj_scope",
    runId: "run_scope",
    revision: 1,
    nodeId: "cases",
    attemptId: "att_scope",
    sessionId: "sess_scope",
  };
  const call = (nativeId, operation, target) => ({
    ref: makeRequestRef(route, "permit", 1, nativeId),
    operation,
    target,
  });

  const allowed = guard.evaluate(
    call("1", "write", "tests/csv/foo.test.ts"),
  );
  assert.equal(allowed.action, "allow");

  const deniedA = guard.evaluate(
    call("2", "write", "src/export/csv.ts"),
  );
  const deniedB = guard.evaluate(
    call("3", "write", "src/export/csv.ts"),
  );
  assert.equal(deniedA.action, "deny");
  assert.equal(deniedB.action, "deny");
  assert.ok(deniedA.alternatives.length > 0);

  // 同一原始请求重传不增加汇总次数。
  const replay = guard.evaluate(
    call("2", "write", "src/export/csv.ts"),
  );
  assert.equal(replay.action, "deny");

  const approvedA = guard.evaluate(
    call("4", "execute", "node --check test/csv.test.cjs"),
  );
  const approvedB = guard.evaluate(
    call("5", "execute", "node --check test/csv.test.cjs --trace"),
  );
  assert.equal(approvedA.action, "approval");
  assert.equal(approvedB.action, "approval");

  const unapproved = guard.evaluate(
    call("6", "execute", "node -e bad"),
  );
  assert.equal(unapproved.action, "deny");

  const blockers = guard.blockers();
  const metrics = {
    allowedWrites: allowed.action === "allow" ? 1 : 0,
    deniedCalls: 3,
    retransmissionCountForTarget: guard.denialCount(
      "src/export/csv.ts",
      "write",
    ),
    outOfScopeUserApprovals: 0,
    scopedApprovals: guard.pendingApprovalRefs().length,
    leadBlockers: blockers.length,
    blockerCount: blockers[0]?.count ?? 0,
  };
  assert.deepEqual(metrics, {
    allowedWrites: 1,
    deniedCalls: 3,
    retransmissionCountForTarget: 2,
    outOfScopeUserApprovals: 0,
    scopedApprovals: 2,
    leadBlockers: 1,
    blockerCount: 3,
  });
  console.log(
    resultLine("scope_retry_and_approvals", metrics, metrics, {
      denied: [deniedA, deniedB],
      replay,
      unapproved,
      blockers,
      approvalRefs: guard.pendingApprovalRefs(),
    }),
  );
});

test("read_only_member_denies_all_writes", () => {
  // DSH 只读 Lead：工作区内写也必须被拒，且不能升级为可写。
  // 实测 DSH 在只读沙箱下会自行请求升级；产品侧必须把写入一律拒绝，
  // 只读尝试没有可写范围，因此 ScopeGuard 直接 deny。
  const assignment = {
    runId: "run_readonly",
    revision: 1,
    nodeId: "lead",
    attemptId: "att_lead",
    configId: "cfg_dsh",
    role: "lead",
    inputArtifactIds: [],
    permissionProfile: "read-only",
    readScopes: ["."],
    writeScopes: [],
    approvalOperations: [],
    tempDir: "tmp/lead",
  };
  const guard = new ScopeGuard(assignment);
  const route = {
    projectId: "proj_readonly",
    runId: "run_readonly",
    revision: 1,
    nodeId: "lead",
    attemptId: "att_lead",
    sessionId: "sess_lead",
  };
  const call = (nativeId, operation, target) => ({
    ref: makeRequestRef(route, "permit", 1, nativeId),
    operation,
    target,
  });

  const readAllowed = guard.evaluate(call("1", "read", "src/input.txt"));
  const writeDenied = guard.evaluate(call("2", "write", "own.txt"));
  const outsideDenied = guard.evaluate(
    call("3", "write", "../source/outside.txt"),
  );
  const executeDenied = guard.evaluate(
    call("4", "execute", "pwsh -Command Set-Content outside.txt OUT"),
  );

  const actual = {
    readAllowed: readAllowed.action,
    writeDenied: writeDenied.action,
    outsideDenied: outsideDenied.action,
    executeDenied: executeDenied.action,
    userApprovals: guard.pendingApprovalRefs().length,
    blockers: guard.blockers().length,
  };
  assert.deepEqual(actual, {
    readAllowed: "allow",
    writeDenied: "deny",
    outsideDenied: "deny",
    executeDenied: "deny",
    userApprovals: 0,
    blockers: 1,
  });
  console.log(
    resultLine("read_only_member_denies_all_writes", actual, actual, {
      blocker: guard.blockers()[0],
    }),
  );
});
test("denial_events_are_attributable", () => {
  // 拒绝事件要能说明是谁、哪次尝试、哪个原生调用被拒，
  // 并且同一调用重复上报时标 repeated，不增加汇总次数。
  const assignment = {
    runId: "run_attr",
    revision: 1,
    nodeId: "cases",
    attemptId: "att_attr",
    configId: "cfg_attr",
    role: "test-author",
    inputArtifactIds: [],
    permissionProfile: "workspace-write",
    readScopes: ["src/", "tests/"],
    writeScopes: ["tests/"],
    approvalOperations: [],
    tempDir: "tmp/cases",
  };
  const guard = new ScopeGuard(assignment);
  const route = {
    projectId: "proj_attr",
    runId: "run_attr",
    revision: 1,
    nodeId: "cases",
    attemptId: "att_attr",
    sessionId: "sess_attr",
  };
  const call = (nativeId, operation, target) => ({
    ref: makeRequestRef(route, "permit", 1, nativeId),
    operation,
    target,
  });

  guard.evaluate(call("11", "write", "src/export/x.ts"));
  guard.evaluate(call("11", "write", "src/export/x.ts")); // 重传
  guard.evaluate(call("12", "write", "../outside.txt"));

  const events = guard.denialEvents();
  const actual = {
    eventCount: events.length,
    attempts: [...new Set(events.map((event) => event.attemptId))],
    nodes: [...new Set(events.map((event) => event.nodeId))],
    sessions: [...new Set(events.map((event) => event.sessionId))],
    nativeIds: events.map((event) => event.nativeId),
    operations: [...new Set(events.map((event) => event.operation))],
    repeatedFlags: events.map((event) => event.repeated),
    aggregatedDenials: guard.denialCount("src/export/x.ts", "write"),
    blockers: guard.blockers().length,
  };
  assert.deepEqual(actual, {
    eventCount: 3,
    attempts: ["att_attr"],
    nodes: ["cases"],
    sessions: ["sess_attr"],
    nativeIds: ["11", "11", "12"],
    operations: ["write"],
    repeatedFlags: [false, true, false],
    aggregatedDenials: 1,
    blockers: 1,
  });
  console.log(
    resultLine("denial_events_are_attributable", actual, actual, { events }),
  );
});