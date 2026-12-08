import assert from "node:assert/strict";
import test from "node:test";

import { makeRequestRef } from "../dist/messaging/ask-user.js";
import { requestKey } from "../dist/core/validate.js";
import { computeLayout } from "../dist/ui/layout.js";
import { listApprovals } from "../dist/ui/management.js";
import { buildRelationships } from "../dist/ui/relationships.js";
import {
  createViewState,
  handleUiAction,
  reduceView,
  renderView,
} from "../dist/ui/transcript.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const route = (attemptId, sessionId, nodeId) => ({
  projectId: "proj_1",
  runId: "run_1",
  revision: 1,
  nodeId,
  attemptId,
  sessionId,
});

const pane = (id, role, status = "running") => ({
  id,
  role,
  product: "fixture",
  nodeId: role,
  status,
  entries: [],
  lastProgressAt: null,
  pendingApprovals: [],
  inputEnabled: false,
  canSend: true,
  scrollOffset: 0,
  search: "",
  expanded: false,
});

test("scroll_does_not_type", () => {
  const refA = makeRequestRef(route("att_A", "sess_A", "spec"), "ask", 1, "7");
  const refB = makeRequestRef(route("att_B", "sess_B", "cases"), "permit", 2, "7");

  let view = createViewState([pane("pane_A", "spec"), pane("pane_B", "cases")]);
  view = reduceView(view, {
    type: "message",
    paneId: "pane_A",
    text: "开始约定 CSV 格式",
    time: "10:00",
  });
  view = reduceView(view, {
    type: "permission.request",
    paneId: "pane_A",
    requestRef: refA,
    title: "要保留末尾换行吗？",
    time: "10:01",
  });
  view = reduceView(view, {
    type: "message",
    paneId: "pane_B",
    text: "正在写回归用例",
    time: "10:02",
  });
  view = reduceView(view, {
    type: "permission.request",
    paneId: "pane_B",
    requestRef: refB,
    title: "运行语法检查",
    command: "node --check test/csv.test.cjs",
    scope: "C:/work",
    time: "10:03",
  });

  const beforeHeartbeat = view.panes.find(
    (candidate) => candidate.id === "pane_A",
  ).lastProgressAt;
  view = reduceView(view, {
    type: "heartbeat",
    paneId: "pane_A",
    time: "10:04",
  });
  const heartbeatAdvancedProgress =
    view.panes.find((candidate) => candidate.id === "pane_A")
      .lastProgressAt !== beforeHeartbeat;
  assert.equal(heartbeatAdvancedProgress, false);

  // 滚动、搜索、展开三次都只改本地视图，不产生任何成员输入。
  const browsingCommands = [
    handleUiAction(view, { type: "scroll", paneId: "pane_A", delta: 3 }),
    handleUiAction(view, { type: "search", paneId: "pane_A", query: "CSV" }),
    handleUiAction(view, { type: "expand", paneId: "pane_A" }),
  ].flat();
  const inputBytesFromBrowsing = browsingCommands.filter(
    (command) =>
      command.kind === "send-member" || command.kind === "send-decision",
  ).length;
  assert.equal(inputBytesFromBrowsing, 0);

  // 焦点切到 B 后批准 A 的请求，仍必须绑定 A 的原 RequestRef。
  const focused = reduceView(view, { type: "focus", paneId: "pane_B" });
  const approveCommands = handleUiAction(focused, {
    type: "approve",
    requestRef: refA,
  });
  const decisionCommand = approveCommands.find(
    (command) => command.kind === "send-decision",
  );
  const approvalTarget =
    decisionCommand &&
    requestKey(decisionCommand.request) === requestKey(refA)
      ? "original-request"
      : "wrong-target";
  assert.equal(approvalTarget, "original-request");

  // 成员输入默认关闭；浏览动作不会打开输入框。
  const hiddenInput = handleUiAction(view, {
    type: "sendMember",
    paneId: "pane_A",
    text: "不应该发出",
  });
  assert.equal(hiddenInput.length, 0);
  const toggle = handleUiAction(view, {
    type: "toggleMemberInput",
    paneId: "pane_A",
  });
  assert.equal(toggle[0].kind, "set-member-input");
  const enabledView = reduceView(view, {
    type: "memberInput",
    paneId: "pane_A",
    enabled: true,
  });
  const send = handleUiAction(enabledView, {
    type: "sendMember",
    paneId: "pane_A",
    text: "只发普通补充",
  });
  assert.equal(send[0].kind, "send-member");

  // 窄窗仍能切回原会话；窗格数不因宽度丢失。
  const narrowFrame = renderView(view, { columns: 40, rows: 12 });
  assert.equal(narrowFrame.panes.length, 2);
  const narrowBack = handleUiAction(narrowFrame ? view : view, {
    type: "focusPane",
    paneId: "pane_A",
  }).some((command) => command.kind === "focus-pane" && command.paneId === "pane_A");
  assert.equal(narrowBack, true);
  assert.deepEqual(computeLayout(["a", "b"], { columns: 41, rows: 12 }), [
    { paneId: "a", x: 0, y: 1, width: 20, height: 8 },
    { paneId: "b", x: 20, y: 1, width: 21, height: 8 },
  ]);

  assert.equal(listApprovals(view).length, 2);
  const relationships = buildRelationships(
    {
      edges: [{ from: "spec", to: "cases", kind: "depends_on" }],
    },
    view,
  );
  assert.equal(relationships[0].jumpPaneId, "pane_A");

  const actual = {
    inputBytesFromBrowsing,
    approvalTarget,
    heartbeatAdvancedProgress,
  };
  assert.deepEqual(actual, {
    inputBytesFromBrowsing: 0,
    approvalTarget: "original-request",
    heartbeatAdvancedProgress: false,
  });
  console.log(
    resultLine(
      "scroll_does_not_type",
      {
        inputBytesFromBrowsing: 0,
        approvalTarget: "original-request",
        heartbeatAdvancedProgress: false,
      },
      actual,
      {
        panes: view.panes.length,
        pendingApprovals: listApprovals(view).length,
        narrowPanes: narrowFrame.panes.length,
        frameLines: narrowFrame.lines.length,
      },
    ),
  );
});

