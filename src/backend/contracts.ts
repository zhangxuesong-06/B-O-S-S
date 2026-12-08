/**
 * 后端与前端之间的契约校验（前后端架构 Task 1）。
 *
 * 校验器都是纯函数：输入命令、快照与租约表，输出收紧后的值，或以
 * `ContractError(code, path)` 拒绝。全部校验都在命令到达任何 Agent 之前
 * 完成，不做 I/O；应用服务（Task 2）负责组合它们。
 *
 * 唯一的例外是文件末尾的 `CommandReceiptLedger`：它只保存回执与已受理
 * 命令的指纹，用来识别重放，自己不执行任何命令。
 *
 * 类型定义在 `../core/contracts.ts`，本文件末尾原样再导出；运行时常量
 * 与校验器只在这里。
 */

import {
  BACKEND_COMMAND_NAMES,
  BACKEND_CONTRACT_VERSION,
  type ArtifactRef,
  type BackendCommand,
  type BackendCommandName,
  type BackendEvent,
  type BackendSnapshot,
  type CommandReceipt,
  type CommandReceiptStatus,
  type FrontendCapability,
  type PaneSnapshot,
  type PaneSource,
  type PendingRequest,
  type RequestRef,
  type Route,
  type RunSnapshot,
  type SessionSnapshot,
  type TakeoverLease,
  type TerminalSession,
} from "../core/contracts.js";
import {
  ContractError,
  assertEnvelope,
  assertRequestRef,
  assertRoute,
  requestKey,
} from "../core/validate.js";

