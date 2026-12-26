/**
 * 前后端契约的前端侧（前后端架构 Task 1 / Task 6）。
 *
 * 后端是运行状态的唯一写入方；前端只做两件事：读取快照、按序接收事件，
 * 以及提交带完整路由与 RequestRef 的命令。这里定义前端消费的数据形状，
 * 不依赖后端实现文件。正式后端落地后由 `src/backend/contracts.ts` 接管，
 * 本文件是前端唯一的契约入口，换接时只改这里的导入。
 */

import type {
  AgentRef,
  ArtifactSnapshot,
  AttemptTarget,
  BackendCommandEnvelope,
  BackendEvent,
  BackendPayloads,
  BackendSnapshot,
  CommandReceipt,
  CommandReceiptStatus,
  DeliverySnapshot,
  EventSource,
  FrontendCapability,
  GraphIssueSnapshot,
  GraphNodeSnapshot,
  NodeSnapshot,
  PaneAttach,
  PaneEntry,
  PaneSnapshot,
  PaneSource,
  PaneStatus,
  PendingApproval,
  ProjectSettingsSnapshot,
  RequestRef,
  RequestSnapshot,
  Route,
  RunSnapshot,
  RunStatus,
  ScreenBuffer,
  SnapshotQuery,
  TaskGraphSnapshot,
} from "../core/contracts.js";
import { BACKEND_CONTRACT_VERSION } from "../core/contracts.js";

/**
 * 前后端共用的类型全部来自 `src/core/contracts.ts`，这里只做再导出。
 *
 * 不再保留任何类型定义副本：副本会悄悄分叉，而分叉只会在实测时才暴露。
 * 这里只留前端专有的东西——客户端命令的便捷联合、传输接口与校验函数。
 */
export type {
  AgentRef,
  ArtifactSnapshot,
  AttemptTarget,
  BackendCommandEnvelope,
  BackendEvent,
  BackendSnapshot,
  CommandReceipt,
  CommandReceiptStatus,
  DeliverySnapshot,
  EventSource,
  FrontendCapability,
  GraphIssueSnapshot,
  GraphNodeSnapshot,
  NodeSnapshot,
  PaneAttach,
  PaneEntry,
  PaneSnapshot,
  PaneSource,
  PaneStatus,
  PendingApproval,
  ProjectSettingsSnapshot,
  RequestSnapshot,
  RunSnapshot,
  RunStatus,
  ScreenBuffer,
  SnapshotQuery,
  TaskGraphSnapshot,
};

/** 契约版本；后端与前端不一致时客户端必须拒绝连接。 */
export const FRONTEND_CONTRACT_VERSION = BACKEND_CONTRACT_VERSION;

/** 窗格条目的种类；从共享的 `PaneEntry` 推出来，不另抄一份。 */
export type EntryKind = PaneEntry["kind"];

/** 任务模板；权威列表在共享契约里，从那里推出来，两边不会分叉。 */
export type TaskTemplate = BackendPayloads["task.create"]["template"];

/**
 * 客户端命令：按类型展开的便捷联合，是 `FrontendClient.send` 的入参形状。
 *
 * **不是契约类型**——契约的命令是 `BackendCommandEnvelope`（统一信封加
 * `payload`）。`send` 把这里的展开形状装进信封再发出。两者不能同名，否则
 * 读取方会以为它们是同一个东西。
 */
