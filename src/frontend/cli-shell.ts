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
    // 真服务给扁平的 `{ runId, graphId, status, background }`；过渡桥接给嵌套的
    // `{ run: {...} }`。两种都认——只认嵌套就读不到本次运行的 runId，
    // 等待终态时只能退回"排除启动前那一次"，别的运行先结束就会被误当成自己的。
    const fromReceipt =
      startedRunOf(receipt.result?.run) ?? startedRunOf(receipt.result);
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

    // 后台运行：只认本次启动的这次运行。
    //
    // 旧实现读单个"最近结束"槽位并只排除 previousRunId——另一次运行先结束时
    // 会被当成自己的终态（同屏里多个运行并行是常态）。现在按本次的 runId 取，
    // 别的运行结束不影响等待；本次运行的终态自己存一份，跨视图重载也还在。
    const ownRunId = fromReceipt?.runId || started.line?.runId || null;
    const ready = await client.waitFor(() => {
      if (ownRunId) {
        const own = client.finishedOf(ownRunId);
        if (!own) return false;
        finished.value = own;
        return true;
      }
      // 事件与回执都没给出 runId 时退回旧判断：只能排除启动前那一次。
      const current = client.finished;
      if (!current || current === before) return false;
      if (previousRunId && current.runId === previousRunId) return false;
      finished.value = current;
      return true;
    }, timeoutMs);
    const done = finished.value;
    if (!ready || !done) throw new Error(`run.start timed out after ${timeoutMs}ms`);
    // 取走：终态按运行存着，不取走会一直留着。
    if (ownRunId) client.takeFinished(ownRunId);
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

/** 交付回执里一条逐项结果。 */
export interface DeliveryOperation {
  path: string;
  status: string;
}

/**
 * 交付回执的读法，供所有入口共用。
 *
 * 契约不约束 `result` 内部的键，所以这里同时认后端现在给的扁平形状
 * （`{ status, operations, applied, conflicted }`）与旧的嵌套形状
 * （`{ delivery: { status } }`）。
 *
 * `command` 是命令本身的结果：只有 `completed` 才有业务状态可读。把它与
 * `status` 分开是因为"命令完成了"不等于"交付成功了"——完成但 `blocked`
 * 是常态，混成一个字段就会把命令状态当成交付状态显示给用户。
 */
