/**
 * 前后端契约的前端侧（前后端架构 Task 1 / Task 6）。
 *
 * 后端是运行状态的唯一写入方；前端只做两件事：读取快照、按序接收事件，
 * 以及提交带完整路由与 RequestRef 的命令。这里定义前端消费的数据形状，
 * 不依赖后端实现文件。正式后端落地后由 `src/backend/contracts.ts` 接管，
 * 本文件是前端唯一的契约入口，换接时只改这里的导入。
 */

import type { BackendPayloads, RequestRef, Route } from "../core/contracts.js";

/** 契约版本；后端与前端不一致时客户端必须拒绝连接。 */
export const FRONTEND_CONTRACT_VERSION = 1;

/** 窗格的数据来源（Task 8）。 */
export type PaneSource = "structured" | "result-only" | "terminal";

/** 窗格的连接状态：未连接、只读观察、用户已接管。 */
export type PaneAttach = "detached" | "observing" | "taken-over";

/** 前端在该窗格上被允许的动作；未列出的动作一律不产生命令。 */
export type FrontendCapability =
  | "observe"
  | "approve"
  | "answer"
  | "stop"
  | "revoke"
  | "retry"
  | "send"
  | "takeover";

export type PaneStatus =
  | "running"
  | "waiting"
  | "awaiting_user"
  | "awaiting_permission"
  | "done"
  /** 尝试失败：界面必须能与成功区分，不得折叠成 done 或 running。 */
  | "failed"
  /** 尝试被宿主或权限边界挡住：不是成员失败，但也没有完成。 */
  | "blocked";

export type EntryKind =
  | "message"
  | "tool"
  | "result"
  | "summary"
  | "heartbeat"
  | "denial";

export interface PaneEntry {
  id: string;
  kind: EntryKind;
  text: string;
  time: string;
  source: string;
  progress: boolean;
}

export interface PendingApproval {
  ref: RequestRef;
  title: string;
  command?: string | null;
  scope?: string | null;
}

/** 终端屏幕缓冲：只存后端宿主给出的单元，不做结构化推断。 */
export interface ScreenBuffer {
  columns: number;
  rows: number;
  lines: string[];
  alternateScreen: boolean;
}

export interface PaneSnapshot {
  paneId: string;
  runId: string;
  nodeId: string;
  attemptId: string;
  sessionId: string;
  agentId: string;
  role: string;
  product: string;
  source: PaneSource;
  status: PaneStatus;
  attach: PaneAttach;
  capabilities: FrontendCapability[];
  inputEnabled: boolean;
  entries: PaneEntry[];
  pendingApprovals: PendingApproval[];
  lastProgressAt: string | null;
  screen: ScreenBuffer | null;
  /** 无法解析的终端提示：只显示人工接管状态，不合成 RequestRef。 */
  manualTakeover: boolean;
  /** 当前持有接管租约的操作者；没有租约时为 null。 */
  operator: string | null;
}

export interface AgentRef {
  agentId: string;
  product: string;
  version: string | null;
  model: string | null;
  executable: string;
  argv?: string[];
  transport?: string;
  profile?: string;
  identityHash?: string;
  selectedAt?: string;
}

export interface RunHeader {
  runId: string;
  graphId: string;
  revision: number;
  status: string;
  /**
   * 这次运行的工作区。
   *
   * **没有证据时是 `null`，不是项目根。** 运行通常在 `<dataDir>/runs/<id>/`
   * 下的副本里跑，那个路径没被记进运行状态；用 `viewPath` 的目录顶替会给出
   * 运行目录，用项目根顶替会给出用户原目录——两个都是错的，而界面会把它当成
   * "文件改在这里"显示给用户。界面的处理应是"不知道工作区"。
   */
  workspace: string | null;
  lead: { agentId: string; product: string; model: string | null } | null;
  member: { agentId: string; product: string; model: string | null } | null;
  /** 未决请求数；没有运行头部时为 null。 */
  unresolvedRequests: number | null;
  /** live：单成员真实会话；team：多成员团队运行；synthetic：未启动真实会话。 */
  mode: "live" | "synthetic" | "team";
  reason?: string | null;
  /** 同屏视图文件的路径；只供 `run watch` 兼容读取。 */
  viewPath?: string | null;
  createdAt?: string;
  daemonInstanceId?: string;
  /** 宿主组合后执行的验收命令与退出码。 */
  verification?: {
    command: string | null;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    attempts: number;
  } | null;
  /**
   * 团队运行的证据；单会话与图运行为 `null`。
   *
   * 只有前端核对的三项进契约：答案是否真送达了工具、决定来自哪里、实际执行了
   * 几次许可。完整的团队审计有二十多个字段且 `audit` 是异构结构，冻进契约只会
   * 让契约跟着实现漂。
   */
  team?: {
    /** 澄清请求的原生调用最终拿到的答案。 */
    askToolAnswer: string;
    /** 决定来源，例如 `cli-user`。 */
    userDecisionSource: string;
    /** 实际执行的许可次数（批准为 1，拒绝为 0）。 */
    executions: number;
  } | null;
}