export type ClientCommand =
  | { type: "project.open"; root: string; commandId?: string }
  | ({ type: "project.configure"; commandId?: string } & BackendPayloads["project.configure"])
  | { type: "agent.refresh"; commandId?: string }
  | { type: "agent.models"; candidateId: string; commandId?: string }
  | { type: "agent.select"; candidateId: string; model: string | null; role: "member" | "lead"; commandId?: string }
  | { type: "agent.add"; executable: string; product: string | null; model: string | null; role: "member" | "lead"; commandId?: string }
  | { type: "preferences.export"; out: string; commandId?: string }
  | { type: "preferences.import"; file: string; commandId?: string }
  | { type: "workspace.init"; root: string; branch: string; include: string[]; approve: boolean; commandId?: string }
  | { type: "release.audit"; acceptance: string; zip: string | null; out: string | null; commandId?: string }
  | ({ type: "task.create"; commandId?: string } & BackendPayloads["task.create"])
  | { type: "task.confirm"; graphId: string; revision: number; commandId?: string }
  /** 修订草稿：后端据此生成新版本（图打回 draft、revision 加一、hash 清空）。 */
  | ({ type: "task.update"; commandId?: string } & BackendPayloads["task.update"])
  | {
      type: "run.start";
      graphId: string;
      baseFrom: string | null;
      /**
       * 前端在本进程内逐个决定：后端收到决定命令之前不启动自己的等待计时，
       * 避免交互式审批被后端的短超时打断。跨进程决定不需要这个标记。
       */
      awaitDecisions?: boolean;
      commandId?: string;
    }
  | { type: "run.pause" | "run.resume" | "run.cancel" | "run.retry"; runId: string; commandId?: string }
  | { type: "request.approve" | "request.deny"; runId: string; request: RequestRef; commandId?: string }
  | { type: "request.answer"; runId: string; request: RequestRef; text: string; commandId?: string }
  // attempt.stop 不需要窗格：运行 + 节点 + 尝试已唯一定位它。给了 paneId 仍会被
  // 后端核对（交叉验证）。attempt.retry / member.* 仍要窗格——重试按窗格的 retry
  // 能力把关。
  | ({ type: "attempt.stop" } & Omit<AttemptTarget, "paneId"> & {
      paneId?: string;
      commandId?: string;
    })
  | ({ type: "attempt.retry" | "member.revoke" } & AttemptTarget & { commandId?: string })
  | ({ type: "member.input.enable" } & AttemptTarget & { enabled: boolean; commandId?: string })
  | ({ type: "member.send" } & AttemptTarget & { text: string; commandId?: string })
  | { type: "terminal.attach" | "terminal.detach"; runId: string; paneId: string; commandId?: string }
  | { type: "terminal.takeover" | "terminal.release"; runId: string; paneId: string; operator: string; commandId?: string }
  | { type: "terminal.input"; runId: string; paneId: string; operator: string; data: string; commandId?: string }
  | { type: "terminal.resize"; runId: string; paneId: string; columns: number; rows: number; commandId?: string }
  | { type: "delivery.approve"; runId: string; selectedPaths?: string[]; commandId?: string }
  | { type: "delivery.reject"; runId: string; commandId?: string }
  /** 逐文件差异预览（只读，不写文件、不回写项目状态）。 */
  | ({ type: "artifact.preview"; commandId?: string } & BackendPayloads["artifact.preview"])
  /** 重跑运行记录的验收测试文件；不能重跑时如实标 `recorded`。 */
  | ({ type: "verification.run"; commandId?: string } & BackendPayloads["verification.run"]);

/**
 * 客户端自己合成的回执。
 *
 * 契约的  只有四种，都是后端能给的状态。传输失败、
 * 回执与命令不匹配、客户端已关闭这三种情况后端根本不知道，只能由客户端合成
 * ——它们是客户端行为，不是契约状态，所以另立一个类型，不去扩契约。
 */
export type ClientReceipt = Omit<CommandReceipt, "status"> & {
  status: CommandReceiptStatus | "unknown";
};