// 与 core/validate.ts 一致：用函数声明而不是 const 箭头函数，调用处的
// 控制流收窄才能生效（const 箭头的 `: never` 不参与收窄）。
function fail(code: string, path: string, message: string): never {
  throw new ContractError(code, path, message);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const requiredRecord = (
  value: unknown,
  path: string,
): Record<string, unknown> => {
  // 与 requiredString 一致：缺失与类型错误是两种不同的拒绝。
  if (value === undefined || value === null) {
    fail("ERR_REQUIRED_FIELD", path, "is required");
  }
  return isRecord(value) ? value : fail("ERR_TYPE", path, "must be an object");
};

const requiredString = (value: unknown, path: string): string => {
  if (value === undefined || value === null) {
    fail("ERR_REQUIRED_FIELD", path, "is required");
  }
  if (typeof value !== "string") fail("ERR_TYPE", path, "must be a string");
  if (value.length === 0) fail("ERR_REQUIRED_FIELD", path, "must not be empty");
  return value;
};

const requiredInteger = (
  value: unknown,
  path: string,
  minimum: number,
): number => {
  if (value === undefined || value === null) {
    fail("ERR_REQUIRED_FIELD", path, "is required");
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    fail("ERR_TYPE", path, "must be an integer");
  }
  if (value < minimum) {
    fail("ERR_RANGE", path, `must be >= ${minimum}`);
  }
  return value;
};

const requiredBoolean = (value: unknown, path: string): boolean => {
  if (value === undefined || value === null) {
    fail("ERR_REQUIRED_FIELD", path, "is required");
  }
  if (typeof value !== "boolean") fail("ERR_TYPE", path, "must be a boolean");
  return value;
};

const requiredTime = (value: unknown, path: string): string => {
  const time = requiredString(value, path);
  if (Number.isNaN(Date.parse(time))) {
    fail("ERR_TIME", path, "must be an ISO-8601 parseable timestamp");
  }
  return time;
};

/** 接受字符串或 null；undefined 视为缺失。 */
const nullableString = (value: unknown, path: string): string | null => {
  if (value === undefined) fail("ERR_REQUIRED_FIELD", path, "is required");
  if (value === null) return null;
  if (typeof value !== "string") {
    fail("ERR_TYPE", path, "must be a string or null");
  }
  return value;
};

const requiredArray = (value: unknown, path: string): unknown[] => {
  if (value === undefined || value === null) {
    fail("ERR_REQUIRED_FIELD", path, "is required");
  }
  if (!Array.isArray(value)) fail("ERR_TYPE", path, "must be an array");
  return value;
};

/** 取值必须是 allowed 之一；不是则用给定错误码拒绝。 */
const oneOf = <T extends string>(
  value: unknown,
  path: string,
  code: string,
  allowed: readonly T[],
): T => {
  const text = requiredString(value, path);
  if (!(allowed as readonly string[]).includes(text)) {
    fail(code, path, `must be one of ${allowed.join(", ")}`);
  }
  return text as T;
};

const PANE_SOURCES = ["structured", "result-only", "terminal"] as const;
const EVENT_SOURCES = [
  "structured",
  "result-only",
  "terminal",
  "backend",
] as const;
const CAPABILITIES = [
  "observe",
  "send",
  "answer",
  "approve",
  "deny",
  "stop",
  "revoke",
  "takeover",
] as const;
const ATTACH_STATES = ["observe", "takeover", "manual-takeover"] as const;
const PANE_STATUSES = [
  "running",
  "waiting",
  "awaiting_user",
  "awaiting_permission",
  "done",
  "failed",
  "blocked",
] as const;
const ENTRY_KINDS = [
  "message",
  "tool",
  "result",
  "summary",
  "heartbeat",
  "denial",
] as const;
const RUN_STATUSES = [
  "starting",
  "running",
  "paused",
  "completed",
  "failed",
  "blocked",
] as const;
const NODE_STATUSES = [
  "pending",
  "running",
  "done",
  "failed",
  "paused",
  "blocked",
] as const;
const SESSION_STATES = [
  "starting",
  "running",
  "waiting",
  "closed",
  "unknown",
] as const;
const GRAPH_STATES = ["draft", "confirmed"] as const;
const DELIVERY_STATUSES = [
  "pending",
  "applied",
  "denied",
  "conflict",
  "blocked",
] as const;
const RECEIPT_STATUSES = [
  "accepted",
  "completed",
  "rejected",
  "failed",
] as const;

const COMMAND_NAMES: ReadonlySet<string> = new Set(BACKEND_COMMAND_NAMES);

/* ------------------------------------------------------------------ */
/* 路由与请求引用                                                       */
/* ------------------------------------------------------------------ */

const ROUTE_FIELDS = [
  "projectId",
  "runId",
  "revision",
  "nodeId",
  "attemptId",
  "sessionId",
] as const;

const sameRoute = (left: Route, right: Route): boolean =>
  ROUTE_FIELDS.every((field) => left[field] === right[field]);

/** 路由完整性。六段缺一不可：缺任何一段都无法把决定送回原调用。 */
export function assertRouteComplete(value: unknown, path = "route"): Route {
  return assertRoute(value, path);
}

/**
 * RequestRef 绑定（§5.4）。请求引用必须逐字段重复它所在的路由；命令
 * 显式携带的连接代次必须等于引用里的代次，重连后的旧请求不得复活。
 *
 * `path` 是请求引用所在的位置，`epochPath` 是命令所携带代次的位置；
 * 两者都用于把拒绝定位到真正出错的那个字段。
 */
export function assertRequestRefBinding(
  ref: unknown,
  route: Route,
  connectionEpoch: number,
  path = "requestRef",
  epochPath = "connectionEpoch",
): RequestRef {
  const value = assertRequestRef(ref, path);
  for (const field of ROUTE_FIELDS) {
    if (value[field] !== route[field]) {
      fail(
        "ERR_REQUEST_SCOPE",
        `${path}.${field}`,
        `must repeat the route ${field} exactly`,
      );
    }
  }
  requiredInteger(connectionEpoch, epochPath, 0);
  if (value.connectionEpoch !== connectionEpoch) {
    fail(
      "ERR_CONNECTION_EPOCH",
      `${path}.connectionEpoch`,
      "must equal the command connectionEpoch",
    );
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* 快照校验                                                             */
/* ------------------------------------------------------------------ */

const assertPendingRequest = (
  value: unknown,
  path: string,
): PendingRequest => {
  const record = requiredRecord(value, path);
  return {
    request: assertRequestRef(record.request, `${path}.request`),
    paneId: requiredString(record.paneId, `${path}.paneId`),
    title: requiredString(record.title, `${path}.title`),
    command: nullableString(record.command, `${path}.command`),
    scope: nullableString(record.scope, `${path}.scope`),
  };
};

/**
 * 窗格能力的唯一计算规则（Task 8）。后端用它得出 PaneSnapshot.capabilities，
 * 前端只显示、不推断；快照校验据此拒绝自相矛盾的能力声明。
 *
 * - 任何窗格都能观察、停止、撤权；
 * - 结构化窗格可以回答与决定待处理请求；开启输入后才能发消息；
 * - 结果型窗格只在命令结束时给出结果，没有消息与请求通道；
 * - 终端窗格可以申请接管；能否输入由接管租约决定，不在这里授予。
 */
export function capabilitiesFor(
  source: PaneSource,
  inputEnabled: boolean,
): FrontendCapability[] {
  const base: FrontendCapability[] = ["observe", "stop", "revoke"];
  if (source === "structured") {
    base.push("answer", "approve", "deny");
    if (inputEnabled) base.push("send");
  }
  if (source === "terminal") base.push("takeover");
  return base;
}

const assertPane = (value: unknown, path: string): PaneSnapshot => {
  const record = requiredRecord(value, path);
  const route = assertRoute(record.route, `${path}.route`);
  const source = oneOf(
    record.source,
    `${path}.source`,
    "ERR_PANE_SOURCE",
    PANE_SOURCES,
  );
  const runId = requiredString(record.runId, `${path}.runId`);
  const nodeId = requiredString(record.nodeId, `${path}.nodeId`);
  const attemptId = requiredString(record.attemptId, `${path}.attemptId`);
  const sessionId = requiredString(record.sessionId, `${path}.sessionId`);
  // 窗格冗余给出的四段标识必须与它自己的路由一致，否则归属有歧义。
  if (runId !== route.runId) {
    fail("ERR_PANE_OWNERSHIP", `${path}.runId`, "must repeat the pane route runId exactly");
  }
  if (nodeId !== route.nodeId) {
    fail("ERR_PANE_OWNERSHIP", `${path}.nodeId`, "must repeat the pane route nodeId exactly");
  }
  if (attemptId !== route.attemptId) {
    fail("ERR_PANE_OWNERSHIP", `${path}.attemptId`, "must repeat the pane route attemptId exactly");
  }
  if (sessionId !== route.sessionId) {
    fail("ERR_PANE_OWNERSHIP", `${path}.sessionId`, "must repeat the pane route sessionId exactly");
  }

  let terminal: PaneSnapshot["terminal"] = null;
  if (record.terminal !== null && record.terminal !== undefined) {
    const state = requiredRecord(record.terminal, `${path}.terminal`);
    terminal = {
      attachState: oneOf(
        state.attachState,
        `${path}.terminal.attachState`,
        "ERR_TYPE",
        ATTACH_STATES,
      ),
      leasedBy: nullableString(state.leasedBy, `${path}.terminal.leasedBy`),
    };
  }

  const inputEnabled = requiredBoolean(record.inputEnabled, `${path}.inputEnabled`);
  const capabilities = requiredArray(
    record.capabilities,
    `${path}.capabilities`,
  ).map((item, index) =>
    oneOf(item, `${path}.capabilities[${index}]`, "ERR_TYPE", CAPABILITIES),
  );
  // 能力由后端按来源与输入开关算出，快照不得声明与之不符的能力：
  // 例如结构化窗格声称可以接管终端，或结果型窗格声称可以批准。
  const allowed = capabilitiesFor(source, inputEnabled);
  for (const item of capabilities) {
    if (!allowed.includes(item)) {
      fail(
        "ERR_PANE_CAPABILITY",
        `${path}.capabilities`,
        `${item} is not available on a ${source} pane`,
      );
    }
  }

  return {
    id: requiredString(record.id, `${path}.id`),
    source,
    route,
    runId,
    nodeId,
    attemptId,
    sessionId,
    agentId: requiredString(record.agentId, `${path}.agentId`),
    role: requiredString(record.role, `${path}.role`),
    status: oneOf(record.status, `${path}.status`, "ERR_TYPE", PANE_STATUSES),
    entries: requiredArray(record.entries, `${path}.entries`).map(
      (entry, index) => {
        const at = `${path}.entries[${index}]`;
        const item = requiredRecord(entry, at);
        return {
          id: requiredString(item.id, `${at}.id`),
          kind: oneOf(item.kind, `${at}.kind`, "ERR_TYPE", ENTRY_KINDS),
          text: requiredString(item.text, `${at}.text`),
          time: requiredTime(item.time, `${at}.time`),
          source: requiredString(item.source, `${at}.source`),
          progress: requiredBoolean(item.progress, `${at}.progress`),
        };
      },
    ),
    pendingRequests: requiredArray(
      record.pendingRequests,
      `${path}.pendingRequests`,
    ).map((item, index) =>
      assertPendingRequest(item, `${path}.pendingRequests[${index}]`),
    ),
    inputEnabled,
    capabilities,
    terminal,
    resultText: nullableString(record.resultText, `${path}.resultText`),
  };
};

const assertSession = (value: unknown, path: string): SessionSnapshot => {
  const record = requiredRecord(value, path);
  return {
    sessionId: requiredString(record.sessionId, `${path}.sessionId`),
    route: assertRoute(record.route, `${path}.route`),
    configId: requiredString(record.configId, `${path}.configId`),
    agentId: requiredString(record.agentId, `${path}.agentId`),
    role: requiredString(record.role, `${path}.role`),
    source: oneOf(record.source, `${path}.source`, "ERR_PANE_SOURCE", PANE_SOURCES),
    connectionEpoch: requiredInteger(
      record.connectionEpoch,
      `${path}.connectionEpoch`,
      0,
    ),
    state: oneOf(record.state, `${path}.state`, "ERR_TYPE", SESSION_STATES),
    inputEnabled: requiredBoolean(record.inputEnabled, `${path}.inputEnabled`),
  };
};

const assertTerminalSession = (
  value: unknown,
  path: string,
): TerminalSession => {
  const record = requiredRecord(value, path);
  const route = assertRoute(record.route, `${path}.route`);
  const sessionId = requiredString(record.sessionId, `${path}.sessionId`);
  if (sessionId !== route.sessionId) {
    fail(
      "ERR_PANE_OWNERSHIP",
      `${path}.sessionId`,
      "must repeat the terminal route sessionId exactly",
    );
  }
  return {
    sessionId,
    route,
    configId: requiredString(record.configId, `${path}.configId`),
    columns: requiredInteger(record.columns, `${path}.columns`, 1),
    rows: requiredInteger(record.rows, `${path}.rows`, 1),
    attachState: oneOf(
      record.attachState,
      `${path}.attachState`,
      "ERR_TYPE",
      ATTACH_STATES,
    ),
    leasedBy: nullableString(record.leasedBy, `${path}.leasedBy`),
  };
};

const assertLease = (value: unknown, path: string): TakeoverLease => {
  const record = requiredRecord(value, path);
  const lease: TakeoverLease = {
    sessionId: requiredString(record.sessionId, `${path}.sessionId`),
    owner: requiredString(record.owner, `${path}.owner`),
    acquiredAt: requiredTime(record.acquiredAt, `${path}.acquiredAt`),
    releasedAt: nullableString(record.releasedAt, `${path}.releasedAt`),
  };
  // 已释放的租约，释放时间不可能早于取得时间。
  if (
    lease.releasedAt !== null &&
    Date.parse(lease.releasedAt) < Date.parse(lease.acquiredAt)
  ) {
    fail("ERR_TIME", `${path}.releasedAt`, "must not precede acquiredAt");
  }
  return lease;
};

const assertReceipt = (value: unknown, path: string): CommandReceipt => {
  const record = requiredRecord(value, path);
  const receipt: CommandReceipt = {
    commandId: requiredString(record.commandId, `${path}.commandId`),
    acceptedAt: requiredTime(record.acceptedAt, `${path}.acceptedAt`),
    completedAt:
      record.completedAt === null ? null : requiredTime(record.completedAt, `${path}.completedAt`),
    status: oneOf(record.status, `${path}.status`, "ERR_TYPE", RECEIPT_STATUSES),
    detail: nullableString(record.detail, `${path}.detail`),
    code: nullableString(record.code, `${path}.code`),
  };
  // 状态与时间必须自洽：已结束的回执才有完成时间，未结束的不能有。
  const settled =
    receipt.status === "completed" ||
    receipt.status === "rejected" ||
    receipt.status === "failed";
  if (!settled && receipt.completedAt !== null) {
    fail("ERR_RECEIPT_STATE", `${path}.completedAt`, "an open receipt has no completedAt");
  }
  if (settled && receipt.completedAt === null) {
    fail("ERR_RECEIPT_STATE", `${path}.completedAt`, "a settled receipt requires completedAt");
  }
  return receipt;
};

const assertStringList = (value: unknown, path: string): string[] =>
  requiredArray(value, path).map((item, index) =>
    requiredString(item, `${path}[${index}]`),
  );

const assertArtifact = (value: unknown, path: string): ArtifactRef => {
  const record = requiredRecord(value, path);
  const artifact: ArtifactRef = {
    id: requiredString(record.id, `${path}.id`),
    runId: requiredString(record.runId, `${path}.runId`),
    nodeId: requiredString(record.nodeId, `${path}.nodeId`),
    attemptId: requiredString(record.attemptId, `${path}.attemptId`),
    parentArtifactIds: assertStringList(
      record.parentArtifactIds,
      `${path}.parentArtifactIds`,
    ),
    sha256: requiredString(record.sha256, `${path}.sha256`),
    purposePath: requiredString(record.purposePath, `${path}.purposePath`),
    storagePath: requiredString(record.storagePath, `${path}.storagePath`),
    acceptanceEvidence: assertStringList(
      record.acceptanceEvidence,
      `${path}.acceptanceEvidence`,
    ),
    verified: requiredBoolean(record.verified, `${path}.verified`),
  };
  // 可选字段：给出时必须类型正确；mode 为 replace 时才有替换前指纹。
  if (record.mode !== undefined) {
    artifact.mode = oneOf(record.mode, `${path}.mode`, "ERR_TYPE", [
      "create",
      "replace",
    ] as const);
  }
  if (record.expectedBeforeSha256 !== undefined) {
    artifact.expectedBeforeSha256 = nullableString(
      record.expectedBeforeSha256,
      `${path}.expectedBeforeSha256`,
    );
  }
  return artifact;
};

const assertRun = (value: unknown, path: string): RunSnapshot => {
  const record = requiredRecord(value, path);
  const runId = requiredString(record.runId, `${path}.runId`);
  const run: RunSnapshot = {
    runId,
    graphId: requiredString(record.graphId, `${path}.graphId`),
    graphRevision: requiredInteger(record.graphRevision, `${path}.graphRevision`, 1),
    revision: requiredInteger(record.revision, `${path}.revision`, 1),
    status: oneOf(record.status, `${path}.status`, "ERR_TYPE", RUN_STATUSES),
    panes: requiredArray(record.panes, `${path}.panes`).map((item, index) =>
      assertPane(item, `${path}.panes[${index}]`),
    ),
    nodes: requiredArray(record.nodes, `${path}.nodes`).map((item, index) => {
      const at = `${path}.nodes[${index}]`;
      const node = requiredRecord(item, at);
      return {
        nodeId: requiredString(node.nodeId, `${at}.nodeId`),
        attemptId: requiredString(node.attemptId, `${at}.attemptId`),
        revision: requiredInteger(node.revision, `${at}.revision`, 1),
        status: oneOf(node.status, `${at}.status`, "ERR_TYPE", NODE_STATUSES),
        paneIds: assertStringList(node.paneIds, `${at}.paneIds`),
        artifactIds: assertStringList(node.artifactIds, `${at}.artifactIds`),
      };
    }),
    artifacts: requiredArray(record.artifacts, `${path}.artifacts`).map((item, index) =>
      assertArtifact(item, `${path}.artifacts[${index}]`),
    ),
  };
  // 产物必须属于本次运行：别的运行的产物不能混进这份快照。
  for (const [index, artifact] of run.artifacts.entries()) {
    if (artifact.runId !== runId) {
      fail(
        "ERR_PANE_OWNERSHIP",
        `${path}.artifacts[${index}].runId`,
        "artifact belongs to another run",
      );
    }
  }
  return run;
};

/**
 * 快照结构校验。逐字段收紧，再核对互相引用：窗格、会话、终端会话与
 * 待处理请求之间不得出现悬空引用或自相矛盾的来源。
 */
export function assertBackendSnapshot(value: unknown): BackendSnapshot {
  const record = requiredRecord(value, "$");
  const contractVersion = requiredInteger(
    record.contractVersion,
    "contractVersion",
    0,
  );
  if (contractVersion !== BACKEND_CONTRACT_VERSION) {
    fail(
      "ERR_CONTRACT_VERSION",
      "contractVersion",
      `must be ${BACKEND_CONTRACT_VERSION}`,
    );
  }
  const projectId = requiredString(record.projectId, "projectId");
  const snapshot: BackendSnapshot = {
    contractVersion,
    projectId,
    revision: requiredInteger(record.revision, "revision", 0),
    lastSeq: requiredInteger(record.lastSeq, "lastSeq", 0),
    generatedAt: requiredTime(record.generatedAt, "generatedAt"),
    graph:
      record.graph === null
        ? null
        : (() => {
            const graph = requiredRecord(record.graph, "graph");
            return {
              graphId: requiredString(graph.graphId, "graph.graphId"),
              revision: requiredInteger(graph.revision, "graph.revision", 1),
              state: oneOf(graph.state, "graph.state", "ERR_TYPE", GRAPH_STATES),
              hash: nullableString(graph.hash, "graph.hash"),
              objective: requiredString(graph.objective, "graph.objective"),
              nodeIds: assertStringList(graph.nodeIds, "graph.nodeIds"),
            };
          })(),
    runs: requiredArray(record.runs, "runs").map((item, index) =>
      assertRun(item, `runs[${index}]`),
    ),
    sessions: requiredArray(record.sessions, "sessions").map((item, index) =>
      assertSession(item, `sessions[${index}]`),
    ),
    terminals: requiredArray(record.terminals, "terminals").map((item, index) =>
      assertTerminalSession(item, `terminals[${index}]`),
    ),
    pendingRequests: requiredArray(
      record.pendingRequests,
      "pendingRequests",
    ).map((item, index) =>
      assertPendingRequest(item, `pendingRequests[${index}]`),
    ),
    delivery:
      record.delivery === null
        ? null
        : (() => {
            const delivery = requiredRecord(record.delivery, "delivery");
            return {
              status: oneOf(
                delivery.status,
                "delivery.status",
                "ERR_TYPE",
                DELIVERY_STATUSES,
              ),
              pending: requiredInteger(delivery.pending, "delivery.pending", 0),
              deletions: requiredInteger(delivery.deletions, "delivery.deletions", 0),
              detail: nullableString(delivery.detail, "delivery.detail") ?? undefined,
              items: requiredArray(delivery.items, "delivery.items").map(
                (item, itemIndex) => {
                  const at = `delivery.items[${itemIndex}]`;
                  const entry = requiredRecord(item, at);
                  return {
                    path: requiredString(entry.path, `${at}.path`),
                    mode: oneOf(entry.mode, `${at}.mode`, "ERR_TYPE", [
                      "create",
                      "replace",
                    ] as const),
                    status: oneOf(entry.status, `${at}.status`, "ERR_TYPE", [
                      "ready",
                      "conflict",
                    ] as const),
                  };
                },
              ),
            };
          })(),
    audit: (() => {
      const audit = requiredRecord(record.audit, "audit");
      return {
        denials: requiredInteger(audit.denials, "audit.denials", 0),
        decisions: requiredInteger(audit.decisions, "audit.decisions", 0),
        stops: requiredInteger(audit.stops, "audit.stops", 0),
      };
    })(),
    receipts: requiredArray(record.receipts, "receipts").map((item, index) =>
      assertReceipt(item, `receipts[${index}]`),
    ),
    leases: requiredArray(record.leases, "leases").map((item, index) =>
      assertLease(item, `leases[${index}]`),
    ),
  };

  /* ---- 互相引用核对 ---- */

  const runIds = new Set<string>();
  snapshot.runs.forEach((run, index) => {
    if (runIds.has(run.runId)) {
      fail("ERR_TYPE", `runs[${index}].runId`, "run id must be unique in a snapshot");
    }
    runIds.add(run.runId);
  });

  const sessionById = new Map<string, SessionSnapshot>();
  snapshot.sessions.forEach((session, index) => {
    if (sessionById.has(session.sessionId)) {
      fail("ERR_TYPE", `sessions[${index}].sessionId`, "session id must be unique in a snapshot");
    }
    if (session.route.projectId !== projectId) {
      fail(
        "ERR_PROJECT_MISMATCH",
        `sessions[${index}].route.projectId`,
        "session belongs to another project",
      );
    }
    sessionById.set(session.sessionId, session);
  });

  // 窗格：必须引用一个真实会话，且来源与该会话一致。
  const paneIds = new Set<string>();
  for (const [runIndex, run] of snapshot.runs.entries()) {
    for (const [paneIndex, pane] of run.panes.entries()) {
      const at = `runs[${runIndex}].panes[${paneIndex}]`;
      if (paneIds.has(pane.id)) {
        fail("ERR_TYPE", `${at}.id`, "pane id must be unique in a snapshot");
      }
      paneIds.add(pane.id);
      const session = sessionById.get(pane.sessionId);
      if (!session) {
        fail("ERR_UNKNOWN_SESSION", `${at}.sessionId`, "pane references an unknown session");
      }
      if (pane.source !== session.source) {
        fail(
          "ERR_PANE_OWNERSHIP",
          `${at}.source`,
          "pane source must match its session source",
        );
      }
      if (!sameRoute(pane.route, session.route)) {
        fail(
          "ERR_PANE_OWNERSHIP",
          `${at}.route`,
          "pane route must repeat its session route exactly",
        );
      }
      // 只有终端窗格才带接入状态；其他来源带了就是自相矛盾。
      const expectsTerminal = pane.source === "terminal";
      if (expectsTerminal && pane.terminal === null) {
        fail("ERR_PANE_OWNERSHIP", `${at}.terminal`, "a terminal pane requires terminal state");
      }
      if (!expectsTerminal && pane.terminal !== null) {
        fail("ERR_PANE_OWNERSHIP", `${at}.terminal`, "only terminal panes carry terminal state");
      }
      // 结果型窗格才有最终文本。
      if (pane.source !== "result-only" && pane.resultText !== null) {
        fail("ERR_PANE_OWNERSHIP", `${at}.resultText`, "only result-only panes carry resultText");
      }
    }
  }

  // 终端会话：必须对应一个来源为 terminal 的窗格，接入状态与窗格一致。
  for (const [index, terminal] of snapshot.terminals.entries()) {
    const at = `terminals[${index}]`;
    const session = sessionById.get(terminal.sessionId);
    if (!session || session.source !== "terminal") {
      fail("ERR_UNKNOWN_SESSION", `${at}.sessionId`, "terminal references an unknown terminal session");
    }
    const owner = snapshot.runs
      .flatMap((run) => run.panes)
      .find((pane) => pane.sessionId === terminal.sessionId);
    if (!owner || owner.source !== "terminal") {
      fail("ERR_PANE_OWNERSHIP", `${at}.sessionId`, "no terminal pane owns this terminal session");
    }
    if (owner.terminal?.attachState !== terminal.attachState) {
      fail(
        "ERR_PANE_OWNERSHIP",
        `${at}.attachState`,
        "terminal attachState must match its owning pane",
      );
    }
  }

  // 待处理请求：只能挂在拥有该请求会话的窗格上，且必须是结构化窗格。
  for (const [index, pending] of snapshot.pendingRequests.entries()) {
    const at = `pendingRequests[${index}]`;
    const pane = snapshot.runs
      .flatMap((run) => run.panes)
      .find((item) => item.id === pending.paneId);
    if (!pane) {
      fail("ERR_PANE_OWNERSHIP", `${at}.paneId`, "pending request references an unknown pane");
    }
    if (pane.source !== "structured") {
      // 终端画面上的提示只能是人工接管，绝不能变成结构化请求。
      fail(
        "ERR_PANE_SOURCE",
        `${at}.paneId`,
        "pending requests belong to structured panes only",
      );
    }
    if (!sameRoute(pane.route, pending.request)) {
      fail(
        "ERR_REQUEST_SCOPE",
        `${at}.request`,
        "must repeat the owning pane route exactly",
      );
    }
  }

  // 窗格里内嵌的待处理请求必须与顶层列表一致：同一个请求键只出现一次。
  const allPanes = snapshot.runs.flatMap((run) => run.panes);
  const embeddedKeys = new Set<string>();
  for (const pane of allPanes) {
    for (const pending of pane.pendingRequests) {
      if (pane.source !== "structured") {
        fail(
          "ERR_PANE_SOURCE",
          `${pane.id}.pendingRequests`,
          "pane pending requests belong to structured panes only",
        );
      }
      if (!sameRoute(pane.route, pending.request)) {
        fail(
          "ERR_REQUEST_SCOPE",
          `${pane.id}.pendingRequests`,
          "must repeat the owning pane route exactly",
        );
      }
      if (pending.paneId !== pane.id) {
        fail("ERR_PANE_OWNERSHIP", `${pane.id}.pendingRequests`, "must name its owning pane");
      }
      const key = requestKey(pending.request);
      if (embeddedKeys.has(key)) {
        fail("ERR_REQUEST_SCOPE", `${pane.id}.pendingRequests`, "request is pending in two panes");
      }
      embeddedKeys.add(key);
    }
  }
  for (const [index, pending] of snapshot.pendingRequests.entries()) {
    if (!embeddedKeys.has(requestKey(pending.request))) {
      fail(
        "ERR_REQUEST_SCOPE",
        `pendingRequests[${index}]`,
        "must also be listed by its owning pane",
      );
    }
  }

  // 节点引用的窗格必须存在；窗格必须属于它所在的运行。
  snapshot.runs.forEach((run, runIndex) => {
    run.nodes.forEach((node, nodeIndex) => {
      node.paneIds.forEach((paneId, paneIndex) => {
        if (!paneIds.has(paneId)) {
          fail(
            "ERR_PANE_OWNERSHIP",
            `runs[${runIndex}].nodes[${nodeIndex}].paneIds[${paneIndex}]`,
            "node references an unknown pane",
          );
        }
      });
    });
    run.panes.forEach((pane, paneIndex) => {
      if (pane.runId !== run.runId) {
        fail(
          "ERR_PANE_OWNERSHIP",
          `runs[${runIndex}].panes[${paneIndex}].runId`,
          "pane belongs to another run",
        );
      }
    });
  });

  // 租约只能指向一个真实的终端会话。
  const terminalIds = new Set(
    snapshot.terminals.map((terminal) => terminal.sessionId),
  );
  snapshot.leases.forEach((lease, index) => {
    if (!terminalIds.has(lease.sessionId)) {
      fail(
        "ERR_UNKNOWN_SESSION",
        `leases[${index}].sessionId`,
        "lease references an unknown terminal session",
      );
    }
  });

  return snapshot;
}

/* ------------------------------------------------------------------ */
/* 事件校验                                                             */
/* ------------------------------------------------------------------ */

const requiresRequestRef = (kind: string): boolean =>
  kind.startsWith("request.") || kind.startsWith("permission.");

/**
 * 事件校验。先沿用 PublicEvent 的信封规则（来源、序号、时间、路由与
 * 请求引用的作用域），再要求带来源标记。
 *
 * 终端事件不得携带结构化请求引用：画面文字不能伪装成许可。无法解析的
 * 终端提示只体现为 manual-takeover 状态，不进入请求列表。
 */
export function assertBackendEvent(value: unknown): BackendEvent {
  const event = assertEnvelope(value);
  const record = requiredRecord(value, "$");
  const source = oneOf(record.source, "source", "ERR_PANE_SOURCE", EVENT_SOURCES);
  if (source === "terminal" && requiresRequestRef(event.kind)) {
    fail(
      "ERR_PANE_SOURCE",
      "kind",
      "a terminal event cannot carry a structured request; an unparsed prompt is manual takeover only",
    );
  }
  return { ...event, source };
}

/* ------------------------------------------------------------------ */
/* 窗格归属                                                             */
/* ------------------------------------------------------------------ */

/** 命令使用的通道：终端通道、结构化消息通道，或两者皆可。 */
const usesTerminalChannel = (type: string): boolean =>
  type.startsWith("terminal.");

const usesMessageChannel = (type: string): boolean =>
  type === "member.send";

/** 窗格归属校验的结果：命中的窗格及其来源。 */
export interface PaneOwnership {
  paneId: string;
  source: PaneSource;
}

/**
 * 窗格归属。一个会话的命令只能进入拥有它的那个窗格，且窗格来源必须
 * 支持该命令使用的通道：
 *
 * - terminal.* 只能作用于 terminal 窗格；
 * - member.send 只能进入 structured 窗格；
 * - result-only 窗格既不接消息也不接终端输入。
 *
 * 只按通道设限：停止、撤权、开启输入等管理动作与窗格来源无关，任何
 * 来源的窗格都可以被停止或撤权。
 *
 * 一个会话被多个窗格声明时归属有歧义，同样拒绝，不挑其中一个。
 */
export function assertPaneOwnership(
  sessionId: unknown,
  type: string,
  snapshot: BackendSnapshot,
  path = "payload.sessionId",
): PaneOwnership {
  const id = requiredString(sessionId, path);
  const owners = snapshot.runs.flatMap((run) => run.panes)
    .filter((pane) => pane.sessionId === id);
  const pane = owners[0];
  if (!pane) {
    fail("ERR_UNKNOWN_SESSION", path, "no pane owns this session");
  }
  if (owners.length > 1) {
    fail("ERR_PANE_OWNERSHIP", path, "more than one pane claims this session");
  }
  // 窗格自报的会话必须与它自己的路由一致，否则这份快照不可信。
  if (pane.route.sessionId !== id) {
    fail("ERR_PANE_OWNERSHIP", path, "pane session does not match its own route");
  }
  if (usesTerminalChannel(type) && pane.source !== "terminal") {
    fail("ERR_PANE_OWNERSHIP", path, `${type} requires a terminal pane`);
  }
  if (usesMessageChannel(type) && pane.source !== "structured") {
    fail("ERR_PANE_OWNERSHIP", path, `${type} requires a structured pane`);
  }
  return { paneId: pane.id, source: pane.source };
}

/* ------------------------------------------------------------------ */
/* 终端接管归属                                                         */
/* ------------------------------------------------------------------ */

/** 终端接管归属校验的结果：命中的租约。 */
export interface TakeoverOwnership {
  sessionId: string;
  owner: string;
}

/**
 * 终端接管归属（§2.3）。只有当**同一个**客户端持有**这一个**会话的、
 * 未释放的接管租约时，向该终端会话写入才成立。别的客户端的租约、别的
 * 会话的租约、已释放的租约都不授权。
 */
export function assertTerminalTakeoverOwnership(
  sessionId: unknown,
  client: unknown,
  leases: readonly TakeoverLease[],
  terminals: readonly TerminalSession[],
  path = "payload.sessionId",
): TakeoverOwnership {
  const id = requiredString(sessionId, path);
  const owner = requiredString(client, "client");
  if (!terminals.some((terminal) => terminal.sessionId === id)) {
    fail("ERR_UNKNOWN_SESSION", path, "no terminal session with this id");
  }
  // 先找本会话的全部租约，再看归属：另一个会话的租约不授权本会话。
  const held = leases.filter(
    (lease) => lease.sessionId === id && lease.releasedAt === null,
  );
  if (held.length === 0) {
    fail("ERR_TAKEOVER_REQUIRED", path, "no active takeover lease for this session");
  }
  if (!held.some((lease) => lease.owner === owner)) {
    fail("ERR_TAKEOVER_NOT_OWNER", "client", "the takeover lease belongs to another client");
  }
  return { sessionId: id, owner };
}

/* ------------------------------------------------------------------ */
/* 命令校验                                                             */
/* ------------------------------------------------------------------ */

/** 命令校验所依据的后端状态，由调用方提供。 */
export interface CommandContext {
  /** 命令对照的当前快照。 */
  snapshot: BackendSnapshot;
  /** 当前生效的终端接管租约；省略视为没有任何租约。 */
  leases?: readonly TakeoverLease[];
}

/** payload 校验内部使用的全部依据：调用方给出的状态，加上已校验过的信封。 */
interface CheckScope extends CommandContext {
  type: BackendCommandName;
  /** 提交命令的客户端身份；命令未声明时为 undefined。 */
  client: string | undefined;
}

/** 按 type 校验后的 payload。 */
type PayloadCheck = (
  payload: Record<string, unknown>,
  scope: CheckScope,
) => Record<string, unknown>;

const runExists = (runId: string, snapshot: BackendSnapshot, path: string): void => {
  if (!snapshot.runs.some((run) => run.runId === runId)) {
    fail("ERR_UNKNOWN_RUN", path, "no run with this id");
  }
};

/** 面向某个会话的命令：payload.route 给出完整路由。 */
const sessionRoute = (
  payload: Record<string, unknown>,
  snapshot: BackendSnapshot,
  sessionId: string,
): Route => {
  const route = assertRouteComplete(payload.route, "payload.route");
  if (route.sessionId !== sessionId) {
    fail(
      "ERR_PANE_OWNERSHIP",
      "payload.route.sessionId",
      "must repeat the owning pane sessionId exactly",
    );
  }
  const session = snapshot.sessions.find((item) => item.sessionId === sessionId);
  if (!session || !sameRoute(session.route, route)) {
    fail("ERR_PANE_OWNERSHIP", "payload.route", "no session owns this route");
  }
  runExists(route.runId, snapshot, "payload.route.runId");
  return route;
};

/** 连接代次：命令携带的代次必须等于该会话当前的代次。 */
const liveEpoch = (
  payload: Record<string, unknown>,
  snapshot: BackendSnapshot,
  sessionId: string,
): number => {
  const epoch = requiredInteger(payload.connectionEpoch, "payload.connectionEpoch", 0);
  const session = snapshot.sessions.find((item) => item.sessionId === sessionId);
  if (!session) {
    fail("ERR_UNKNOWN_SESSION", "payload.sessionId", "no session with this id");
  }
  if (session.connectionEpoch !== epoch) {
    fail(
      "ERR_CONNECTION_EPOCH",
      "payload.connectionEpoch",
      "must equal the session's current connectionEpoch",
    );
  }
  return epoch;
};

/**
 * 成员会话命令共用的绑定：payload.route 是完整路由，窗格归属成立，路由与
 * 后端当前的会话逐字段一致，payload.connectionEpoch 是该会话的当前代次。
 * 返回收紧后的路由与代次，供各个 member.* 检查直接使用。
 */
const bindMemberSession = (
  payload: Record<string, unknown>,
  scope: CheckScope,
  type: BackendCommandName,
): { route: Route; epoch: number } => {
  const route = assertRouteComplete(payload.route, "payload.route");
  assertPaneOwnership(route.sessionId, type, scope.snapshot, "payload.route.sessionId");
  sessionRoute(payload, scope.snapshot, route.sessionId);
  return { route, epoch: liveEpoch(payload, scope.snapshot, route.sessionId) };
};

/** 只以运行为目标的命令：run.* 等。payload 只需指出一个真实存在的运行。 */
const checkRunTarget: PayloadCheck = (payload, { snapshot }) => {
  const runId = requiredString(payload.runId, "payload.runId");
  runExists(runId, snapshot, "payload.runId");
  return { runId };
};

/**
 * 写入终端会话的命令：terminal.input、terminal.resize。必须同时满足
 * 窗格归属（目标是终端窗格）与接管归属（本客户端持有该会话的租约）。
 */
const checkTerminalWrite: PayloadCheck = (payload, scope) => {
  const sessionId = requiredString(payload.sessionId, "payload.sessionId");
  assertPaneOwnership(sessionId, scope.type, scope.snapshot);
  assertTerminalTakeoverOwnership(
    sessionId,
    scope.client,
    scope.leases ?? [],
    scope.snapshot.terminals,
  );
  if (scope.type === "terminal.input") {
    // 空输入没有意义，拒绝在到达 Agent 之前。
    return { sessionId, data: requiredString(payload.data, "payload.data") };
  }
  const columns = requiredInteger(payload.columns, "payload.columns", 1);
  const rows = requiredInteger(payload.rows, "payload.rows", 1);
  return { sessionId, columns, rows };
};

/**
 * 接入、分离与申请接管：目标是某个真实终端会话。申请接管本身不要求
 * 事先持有租约（它正是取得租约的命令）；后端在受理时再决定是否授予。
 */
const checkTerminalAttach: PayloadCheck = (payload, scope) => {
  const sessionId = requiredString(payload.sessionId, "payload.sessionId");
  assertPaneOwnership(sessionId, scope.type, scope.snapshot);
  return { sessionId };
};

/**
 * 开启输入与撤权：面向某个成员会话，与窗格来源无关（终端窗格、结果型
 * 窗格同样可以被撤权）。payload.enabled 只在 member.input.enable 上出现。
 */
const checkMemberControl: PayloadCheck = (payload, scope) => {
  const { route, epoch } = bindMemberSession(payload, scope, scope.type);
  if (scope.type === "member.input.enable") {
    return { route, connectionEpoch: epoch, enabled: requiredBoolean(payload.enabled, "payload.enabled") };
  }
  return { route, connectionEpoch: epoch };
};

/** member.send：在成员会话绑定之上，还要求窗格已开启输入且文本非空。 */
const checkMemberSend: PayloadCheck = (payload, scope) => {
  const { route, epoch } = bindMemberSession(payload, scope, "member.send");
  const ownership = assertPaneOwnership(
    route.sessionId,
    "member.send",
    scope.snapshot,
    "payload.route.sessionId",
  );
  const pane = scope.snapshot.runs
    .flatMap((run) => run.panes)
    .find((item) => item.id === ownership.paneId);
  // 成员输入默认关闭：没有先 member.input.enable 就不能发消息。
  if (!pane || !pane.inputEnabled) {
    fail(
      "ERR_MEMBER_INPUT_DISABLED",
      "payload.route.sessionId",
      "member input is disabled for this pane",
    );
  }
  return {
    route,
    connectionEpoch: epoch,
    text: requiredString(payload.text, "payload.text"),
  };
};

/**
 * 用户决定：request.answer、request.approve、request.deny（§5.4）。
 *
 * 决定必须携带完整 RequestRef 与当前连接代次。请求引用要与拥有它的窗格
 * 路由逐字段一致，必须是仍在待处理列表里的请求，且种类要匹配命令：
 * 许可只能批准或拒绝，澄清只能回答。后端据此在决定到达 Agent 之前拒绝
 * 过期、错会话、错尝试和重连后的旧请求。
 */
const checkRequestDecision: PayloadCheck = (payload, scope) => {
  const ref = assertRequestRef(payload.request, "payload.request");
  const sessionPath = "payload.request.sessionId";
  const ownership = assertPaneOwnership(ref.sessionId, scope.type, scope.snapshot, sessionPath);
  const pane = scope.snapshot.runs
    .flatMap((run) => run.panes)
    .find((item) => item.id === ownership.paneId);
  if (!pane) {
    fail("ERR_PANE_OWNERSHIP", sessionPath, "no pane owns this session");
  }
  // 引用必须逐字段重复拥有它的窗格路由：错会话、错尝试的引用回不到原调用。
  const epoch = requiredInteger(payload.connectionEpoch, "payload.connectionEpoch", 0);
  // 先核对命令自带的代次是否就是会话的当前代次。命令基于旧画面时，出错的
  // 是命令这一侧；只有命令本身是新鲜的，才把不一致归到请求引用上。
  const session = scope.snapshot.sessions.find(
    (item) => item.sessionId === ref.sessionId,
  );
  if (!session) {
    fail("ERR_UNKNOWN_SESSION", sessionPath, "no session with this id");
  }
  if (session.connectionEpoch !== epoch) {
    fail(
      "ERR_CONNECTION_EPOCH",
      "payload.connectionEpoch",
      "must equal the session's current connectionEpoch",
    );
  }
  assertRequestRefBinding(
    ref,
    pane.route,
    epoch,
    "payload.request",
    "payload.connectionEpoch",
  );

  // 请求必须仍在待处理列表里：已决定、已过期或不存在的请求不能再次决定。
  const key = requestKey(ref);
  const pending = scope.snapshot.pendingRequests.find(
    (item) => requestKey(item.request) === key,
  );
  if (!pending) {
    fail("ERR_REQUEST_NOT_PENDING", "payload.request", "request is not pending");
  }

  // 种类匹配：许可用 approve/deny，澄清用 answer。
  const expects = scope.type === "request.answer" ? "ask" : "permit";
  if (ref.kind !== expects) {
    fail(
      "ERR_REQUEST_KIND",
      "payload.request.kind",
      scope.type === "request.answer"
        ? "request.answer decides an 'ask' request"
        : `${scope.type} decides a 'permit' request`,
    );
  }
  if (scope.type === "request.answer") {
    return {
      request: ref,
      connectionEpoch: epoch,
      text: requiredString(payload.text, "payload.text"),
    };
  }
  return { request: ref, connectionEpoch: epoch };
};

/** 只需一个非空 payload 的命令；后端应用服务负责解释其内容。 */
const checkOpaque: PayloadCheck = (payload) => ({ ...payload });

/** 命令名到 payload 校验的映射。未列出的命令名在更早一步就被拒绝。 */
const PAYLOAD_CHECKS: Record<BackendCommandName, PayloadCheck> = {
  "project.open": checkOpaque,
  "agent.refresh": checkOpaque,
  "agent.select": checkOpaque,
  "task.create": checkOpaque,
  "task.update": checkOpaque,
  "task.confirm": checkOpaque,
  "run.start": checkOpaque,
  "run.pause": checkRunTarget,
  "run.resume": checkRunTarget,
  "run.cancel": checkRunTarget,
  "run.retry": checkRunTarget,
  "request.answer": checkRequestDecision,
  "request.approve": checkRequestDecision,
  "request.deny": checkRequestDecision,
  "member.send": checkMemberSend,
  "member.input.enable": checkMemberControl,
  "member.revoke": checkMemberControl,
  "terminal.attach": checkTerminalAttach,
  "terminal.detach": checkTerminalAttach,
  "terminal.takeover": checkTerminalAttach,
  "terminal.input": checkTerminalWrite,
  "terminal.resize": checkTerminalWrite,
  "artifact.preview": checkRunTarget,
  "verification.run": checkRunTarget,
  "delivery.approve": checkRunTarget,
  "delivery.reject": checkRunTarget,
};

/**
 * 命令校验：在命令到达任何 Agent 之前把它拒绝掉。
 *
 * 依次检查信封字段、命令名、项目、修订号，再按命令名核对 payload 与
 * 后端当前状态（路由完整性、RequestRef 绑定、窗格归属、终端接管归属）。
 * 通过则返回收紧后的命令。
 */
export function assertBackendCommand(
  value: unknown,
  context: CommandContext,
): BackendCommand {
  const record = requiredRecord(value, "$");
  const commandId = requiredString(record.commandId, "commandId");
  const typeText = requiredString(record.type, "type");
  if (!COMMAND_NAMES.has(typeText)) {
    fail("ERR_COMMAND_TYPE", "type", "unknown command type");
  }
  const type = typeText as BackendCommandName;
  const projectId = requiredString(record.projectId, "projectId");
  const payload = requiredRecord(record.payload, "payload");

  // 修订号：给出时必须是合法整数，且必须等于快照当前的 revision。
  let expectedRevision: number | undefined;
  if (record.expectedRevision !== undefined && record.expectedRevision !== null) {
    expectedRevision = requiredInteger(record.expectedRevision, "expectedRevision", 0);
  }

  // 命令必须针对当前打开的项目。
  if (projectId !== context.snapshot.projectId) {
    fail("ERR_PROJECT_MISMATCH", "projectId", "command targets another project");
  }
  if (
    expectedRevision !== undefined &&
    expectedRevision !== context.snapshot.revision
  ) {
    fail(
      "ERR_STALE_REVISION",
      "expectedRevision",
      `snapshot revision is ${context.snapshot.revision}`,
    );
  }

  // 客户端身份：给出时必须是非空字符串。终端写入必须声明它，才能核对
  // 接管租约的归属。
  const client =
    record.client === undefined || record.client === null
      ? undefined
      : requiredString(record.client, "client");
  if ((type === "terminal.input" || type === "terminal.resize") && client === undefined) {
    fail("ERR_REQUIRED_FIELD", "client", "terminal input requires a client identity");
  }

  const checked = PAYLOAD_CHECKS[type](payload, {
    snapshot: context.snapshot,
    leases: context.leases,
    type,
    client,
  });

  const command: BackendCommand = { commandId, type, projectId, payload: checked };
  if (expectedRevision !== undefined) command.expectedRevision = expectedRevision;
  if (client !== undefined) command.client = client;
  return command;
}

/* ------------------------------------------------------------------ */
/* 命令回执                                                             */
/* ------------------------------------------------------------------ */

/** 键按字典序、无空白的 JSON：同一内容的不同键序得到同一指纹。 */
const canonical = (value: unknown): string =>
  JSON.stringify(sortKeys(value));

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys(value[key])]),
  );
};