export interface IssueSnapshot {
  code: string;
  severity: "error" | "warning";
  message: string;
  nodeId?: string;
  path?: string;
}

export interface GraphNodeSnapshot {
  nodeId: string;
  title: string;
  role: string;
  readScopes: string[];
  writeScopes: string[];
}

export interface GraphSnapshot {
  graphId: string;
  revision: number;
  objective: string;
  state: string;
  hash: string | null;
  workspace?: { root: string; mode: string };
  nodes: GraphNodeSnapshot[];
  edges: Array<{ from: string; to: string; kind: "depends_on" | "provides" }>;
  /**
   * 草稿阶段就已确定、确认时要用户拍板的事。
   * 与冻结契约一致：**必填数组**——空数组 = 没有；缺字段 = 生产者漏了，校验会拒。
   */
  blockers: IssueSnapshot[];
  /** 后端对整张图的校验结果；同样必填（`task validate` 读它）。 */
  issues: IssueSnapshot[];
}

export interface NodeSnapshot {
  nodeId: string;
  title: string;
  role: string;
  status: string;
  dependsOn: string[];
  attemptIds: string[];
  artifactIds: string[];
  paneIds: string[];
  writeScopes: string[];
  readScopes: string[];
}

export interface RequestSnapshot {
  request: RequestRef;
  /** 归属的窗格；Lead 转发或仅结果运行里的请求不属于任何窗格，为 null。 */
  paneId: string | null;
  kind: "ask" | "permit";
  text: string;
  command: string | null;
  scope: string | null;
  status: "pending" | "decided" | "expired";
}

export interface ArtifactSnapshot {
  artifactId: string;
  nodeId: string;
  attemptId: string;
  path: string;
  sha256: string;
  verified: boolean;
}

export interface DeliverySnapshot {
  status: string;
  pending: number;
  deletions: number;
  detail?: string;
  /** 交付预览文件的位置；只用于显示。 */
  previewPath?: string | null;
  applied?: number;
  items: Array<{ path: string; status: string; mode?: string }>;
}

export interface ProjectSettingsSnapshot {
  filePolicy: string;
  delegation: string;
  memberInput: boolean;
  concurrency: number;
}

/** 后端给出的当前状态；前端不直接读数据库或进程管道。 */
export interface BackendSnapshot {
  contractVersion: number;
  /** 快照修订号；重载后必须增大。 */
  revision: number;
  /** 快照已包含的最后事件序号；订阅从 afterSeq = lastSeq 开始。 */
  lastSeq: number;
  project: {
    projectId: string;
    root: string;
    dataDir: string;
    daemonInstanceId?: string;
    /** 本机后台实例数；单实例为 1。 */
    daemonCount?: number;
    settings?: ProjectSettingsSnapshot;
    graphCount?: number;
    runCount?: number;
    latestRunId?: string | null;
  };
  agents: { member: AgentRef | null; lead: AgentRef | null };
  graph: GraphSnapshot | null;
  run: RunHeader | null;
  nodes: NodeSnapshot[];
  panes: PaneSnapshot[];
  requests: RequestSnapshot[];
  artifacts: ArtifactSnapshot[];
  delivery: DeliverySnapshot | null;
  /** stops 为 null 表示后端没有记录停止次数，前端不得显示为 0。 */
  audit: { denials: number; decisions: number; stops: number | null };
}

export interface SnapshotQuery {
  /** 只看某一次运行；不填时取最近一次运行。 */
  runId?: string;
  /** 只看某一张任务图；不填时取当前运行或最近一张图。 */
  graphId?: string;
}

export type EventSource = PaneSource | "backend";

/** 有序事件：项目内单调 seq，重复 eventId 必须去重。 */
export interface BackendEvent {
  eventId: string;
  seq: number;
  time: string;
  origin: string;
  source: EventSource;
  kind: string;
  payload: Record<string, unknown>;
}

/**
 * 任务模板；权威列表在共享契约里，从那里推出来，两边不会分叉。
 *
 * 注意这只让**类型**跟着契约走。运行时的 `TASK_TEMPLATES` 数组仍是一份
 * 硬编码清单，契约加了模板时必须同步改它——否则新模板会被前端拒掉。
 */
export type TaskTemplate = BackendPayloads["task.create"]["template"];

/**
 * 副作用命令的路由：每个都带运行、节点、尝试与窗格归属。
 * `nodeId` 是任务图节点标识（与快照的 `NodeSnapshot.nodeId` 一致）。
 */
export interface AttemptRoute {
  runId: string;
  nodeId: string;
  attemptId: string;
  paneId: string;
}

/**
 * 前端命令（内部扁平形状）。决定类命令必须带完整 RequestRef，副作用命令
 * 必须带完整路由，由后端重新校验；前端不能靠改本地快照绕过。
 *
 * `commandId` 由客户端在发送前生成；`projectId` 取自已打开的快照。两者在
 * 传输边界被封装进 `CommandEnvelope`，参数放进 `payload`。
 */