/** 传输接口：前端与后端之间唯一的通道。 */
export interface BackendTransport {
  snapshot(query?: SnapshotQuery): Promise<BackendSnapshot>;
  subscribe(afterSeq: number, runId?: string): AsyncIterable<BackendEvent>;
  /**
   * 提交命令。约定：命令执行期间发布的事件先于回执送达订阅者，
   * 前端据此把"已启动"与"已结束"按顺序呈现。
   */
  execute(envelope: BackendCommandEnvelope): Promise<CommandReceipt>;
  /** 能否为该运行提供跨进程事件流；不能时前端退回 view.json 轮询。 */
  streams?(runId?: string): boolean;
  close(): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/** 路由完整性：缺任何一段都不允许产生副作用命令。 */
export function isCompleteRoute(
  route: Partial<Route> | null | undefined,
): route is Route {
  return (
    !!route &&
    nonEmpty(route.projectId) &&
    nonEmpty(route.runId) &&
    typeof route.revision === "number" &&
    nonEmpty(route.nodeId) &&
    nonEmpty(route.attemptId) &&
    nonEmpty(route.sessionId)
  );
}

export function isCompleteRequestRef(value: unknown): value is RequestRef {
  if (!isRecord(value)) return false;
  if (!isCompleteRoute(value as Partial<Route>)) return false;
  if (value.kind !== "ask" && value.kind !== "permit") return false;
  if (typeof value.connectionEpoch !== "number") return false;
  return nonEmpty(value.nativeId);
}

const isPaneSource = (value: unknown): value is PaneSource =>
  value === "structured" || value === "result-only" || value === "terminal";

const isPaneAttach = (value: unknown): value is PaneAttach =>
  value === "detached" || value === "observing" || value === "taken-over";

const isPaneStatus = (value: unknown): value is PaneStatus =>
  value === "running" ||
  value === "waiting" ||
  value === "awaiting_user" ||
  value === "awaiting_permission" ||
  value === "done" ||
  // 契约的七档里这两档是后端补的：失败必须能与成功区分，不得折叠成 done，
  // 也不得折叠成 running（那样用户会看到成员"还在跑"）。
  value === "failed" ||
  value === "blocked";

const TASK_TEMPLATES: readonly TaskTemplate[] = [
  "single-edit",
  "literature",
  "change-and-verify",
];

const requireText = (type: string, field: string, value: unknown): void => {
  if (!nonEmpty(value)) throw new Error(`${type}: ${field} is required`);
};

const REQUEST_FIELDS: Array<keyof RequestRef> = [
  "projectId",
  "runId",
  "revision",
  "nodeId",
  "attemptId",
  "sessionId",
  "kind",
  "connectionEpoch",
  "nativeId",
];

/**
 * 命令出口校验：路由或 RequestRef 不完整的命令在离开前端之前就拦下。
 * 通过之后仍由后端按项目权限、运行状态与连接代次重新复核。
 */
export function assertCommandRoutable(command: ClientCommand): void {
  const type = command.type;
  switch (type) {
    case "request.approve":
    case "request.deny":
    case "request.answer": {
      requireText(type, "runId", command.runId);
      const request: Partial<RequestRef> = command.request ?? {};
      for (const field of REQUEST_FIELDS) {
        const value = request[field];
        const valid =
          field === "revision" || field === "connectionEpoch"
            ? typeof value === "number" && Number.isInteger(value)
            : field === "kind"
              ? value === "ask" || value === "permit"
              : nonEmpty(value);
        if (!valid) throw new Error(`${type}: request.${field} is required`);
      }
      if (request.runId !== command.runId) {
        throw new Error(`${type}: runId does not match request.runId`);
      }
      if (command.type === "request.answer") {
        requireText(type, "text", command.text);
      }
      return;
    }
    case "attempt.stop":
    case "attempt.retry":
    case "member.revoke":
    case "member.input.enable":
    case "member.send": {
      // attempt.stop 不需要窗格：运行 + 节点 + 尝试已唯一定位它（后端给了
      // paneId 时才交叉核对）。其余几条仍要窗格——重试按窗格的 retry 能力把关。
      const fields =
        type === "attempt.stop"
          ? (["runId", "nodeId", "attemptId"] as const)
          : (["runId", "nodeId", "attemptId", "paneId"] as const);
      for (const field of fields) {
        requireText(type, field, command[field]);
      }
      if (command.type === "member.send") requireText(type, "text", command.text);
      if (command.type === "member.input.enable" && typeof command.enabled !== "boolean") {
        throw new Error(`${type}: enabled must be a boolean`);
      }
      return;
    }
    case "terminal.attach":
    case "terminal.detach":
      requireText(type, "runId", command.runId);
      requireText(type, "paneId", command.paneId);
      return;
    case "terminal.takeover":
    case "terminal.release":
    case "terminal.input":
      requireText(type, "runId", command.runId);
      requireText(type, "paneId", command.paneId);
      requireText(type, "operator", command.operator);
      if (command.type === "terminal.input") requireText(type, "data", command.data);
      return;
    case "terminal.resize": {
      requireText(type, "runId", command.runId);
      requireText(type, "paneId", command.paneId);
      for (const field of ["columns", "rows"] as const) {
        const value = command[field];
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
          throw new Error(`${type}: ${field} must be a positive integer`);
        }
      }
      return;
    }
    case "delivery.approve":
    case "delivery.reject":
      requireText(type, "runId", command.runId);
      if (
        command.type === "delivery.approve" &&
        command.selectedPaths?.some((entry) => !nonEmpty(entry))
      ) {
        throw new Error(`${type}: selectedPaths must be non-empty strings`);
      }
      return;
    case "artifact.preview":
      requireText(type, "runId", command.runId);
      requireText(type, "artifactId", command.artifactId);
      return;
    case "verification.run":
      requireText(type, "runId", command.runId);
      return;
    case "run.pause":
    case "run.resume":
    case "run.cancel":
    case "run.retry":
      requireText(type, "runId", command.runId);
      return;
    case "run.start":
      requireText(type, "graphId", command.graphId);
      return;
    case "task.create":
      requireText(type, "goal", command.goal);
      if (!TASK_TEMPLATES.includes(command.template)) {
        throw new Error(`${type}: template is unknown`);
      }
      return;
    case "task.confirm":
      requireText(type, "graphId", command.graphId);
      if (!Number.isInteger(command.revision)) {
        throw new Error(`${type}: revision must be an integer`);
      }
      return;
    case "task.update": {
      requireText(type, "graphId", command.graphId);
      if (!Number.isInteger(command.revision)) {
        throw new Error(`${type}: revision must be an integer`);
      }
      // 至少给出一项改动：空更新会被后端拒，在客户端就拦下。
      const hasGoal = typeof command.goal === "string" && command.goal.length > 0;
      const hasDelegation = typeof command.delegation === "string";
      const hasChanges = Array.isArray(command.changes) && command.changes.length > 0;
      const hasAnswers = Array.isArray(command.answers) && command.answers.length > 0;
      if (!hasGoal && !hasDelegation && !hasChanges && !hasAnswers) {
        throw new Error(
          `${type}: requires at least one of goal, delegation, changes or answers`,
        );
      }
      // 回答按问题标识提交：每条至少要给出选项或非空文本，否则后端按
      // ERR_PLAN_ANSWER_INVALID 拒——在这里拦下，免得用户白等一轮。
      if (hasAnswers) {
        for (const answer of command.answers ?? []) {
          if (!answer || typeof answer.questionId !== "string" || !answer.questionId) {
            throw new Error(`${type}: answers[].questionId is required`);
          }
          const optionId = answer.optionId;
          const text = answer.text;
          const hasOption = typeof optionId === "string" && optionId.length > 0;
          const hasText = typeof text === "string" && text.trim().length > 0;
          if (!hasOption && !hasText) {
            throw new Error(
              `${type}: answer for ${answer.questionId} needs an optionId or non-empty text`,
            );
          }
        }
      }
      return;
    }
    case "agent.select":
      requireText(type, "candidateId", command.candidateId);
      if (command.role !== "member" && command.role !== "lead") {
        throw new Error(`${type}: role must be member or lead`);
      }
      return;
    case "agent.add":
      requireText(type, "executable", command.executable);
      return;
    case "agent.models":
      requireText(type, "candidateId", command.candidateId);
      return;
    case "agent.refresh":
      return;
    case "project.configure": {
      const checkChoice = (field: "member" | "lead") => {
        const choice = command[field];
        requireText(type, `${field}.candidateId`, choice?.candidateId);
        if (choice?.model !== null && typeof choice?.model !== "string") {
          throw new Error(`${type}: ${field}.model must be a string or null`);
        }
      };
      checkChoice("member");
      if (command.lead != null) checkChoice("lead");
      return;
    }
    case "project.open":
      requireText(type, "root", command.root);
      return;
    case "preferences.export":
      requireText(type, "out", command.out);
      return;
    case "preferences.import":
      requireText(type, "file", command.file);
      return;
    case "workspace.init":
      requireText(type, "root", command.root);
      requireText(type, "branch", command.branch);
      if (typeof command.approve !== "boolean") {
        throw new Error(`${type}: approve must be a boolean`);
      }
      return;
    case "release.audit":
      requireText(type, "acceptance", command.acceptance);
      return;
    default: {
      const unknown: never = command;
      throw new Error(`unknown command: ${JSON.stringify(unknown)}`);
    }
  }
}