test("host_denial_shown_as_attributable_entry", () => {
  // 宿主拒绝要在对应成员窗格里显示成可归属条目，
  // 不能混成成员失败，也不能推进进展时间。
  const base = createViewState([
    {
      id: "pane-b",
      role: "test-author",
      product: "OpenCode",
      nodeId: "cases",
      status: "running",
      entries: [],
      lastProgressAt: "2026-01-01T00:00:00.000Z",
      pendingApprovals: [],
      inputEnabled: false,
      canSend: false,
      scrollOffset: 0,
      search: "",
      expanded: false,
    },
  ]);
  const denied = reduceView(base, {
    type: "scope.denied",
    paneId: "pane-b",
    nativeId: "call_7",
    operation: "write",
    target: "src/export/x.ts",
    reason: "write target is outside this attempt's writable scope",
    repeated: false,
    time: "2026-01-01T00:01:00.000Z",
  });
  const repeated = reduceView(denied, {
    type: "scope.denied",
    paneId: "pane-b",
    nativeId: "call_7",
    operation: "write",
    target: "src/export/x.ts",
    reason: "write target is outside this attempt's writable scope",
    repeated: true,
    time: "2026-01-01T00:02:00.000Z",
  });
  const pane = repeated.panes[0];
  const actual = {
    entries: pane.entries.length,
    kinds: pane.entries.map((entry) => entry.kind),
    sources: pane.entries.map((entry) => entry.source),
    firstText: pane.entries[0]?.text ?? "",
    repeatedMarked: pane.entries[1]?.text.includes("重复上报") === true,
    progressAdvanced: pane.lastProgressAt !== "2026-01-01T00:00:00.000Z",
    status: pane.status,
  };
  assert.deepEqual(actual, {
    entries: 2,
    kinds: ["denial", "denial"],
    sources: ["host:call_7", "host:call_7"],
    firstText:
      "宿主拒绝 write src/export/x.ts · write target is outside this attempt's writable scope",
    repeatedMarked: true,
    progressAdvanced: false,
    status: "running",
  });
  console.log(
    resultLine("host_denial_shown_as_attributable_entry", actual, actual),
  );
});