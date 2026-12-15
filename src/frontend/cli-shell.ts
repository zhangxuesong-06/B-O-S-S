/**
 * 当前 CLI 的前端外壳（前后端架构 Task 6）。
 *
 * 这里是"第一个客户端"：它只通过 `FrontendClient` 读快照、收事件、发命令，
 * 再把结果投影成现有 CLI 的输出形状。命令编排（建任务、确认、启动、交付）
 * 不在这里做决定——由后端命令的回执给出结果。
 */

import type { RequestRef } from "../core/contracts.js";
import { requestKey } from "../core/validate.js";
import {
  listApprovals,
  type ApprovalView,
  type ManagementAction,
} from "../ui/management.js";
import { renderView, type UiPane, type ViewState } from "../ui/transcript.js";
import type {
  ClientCommand,
  BackendSnapshot,
  ClientReceipt,
  FrontendCapability,
  RunSnapshot,
} from "./contracts.js";
import type { FrontendClient } from "./client.js";

/** 歧义时列给用户的候选；形状与后端 `ERR_REQUEST_AMBIGUOUS` 回执一致。 */
export interface RequestCandidate {
  requestKey: string;
  kind: "ask" | "permit";
  text: string;
  command: string | null;
}

export type PickedRequest =
  | { ok: true; request: RequestRef; text: string; command: string | null }
  | { ok: false; candidates: RequestCandidate[]; reason?: string };

/**
 * 从快照里挑出这次决定要作用于的那条待办请求。
 *
 * 消歧规则（与后端一致）：
 * - 只看该运行、该 `kind`、仍待决的请求；`kind` 是区分维度，所以
 *   "1 条 permit + 1 条 ask" 不算歧义；
 * - 给了 `requestKey`：精确匹配那一条，不再看数量；
 * - 恰好一条：取它；
 * - 多条：**拒绝**并列出候选——静默取第一条会让用户以为在批准 A、实际批准 B。
 *
 * 候选顺序按快照 `requests[]`，与后端歧义回执的 `candidates` 一致；不经
 * `listApprovals`（那是窗格在前、未归属在后，顺序不同）。
 *
 * 给了 key 却匹配不上（不存在，或已经不再是待决）时返回带 `reason` 的失败，
 * 且不列候选：候选列表是给"还没选"的用户的，已经选了却落空时列候选只会
 * 让用户以为自己选对了其中一条。
 */
export function pickPendingRequest(
  snapshot: BackendSnapshot,
  runId: string,
  kind: "ask" | "permit",
  key?: string,
): PickedRequest {
  const pending = snapshot.requests.filter(
    (entry) =>
      entry.status === "pending" && entry.kind === kind && entry.request.runId === runId,
  );
  if (key !== undefined) {
    const chosen = pending.find((entry) => requestKey(entry.request) === key);
    if (chosen) {
      return { ok: true, request: chosen.request, text: chosen.text, command: chosen.command };
    }
    return { ok: false, candidates: [], reason: "no pending request matches that key" };
  }
  const first = pending[0];
  if (pending.length === 1 && first) {
    return {
      ok: true,
      request: first.request,
      text: first.text,
      command: first.command,
    };
  }
  return {
    ok: false,
    candidates: pending.map((entry) => ({
      requestKey: requestKey(entry.request),
      kind: entry.kind,
      text: entry.text,
      command: entry.command,
    })),
  };
}

/** `run watch` 等旧命令沿用的运行记录形状。 */
export interface LegacyPendingRequest {
  request: RequestRef;
  text: string;
  command: string | null;
}

export interface LegacyWatch {
  runId: string;
  graphId: string;
  revision: number;
  status: string;
  reason?: string;
  mode?: "live" | "synthetic" | "team";
  /** 这次运行改了哪里；没有证据时为 null（运行副本路径没被记进状态）。 */
  workspace: string | null;
  /** 这次运行实际用的成员与 Lead；未用到的为 null。 */
  member: { agentId: string; product: string; model: string | null } | null;
  lead: { agentId: string; product: string; model: string | null } | null;
  /** 运行什么时候开始；前端副本未带时为 null。 */
  createdAt: string | null;
  /** 同屏视图路径；`run watch` 用它重开视图。 */
  viewPath: string | null;
  pendingRequests: LegacyPendingRequest[];
  view?: { lines: string[]; panes: number };
  delivery?: {
    pending: number;
    deletions: number;
    status: string;
    detail?: string;
  };
  daemonCount: number;
  daemonInstanceId?: string;
  /** 多节点运行的宿主验收记录；前端只展示。 */
  verification?: {
    command: string | null;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    attempts: number;
  };
  /**
   * 团队运行的证据摘要；单会话与图运行为 `null`。
   *
   * 保留 `null` 而不是省略字段：契约用 `null` 表达"这次运行没有团队证据"，
   * 用真值判断省略掉会让客户端分不清"没有证据"与"这个投影没带这一项"。
   */
  team: {
    askToolAnswer: string;
    userDecisionSource: string;
    executions: number;
  } | null;
}