export interface ContractProblem {
  path: string;
  detail: string;
}

/**
 * 快照校验：返回全部问题而不是抛错，前端据此拒绝不可信的数据。
 * 校验只看结构与归属，不解释内容。
 */
export function validateSnapshot(value: unknown): ContractProblem[] {
  const problems: ContractProblem[] = [];
  const add = (path: string, detail: string): void => {
    problems.push({ path, detail });
  };
  if (!isRecord(value)) {
    return [{ path: "$", detail: "must be an object" }];
  }
  if (value.contractVersion !== FRONTEND_CONTRACT_VERSION) {
    add(
      "contractVersion",
      `expected ${FRONTEND_CONTRACT_VERSION}, got ${String(value.contractVersion)}`,
    );
  }
  if (
    typeof value.revision !== "number" ||
    !Number.isInteger(value.revision) ||
    value.revision < 0
  ) {
    add("revision", "must be a non-negative integer");
  }
  if (
    typeof value.lastSeq !== "number" ||
    !Number.isInteger(value.lastSeq) ||
    value.lastSeq < 0
  ) {
    add("lastSeq", "must be a non-negative integer");
  }
  if (
    !isRecord(value.project) ||
    !nonEmpty(value.project.projectId) ||
    !nonEmpty(value.project.root)
  ) {
    add("project", "must carry projectId and root");
  }
  if (!Array.isArray(value.panes)) {
    add("panes", "must be an array");
    return problems;
  }
  if (!Array.isArray(value.nodes)) add("nodes", "must be an array");
  if (!Array.isArray(value.requests)) add("requests", "must be an array");
  if (!Array.isArray(value.artifacts)) add("artifacts", "must be an array");
  // 项目级快照可以没有运行（例如刚建好任务）；此时不得带任何窗格。
  const runId =
    isRecord(value.run) && nonEmpty(value.run.runId) ? value.run.runId : null;
  if (value.run !== null && runId === null) add("run", "must carry runId");
  if (value.run === null && value.panes.length > 0) {
    add("panes", "a snapshot without a run must not carry panes");
  }

  const paneIds = new Set<string>();
  value.panes.forEach((pane, index) => {
    const at = `panes[${index}]`;
    if (!isRecord(pane)) {
      add(at, "must be an object");
      return;
    }
    if (!nonEmpty(pane.paneId)) add(`${at}.paneId`, "is required");
    else if (paneIds.has(pane.paneId)) {
      add(`${at}.paneId`, `duplicate pane id ${pane.paneId}`);
    } else paneIds.add(pane.paneId);
    // 只有可控制的窗格才要求完整路由；只读窗格允许缺项，界面显示为"未知"。
    const controllable =
      Array.isArray(pane.capabilities) &&
      pane.capabilities.some((capability) => capability !== "observe");
    if (!nonEmpty(pane.nodeId)) add(`${at}.nodeId`, "is required");
    for (const field of ["attemptId", "sessionId", "agentId"] as const) {
      if (!nonEmpty(pane[field]) && controllable) {
        add(`${at}.${field}`, "is required for a controllable pane");
      }
    }
    if (runId !== null && pane.runId !== runId) {
      add(
        `${at}.runId`,
        `pane belongs to run ${String(pane.runId)}, snapshot is ${runId}`,
      );
    }
    if (!isPaneSource(pane.source)) {
      add(`${at}.source`, "must be structured, result-only or terminal");
    }
    if (!isPaneAttach(pane.attach)) {
      add(`${at}.attach`, "must be detached, observing or taken-over");
    }
    if (!isPaneStatus(pane.status)) {
      add(`${at}.status`, "must be a known pane status");
    }
    if (!Array.isArray(pane.capabilities)) {
      add(`${at}.capabilities`, "must be an array");
    }
    if (!Array.isArray(pane.entries)) add(`${at}.entries`, "must be an array");
    if (!Array.isArray(pane.pendingApprovals)) {
      add(`${at}.pendingApprovals`, "must be an array");
    } else {
      pane.pendingApprovals.forEach((approval, approvalIndex) => {
        const refPath = `${at}.pendingApprovals[${approvalIndex}].ref`;
        if (!isRecord(approval) || !isCompleteRequestRef(approval.ref)) {
          add(refPath, "must be a complete RequestRef");
          return;
        }
        // 请求必须属于这个窗格的路由，否则前端可能把它决定到别的会话上。
        for (const field of [
          "runId",
          "nodeId",
          "attemptId",
          "sessionId",
        ] as const) {
          if (approval.ref[field] !== pane[field]) {
            add(
              refPath,
              `${field} does not match the owning pane ${String(pane.paneId)}`,
            );
          }
        }
      });
    }
    if (pane.source === "terminal" && pane.screen !== null) {
      // 屏幕缓冲的内部结构也要校验：只检查"是不是对象"会让 `lines: "abc"`
      // 这类值通过，打开后被展开成字符数组，静默损坏。
      if (!isRecord(pane.screen)) {
        add(`${at}.screen`, "must be a screen buffer or null");
      } else {
        const screen = pane.screen;
        if (typeof screen.columns !== "number" || !Number.isInteger(screen.columns) || screen.columns < 1) {
          add(`${at}.screen.columns`, "must be a positive integer");
        }
        if (typeof screen.rows !== "number" || !Number.isInteger(screen.rows) || screen.rows < 1) {
          add(`${at}.screen.rows`, "must be a positive integer");
        }
        if (!Array.isArray(screen.lines) || screen.lines.some((line) => typeof line !== "string")) {
          add(`${at}.screen.lines`, "must be an array of strings");
        }
        if (typeof screen.alternateScreen !== "boolean") {
          add(`${at}.screen.alternateScreen`, "must be a boolean");
        }
      }
    }
  });

  if (Array.isArray(value.requests)) {
    // 上面已确认 panes 是数组；收窄一次供请求归属检查使用。
    const panes = value.panes as unknown[];
    value.requests.forEach((request, index) => {
      const at = `requests[${index}]`;
      if (!isRecord(request)) {
        add(at, "must be an object");
        return;
      }
      if (!isCompleteRequestRef(request.request)) {
        add(`${at}.request`, "must be a complete RequestRef");
        return;
      }
      if (runId !== null && request.request.runId !== runId) {
        add(`${at}.request.runId`, `does not belong to run ${runId}`);
        return;
      }
      // 不属于任何窗格的请求仍然有效，只是不做窗格归属检查。
      if (request.paneId === null) return;
      if (!nonEmpty(request.paneId) || !paneIds.has(request.paneId)) {
        add(`${at}.paneId`, "must reference a pane in this snapshot or be null");
        return;
      }
      const owner = panes.find(
        (pane) => isRecord(pane) && pane.paneId === request.paneId,
      );
      if (isRecord(owner)) {
        for (const field of [
          "runId",
          "nodeId",
          "attemptId",
          "sessionId",
        ] as const) {
          if (owner[field] !== request.request[field]) {
            add(
              `${at}.request.${field}`,
              `does not match owning pane ${request.paneId}`,
            );
          }
        }
      }
    });
  }
  return problems;
}