export type BackendCommand =
  | { type: "project.open"; root: string; commandId?: string }
  | { type: "agent.refresh"; commandId?: string }
  | { type: "agent.models"; candidateId: string; commandId?: string }
  | { type: "agent.select"; candidateId: string; model: string | null; role: "member" | "lead"; commandId?: string }
  | { type: "agent.add"; executable: string; product: string | null; model: string | null; role: "member" | "lead"; commandId?: string }
  | { type: "preferences.export"; out: string; commandId?: string }
  | { type: "preferences.import"; file: string; commandId?: string }
  | { type: "workspace.init"; root: string; branch: string; include: string[]; approve: boolean; commandId?: string }
  | { type: "release.audit"; acceptance: string; zip: string | null; out: string | null; commandId?: string }
  | { type: "task.create"; template: TaskTemplate; goal: string; commandId?: string }
  | { type: "task.confirm"; graphId: string; revision: number; commandId?: string }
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
  | { type: "run.pause" | "run.resume" | "run.cancel"; runId: string; commandId?: string }
  | { type: "request.approve" | "request.deny"; runId: string; request: RequestRef; commandId?: string }
  | { type: "request.answer"; runId: string; request: RequestRef; text: string; commandId?: string }
  | ({ type: "attempt.stop" | "attempt.retry" | "member.revoke" } & AttemptRoute & { commandId?: string })
  | ({ type: "member.input.enable" } & AttemptRoute & { enabled: boolean; commandId?: string })
  | ({ type: "member.send" } & AttemptRoute & { text: string; commandId?: string })
  | { type: "terminal.attach" | "terminal.detach"; runId: string; paneId: string; commandId?: string }
  | { type: "terminal.takeover" | "terminal.release"; runId: string; paneId: string; operator: string; commandId?: string }
  | { type: "terminal.input"; runId: string; paneId: string; operator: string; data: string; commandId?: string }
  | { type: "terminal.resize"; runId: string; paneId: string; columns: number; rows: number; commandId?: string }
  | { type: "delivery.approve"; runId: string; selectedPaths?: string[]; commandId?: string }
  | { type: "delivery.reject"; runId: string; commandId?: string };

export type CommandStatus =
  | "accepted"
  | "completed"
  | "rejected"
  | "failed"
  | "unknown";

/** 命令回执：前端据此显示结果，不自行推断成功。 */
export interface CommandReceipt {
  commandId: string;
  type: string;
  acceptedAt: string;
  completedAt: string | null;
  status: CommandStatus;
  detail: string | null;
  /** 拒绝或失败时的稳定错误码；前端只显示，不自行解释。 */
  code?: string | null;
  /**
   * 完成后的结果数据。
   *
   * 没有结果时是 `null`，不是缺席："命令执行了但没有结果"与"这个字段不
   * 存在"是两件事，前者是后端能确定的事实。**不要写 `!== undefined` 判断
   * 有没有结果**——那样会把 `null` 当成"有结果"。
   */
  result: Record<string, unknown> | null;
}

/**
 * 传输边界上的命令信封。后端要求每条命令带必填的 `commandId`，并按命令类型
 * 把参数放在 `payload` 里。前端内部继续用扁平的 `BackendCommand`，由客户端
 * 在发送前封装。
 *
 * `projectId` 取自已打开的快照。**未绑定项目时省略这个键**（`project.open` /
 * `agent.refresh` 在绑定之前发出）：后端把"缺失"读作"尚未绑定项目"，空字符串
 * 则是非法值——它看起来像一个真实标识，日志与审计里无法与"没有项目"区分。
 * 其余命令仍然必填，后端在项目未绑定时拒绝。
 *
 * `expectedRevision` 当前不发：命令各自在 payload 里带图修订号。
 */
export interface CommandEnvelope {
  commandId: string;
  type: BackendCommand["type"];
  /** 已绑定项目时必填；未绑定时省略（不要写空字符串）。 */
  projectId?: string;
  /**
   * 提交命令的客户端身份。
   *
   * 终端命令必须带：后端按信封核验身份，`payload.operator` 只能重复它。
   * 省略时终端命令会被 `ERR_REQUIRED_FIELD` 拒。
   */
  client?: string;
  payload: Record<string, unknown>;
}

/** 传输无关的前端传输接口；进程内桥接与未来的本地 IPC 都实现它。 */
export interface BackendTransport {
  snapshot(query?: SnapshotQuery): Promise<BackendSnapshot>;
  subscribe(afterSeq: number, runId?: string): AsyncIterable<BackendEvent>;
  /**
   * 提交命令。约定：命令执行期间发布的事件先于回执送达订阅者，
   * 前端据此把“已启动”与“已结束”按顺序呈现。
   */
  execute(envelope: CommandEnvelope): Promise<CommandReceipt>;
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
export function assertCommandRoutable(command: BackendCommand): void {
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
      for (const field of ["runId", "nodeId", "attemptId", "paneId"] as const) {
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
    case "run.pause":
    case "run.resume":
    case "run.cancel":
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