/** 起始行：后端启动事件给出的运行信息；字段缺失时按空值显示，不编造。 */
export interface StartedRunLine {
  runId: string;
  graphId?: string;
  revision?: number;
  status: string;
  pendingRequests: LegacyPendingRequest[];
  createdAt?: string;
}

export interface StartRunOutcome {
  runId: string;
  graphId?: string;
  revision?: number;
  status: string;
  reason?: string;
  pendingRequests: LegacyPendingRequest[];
  daemonCount?: number;
  result?: Record<string, unknown>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asText = (value: unknown): string => (typeof value === "string" ? value : "");

const asCount = (value: unknown): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;

const startedRunOf = (value: unknown): StartedRunLine | null => {
  if (!isRecord(value)) return null;
  const runId = asText(value.runId);
  if (!runId) return null;
  const pending = Array.isArray(value.pendingRequests) ? value.pendingRequests : [];
  return {
    runId,
    status: asText(value.status),
    pendingRequests: pending.filter(isRecord).map((entry) => ({
      request: entry.request as RequestRef,
      text: asText(entry.text),
      command: typeof entry.command === "string" ? entry.command : null,
    })),
    ...(typeof value.graphId === "string" ? { graphId: value.graphId } : {}),
    ...(typeof value.revision === "number" ? { revision: value.revision } : {}),
    ...(typeof value.createdAt === "string" ? { createdAt: value.createdAt } : {}),
  };
};

/** 视图里当前运行的头部（去掉没有的字段），供起始行使用。 */
const headerLine = (view: ViewState): StartedRunLine | null => {
  const run = view.run;
  if (!run || !run.runId) return null;
  return {
    runId: run.runId,
    status: run.status,
    pendingRequests: listApprovals(view).map((approval) => ({
      request: approval.request,
      text: approval.title,
      command: approval.command,
    })),
    ...(run.graphId ? { graphId: run.graphId } : {}),
    ...(typeof run.revision === "number" ? { revision: run.revision } : {}),
    ...(run.createdAt ? { createdAt: run.createdAt } : {}),
  };
};

/**
 * 启动一次运行。
 *
 * - 完成回执：起始行取自命令期间收到的 `run.started` 事件（回执里的运行
 *   已是结束状态），结束状态取回执。
 * - 接受回执：后端稍后给出结果；等到这次启动的运行结束为止。
 * - 拒绝、失败或未知：不产生起始行，直接报错。
 *
 * 同一次调用只报告它自己这次启动的运行：等待期间别的运行结束不算。
 */
export async function startRun(
  client: FrontendClient,
  command: ClientCommand & { type: "run.start" },
  onStarted: (run: StartedRunLine) => void | Promise<void>,
  timeoutMs = 600_000,
): Promise<StartRunOutcome> {
  const previousRunId = client.runId;
  const before = client.finished;
  // 闭包里写入、闭包外读取：用容器对象，避免类型被收窄成 never。
  const started: { line: StartedRunLine | null } = { line: null };
  const finished: { value: { runId: string; status: string; reason?: string } | null } = {
    value: null,
  };
  let startedCall: Promise<void> | null = null;

  // 起始行在启动事件到达时就报：运行即使随后失败，用户也已经看到它启动了。
  const off = client.onChange((_snapshot, view) => {
    if (started.line) return;
    const line = headerLine(view);
    if (!line || line.runId === previousRunId) return;
    started.line = line;
    startedCall = Promise.resolve(onStarted(line));
  });

  /** 报起始行：已由事件报过就不再报；否则用回执或兜底行补报一次。 */
  const reportStarted = async (fallback: StartedRunLine | null): Promise<StartedRunLine> => {
    if (started.line) {
      if (startedCall) await startedCall;
      return started.line;
    }
    const line = fallback ?? { runId: "", status: "", pendingRequests: [] };
    started.line = line;
    startedCall = Promise.resolve(onStarted(line));
    await startedCall;
    return line;
  };

  try {
    const receipt = await client.send(command);
    const fromReceipt = startedRunOf(receipt.result?.run);
    if (receipt.status !== "completed" && receipt.status !== "accepted") {
      // 运行确实启动过（事件已到）就把起始行报完，再报错。
      if (startedCall) await startedCall;
      throw new Error(receipt.detail ?? `run.start ${receipt.status}`);
    }

    // 后台运行：回执是 completed + result.background = true，只表示"已启动"，
    // 结束状态随 run.finished 事件到达。把回执里的 running 当最终状态会漏掉
    // 启动后才发生的失败。
    const background =
      receipt.status === "accepted" || receipt.result?.background === true;
    if (!background) {
      // 阻塞语义：命令期间发布的事件按约定先于回执送达；回执到手时把它们收齐。
      await client.sync();
      const line = await reportStarted(fromReceipt);
      const run = isRecord(receipt.result?.run) ? receipt.result.run : {};
      const result = receipt.result ?? {};
      return {
        runId: line.runId,
        status: asText(run.status) || line.status,
        pendingRequests: line.pendingRequests,
        ...(typeof run.graphId === "string" ? { graphId: run.graphId } : {}),
        ...(typeof run.revision === "number" ? { revision: run.revision } : {}),
        ...(typeof run.reason === "string" ? { reason: run.reason } : {}),
        ...(typeof result.daemonCount === "number" ? { daemonCount: result.daemonCount } : {}),
        result,
      };
    }

    const ready = await client.waitFor(() => {
      const current = client.finished;
      if (!current || current === before) return false;
      if (previousRunId && current.runId === previousRunId) return false;
      finished.value = current;
      return true;
    }, timeoutMs);
    const done = finished.value;
    if (!ready || !done) throw new Error(`run.start timed out after ${timeoutMs}ms`);
    const line = await reportStarted(
      fromReceipt ?? { runId: done.runId, status: "running", pendingRequests: [] },
    );
    return {
      runId: done.runId,
      status: done.status,
      pendingRequests: line.pendingRequests,
      // 失败或阻塞的原因随 run.finished 的 payload.reason 到达。
      ...(done.reason ? { reason: done.reason } : {}),
    };
  } finally {
    off();
  }
}

/** 把后端快照投影成 `run watch` 的旧形状。 */
export function legacyWatch(snapshot: BackendSnapshot): LegacyWatch {
  const run: RunSnapshot | null = snapshot.run;
  if (!run) throw new Error("no run to watch");
  const frame = renderView(
    {
      panes: snapshot.panes.map((pane) => ({
        id: pane.paneId,
        role: pane.role,
        product: pane.product,
        nodeId: pane.nodeId,
        status: pane.status,
        entries: pane.entries.map((entry) => ({ ...entry })),
        lastProgressAt: pane.lastProgressAt,
        pendingApprovals: pane.pendingApprovals.map((approval) => ({ ...approval })),
        inputEnabled: pane.inputEnabled,
        canSend: pane.capabilities.includes("send"),
        scrollOffset: 0,
        search: "",
        expanded: false,
        runId: pane.runId,
        attemptId: pane.attemptId,
        sessionId: pane.sessionId,
        agentId: pane.agentId,
        source: pane.source,
        attach: pane.attach,
        capabilities: [...pane.capabilities],
        screen: pane.screen,
        manualTakeover: pane.manualTakeover,
        operator: pane.operator,
      })),
      activePaneId: snapshot.panes[0]?.paneId ?? "",
      focus: "transcript",
      revision: snapshot.revision,
      run,
      lastSeq: snapshot.lastSeq,
      unowned: snapshot.requests
        .filter((request) => request.paneId === null && request.status === "pending")
        .map((request) => ({
          ref: request.request,
          title: request.text,
          command: request.command,
          scope: request.scope,
        })),
    },
    { columns: 100, rows: 30 },
  );
  const watched: LegacyWatch = {
    runId: run.runId,
    graphId: run.graphId,
    revision: run.revision,
    status: run.status,
    // 这五项按"`run watch` 的用户需不需要"挑：改了哪里、是谁在跑、什么时候
    // 开始、以及重开视图要用的路径。不搬 graphRevision（revision 已够）与
    // unresolvedRequests（pendingRequests.length 就是它）——同一个事实不给两条路。
    workspace: run.workspace,
    member: run.member,
    lead: run.lead,
    // 前端契约副本里这两项是可选的；缺失时给 null，不编造空串。
    createdAt: run.createdAt ?? null,
    viewPath: run.viewPath ?? null,
    pendingRequests: snapshot.requests
      .filter((request) => request.status === "pending")
      .map((request) => ({
        request: request.request,
        text: request.text,
        command: request.command,
      })),
    // 契约不携带后台实例计数；本机单实例语义下恒为 1。
    daemonCount: 1,
    // team 用 null 表达"没有团队证据"，不能靠真值判断省略：省略会让客户端
    // 分不清"没有证据"与"这个投影没带这一项"。
    team: run.team ?? null,
  };
  if (run.reason) watched.reason = run.reason;
  if (run.mode) watched.mode = run.mode;
  if (run.verification) watched.verification = run.verification;
  if (snapshot.panes.length > 0) {
    watched.view = {
      lines: frame.lines.map((line) => line.replace(/\s+$/, "")),
      panes: snapshot.panes.length,
    };
  }
  if (snapshot.delivery) {
    const delivery: NonNullable<LegacyWatch["delivery"]> = {
      pending: asCount(snapshot.delivery.pending),
      deletions: asCount(snapshot.delivery.deletions),
      status: snapshot.delivery.status,
    };
    if (snapshot.delivery.detail) delivery.detail = snapshot.delivery.detail;
    watched.delivery = delivery;
  }
  return watched;
}

export type Prompt = (question: string, fallback: string) => Promise<string>;

export interface DecisionPrompter {
  /** 把当前管理区里还没问过的请求逐个问一遍。 */
  drain(): Promise<void>;
  /** 本进程内逐个决定：后端在收到决定命令之前不启动自己的等待计时。 */
  readonly awaitDecisions: boolean;
}

/** 一条请求当前的处理状态；键是完整 `requestKey`。 */
export type DecisionState = "submitting" | "accepted" | "refused" | "unknown";

/** 提示器把回执转成用户能看懂的一句话；返回 null 表示成功、不必打扰。 */
export type DecisionReporter = (report: {
  state: DecisionState;
  title: string;
  action: "approve" | "reject" | "answer";
  request: RequestRef;
  /** 明确拒绝时的错误码，如 `ERR_CAPABILITY_REQUIRED`。 */
  code?: string | null;
  detail?: string | null;
  /** 零条命令时的原因（窗格缺能力等）。 */
  noCommandReason?: string;
}) => void;

/** 默认报告：直接打印到标准输出。 */
const defaultReporter: DecisionReporter = (report) => {
  const action =
    report.action === "answer"
      ? "回答"
      : report.action === "approve"
        ? "批准"
        : "拒绝";
  const head = `「${report.title}」${action}`;
  if (report.state === "refused") {
    console.log(
      `${head}未被接受${report.code ? `（${report.code}）` : ""}` +
        `${report.detail ? `：${report.detail}` : ""}`,
    );
    return;
  }
  if (report.state === "unknown") {
    console.log(
      `${head}的结果未知：后端是否记录了这条决定无法确认` +
        `${report.detail ? `（${report.detail}）` : ""}。请核对运行状态后再决定是否重试。`,
    );
    return;
  }
  if (report.noCommandReason) {
    console.log(`${head}没有发出命令：${report.noCommandReason}`);
  }
};

/**
 * 交互式决定提示：每个待决请求只问一次。
 *
 * 提问前先在本地确认这个请求确实能产生决定命令（种类、能力、完整路由）；
 * 问不出命令的请求不打扰用户。`autoApprove` 时批准与回答都自动给出。
 *
 * **回执必须告诉用户**：命令发出不等于后端接受了。区分四种状态——
 * 提交中（已问未回）、已受理、明确被拒（带错误码与原因）、结果未知（传输失败
 * 或回执对不上）。被拒与未知都**不循环重发**：同一次运行里这个请求不再自动问，
 * 直到刷新后状态变化。
 */
export function createDecisionPrompter(
  client: FrontendClient,
  prompt: Prompt,
  autoApprove = false,
  report: DecisionReporter = defaultReporter,
): DecisionPrompter {
  // 完整 requestKey；同一请求的并发提示靠它挡住。
  const asked = new Set<string>();
  return {
    awaitDecisions: true,
    async drain(): Promise<void> {
      // 提问前把已到达的事件收齐：否则会把还没登记的请求漏问，或重复问。
      await client.sync();
      for (const approval of listApprovals(client.view)) {
        const key = requestKey(approval.request);
        // **提问前**就登记：`onChange` 每次事件都会并发触发 `void prompter.drain()`，
        // 登记晚一拍，同一请求会在前一次还在等用户回答时被再问一遍。
        if (asked.has(key)) continue;
        asked.add(key);
        if (approval.request.kind === "ask") {
          // 无人值守时不提问：直接给出默认回答。
          const text = autoApprove
            ? "继续"
            : (await prompt(`${approval.title}\n回答：`, "")).trim();
          if (!text) continue;
          await decide(approval, "answer", text);
          continue;
        }
        // 无人值守时一律批准，不提问。
        const approved = autoApprove
          ? true
          : /^y(es)?$/i.test(
              (
                await prompt(
                  `${approval.title}${approval.command ? `\n  命令：${approval.command}` : ""}\n批准这次操作？[y/N]：`,
                  "n",
                )
              ).trim(),
            );
        await decide(approval, approved ? "approve" : "reject");
      }
    },
  };

  /**
   * 未归属请求的授权核验：按请求的 `nodeId` 在当前视图里找窗格。
   *
   * 事件里的 paneId 可能与快照对不上（单会话实际窗格是 `pane_lead`，事件仍发
   * `pane_edit`），请求会被登记成未归属；`managementCommands` 对未归属请求的
   * `allowed()` 恒为 true，等于跳过能力核对——命令能发出去，后端按真实窗格拒绝。
   *
   * 这里只做**本地**核验，不刷新：`reload` 走 `viewFromSnapshot` 整份重建视图，
   * 事件登记的请求会随快照消失，而"未归属请求必须仍能决定"是既有契约
   * （`a_request_with_no_pane_can_still_be_picked_and_decided`）。
   *
   * 返回 null 表示找不到对应窗格——那就不替后端判断，仍按未归属发出，由回执报告。
   */
  function paneForUnowned(approval: ApprovalView): UiPane | null {
    if (approval.paneId !== null) return null;
    const nodeId = approval.request.nodeId;
    if (!nodeId) return null;
    return client.view.panes.find((pane) => pane.nodeId === nodeId) ?? null;
  }

  /**
   * 问完之后提交，并按回执如实报告。
   *
   * 登记由调用方在**提问前**完成（并发保护），这里只负责提交与报告：命令零条时
   * 说明原因；回执是 `rejected` / `failed` 时带错误码与原因；客户端合成的
   * `unknown` 如实说"结果未知"，不声称成功。
   */
  async function decide(
    approval: ApprovalView,
    action: "approve" | "reject" | "answer",
    answerText?: string,
  ): Promise<void> {
    const base = { title: approval.title, action, request: approval.request };

    // 未归属的请求按 nodeId 找窗格核验能力：没有该能力就不发命令（发了后端也会拒）。
    const needed: FrontendCapability = action === "answer" ? "answer" : "approve";
    const owner = paneForUnowned(approval);
    if (owner && owner.capabilities !== undefined && !owner.capabilities.includes(needed)) {
      report({
        ...base,
        state: "accepted",
        noCommandReason: `窗格 ${owner.id} 没有 ${needed} 能力`,
      });
      return;
    }

    const act: ManagementAction =
      action === "answer"
        ? { type: "answer", requestRef: approval.request, text: answerText ?? "" }
        : { type: action, requestRef: approval.request };

    const receipts = await client.act(act);
    if (receipts.length === 0) {
      // 零条命令不是"成功"：窗格缺能力或路由不全时 managementCommands 不产生命令。
      report({
        ...base,
        state: "accepted",
        noCommandReason:
          approval.paneId === null
            ? "该请求没有可归属的窗格，前端无法按当前授权确认这次操作"
            : `窗格 ${approval.paneId} 没有 ${needed} 能力`,
      });
      return;
    }
    for (const receipt of receipts) {
      if (receipt.status === "rejected" || receipt.status === "failed") {
        report({
          ...base,
          state: "refused",
          code: receipt.code ?? null,
          detail: receipt.detail ?? null,
        });
        continue;
      }
      if (receipt.status === "unknown") {
        report({
          ...base,
          state: "unknown",
          code: receipt.code ?? null,
          detail: receipt.detail ?? null,
        });
      }
    }
  }
}

/** 交付决定：只问一次，交给后端命令写回。`autoApprove` 时不提问。 */
export async function decideDelivery(
  client: FrontendClient,
  runId: string,
  prompt: Prompt,
  autoApprove = false,
): Promise<ClientReceipt | null> {
  const delivery = client.snapshot.delivery;
  if (!delivery || delivery.status !== "pending") return null;
  const approved =
    autoApprove ||
    /^y(es)?$/i.test((await prompt("把改动写回工作目录？[y/N]：", "n")).trim());
  return client.send(
    approved
      ? { type: "delivery.approve", runId }
      : { type: "delivery.reject", runId },
  );
}