export interface LedgerOptions {
  /** 回执时间来源；默认取系统时间。测试注入以得到确定的时间。 */
  now?: () => string;
}

/** submit 的结果：replayed 为 true 表示这是重放，没有产生第二次副作用。 */
export interface SubmitResult {
  replayed: boolean;
  receipt: CommandReceipt;
}

/**
 * 命令回执账本。同一 commandId 的重复提交在这里被识别：
 *
 * - 内容完全相同 → 重放，返回原回执，调用方不得再产生副作用；
 * - 内容不同 → `ERR_COMMAND_ID_REUSED`，原回执保持不变。
 *
 * 它只记录回执与已受理命令的指纹，不执行命令。时间来源可注入。
 */
export class CommandReceiptLedger {
  #receipts = new Map<string, CommandReceipt>();
  #fingerprints = new Map<string, string>();
  readonly #now: () => string;

  constructor(options: LedgerOptions = {}) {
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  /** 读取回执；不存在时返回 undefined。 */
  get(commandId: string): CommandReceipt | undefined {
    return this.#receipts.get(commandId);
  }

  /** 当前全部回执，按受理顺序。 */
  list(): CommandReceipt[] {
    return [...this.#receipts.values()];
  }

  /**
   * 登记一条**已通过校验**的命令并返回回执。重放时返回原回执。
   * 命令是否合法由 assertBackendCommand 负责，本方法不做契约校验。
   */
  submit(command: BackendCommand): SubmitResult {
    const fingerprint = canonical(command);
    const existing = this.#receipts.get(command.commandId);
    if (existing) {
      if (this.#fingerprints.get(command.commandId) !== fingerprint) {
        fail(
          "ERR_COMMAND_ID_REUSED",
          "commandId",
          "commandId was already used by a different command",
        );
      }
      return { replayed: true, receipt: existing };
    }
    const receipt: CommandReceipt = {
      commandId: command.commandId,
      acceptedAt: this.#now(),
      completedAt: null,
      status: "accepted",
      detail: null,
      code: null,
    };
    this.#receipts.set(command.commandId, receipt);
    this.#fingerprints.set(command.commandId, fingerprint);
    return { replayed: false, receipt };
  }

  /**
   * 结束一张回执。已结束的回执不能再改，重复结束以 ERR_RECEIPT_STATE 拒绝。
   */
  settle(
    commandId: string,
    status: Exclude<CommandReceiptStatus, "accepted">,
    detail: string | null = null,
    code: string | null = null,
  ): CommandReceipt {
    const receipt = this.#receipts.get(commandId);
    if (!receipt) {
      fail("ERR_REQUIRED_FIELD", "commandId", "no receipt for this commandId");
    }
    if (receipt.completedAt !== null) {
      fail("ERR_RECEIPT_STATE", "status", "receipt is already settled");
    }
    receipt.status = status;
    receipt.detail = detail;
    receipt.code = code;
    receipt.completedAt = this.#now();
    return receipt;
  }
}

export type {
  ArtifactRef,
  BackendCommand,
  BackendCommandName,
  BackendEvent,
  BackendSnapshot,
  CommandReceipt,
  CommandReceiptStatus,
  EventSource,
  FrontendCapability,
  PaneEntry,
  PaneSnapshot,
  PaneSource,
  PaneStatus,
  PendingRequest,
  RunSnapshot,
  SessionSnapshot,
  TakeoverLease,
  TerminalAttachState,
  TerminalPaneState,
  TerminalSession,
} from "../core/contracts.js";

export { BACKEND_COMMAND_NAMES, BACKEND_CONTRACT_VERSION };