const EVENT_KINDS = new Set([
  "run.started",
  "snapshot.invalidated",
  "run.status",
  "run.finished",
  "node.status",
  "pane.joined",
  "pane.entry",
  "pane.status",
  "pane.heartbeat",
  "pane.attach",
  "pane.screen",
  "pane.input",
  "request.created",
  "request.decided",
  "request.expired",
  "request.closed",
  "scope.denied",
  "terminal.takeover",
  "terminal.released",
  "terminal.detached",
]);

export function validateEvent(value: unknown): ContractProblem[] {
  const problems: ContractProblem[] = [];
  if (!isRecord(value)) return [{ path: "$", detail: "must be an object" }];
  if (!nonEmpty(value.eventId)) {
    problems.push({ path: "eventId", detail: "is required" });
  }
  if (
    typeof value.seq !== "number" ||
    !Number.isInteger(value.seq) ||
    value.seq < 0
  ) {
    problems.push({ path: "seq", detail: "must be a non-negative integer" });
  }
  if (!nonEmpty(value.time)) {
    problems.push({ path: "time", detail: "is required" });
  }
  if (!nonEmpty(value.kind)) {
    problems.push({ path: "kind", detail: "is required" });
  }
  if (!isRecord(value.payload)) {
    problems.push({ path: "payload", detail: "must be an object" });
  }
  return problems;
}

export function isKnownEventKind(kind: string): boolean {
  return EVENT_KINDS.has(kind);
}