export interface DeliveryReceiptView {
  command: ClientReceipt["status"];
  /** 交付业务状态；命令未完成或结果里读不到时为 null。 */
  status: string | null;
  detail: string | null;
  applied: number | null;
  conflicted: number | null;
  operations: DeliveryOperation[];
  /** 命令完成了但结果里没有任何交付状态：调用方应重取该运行并标注未核实。 */
  unverified: boolean;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const readCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** 读一条交付回执；不抛错，被拒/失败/未知都如实给出。 */
export function readDeliveryReceipt(receipt: ClientReceipt): DeliveryReceiptView {
  if (receipt.status !== "completed") {
    return {
      command: receipt.status,
      status: null,
      detail: receipt.detail ?? null,
      applied: null,
      conflicted: null,
      operations: [],
      unverified: false,
    };
  }
  const result = asRecord(receipt.result);
  // 旧的嵌套形状已不再产出，但换接时读方不能断：两种都认。
  const nested = asRecord(result?.delivery);
  const status =
    typeof result?.status === "string"
      ? result.status
      : typeof nested?.status === "string"
        ? nested.status
        : null;
  const operations = Array.isArray(result?.operations)
    ? (result.operations as unknown[]).flatMap((item) => {
        const op = asRecord(item);
        if (!op) return [];
        const path = typeof op.path === "string" ? op.path : null;
        if (!path) return [];
        return [{ path, status: typeof op.status === "string" ? op.status : "unknown" }];
      })
    : [];
  return {
    command: receipt.status,
    status,
    detail: receipt.detail ?? null,
    applied: readCount(result?.applied),
    conflicted: readCount(result?.conflicted),
    operations,
    unverified: status === null,
  };
}

const COMMAND_WORDS: Record<string, string> = {
  accepted: "尚未完成",
  rejected: "被拒绝",
  failed: "失败",
  unknown: "结果未知",
};

/**
 * 交付回执的显示行。所有交互入口共用，避免各写一套把命令状态当交付状态。
 *
 * 命令没完成时不显示任何"交付：…"——用户要的是写回结果，不是命令回执状态。
 */
export function formatDeliveryReceipt(receipt: ClientReceipt): string[] {
  const view = readDeliveryReceipt(receipt);
  if (view.command !== "completed") {
    const reason = view.detail ?? receipt.code ?? "未说明原因";
    return [`交付命令${COMMAND_WORDS[view.command] ?? view.command}：${reason}`];
  }
  const lines = [
    view.status === null ? "交付：结果未核实（回执里没有交付状态）" : `交付：${view.status}`,
  ];
  if (view.detail) lines.push(`说明：${view.detail}`);
  if (view.applied !== null || view.conflicted !== null) {
    lines.push(
      `已写入 ${view.applied ?? "未报告"} 个，冲突 ${view.conflicted ?? "未报告"} 个`,
    );
  }
  for (const op of view.operations) lines.push(`  ${op.status} ${op.path}`);
  return lines;
}

/** 交付前给用户看的清单：相对路径、新建/替换、冲突、待应用与单列的删除数。 */
export function formatDeliveryPreview(
  delivery: NonNullable<BackendSnapshot["delivery"]>,
): string[] {
  const lines = [`待写回 ${delivery.pending} 个文件`];
  for (const item of delivery.items) {
    const mode = item.mode === "replace" ? "替换" : "新建";
    const conflict = item.status === "conflict" ? "（冲突）" : "";
    lines.push(`  ${mode} ${item.path}${conflict}`);
  }
  // 删除条目只报告，不提供逐条选择：后端没有按路径筛删除的入口。
  if (delivery.deletions > 0) lines.push(`另需删除 ${delivery.deletions} 个文件（仅报告）`);
  if (delivery.detail) lines.push(`说明：${delivery.detail}`);
  return lines;
}

/**
 * 交付决定：先看清单再选——全部就绪 / 勾选文件 / 暂不处理 / 拒绝交付。
 *
 * 返回 null 表示没有发任何命令（暂不处理）：交付留在预览里，用户回头还能
 * 再决定。`autoApprove` 时不提问，直接写回全部就绪文件。
 */
export async function decideDelivery(
  client: FrontendClient,
  runId: string,
  prompt: Prompt,
  autoApprove = false,
): Promise<ClientReceipt | null> {
  // 快照可能是另一条运行的：交付要看的是 runId 这一条。
  if (client.snapshot.run?.runId !== runId) await client.reload({ runId });
  let delivery = client.snapshot.delivery;
  if (!delivery || delivery.status !== "pending") return null;

  // 没有明细却有待应用数量：预览读不出来，先刷新一次再下结论。
  if (delivery.items.length === 0 && delivery.pending > 0) {
    await client.reload({ runId });
    delivery = client.snapshot.delivery;
    if (!delivery || delivery.status !== "pending") return null;
    if (delivery.items.length === 0) {
      console.log("预览无法读取：后端报告有待写回项，但清单是空的。");
    }
  }

  if (!autoApprove) {
    for (const line of formatDeliveryPreview(delivery)) console.log(line);
  }
  if (autoApprove) return client.send({ type: "delivery.approve", runId });

  for (;;) {
    const choice = (
      await prompt(
        "写回方式：1 全部就绪，2 勾选文件，3 暂不处理，4 拒绝交付，5 查看某个文件的差异（默认 3）：",
        "3",
      )
    ).trim();

    // 看差异是只读的：看完回到同一个菜单，不改变交付状态。
    if (choice === "5") {
      await showArtifactDiff(client, runId, prompt);
      continue;
    }

    // 暂不处理不发任何命令。
    if (choice === "3" || choice === "") {
      console.log("暂不处理：改动仍在预览里，没有写回任何文件。");
      return null;
    }
    if (choice === "4") return client.send({ type: "delivery.reject", runId });
    // 省略 selectedPaths = 交付全部就绪文件。
    if (choice !== "2") return client.send({ type: "delivery.approve", runId });

    const items = delivery.items;
    for (const [index, item] of items.entries()) {
      console.log(`  ${index + 1}. ${item.path}${item.status === "conflict" ? "（冲突）" : ""}`);
    }
    const answer = (await prompt("要写回的编号（逗号分隔，直接回车=暂不处理）：", "")).trim();
    const tokens = answer.split(/[\s,，]+/).filter(Boolean);
    if (tokens.length === 0) {
      console.log("没有选择任何文件：改动仍在预览里，没有写回任何文件。");
      return null;
    }
    const picked = new Set<number>();
    for (const token of tokens) {
      const index = Number(token);
      if (!Number.isInteger(index) || index < 1 || index > items.length) {
        // 认不出的输入不猜：既不能当成省略（会写回全部），也不能悄悄少写。
        console.log(`无法识别编号「${token}」，暂不处理：没有写回任何文件。`);
        return null;
      }
      picked.add(index);
    }
    const selectedPaths = [...picked]
      .sort((a, b) => a - b)
      .map((index) => (items[index - 1] as { path: string }).path);
    return client.send({ type: "delivery.approve", runId, selectedPaths });
  }
}

/** 逐文件差异预览的读法（后端 2026-12-25e）。 */
export interface ArtifactPreviewView {
  command: ClientReceipt["status"];
  detail: string | null;
  code: string | null;
  path: string | null;
  mode: string | null;
  previewStatus: string | null;
  deliveryStatus: string | null;
  binary: boolean;
  truncated: boolean;
  added: number | null;
  removed: number | null;
  beforeBytes: number | null;
  afterBytes: number | null;
  note: string | null;
  diff: string | null;
}

const asTextOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/** 读一条 `artifact.preview` 回执；不抛错，被拒/失败/未知都如实给出。 */
export function readArtifactPreview(receipt: ClientReceipt): ArtifactPreviewView {
  const result = receipt.status === "completed" ? asRecord(receipt.result) : null;
  return {
    command: receipt.status,
    detail: receipt.detail ?? null,
    code: receipt.code ?? null,
    path: asTextOrNull(result?.path),
    mode: asTextOrNull(result?.mode),
    previewStatus: asTextOrNull(result?.previewStatus),
    deliveryStatus: asTextOrNull(result?.deliveryStatus),
    binary: result?.binary === true,
    truncated: result?.truncated === true,
    added: readCount(result?.added),
    removed: readCount(result?.removed),
    beforeBytes: readCount(result?.beforeBytes),
    afterBytes: readCount(result?.afterBytes),
    note: asTextOrNull(result?.note),
    diff: typeof result?.diff === "string" ? result.diff : null,
  };
}

/** 差异预览的显示行；命令没完成时不显示任何"差异"。 */
export function formatArtifactPreview(receipt: ClientReceipt): string[] {
  const view = readArtifactPreview(receipt);
  if (view.command !== "completed") {
    const reason = view.detail ?? view.code ?? "未说明原因";
    return [`差异预览${COMMAND_WORDS[view.command] ?? view.command}：${reason}`];
  }
  const lines: string[] = [];
  const head = [view.path ?? "（未知路径）"];
  if (view.mode) head.push(view.mode === "replace" ? "替换" : "新建");
  if (view.previewStatus) head.push(view.previewStatus);
  lines.push(`差异预览：${head.join(" · ")}`);
  if (view.binary) {
    const size =
      view.beforeBytes === null && view.afterBytes === null
        ? ""
        : `（${view.beforeBytes ?? "?"} → ${view.afterBytes ?? "?"} 字节）`;
    lines.push(`二进制文件，不给文本差异${size}`);
    if (view.note) lines.push(`说明：${view.note}`);
  } else {
    lines.push(
      `+${view.added ?? "未报告"} / -${view.removed ?? "未报告"}` +
        (view.truncated ? "（差异被截断）" : ""),
    );
    if (view.diff) {
      for (const line of view.diff.split("\n")) lines.push(`  ${line}`);
    } else if (view.truncated) {
      lines.push("文件过大或差异超限：后端没有展开正文。");
    }
  }
  if (view.deliveryStatus) lines.push(`交付状态：${view.deliveryStatus}`);
  return lines;
}

/** 交付菜单里看某个文件的差异：按快照登记的产物选，再发只读的 artifact.preview。 */
async function showArtifactDiff(
  client: FrontendClient,
  runId: string,
  prompt: Prompt,
): Promise<void> {
  const artifacts = client.snapshot.artifacts ?? [];
  if (artifacts.length === 0) {
    console.log("这次运行还没有登记产物：没有可查看的差异。");
    return;
  }
  artifacts.forEach((artifact, index) => {
    console.log(
      `  ${index + 1}. ${artifact.path}${artifact.verified ? "" : "（未验收）"}`,
    );
  });
  const answer = (
    await prompt(`查看哪个文件 [1-${artifacts.length}]（直接回车=返回）：`, "")
  ).trim();
  if (answer === "") return;
  const index = Number(answer) - 1;
  const artifact = Number.isInteger(index) ? artifacts[index] : undefined;
  if (!artifact) {
    // 认不出的编号不猜：既不当成第一个，也不发命令。
    console.log(`无法识别编号「${answer}」：没有查看任何差异。`);
    return;
  }
  const receipt = await client.send({
    type: "artifact.preview",
    runId,
    artifactId: artifact.artifactId,
  });
  for (const line of formatArtifactPreview(receipt)) console.log(line);
}

/** 重跑验收的读法（后端 2026-12-25f）。 */
export interface VerificationView {
  command: ClientReceipt["status"];
  detail: string | null;
  code: string | null;
  /** `rerun` 真跑了；`recorded` 只是把旧记录读出来。 */
  source: string | null;
  rerunnable: boolean | null;
  executedAt: string | null;
  exitCode: number | null;
  attempts: number | null;
  stdout: string;
  stderr: string;
  previous: { source: string | null; exitCode: number | null; attempts: number | null } | null;
}

export function readVerification(receipt: ClientReceipt): VerificationView {
  const result = receipt.status === "completed" ? asRecord(receipt.result) : null;
  const previous = asRecord(result?.previous);
  return {
    command: receipt.status,
    detail: receipt.detail ?? null,
    code: receipt.code ?? null,
    source: asTextOrNull(result?.source),
    rerunnable: typeof result?.rerunnable === "boolean" ? result.rerunnable : null,
    executedAt: asTextOrNull(result?.executedAt),
    exitCode: readCount(result?.exitCode),
    attempts: readCount(result?.attempts),
    stdout: typeof result?.stdout === "string" ? result.stdout : "",
    stderr: typeof result?.stderr === "string" ? result.stderr : "",
    previous: previous
      ? {
          source: asTextOrNull(previous.source),
          exitCode: readCount(previous.exitCode),
          attempts: readCount(previous.attempts),
        }
      : null,
  };
}

/**
 * 重跑验收的显示行。
 *
 * `recorded` 不是"重跑成功"：后端没有可重跑的测试文件时只把旧结果读出来，
 * 界面必须照实说，否则用户以为刚刚验过。
 */
export function formatVerification(receipt: ClientReceipt): string[] {
  const view = readVerification(receipt);
  if (view.command !== "completed") {
    const reason = view.detail ?? view.code ?? "未说明原因";
    return [`重跑验收${COMMAND_WORDS[view.command] ?? view.command}：${reason}`];
  }
  const lines: string[] = [];
  if (view.source === "recorded") {
    lines.push("这次运行没有记录可重跑的测试文件：以下是原记录，没有重跑。");
  } else {
    lines.push(`已重跑验收（${view.source ?? "来源未报告"}）`);
  }
  lines.push(
    `退出码 ${view.exitCode ?? "未报告"}，第 ${view.attempts ?? "未报告"} 次` +
      (view.executedAt ? `，${view.executedAt}` : ""),
  );
  if (view.previous) {
    lines.push(
      `上一次：来源 ${view.previous.source ?? "未报告"}，退出码 ${view.previous.exitCode ?? "未报告"}，第 ${view.previous.attempts ?? "未报告"} 次`,
    );
  }
  if (view.detail) lines.push(`说明：${view.detail}`);
  const tail = (text: string): string[] =>
    text.length === 0 ? [] : text.split("\n").slice(-20).map((line) => `  ${line}`);
  if (view.stdout) {
    lines.push("标准输出（末 20 行）：");
    lines.push(...tail(view.stdout));
  }
  if (view.stderr) {
    lines.push("标准错误（末 20 行）：");
    lines.push(...tail(view.stderr));
  }
  return lines;
}

/** 重跑这次运行记录的验收测试文件。 */
export async function rerunVerification(
  client: FrontendClient,
  runId: string,
): Promise<ClientReceipt> {
  return client.send({ type: "verification.run", runId });
}
