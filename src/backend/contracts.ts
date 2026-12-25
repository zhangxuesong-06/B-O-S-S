/**
 * 后端与前端之间的契约校验（前后端架构 Task 1）。
 *
 * 校验器都是纯函数：输入命令、快照与租约表，输出收紧后的值，或以
 * `ContractError(code, path)` 拒绝。全部校验都在命令到达任何 Agent 之前
 * 完成，不做 I/O；应用服务（Task 2）负责组合它们。
 *
 * 有状态的只有两处，且都不产生副作用：`capabilitiesFor` 是窗格能力的唯一
 * 计算规则；`CommandReceiptLedger` 只保存回执与已受理命令的指纹，用来
 * 识别重放。`executeCommand` 把一次命令从去重、校验到回执串成一步，
 * 拒绝以回执（status = rejected）返回，而不是抛异常。
 *
 * 类型定义在 `../core/contracts.ts`，本文件末尾原样再导出；运行时常量
 * 与校验器只在这里。
 */

import {
  CAPABILITY_NAMES,
  BACKEND_COMMAND_NAMES,
  BACKEND_CONTRACT_VERSION,
  BACKEND_EVENT_KINDS,
  FRONTEND_CAPABILITIES,
  type AgentRef,
  type ArtifactSnapshot,
  type AttemptTarget,
  type AuditSummary,
  type BackendCommand,
  type BackendCommandEnvelope,
  type BackendCommandName,
  type BackendEvent,
  type BackendPayloads,
  type BackendSnapshot,
  type CapabilityName,
  type CapabilitySet,
  type CommandReceipt,
  type CommandReceiptStatus,
  type DeliverySnapshot,
  type EventSource,
  type FrontendCapability,
  type GraphEdgeSnapshot,
  type GraphIssueSnapshot,
  type GraphNodeSnapshot,
  type NodeAuthorisation,
  type NodeSnapshot,
  type PaneEntry,
  type PaneSnapshot,
  type PaneSource,
  type PlanCandidateSnapshot,
  type PlanQuestionSnapshot,
  type PendingApproval,
  type ProjectSettingsSnapshot,
  type ProjectSnapshot,
  type RequestRef,
  type RequestSnapshot,
  type Route,
  type RunListItem,
  type RunAgentRef,
  type RunSnapshot,
  type RunTeamEvidence,
  type ScreenBuffer,
  type SessionSnapshot,
  type TakeoverLease,
  type TaskGraphSnapshot,
  type TerminalSession,
  type VerificationSnapshot,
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

/** 允许空字符串的文本（命令输出可以什么都没有）；undefined 视为缺失。 */
const optionalText = (value: unknown, path: string): string => {
  if (value === undefined || value === null) {
    fail("ERR_REQUIRED_FIELD", path, "is required");
  }
  if (typeof value !== "string") fail("ERR_TYPE", path, "must be a string");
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

const stringList = (value: unknown, path: string): string[] =>
  requiredArray(value, path).map((item, index) =>
    requiredString(item, `${path}[${index}]`),
  );

const PANE_SOURCES = ["structured", "result-only", "terminal"] as const;
const EVENT_SOURCES = ["structured", "result-only", "terminal", "backend"] as const;
const ATTACH_STATES = ["detached", "observing", "taken-over"] as const;
const TERMINAL_ATTACH_STATES = ["observe", "takeover", "manual-takeover"] as const;
const PANE_STATUSES = [
  "running",
  "waiting",
  "awaiting_user",
  "awaiting_permission",
  "done",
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
const RUN_STATUSES = [
  "starting",
  "running",
  "awaiting_user",
  "paused",
  "completed",
  "failed",
  "blocked",
  "cancelled",
] as const;
const RUN_MODES = ["live", "synthetic", "team"] as const;
const GRAPH_STATES = ["draft", "confirmed"] as const;
const WORKSPACE_MODES = ["git", "files", "plain"] as const;
const EDGE_KINDS = ["depends_on", "provides"] as const;
const ISSUE_SEVERITIES = ["error", "warning"] as const;
const FILE_POLICIES = ["auto", "files", "git"] as const;
const DELEGATIONS = ["auto", "required", "lead-only"] as const;
const SESSION_STATES = ["starting", "running", "waiting", "closed", "unknown"] as const;
const REQUEST_STATUSES = ["pending", "decided", "expired"] as const;
const ENTRY_KINDS = [
  "message",
  "tool",
  "result",
  "summary",
  "heartbeat",
  "denial",
] as const;
const DELIVERY_STATUSES = ["pending", "applied", "denied", "conflict", "blocked"] as const;
const RECEIPT_STATUSES = ["accepted", "completed", "rejected", "failed"] as const;
const COMMAND_NAMES: ReadonlySet<string> = new Set(BACKEND_COMMAND_NAMES);

/**
 * 在项目尚未绑定时可以发送的命令：它们正是"打开项目"与"刷新候选"本身。
 * 其余命令都必须携带 projectId，否则无从判断针对哪个项目。
 */
const BOOTSTRAP_COMMANDS: ReadonlySet<string> = new Set(["project.open", "agent.refresh"]);

const CAPABILITY_STATES = ["unknown", "verified", "failed"] as const;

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
/* 窗格能力                                                             */
/* ------------------------------------------------------------------ */

/**
 * 某项能力是否已被真实证据证实。只有 `verified` 算数：`unknown` 与
 * `failed` 都不得呈现为可用，也不得由产品名、模型名或 TUI 画面推断。
 */
const isVerified = (config: CapabilitySet, name: CapabilityName): boolean =>
  config.capabilities[name]?.state === "verified";

/** 窗格能力的输入：证据与节点授权，加上窗格自己的来源。 */
export interface CapabilityInputs {
  /** 该窗格所用的启动配置及其能力证据。 */
  config: CapabilitySet;
  /** 该节点在本次运行中的授权。 */
  auth: NodeAuthorisation;
  /** 输入现在是否已开启。它不改变能力，只是随窗格下发的事实。 */
  inputEnabled: boolean;
  /** 窗格来源；省略时按结构化窗格计算。 */
  source?: PaneSource;
}

/**
 * 窗格能力的唯一计算规则（Task 8）。它回答的是“这一个窗格允许用户对它
 * 发出哪些动作”，依据是两样不会随时变化的真实输入：配置的能力证据、
 * 节点的授权。前端只显示，不推断。
 *
 * 能力是**相对稳定的事实**，不随“此刻有没有待决请求”闪现：
 *
 * - 任何窗格都能观察、停止、撤权。
 * - `send` 表示“**允许开启输入**”，不是“输入已开启”。它要求配置已证实
 *   能收普通消息，且节点策略允许成员输入。输入现在是否已开启是另一个
 *   事实（`inputEnabled`），不靠增删 `send` 表达——否则输入关闭时前端永远
 *   无法生成“开启输入”的命令。
 * - `approve` / `answer` 表示“这个窗格可以决定许可 / 回答澄清”，只取决于
 *   证据与授权：配置必须已证实原生许可（approve）或澄清答复（answer），
 *   且节点策略允许。许可能力仍是 unknown 的配置，永远不会被提供批准。
 *   **此刻有没有东西可决定，由管理区的待决请求列表表达**，不由能力表达：
 *   请求是经事件到达的，能力若随之增删，前端在收到事件、拿到新快照之前
 *   会显示一条无法批准的请求。
 * - `retry` 表示“这个节点可以再起一次尝试”，要求配置已证实能恢复会话
 *   （`resume`）。它和 stop 一样是编排动作，不是内容通道，所以结果型窗格
 *   也有：失败的成员正需要从它的结果窗格里重试。没有这条能力，前端的
 *   重试按钮永远生成不出 `attempt.retry`。
 * - 只有终端窗格才有 `takeover`；终端窗格永远不被提供 approve/answer/send：
 *   画面文字不能变成结构化许可或消息。
 */
export function capabilitiesFor(inputs: CapabilityInputs): FrontendCapability[] {
  const source = inputs.source ?? "structured";
  const { config, auth } = inputs;
  // 只读节点是用户明确要求的权限档：不授予写入，也不授予终端接管，
  // 无论配置证据有多完整。证据只能缩小能力，不能突破节点授权。
  const readOnly = auth.readOnly === true;
  const caps: FrontendCapability[] = ["observe", "stop", "revoke"];
  if (source === "terminal") {
    if (!readOnly) caps.push("takeover");
    return caps;
  }
  if (source !== "structured" && source !== "result-only") return caps;
  // 重试是编排动作：只要配置能恢复会话就允许，与窗格有没有消息通道无关。
  if (isVerified(config, "resume")) {
    caps.push("retry");
  }
  if (source !== "structured") return caps;
  if (!readOnly && isVerified(config, "conversation.send") && auth.allowMemberInput) {
    caps.push("send");
  }
  if (auth.allowAnswer && isVerified(config, "conversation.reply")) {
    caps.push("answer");
  }
  // approve 的前提是这个节点确实还有需要逐次决定的许可；没有审批项时
  // 给出“批准”只会把用户引向一个空动作。许可分两类：
  // - `approvalOperations`：逐次审批的命令；
  // - `allowFileApproval`：写范围内申请逐次审批的文件操作（例如原生编辑
  //   许可）。single-edit 的命令清单为空，但允许文件操作审批。
  if (
    isVerified(config, "permission.native") &&
    ((auth.approvalOperations?.length ?? 0) > 0 || auth.allowFileApproval === true)
  ) {
    caps.push("approve");
  }
  return caps;
}

/* ------------------------------------------------------------------ */
/* 快照：结构与互相引用                                                 */
/* ------------------------------------------------------------------ */

const stringField = (record: Record<string, unknown>, field: string, path: string): string =>
  requiredString(record[field], `${path}.${field}`);

/** 必须是一个已登记的命令名。 */
const commandNameField = (record: Record<string, unknown>, path: string): BackendCommandName => {
  const name = requiredString(record.type, `${path}.type`);
  if (!COMMAND_NAMES.has(name)) {
    fail("ERR_COMMAND_TYPE", `${path}.type`, "unknown command type");
  }
  return name as BackendCommandName;
};

const assertProjectSettings = (
  value: unknown,
  path: string,
): ProjectSettingsSnapshot => {
  const record = requiredRecord(value, path);
  return {
    filePolicy: oneOf(record.filePolicy, `${path}.filePolicy`, "ERR_TYPE", FILE_POLICIES),
    delegation: oneOf(record.delegation, `${path}.delegation`, "ERR_TYPE", DELEGATIONS),
    memberInput: requiredBoolean(record.memberInput, `${path}.memberInput`),
    concurrency: requiredInteger(record.concurrency, `${path}.concurrency`, 1),
  };
};

const assertProject = (value: unknown, path: string): ProjectSnapshot => {
  const record = requiredRecord(value, path);
  return {
    projectId: stringField(record, "projectId", path),
    root: stringField(record, "root", path),
    dataDir: stringField(record, "dataDir", path),
    settings: assertProjectSettings(record.settings, `${path}.settings`),
  };
};

const assertAgentRef = (value: unknown, path: string): AgentRef | null => {
  if (value === null) return null;
  const record = requiredRecord(value, path);
  return {
    agentId: stringField(record, "agentId", path),
    product: stringField(record, "product", path),
    version: nullableString(record.version, `${path}.version`),
    model: nullableString(record.model, `${path}.model`),
    executable: stringField(record, "executable", path),
    // 空数组是合法的（没有额外参数）；缺字段才是生产者漏了。
    argv: stringList(record.argv, `${path}.argv`),
  };
};

/** 能力证据：状态取值受限；给出时必须结构完整。 */
const assertCapabilitySet = (value: unknown, path: string): CapabilitySet => {
  const record = requiredRecord(value, path);
  const raw = record.capabilities;
  if (raw === undefined) fail("ERR_REQUIRED_FIELD", `${path}.capabilities`, "is required");
  const entries = requiredRecord(raw, `${path}.capabilities`);
  const capabilities: CapabilitySet["capabilities"] = {};
  for (const [name, item] of Object.entries(entries)) {
    if (!(CAPABILITY_NAMES as readonly string[]).includes(name)) {
      fail("ERR_TYPE", `${path}.capabilities.${name}`, "is not a known capability name");
    }
    const entry = requiredRecord(item, `${path}.capabilities.${name}`);
    const evidence = {
      state: oneOf(entry.state, `${path}.capabilities.${name}.state`, "ERR_TYPE", CAPABILITY_STATES),
      source: requiredString(entry.source, `${path}.capabilities.${name}.source`),
      version: nullableString(entry.version, `${path}.capabilities.${name}.version`),
      profile: nullableString(entry.profile, `${path}.capabilities.${name}.profile`),
      checkedAt: requiredTime(entry.checkedAt, `${path}.capabilities.${name}.checkedAt`),
    };
    capabilities[name as CapabilityName] = evidence;
  }
  return { configId: requiredString(record.configId, `${path}.configId`), capabilities };
};

/**
 * 一条图问题。`nodeId` / `path` 可选，但给出时不能是空字符串——空串会让客户端
 * 无法判断"指向某个节点"还是"没有指向"，与省略语义相同却不相等。
 */
const assertGraphIssue = (value: unknown, path: string): GraphIssueSnapshot => {
  const record = requiredRecord(value, path);
  const issue: GraphIssueSnapshot = {
    code: stringField(record, "code", path),
    severity: oneOf(record.severity, `${path}.severity`, "ERR_TYPE", ISSUE_SEVERITIES),
    message: stringField(record, "message", path),
  };
  if (record.nodeId !== undefined) {
    issue.nodeId = stringField(record, "nodeId", path);
  }
  if (record.path !== undefined) {
    issue.path = stringField(record, "path", path);
  }
  return issue;
};

const assertGraph = (value: unknown, path: string): TaskGraphSnapshot | null => {
  if (value === null) return null;
  const record = requiredRecord(value, path);
  const workspace = requiredRecord(record.workspace, `${path}.workspace`);
  const graph: TaskGraphSnapshot = {
    graphId: stringField(record, "graphId", path),
    revision: requiredInteger(record.revision, `${path}.revision`, 1),
    objective: stringField(record, "objective", path),
    state: oneOf(record.state, `${path}.state`, "ERR_TYPE", GRAPH_STATES),
    hash: nullableString(record.hash, `${path}.hash`),
    workspace: {
      root: requiredString(workspace.root, `${path}.workspace.root`),
      mode: oneOf(workspace.mode, `${path}.workspace.mode`, "ERR_TYPE", WORKSPACE_MODES),
    },
    nodes: requiredArray(record.nodes, `${path}.nodes`).map((item, index) => {
      const at = `${path}.nodes[${index}]`;
      const node = requiredRecord(item, at);
      const out: GraphNodeSnapshot = {
        nodeId: stringField(node, "nodeId", at),
        title: stringField(node, "title", at),
        role: stringField(node, "role", at),
        readScopes: stringList(node.readScopes, `${at}.readScopes`),
        writeScopes: stringList(node.writeScopes, `${at}.writeScopes`),
      };
      if (node.inputs !== undefined) out.inputs = stringList(node.inputs, `${at}.inputs`);
      if (node.outputs !== undefined) out.outputs = stringList(node.outputs, `${at}.outputs`);
      if (node.acceptance !== undefined) out.acceptance = stringList(node.acceptance, `${at}.acceptance`);
      if (node.approvalOperations !== undefined) {
        out.approvalOperations = stringList(node.approvalOperations, `${at}.approvalOperations`);
      }
      if (node.allowFileApproval !== undefined) {
        out.allowFileApproval = requiredBoolean(node.allowFileApproval, `${at}.allowFileApproval`);
      }
      if (node.permissionProfile !== undefined) {
        out.permissionProfile = stringField(node, "permissionProfile", at);
      }
      if (node.workspacePolicy !== undefined) {
        out.workspacePolicy = stringField(node, "workspacePolicy", at);
      }
      if (node.tempDir !== undefined) out.tempDir = stringField(node, "tempDir", at);
      if (node.owner !== undefined) out.owner = nullableString(node.owner, `${at}.owner`);
      if (node.suggestedConfig !== undefined) {
        if (node.suggestedConfig === null) out.suggestedConfig = null;
        else {
          const cfg = requiredRecord(node.suggestedConfig, `${at}.suggestedConfig`);
          out.suggestedConfig = {
            configId: stringField(cfg, "configId", `${at}.suggestedConfig`),
            agentId: stringField(cfg, "agentId", `${at}.suggestedConfig`),
            product: stringField(cfg, "product", `${at}.suggestedConfig`),
            model: nullableString(cfg.model, `${at}.suggestedConfig.model`),
          };
        }
      }
      return out;
    }),
    edges: requiredArray(record.edges, `${path}.edges`).map((item, index) => {
      const at = `${path}.edges[${index}]`;
      const edge = requiredRecord(item, at);
      return {
        from: stringField(edge, "from", at),
        to: stringField(edge, "to", at),
        kind: oneOf(edge.kind, `${at}.kind`, "ERR_TYPE", EDGE_KINDS),
      };
    }),
    blockers: requiredArray(record.blockers, `${path}.blockers`).map((item, index) =>
      assertGraphIssue(item, `${path}.blockers[${index}]`),
    ),
    issues: requiredArray(record.issues, `${path}.issues`).map((item, index) =>
      assertGraphIssue(item, `${path}.issues[${index}]`),
    ),
  };
  if (record.preview !== undefined) {
    const preview = requiredRecord(record.preview, `${path}.preview`);
    const at = `${path}.preview`;
    graph.preview = {
      mode: stringField(preview, "mode", at),
      nodeCount: requiredInteger(preview.nodeCount, `${at}.nodeCount`, 0),
      reasons: stringList(preview.reasons, `${at}.reasons`),
      requiresConfirmation: requiredBoolean(preview.requiresConfirmation, `${at}.requiresConfirmation`),
      clarifications: stringList(preview.clarifications, `${at}.clarifications`),
    };
    if (preview.questions !== undefined) {
      graph.preview.questions = requiredArray(preview.questions, `${at}.questions`).map((item, index) => {
        const qat = `${at}.questions[${index}]`;
        const question = requiredRecord(item, qat);
        const parsed: PlanQuestionSnapshot = {
          id: stringField(question, "id", qat),
          text: stringField(question, "text", qat),
          options: requiredArray(question.options, `${qat}.options`).map((opt, optionIndex) => {
            const oat = `${qat}.options[${optionIndex}]`;
            const option = requiredRecord(opt, oat);
            return {
              id: stringField(option, "id", oat),
              label: stringField(option, "label", oat),
              ...(option.impact !== undefined ? { impact: stringField(option, "impact", oat) } : {}),
            };
          }),
          recommendedOptionId: nullableString(question.recommendedOptionId, `${qat}.recommendedOptionId`),
          recommendationReason: nullableString(question.recommendationReason, `${qat}.recommendationReason`),
        };
        return parsed;
      });
    }
    if (preview.candidates !== undefined) {
      graph.preview.candidates = requiredArray(preview.candidates, `${at}.candidates`).map((item, index): PlanCandidateSnapshot => {
        const cat = `${at}.candidates[${index}]`;
        const candidate = requiredRecord(item, cat);
        return {
          id: stringField(candidate, "id", cat),
          label: stringField(candidate, "label", cat),
          ...(candidate.summary !== undefined ? { summary: stringField(candidate, "summary", cat) } : {}),
          ...(candidate.impact !== undefined ? { impact: stringField(candidate, "impact", cat) } : {}),
          ...(candidate.recommended !== undefined
            ? { recommended: requiredBoolean(candidate.recommended, `${cat}.recommended`) }
            : {}),
          ...(candidate.reason !== undefined ? { reason: stringField(candidate, "reason", cat) } : {}),
        };
      });
    }
    if (preview.recommendedCandidateId !== undefined) {
      graph.preview.recommendedCandidateId = nullableString(
        preview.recommendedCandidateId,
        `${at}.recommendedCandidateId`,
      );
    }
    if (preview.recommendationReason !== undefined) {
      graph.preview.recommendationReason = nullableString(
        preview.recommendationReason,
        `${at}.recommendationReason`,
      );
    }
    if (preview.source !== undefined) {
      graph.preview.source = oneOf(preview.source, `${at}.source`, "ERR_TYPE", [
        "lead",
        "fixture",
        "template",
        "fallback",
      ] as const);
    }
    if (preview.leadError !== undefined) {
      graph.preview.leadError = stringField(preview, "leadError", at);
    }
    if (preview.leadErrorKind !== undefined) {
      graph.preview.leadErrorKind = oneOf(preview.leadErrorKind, `${at}.leadErrorKind`, "ERR_TYPE", [
        "no_proposal",
        "invalid_proposal",
        "validation_failed",
        "planning_failed",
      ] as const);
    }
  }
  if (record.delegation !== undefined) {
    const delegation = requiredRecord(record.delegation, `${path}.delegation`);
    const at = `${path}.delegation`;
    graph.delegation = {
      mode: oneOf(delegation.mode, `${at}.mode`, "ERR_TYPE", ["auto", "required", "lead-only"] as const),
      minimumWorkers: requiredInteger(delegation.minimumWorkers, `${at}.minimumWorkers`, 0),
      workerNodes: stringList(delegation.workerNodes, `${at}.workerNodes`),
      distinctOwners: requiredArray(delegation.distinctOwners, `${at}.distinctOwners`).map((item, index) =>
        stringList(item, `${at}.distinctOwners[${index}]`),
      ),
    };
  }
  if (record.finalAcceptance !== undefined) {
    const finalAcceptance = requiredRecord(record.finalAcceptance, `${path}.finalAcceptance`);
    const at = `${path}.finalAcceptance`;
    graph.finalAcceptance = {
      mode: oneOf(finalAcceptance.mode, `${at}.mode`, "ERR_TYPE", ["user", "auto"] as const),
      requiredEvidence: stringList(finalAcceptance.requiredEvidence, `${at}.requiredEvidence`),
    };
  }
  if (record.requiresIndependentReview !== undefined) {
    graph.requiresIndependentReview = requiredBoolean(
      record.requiresIndependentReview,
      `${path}.requiresIndependentReview`,
    );
  }
  // 关系图必须能画出来：节点编号唯一，每条边的两端都是图里真实存在的节点。
  const seen = new Set<string>();
  graph.nodes.forEach((node, index) => {
    if (seen.has(node.nodeId)) fail("ERR_TYPE", `${path}.nodes[${index}].nodeId`, "node id must be unique in the graph");
    seen.add(node.nodeId);
  });
  graph.edges.forEach((edge, index) => {
    if (!seen.has(edge.from)) fail("ERR_PANE_OWNERSHIP", `${path}.edges[${index}].from`, "edge starts at an unknown node");
    if (!seen.has(edge.to)) fail("ERR_PANE_OWNERSHIP", `${path}.edges[${index}].to`, "edge ends at an unknown node");
  });
  return graph;
};

const assertRunListItem = (value: unknown, path: string): RunListItem => {
  const record = requiredRecord(value, path);
  return {
    runId: stringField(record, "runId", path),
    graphId: stringField(record, "graphId", path),
    revision: requiredInteger(record.revision, `${path}.revision`, 1),
    status: oneOf(record.status, `${path}.status`, "ERR_TYPE", RUN_STATUSES),
  };
};

/**
 * 运行实际使用的 Agent。三个字段都必填：界面靠产品名与模型显示"谁在跑"，
 * 缺一个就会显示成空白而不是"不知道"。
 */
const assertRunAgentRef = (value: unknown, path: string): RunAgentRef | null => {
  if (value === null) return null;
  const record = requiredRecord(value, path);
  return {
    agentId: stringField(record, "agentId", path),
    product: stringField(record, "product", path),
    model: nullableString(record.model, `${path}.model`),
  };
};

/**
 * 团队证据摘要。三个字段都必填、都要非空：`askToolAnswer` 空字符串与"没有
 * 证据"是两件事，后者应该整体为 null。
 */
const assertRunTeam = (value: unknown, path: string): RunTeamEvidence | null => {
  if (value === null || value === undefined) return null;
  const record = requiredRecord(value, path);
  return {
    askToolAnswer: requiredString(record.askToolAnswer, `${path}.askToolAnswer`),
    userDecisionSource: requiredString(record.userDecisionSource, `${path}.userDecisionSource`),
    executions: requiredInteger(record.executions, `${path}.executions`, 0),
  };
};

const assertRun = (value: unknown, path: string): RunSnapshot | null => {
  if (value === null) return null;
  const record = requiredRecord(value, path);
  const run: RunSnapshot = {
    runId: stringField(record, "runId", path),
    graphId: stringField(record, "graphId", path),
    graphRevision: requiredInteger(record.graphRevision, `${path}.graphRevision`, 1),
    revision: requiredInteger(record.revision, `${path}.revision`, 1),
    status: oneOf(record.status, `${path}.status`, "ERR_TYPE", RUN_STATUSES),
    mode: oneOf(record.mode, `${path}.mode`, "ERR_TYPE", RUN_MODES),
    createdAt: requiredTime(record.createdAt, `${path}.createdAt`),
    // 工作区可以缺席（运行没记下工作副本路径），但给了就必须是非空字符串。
    workspace:
      record.workspace === null || record.workspace === undefined
        ? null
        : requiredString(record.workspace, `${path}.workspace`),
    member: assertRunAgentRef(record.member, `${path}.member`),
    lead: assertRunAgentRef(record.lead, `${path}.lead`),
    unresolvedRequests: requiredInteger(
      record.unresolvedRequests,
      `${path}.unresolvedRequests`,
      0,
    ),
    viewPath:
      record.viewPath === null || record.viewPath === undefined
        ? null
        : requiredString(record.viewPath, `${path}.viewPath`),
    team: assertRunTeam(record.team, `${path}.team`),
    verification:
      record.verification === null || record.verification === undefined
        ? null
        : assertVerification(record.verification, `${path}.verification`),
    // 旧快照可能没有该字段：缺省按 false（无法证明可触达就不声称可停）。
    ownerReachable:
      record.ownerReachable === undefined
        ? false
        : requiredBoolean(record.ownerReachable, `${path}.ownerReachable`),
    // 失败原因：可以没有（正常运行时为 null），但给了就必须是非空字符串。
    reason:
      record.reason === null || record.reason === undefined
        ? null
        : requiredString(record.reason, `${path}.reason`),
  };
  // 修订号不会小于它所依据的图修订号。
  if (run.revision < run.graphRevision) {
    fail("ERR_RANGE", `${path}.revision`, "must be >= graphRevision");
  }
  return run;
};

const assertNodeState = (value: unknown, path: string): NodeSnapshot => {
  const record = requiredRecord(value, path);
  return {
    nodeId: stringField(record, "nodeId", path),
    title: stringField(record, "title", path),
    role: stringField(record, "role", path),
    status: oneOf(record.status, `${path}.status`, "ERR_TYPE", NODE_STATUSES),
    dependsOn: stringList(record.dependsOn, `${path}.dependsOn`),
    attemptIds: stringList(record.attemptIds, `${path}.attemptIds`),
    artifactIds: stringList(record.artifactIds, `${path}.artifactIds`),
    paneIds: stringList(record.paneIds, `${path}.paneIds`),
    readScopes: stringList(record.readScopes, `${path}.readScopes`),
    writeScopes: stringList(record.writeScopes, `${path}.writeScopes`),
  };
};

const assertAuthorisation = (value: unknown, path: string): NodeAuthorisation => {
  const record = requiredRecord(value, path);
  return {
    nodeId: stringField(record, "nodeId", path),
    configId: stringField(record, "configId", path),
    permissionProfile: stringField(record, "permissionProfile", path),
    readOnly: requiredBoolean(record.readOnly, `${path}.readOnly`),
    allowMemberInput: requiredBoolean(record.allowMemberInput, `${path}.allowMemberInput`),
    allowAnswer: requiredBoolean(record.allowAnswer, `${path}.allowAnswer`),
    // 旧快照可能没有这个字段：缺省按旧语义（false）而不是整份快照被拒。
    allowFileApproval:
      record.allowFileApproval === undefined
        ? false
        : requiredBoolean(record.allowFileApproval, `${path}.allowFileApproval`),
    approvalOperations: stringList(record.approvalOperations, `${path}.approvalOperations`),
  };
};

const assertPaneEntry = (value: unknown, path: string): PaneEntry => {
  const item = requiredRecord(value, path);
  return {
    id: requiredString(item.id, `${path}.id`),
    kind: oneOf(item.kind, `${path}.kind`, "ERR_TYPE", ENTRY_KINDS),
    text: requiredString(item.text, `${path}.text`),
    time: requiredTime(item.time, `${path}.time`),
    source: requiredString(item.source, `${path}.source`),
    progress: requiredBoolean(item.progress, `${path}.progress`),
  };
};

const assertPendingApproval = (value: unknown, path: string): PendingApproval => {
  const record = requiredRecord(value, path);
  const approval: PendingApproval = {
    ref: assertRequestRef(record.ref, `${path}.ref`),
    title: requiredString(record.title, `${path}.title`),
  };
  if (record.command !== undefined) approval.command = nullableString(record.command, `${path}.command`);
  if (record.scope !== undefined) approval.scope = nullableString(record.scope, `${path}.scope`);
  return approval;
};

const assertScreen = (value: unknown, path: string): ScreenBuffer | null => {
  if (value === null) return null;
  const record = requiredRecord(value, path);
  const screen: ScreenBuffer = {
    columns: requiredInteger(record.columns, `${path}.columns`, 1),
    rows: requiredInteger(record.rows, `${path}.rows`, 1),
    lines: requiredArray(record.lines, `${path}.lines`).map((line, index) => {
      if (typeof line !== "string") fail("ERR_TYPE", `${path}.lines[${index}]`, "must be a string");
      return line;
    }),
    alternateScreen: requiredBoolean(record.alternateScreen, `${path}.alternateScreen`),
  };
  if (screen.lines.length > screen.rows) {
    fail("ERR_RANGE", `${path}.lines`, "cannot exceed rows");
  }
  if (record.cursor !== undefined) {
    const cursor = requiredRecord(record.cursor, `${path}.cursor`);
    // 光标坐标为 0 起始非负整数；旧行残留/尺寸变化时允许暂时超出当前
    // rows/columns，前端自行夹取，不因整帧越界把有样式快照全部拒掉。
    const row = requiredInteger(cursor.row, `${path}.cursor.row`, 0);
    const col = requiredInteger(cursor.col, `${path}.cursor.col`, 0);
    screen.cursor = {
      row,
      col,
      visible: requiredBoolean(cursor.visible, `${path}.cursor.visible`),
    };
  }
  if (record.cells !== undefined) {
    // cells 是每行一个数组、行内按列下标索引的可变长度二维数组：
    // 行数不保证等于 rows（ConPTY 旧行残留/截断），行内也不能要求等长；
    // 只校验每行是数组且长度不超过 columns。
    const cells = requiredArray(record.cells, `${path}.cells`);
    screen.cells = cells.map((row, rowIndex) => {
      const rowPath = `${path}.cells[${rowIndex}]`;
      const entries = requiredArray(row, rowPath);
      if (entries.length > screen.columns) {
        fail("ERR_RANGE", rowPath, "column count cannot exceed columns");
      }
      return entries.map((entry, colIndex) => {
        const at = `${rowPath}[${colIndex}]`;
        const cell = requiredRecord(entry, at);
        const result: import("../core/contracts.js").ScreenCell = {
          text: typeof cell.text === "string" ? cell.text : fail("ERR_TYPE", `${at}.text`, "must be a string"),
        };
        if (cell.width !== undefined) {
          if (cell.width !== 2) fail("ERR_RANGE", `${at}.width`, "only 2 (wide char) is allowed");
          result.width = 2;
        }
        if (cell.fg !== undefined) result.fg = nullableString(cell.fg, `${at}.fg`);
        if (cell.bg !== undefined) result.bg = nullableString(cell.bg, `${at}.bg`);
        for (const flag of ["bold", "dim", "italic", "underline", "inverse", "strike"] as const) {
          if (cell[flag] !== undefined) result[flag] = requiredBoolean(cell[flag], `${at}.${flag}`);
        }
        return result;
      });
    });
  }
  if (record.scrollback !== undefined) {
    screen.scrollback = stringList(record.scrollback, `${path}.scrollback`);
  }
  return screen;
};

const assertPane = (value: unknown, path: string): PaneSnapshot => {
  const record = requiredRecord(value, path);
  const source = oneOf(record.source, `${path}.source`, "ERR_PANE_SOURCE", PANE_SOURCES);
  const capabilities = requiredArray(record.capabilities, `${path}.capabilities`).map((item, index) =>
    oneOf(item, `${path}.capabilities[${index}]`, "ERR_TYPE", FRONTEND_CAPABILITIES),
  );
  const attach = oneOf(record.attach, `${path}.attach`, "ERR_TYPE", ATTACH_STATES);
  return {
    paneId: stringField(record, "paneId", path),
    runId: stringField(record, "runId", path),
    nodeId: stringField(record, "nodeId", path),
    attemptId: stringField(record, "attemptId", path),
    sessionId: stringField(record, "sessionId", path),
    agentId: stringField(record, "agentId", path),
    role: stringField(record, "role", path),
    product: stringField(record, "product", path),
    source,
    status: oneOf(record.status, `${path}.status`, "ERR_TYPE", PANE_STATUSES),
    attach,
    capabilities,
    inputEnabled: requiredBoolean(record.inputEnabled, `${path}.inputEnabled`),
    entries: requiredArray(record.entries, `${path}.entries`).map((item, index) =>
      assertPaneEntry(item, `${path}.entries[${index}]`),
    ),
    pendingApprovals: requiredArray(record.pendingApprovals, `${path}.pendingApprovals`).map((item, index) =>
      assertPendingApproval(item, `${path}.pendingApprovals[${index}]`),
    ),
    lastProgressAt: nullableString(record.lastProgressAt, `${path}.lastProgressAt`),
    screen: assertScreen(record.screen, `${path}.screen`),
    manualTakeover: requiredBoolean(record.manualTakeover, `${path}.manualTakeover`),
    operator: nullableString(record.operator, `${path}.operator`),
  };
};

const assertSession = (value: unknown, path: string): SessionSnapshot => {
  const record = requiredRecord(value, path);
  return {
    sessionId: stringField(record, "sessionId", path),
    route: assertRoute(record.route, `${path}.route`),
    configId: stringField(record, "configId", path),
    agentId: stringField(record, "agentId", path),
    role: stringField(record, "role", path),
    source: oneOf(record.source, `${path}.source`, "ERR_PANE_SOURCE", PANE_SOURCES),
    connectionEpoch: requiredInteger(record.connectionEpoch, `${path}.connectionEpoch`, 0),
    state: oneOf(record.state, `${path}.state`, "ERR_TYPE", SESSION_STATES),
    inputEnabled: requiredBoolean(record.inputEnabled, `${path}.inputEnabled`),
  };
};

const assertTerminalSession = (value: unknown, path: string): TerminalSession => {
  const record = requiredRecord(value, path);
  const route = assertRoute(record.route, `${path}.route`);
  const sessionId = stringField(record, "sessionId", path);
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
    configId: stringField(record, "configId", path),
    columns: requiredInteger(record.columns, `${path}.columns`, 1),
    rows: requiredInteger(record.rows, `${path}.rows`, 1),
    attachState: oneOf(
      record.attachState,
      `${path}.attachState`,
      "ERR_TYPE",
      TERMINAL_ATTACH_STATES,
    ),
    leasedBy: nullableString(record.leasedBy, `${path}.leasedBy`),
  };
};

const assertRequest = (value: unknown, path: string): RequestSnapshot => {
  const record = requiredRecord(value, path);
  const request: RequestSnapshot = {
    request: assertRequestRef(record.request, `${path}.request`),
    paneId: nullableString(record.paneId, `${path}.paneId`),
    kind: oneOf(record.kind, `${path}.kind`, "ERR_REQUEST_KIND", ["ask", "permit"] as const),
    text: stringField(record, "text", path),
    command: nullableString(record.command, `${path}.command`),
    scope: nullableString(record.scope, `${path}.scope`),
    status: oneOf(record.status, `${path}.status`, "ERR_TYPE", REQUEST_STATUSES),
  };
  // 管理区条目的种类必须与它引用的请求一致。
  if (request.kind !== request.request.kind) {
    fail(
      "ERR_REQUEST_KIND",
      `${path}.kind`,
      "must equal the kind of the request ref",
    );
  }
  return request;
};

const assertArtifact = (value: unknown, path: string): ArtifactSnapshot => {
  const record = requiredRecord(value, path);
  return {
    artifactId: stringField(record, "artifactId", path),
    nodeId: stringField(record, "nodeId", path),
    attemptId: stringField(record, "attemptId", path),
    path: stringField(record, "path", path),
    sha256: stringField(record, "sha256", path),
    verified: requiredBoolean(record.verified, `${path}.verified`),
  };
};

const assertDelivery = (value: unknown, path: string): DeliverySnapshot | null => {
  if (value === null) return null;
  const record = requiredRecord(value, path);
  const delivery: DeliverySnapshot = {
    status: oneOf(record.status, `${path}.status`, "ERR_TYPE", DELIVERY_STATUSES),
    pending: requiredInteger(record.pending, `${path}.pending`, 0),
    deletions: requiredInteger(record.deletions, `${path}.deletions`, 0),
    items: requiredArray(record.items, `${path}.items`).map((item, index) => {
      const at = `${path}.items[${index}]`;
      const entry = requiredRecord(item, at);
      return {
        path: requiredString(entry.path, `${at}.path`),
        mode: oneOf(entry.mode, `${at}.mode`, "ERR_TYPE", ["create", "replace"] as const),
        status: oneOf(entry.status, `${at}.status`, "ERR_TYPE", ["ready", "conflict"] as const),
      };
    }),
  };
  if (record.detail !== undefined) {
    delivery.detail = requiredString(record.detail, `${path}.detail`);
  }
  // pending 数的是"还能写回几个文件"，即 ready 项；冲突项不在此列。
  // 生产者（src/cli/tasks.ts）也是这么数的，两边必须一致，否则带冲突的
  // 真实预览会被自己的校验器拒掉——而那时正是用户最需要看到冲突。
  const ready = delivery.items.filter((item) => item.status === "ready").length;
  if (delivery.pending !== ready) {
    fail("ERR_RANGE", `${path}.pending`, "must equal the number of ready items");
  }
  return delivery;
};

/** 宿主验收结果：命令、退出码与输出。没有执行过时整体为 null。 */
const assertVerification = (value: unknown, path: string): VerificationSnapshot => {
  const record = requiredRecord(value, path);
  return {
    command:
      record.command === null
        ? null
        : requiredString(record.command, `${path}.command`),
    exitCode:
      record.exitCode === null
        ? null
        : requiredInteger(record.exitCode, `${path}.exitCode`, 0),
    // 输出可以为空：命令没有产生 stdout/stderr 是正常情况。
    stdout: optionalText(record.stdout, `${path}.stdout`),
    stderr: optionalText(record.stderr, `${path}.stderr`),
    attempts: requiredInteger(record.attempts, `${path}.attempts`, 0),
  };
};

const assertAudit = (value: unknown, path: string): AuditSummary => {
  const record = requiredRecord(value, path);
  // stops 允许 null：后端没有记录停止次数时它就是 null，不得伪造为 0。
  const stops =
    record.stops === null
      ? null
      : requiredInteger(record.stops, `${path}.stops`, 0);
  return {
    denials: requiredInteger(record.denials, `${path}.denials`, 0),
    decisions: requiredInteger(record.decisions, `${path}.decisions`, 0),
    stops,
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
    commandId: stringField(record, "commandId", path),
    type: commandNameField(record, path),
    acceptedAt: requiredTime(record.acceptedAt, `${path}.acceptedAt`),
    completedAt:
      record.completedAt === null
        ? null
        : requiredTime(record.completedAt, `${path}.completedAt`),
    status: oneOf(record.status, `${path}.status`, "ERR_TYPE", RECEIPT_STATUSES),
    detail: nullableString(record.detail, `${path}.detail`),
    code: nullableString(record.code, `${path}.code`),
    result:
      record.result === null || record.result === undefined
        ? null
        : requiredRecord(record.result, `${path}.result`),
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
  // 拒绝或失败的回执必须带稳定错误码，供客户端区分原因。
  if ((receipt.status === "rejected" || receipt.status === "failed") && receipt.code === null) {
    fail("ERR_RECEIPT_STATE", `${path}.code`, "a rejected or failed receipt requires a code");
  }
  return receipt;
};

/**
 * 快照结构校验。逐字段收紧，再核对互相引用，最后用能力规则复核每个窗格：
 * 窗格声明的 capabilities 必须恰好等于后端按证据、授权与当前请求算出的
 * 结果，前端看到的“可以做什么”因此永远有真实依据。
 */
export function assertBackendSnapshot(value: unknown): BackendSnapshot {
  const record = requiredRecord(value, "$");
  const contractVersion = requiredInteger(record.contractVersion, "contractVersion", 0);
  if (contractVersion !== BACKEND_CONTRACT_VERSION) {
    fail("ERR_CONTRACT_VERSION", "contractVersion", `must be ${BACKEND_CONTRACT_VERSION}`);
  }
  const projectId = requiredString(record.projectId, "projectId");
  const agents = requiredRecord(record.agents, "agents");
  const snapshot: BackendSnapshot = {
    contractVersion,
    projectId,
    revision: requiredInteger(record.revision, "revision", 0),
    lastSeq: requiredInteger(record.lastSeq, "lastSeq", 0),
    generatedAt: requiredTime(record.generatedAt, "generatedAt"),
    project: assertProject(record.project, "project"),
    agents: {
      member: assertAgentRef(agents.member, "agents.member"),
      lead: assertAgentRef(agents.lead, "agents.lead"),
    },
    configs: requiredArray(record.configs, "configs").map((item, index) =>
      assertCapabilitySet(item, `configs[${index}]`),
    ),
    graph: assertGraph(record.graph, "graph"),
    run: assertRun(record.run, "run"),
    runs: requiredArray(record.runs, "runs").map((item, index) =>
      assertRunListItem(item, `runs[${index}]`),
    ),
    nodes: requiredArray(record.nodes, "nodes").map((item, index) =>
      assertNodeState(item, `nodes[${index}]`),
    ),
    authorisations: requiredArray(record.authorisations, "authorisations").map((item, index) =>
      assertAuthorisation(item, `authorisations[${index}]`),
    ),
    panes: requiredArray(record.panes, "panes").map((item, index) =>
      assertPane(item, `panes[${index}]`),
    ),
    sessions: requiredArray(record.sessions, "sessions").map((item, index) =>
      assertSession(item, `sessions[${index}]`),
    ),
    terminals: requiredArray(record.terminals, "terminals").map((item, index) =>
      assertTerminalSession(item, `terminals[${index}]`),
    ),
    requests: requiredArray(record.requests, "requests").map((item, index) =>
      assertRequest(item, `requests[${index}]`),
    ),
    artifacts: requiredArray(record.artifacts, "artifacts").map((item, index) =>
      assertArtifact(item, `artifacts[${index}]`),
    ),
    delivery: assertDelivery(record.delivery, "delivery"),
    audit: assertAudit(record.audit, "audit"),
    receipts: requiredArray(record.receipts, "receipts").map((item, index) =>
      assertReceipt(item, `receipts[${index}]`),
    ),
    leases: requiredArray(record.leases, "leases").map((item, index) =>
      assertLease(item, `leases[${index}]`),
    ),
  };

  if (snapshot.project.projectId !== projectId) {
    fail("ERR_PROJECT_MISMATCH", "project.projectId", "must repeat the top-level projectId");
  }

  crossReference(snapshot);
  return snapshot;
}

/* ---- 互相引用核对 ---- */

const uniqueIndex = <T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  path: string,
  field: string,
  message: string,
): Map<string, T> => {
  const index = new Map<string, T>();
  items.forEach((item, i) => {
    const key = keyOf(item);
    if (index.has(key)) fail("ERR_TYPE", `${path}[${i}].${field}`, message);
    index.set(key, item);
  });
  return index;
};

const crossReference = (snapshot: BackendSnapshot): void => {
  const { run, graph } = snapshot;

  const paneIds = uniqueIndex(snapshot.panes, (pane) => pane.paneId, "panes", "paneId", "pane id must be unique in a snapshot");
  const sessions = uniqueIndex(snapshot.sessions, (session) => session.sessionId, "sessions", "sessionId", "session id must be unique in a snapshot");
  const nodes = uniqueIndex(snapshot.nodes, (node) => node.nodeId, "nodes", "nodeId", "node id must be unique in a snapshot");
  const auths = uniqueIndex(snapshot.authorisations, (auth) => auth.nodeId, "authorisations", "nodeId", "authorisation must be unique per node");
  const configs = uniqueIndex(snapshot.configs, (config) => config.configId, "configs", "configId", "config id must be unique in a snapshot");
  uniqueIndex(snapshot.runs, (item) => item.runId, "runs", "runId", "run id must be unique in a snapshot");
  const terminals = uniqueIndex(snapshot.terminals, (terminal) => terminal.sessionId, "terminals", "sessionId", "terminal session id must be unique in a snapshot");

  snapshot.sessions.forEach((session, index) => {
    if (session.route.projectId !== snapshot.projectId) {
      fail("ERR_PROJECT_MISMATCH", `sessions[${index}].route.projectId`, "session belongs to another project");
    }
  });

  /* ---- 运行：没有运行时不得带任何属于运行的东西 ---- */
  if (run === null) {
    if (snapshot.panes.length > 0) fail("ERR_PANE_OWNERSHIP", "panes[0]", "a snapshot without a run must not carry panes");
    if (snapshot.nodes.length > 0) fail("ERR_PANE_OWNERSHIP", "nodes[0]", "a snapshot without a run must not carry nodes");
    if (snapshot.requests.length > 0) fail("ERR_REQUEST_SCOPE", "requests[0]", "a snapshot without a run must not carry requests");
    if (snapshot.terminals.length > 0) fail("ERR_PANE_OWNERSHIP", "terminals[0]", "a snapshot without a run must not carry terminals");
    return;
  }
  // 选中的运行必须在全部运行的列表里。
  if (!snapshot.runs.some((item) => item.runId === run.runId)) {
    fail("ERR_UNKNOWN_RUN", "run.runId", "the selected run is not in the runs list");
  }

  /* ---- 节点、授权与任务图 ---- */
  if (graph !== null) {
    if (run.graphId !== graph.graphId) {
      fail("ERR_PANE_OWNERSHIP", "run.graphId", "must equal the snapshot graph id");
    }
    if (graph.state !== "confirmed") {
      fail("ERR_PANE_OWNERSHIP", "graph.state", "a run can only be drawn from a confirmed graph");
    }
    const graphNodes = new Set(graph.nodes.map((node) => node.nodeId));
    snapshot.nodes.forEach((node, index) => {
      if (!graphNodes.has(node.nodeId)) {
        fail("ERR_UNKNOWN_NODE", `nodes[${index}].nodeId`, "run node is not in the graph");
      }
      const definition = graph.nodes.find((item) => item.nodeId === node.nodeId);
      // 运行态节点的读写范围不得大于任务图给它的范围：后端不能凭快照扩大授权。
      if (definition && (definition.readScopes.join("\u0000") !== node.readScopes.join("\u0000") || definition.writeScopes.join("\u0000") !== node.writeScopes.join("\u0000"))) {
        fail("ERR_PANE_OWNERSHIP", `nodes[${index}]`, "node scopes must equal the graph definition");
      }
      for (const dependency of node.dependsOn) {
        if (!graphNodes.has(dependency)) {
          fail("ERR_UNKNOWN_NODE", `nodes[${index}].dependsOn`, "depends on a node that is not in the graph");
        }
      }
    });
  }

  /* ---- 窗格：会话、节点、授权、配置，以及能力规则 ---- */
  snapshot.panes.forEach((pane, index) => {
    const at = `panes[${index}]`;
    if (pane.runId !== run.runId) {
      fail("ERR_PANE_OWNERSHIP", `${at}.runId`, `pane belongs to run ${pane.runId}, snapshot is ${run.runId}`);
    }
    const session = sessions.get(pane.sessionId);
    // 已分离的终端窗格不挂着会话：这正是 terminal.detach 之后的形态。
    const detachedTerminal = pane.source === "terminal" && pane.attach === "detached";
    if (!session && !detachedTerminal) {
      fail("ERR_UNKNOWN_SESSION", `${at}.sessionId`, "pane references an unknown session");
    }
    if (session && session.source !== pane.source) {
      fail("ERR_PANE_OWNERSHIP", `${at}.source`, "pane source must match its session source");
    }
    if (
      session &&
      (session.route.runId !== run.runId ||
        session.route.nodeId !== pane.nodeId ||
        session.route.attemptId !== pane.attemptId)
    ) {
      fail("ERR_PANE_OWNERSHIP", `${at}.sessionId`, "pane identity must repeat its session route");
    }
    if (session && session.agentId !== pane.agentId) {
      fail("ERR_PANE_OWNERSHIP", `${at}.agentId`, "pane agent must match its session agent");
    }
    if (session && session.inputEnabled !== pane.inputEnabled) {
      fail("ERR_PANE_OWNERSHIP", `${at}.inputEnabled`, "pane input state must match its session");
    }
    const node = nodes.get(pane.nodeId);
    if (!node) {
      fail("ERR_UNKNOWN_NODE", `${at}.nodeId`, "pane belongs to a node that is not part of this run");
    }
    if (!node.attemptIds.includes(pane.attemptId)) {
      fail("ERR_PANE_OWNERSHIP", `${at}.attemptId`, "pane attempt is not one of its node's attempts");
    }
    if (!node.paneIds.includes(pane.paneId)) {
      fail("ERR_PANE_OWNERSHIP", `${at}.paneId`, "pane is not listed by its node");
    }

    // 能力规则：窗格声明的能力必须恰好等于后端按真实依据算出的结果。
    const auth = auths.get(pane.nodeId);
    if (!auth) {
      fail("ERR_PANE_OWNERSHIP", `${at}.nodeId`, "pane node has no authorisation");
    }
    const config = configs.get(auth.configId);
    if (!config) fail("ERR_UNKNOWN_CONFIG", `${at}.nodeId`, "pane node authorisation references an unknown config");
    // 能力只看证据与授权，不看此刻有没有待决请求（见 capabilitiesFor 的说明）。
    const expected = capabilitiesFor({ config, auth, inputEnabled: pane.inputEnabled, source: pane.source });
    const declared = [...pane.capabilities].sort().join("\u0000");
    if (declared !== [...expected].sort().join("\u0000")) {
      fail(
        "ERR_PANE_CAPABILITY",
        `${at}.capabilities`,
        `must equal the backend rule [${expected.join(", ")}]; got [${pane.capabilities.join(", ")}]`,
      );
    }
    // 输入已开启的窗格必须先允许开启输入，否则前端无法把它关回去。
    if (pane.inputEnabled && !pane.capabilities.includes("send")) {
      fail("ERR_PANE_CAPABILITY", `${at}.inputEnabled`, "input is enabled on a pane that may not enable input");
    }
  });

  /* ---- 终端：窗格、终端会话与接入状态三处必须一致 ---- */
  snapshot.panes.forEach((pane, index) => {
    const at = `panes[${index}]`;
    const isTerminal = pane.source === "terminal";
    // 非终端窗格只能是 detached；终端窗格可以是 detached（已分离，
    // 尚未连接或用户主动断开）、observing 或 taken-over。
    if (!isTerminal && pane.attach !== "detached") {
      fail("ERR_PANE_OWNERSHIP", `${at}.attach`, "only terminal panes are observing or taken-over");
    }
    if (!isTerminal && pane.screen !== null) {
      fail("ERR_PANE_OWNERSHIP", `${at}.screen`, "only terminal panes carry a screen");
    }
    if (pane.manualTakeover && !isTerminal) {
      fail("ERR_PANE_OWNERSHIP", `${at}.manualTakeover`, "only terminal panes can require manual takeover");
    }
    const terminal = terminals.get(pane.sessionId);
    // 已分离的终端窗格没有可显示的会话：分离态不要求存在终端会话，
    // 这也正是 terminal.detach 之后快照应处的位置。
    if (isTerminal && pane.attach !== "detached" && !terminal) {
      fail("ERR_UNKNOWN_SESSION", `${at}.sessionId`, "an attached terminal pane has no terminal session");
    }
    if (isTerminal && pane.attach === "detached" && terminal) {
      fail(
        "ERR_PANE_OWNERSHIP",
        `${at}.attach`,
        "a detached terminal pane must not show a live terminal session",
      );
    }
    if (!isTerminal && terminal) {
      fail("ERR_PANE_OWNERSHIP", `${at}.source`, "a terminal session is shown by a non-terminal pane");
    }
    if (terminal) {
      const expectedAttach = terminal.leasedBy === null ? "observing" : "taken-over";
      if (pane.attach !== expectedAttach) {
        fail("ERR_PANE_OWNERSHIP", `${at}.attach`, `must be ${expectedAttach} for a terminal session`);
      }
      if (pane.operator !== terminal.leasedBy) {
        fail("ERR_PANE_OWNERSHIP", `${at}.operator`, "must equal the terminal session's lease holder");
      }
      if (pane.manualTakeover !== (terminal.attachState === "manual-takeover")) {
        fail("ERR_PANE_OWNERSHIP", `${at}.manualTakeover`, "must reflect the terminal attachState");
      }
      if (pane.screen && (pane.screen.columns !== terminal.columns || pane.screen.rows !== terminal.rows)) {
        fail("ERR_PANE_OWNERSHIP", `${at}.screen`, "screen size must equal the terminal size");
      }
    }
  });
  snapshot.terminals.forEach((terminal, index) => {
    const session = sessions.get(terminal.sessionId);
    if (!session || session.source !== "terminal") {
      fail("ERR_UNKNOWN_SESSION", `terminals[${index}].sessionId`, "terminal references an unknown terminal session");
    }
    if (session && !sameRoute(session.route, terminal.route)) {
      fail("ERR_PANE_OWNERSHIP", `terminals[${index}].route`, "terminal route must repeat its session route");
    }
    if (terminal.leasedBy !== null && terminal.attachState === "observe") {
      fail("ERR_PANE_OWNERSHIP", `terminals[${index}].attachState`, "a leased terminal is not in observe state");
    }
  });

  /* ---- 请求：归属窗格、路由一致、内外两份列表一致 ---- */
  const embedded = new Map<string, string>();
  snapshot.panes.forEach((pane, index) => {
    pane.pendingApprovals.forEach((approval, approvalIndex) => {
      const at = `panes[${index}].pendingApprovals[${approvalIndex}]`;
      if (pane.source !== "structured") {
        // 终端画面上的提示只能是人工接管，绝不能变成结构化请求。
        fail("ERR_PANE_SOURCE", at, "pending approvals belong to structured panes only");
      }
      const ref = approval.ref;
      if (ref.runId !== pane.runId || ref.nodeId !== pane.nodeId || ref.attemptId !== pane.attemptId || ref.sessionId !== pane.sessionId) {
        fail("ERR_REQUEST_SCOPE", `${at}.ref`, "must repeat the owning pane identity");
      }
      const key = requestKey(ref);
      if (embedded.has(key)) fail("ERR_REQUEST_SCOPE", at, "request is pending in two panes");
      embedded.set(key, pane.paneId);
    });
  });
  snapshot.requests.forEach((request, index) => {
    const at = `requests[${index}]`;
    const ref = request.request;
    if (ref.projectId !== snapshot.projectId) {
      fail("ERR_PROJECT_MISMATCH", `${at}.request.projectId`, "request belongs to another project");
    }
    if (ref.runId !== run.runId) {
      fail("ERR_REQUEST_SCOPE", `${at}.request.runId`, `request belongs to run ${ref.runId}, snapshot is ${run.runId}`);
    }
    const key = requestKey(ref);
    const owner = embedded.get(key);
    if (request.paneId === null) {
      // 不属于任何窗格的请求（Lead 转发、仅结果运行）不得同时嵌在某个窗格里。
      if (owner !== undefined) fail("ERR_REQUEST_SCOPE", `${at}.paneId`, "request is embedded in a pane but listed with paneId null");
      return;
    }
    const pane = paneIds.get(request.paneId);
    if (!pane) fail("ERR_PANE_OWNERSHIP", `${at}.paneId`, "request references an unknown pane");
    if (owner !== request.paneId) {
      fail("ERR_REQUEST_SCOPE", `${at}.paneId`, "request must be embedded in the pane that owns it");
    }
    if (pane.source !== "structured") {
      fail("ERR_PANE_SOURCE", `${at}.paneId`, "requests belong to structured panes only");
    }
    if (ref.nodeId !== pane.nodeId || ref.attemptId !== pane.attemptId || ref.sessionId !== pane.sessionId) {
      fail("ERR_REQUEST_SCOPE", `${at}.request`, "must repeat the owning pane identity");
    }
    // 请求必须挂在该会话当前的一次尝试上：旧尝试上的请求已经失效。
    const session = sessions.get(ref.sessionId);
    if (!session) fail("ERR_UNKNOWN_SESSION", `${at}.request.sessionId`, "request references an unknown session");
    if (session && session.connectionEpoch !== ref.connectionEpoch) {
      fail("ERR_CONNECTION_EPOCH", `${at}.request.connectionEpoch`, "request is from a previous connection");
    }
  });

  /* ---- 产物与租约 ---- */
  snapshot.artifacts.forEach((artifact, index) => {
    const node = nodes.get(artifact.nodeId);
    if (!node) fail("ERR_UNKNOWN_NODE", `artifacts[${index}].nodeId`, "artifact belongs to a node that is not part of this run");
    if (node && !node.artifactIds.includes(artifact.artifactId)) {
      fail("ERR_PANE_OWNERSHIP", `artifacts[${index}].artifactId`, "artifact is not listed by its node");
    }
    if (node && !node.attemptIds.includes(artifact.attemptId)) {
      fail("ERR_PANE_OWNERSHIP", `artifacts[${index}].attemptId`, "artifact attempt is not one of its node's attempts");
    }
  });
  snapshot.leases.forEach((lease, index) => {
    const terminal = terminals.get(lease.sessionId);
    if (!terminal) {
      fail("ERR_UNKNOWN_SESSION", `leases[${index}].sessionId`, "lease references an unknown terminal session");
    }
    // 生效的租约必须与终端会话、窗格三处的持有者一致。
    if (lease.releasedAt === null && terminal && terminal.leasedBy !== lease.owner) {
      fail("ERR_PANE_OWNERSHIP", `leases[${index}].owner`, "an active lease must be the terminal session's holder");
    }
  });
  snapshot.terminals.forEach((terminal, index) => {
    if (terminal.leasedBy === null) return;
    const held = snapshot.leases.some(
      (lease) => lease.sessionId === terminal.sessionId && lease.owner === terminal.leasedBy && lease.releasedAt === null,
    );
    if (!held) {
      fail("ERR_TAKEOVER_NOT_OWNER", `terminals[${index}].leasedBy`, "terminal claims a lease holder with no active lease");
    }
  });
};

/* ------------------------------------------------------------------ */
/* 事件                                                                 */
/* ------------------------------------------------------------------ */

const requiresRequestRef = (kind: string): boolean =>
  kind.startsWith("request.") || kind.startsWith("permission.");

/** 已知事件种类；与 `RUN_SCOPED_KINDS` 共用同一个来源。 */
const EVENT_KINDS: ReadonlySet<string> = new Set(BACKEND_EVENT_KINDS);

/**
 * 只属于整个运行或项目的事件：前端不把它们归到任何一个窗格。
 *
 * 这张表是 `BACKEND_EVENT_KINDS` 的子集，且必须逐字一致——把某个名字只写
 * 在这里、不写进清单，那条事件会被前端当成未知种类丢掉。
 */
const RUN_SCOPED_KINDS: ReadonlySet<string> = new Set([
  "run.started",
  "run.status",
  "run.finished",
  "snapshot.invalidated",
  "node.status",
]);

/**
 * 事件校验。先沿用 PublicEvent 的信封规则（来源、序号、时间、路由与请求
 * 引用的作用域），再要求带来源标记，并保证事件能被放进正确的窗格。
 *
 * 请求事件的原调用引用**只**放在 **payload.requestRef**，这是后端与事件
 * 信封校验（assertEnvelope）共同使用的唯一字段名：
 *
 * - 只带 payload.request 的事件通不过信封校验；
 * - 同时带 payload.request 的事件在这里被拒绝。两个名字并存，读错字段的
 *   那一方会静默丢掉请求，而这正是“成员的请求到不了管理区”的原因。
 *
 * **前端必须读 `payload.requestRef`。**
 *
 * 窗格事件必须带 payload.paneId：前端按它归并，没有就找不到窗格。
 *
 * 终端事件不得携带结构化请求引用：画面文字不能伪装成许可。无法解析的
 * 终端提示只体现为 manual-takeover 状态，不进入请求列表。
 */
export function assertBackendEvent(value: unknown): BackendEvent {
  const event = assertEnvelope(value);
  const record = requiredRecord(value, "$");
  // 未知种类必须当场拒绝：前端遇到不认识的 kind 会静默丢弃，后端却以为
  // 发出去了。多发一个名字等于那条事件从未发生，且没有任何报错。
  if (!EVENT_KINDS.has(event.kind)) {
    fail(
      "ERR_TYPE",
      "kind",
      `unknown event kind; must be one of ${[...EVENT_KINDS].join(", ")}`,
    );
  }
  const source = oneOf(record.source, "source", "ERR_PANE_SOURCE", EVENT_SOURCES);
  if (source === "terminal" && requiresRequestRef(event.kind)) {
    fail(
      "ERR_PANE_SOURCE",
      "kind",
      "a terminal event cannot carry a structured request; an unparsed prompt is manual takeover only",
    );
  }
  // 原调用引用只有一个字段名。payload.request 不是它的别名。
  if ("request" in event.payload) {
    fail(
      "ERR_REQUEST_FIELD",
      "payload.request",
      "the original call reference travels in payload.requestRef only; payload.request is not accepted",
    );
  }
  // 窗格事件必须指明归属的窗格，否则前端无处安放。
  if (!RUN_SCOPED_KINDS.has(event.kind)) {
    requiredString(event.payload.paneId, "payload.paneId");
  }
  // attempt 通道的事件，payload 里若给出会话，必须就是事件路由的那个会话。
  if (
    event.channel.kind === "attempt" &&
    event.payload.sessionId !== undefined &&
    event.payload.sessionId !== event.channel.route.sessionId
  ) {
    fail(
      "ERR_REQUEST_SCOPE",
      "payload.sessionId",
      "must repeat the event channel route sessionId",
    );
  }
  return { ...event, source };
}

/* ------------------------------------------------------------------ */
/* 归属                                                                 */
/* ------------------------------------------------------------------ */

/** 窗格归属校验的结果：命中的窗格及其来源。 */
export interface PaneOwnership {
  paneId: string;
  source: PaneSource;
}

/**
 * 窗格归属。命令只能作用于快照里真实存在的窗格，且窗格来源必须支持该命令：
 *
 * - terminal.* 只能作用于 terminal 窗格；
 * - member.send 只能作用于 structured 窗格；
 * - result-only 窗格既不接消息也不接终端输入。
 *
 * 只按通道设限：停止、重试、撤权、开启输入是管理动作，与窗格来源无关。
 */
export function assertPaneOwnership(
  paneId: unknown,
  type: string,
  snapshot: BackendSnapshot,
  path = "payload.paneId",
): PaneOwnership {
  const id = requiredString(paneId, path);
  const pane = snapshot.panes.find((item) => item.paneId === id);
  if (!pane) {
    fail("ERR_PANE_OWNERSHIP", path, "no pane with this id in the snapshot");
  }
  if (type.startsWith("terminal.") && pane.source !== "terminal") {
    fail("ERR_PANE_OWNERSHIP", path, `${type} requires a terminal pane`);
  }
  if (type === "member.send" && pane.source !== "structured") {
    fail("ERR_PANE_OWNERSHIP", path, `${type} requires a structured pane`);
  }
  return { paneId: pane.paneId, source: pane.source };
}

/** 终端接管归属校验的结果：命中的租约。 */
export interface TakeoverOwnership {
  sessionId: string;
  owner: string;
}

/**
 * 终端接管归属（§2.3）。只有当**同一个**客户端持有**这一个**会话的、
 * 未释放的接管租约时，向该终端会话**写入输入**才成立。别的客户端的租约、
 * 别的会话的租约、已释放的租约都不授权。观察与调整尺寸不经过这里。
 */
export function assertTerminalTakeoverOwnership(
  sessionId: unknown,
  client: unknown,
  leases: readonly TakeoverLease[],
  terminals: readonly TerminalSession[],
  path = "payload.paneId",
  operatorPath = "payload.operator",
): TakeoverOwnership {
  const id = requiredString(sessionId, path);
  const owner = requiredString(client, operatorPath);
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
    fail("ERR_TAKEOVER_NOT_OWNER", operatorPath, "the takeover lease belongs to another client");
  }
  return { sessionId: id, owner };
}

/* ------------------------------------------------------------------ */
/* 命令                                                                 */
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

/**
 * 某一种命令校验后的结果：信封字段加上该命令**已收紧**的 payload。
 * 它与到达时的 `BackendCommand` 形状相同，区别只在 payload 已经逐项核对过
 * ——前者是后端可以放心执行的东西。
 */
export type CheckedCommand<K extends BackendCommandName = BackendCommandName> = Omit<
  BackendCommandEnvelope,
  "type" | "payload" | "projectId"
> & {
  type: K;
  payload: BackendPayloads[K];
  /** 引导命令在项目尚未绑定时省略；其余命令一定有值。 */
  projectId?: string;
};

/** 每种命令的 payload 校验：收紧并核对该命令自己的字段（它们都在 payload 里）。 */
type PayloadCheck<K extends BackendCommandName> = (
  payload: Record<string, unknown>,
  scope: CheckScope,
) => BackendPayloads[K];

/**
 * 多个命令共用的一套校验。写成泛型：登记到映射表的每一行时，K 就地定为
 * 那一个命令，返回类型随之收窄到它的 payload。如果共用检查的返回值对
 * 其中某个命令不成立，TypeScript 在那一行报错。
 */
type SharedPayloadCheck<K extends BackendCommandName> = <Each extends K>(
  payload: Record<string, unknown>,
  scope: CheckScope,
) => BackendPayloads[Each];

const runOf = (runId: string, snapshot: BackendSnapshot, path: string): RunSnapshot => {
  const run = snapshot.run;
  if (!run) fail("ERR_UNKNOWN_RUN", "payload.run", "no run is selected in this snapshot");
  if (run.runId !== runId) {
    fail("ERR_UNKNOWN_RUN", path, `no run ${runId} in this snapshot; the selected run is ${run.runId}`);
  }
  return run;
};

/** 面向一次尝试的四段定位：运行、节点、尝试、窗格必须指向同一个窗格。 */
/**
 * 尝试级命令的定位。
 *
 * `requirePane` 决定窗格是不是必需：
 * - `attempt.stop` 不需要——运行编号 + 节点 + 尝试已经唯一定位它；
 * - `attempt.retry` / `member.*` 需要——重试要按窗格能力把关，成员动作要落在
 *   某个窗格上。
 *
 * 给了 `paneId` 的一律核对（含 `attempt.stop`）：它是交叉验证，不是摆设。
 */
const attemptTarget = (
  payload: Record<string, unknown>,
  scope: CheckScope,
  requirePane = true,
): AttemptTarget => {
  const runId = requiredString(payload.runId, "payload.runId");
  const nodeId = requiredString(payload.nodeId, "payload.nodeId");
  const attemptId = requiredString(payload.attemptId, "payload.attemptId");
  runOf(runId, scope.snapshot, "payload.runId");
  // 先确认节点与尝试真实存在，再核对它们与窗格是否指向同一个窗格：
  // 这样给出的拒绝原因是最具体的那一个。
  const node = scope.snapshot.nodes.find((item) => item.nodeId === nodeId);
  if (!node) fail("ERR_UNKNOWN_NODE", "payload.nodeId", `no node ${nodeId} in this run`);
  if (!node.attemptIds.includes(attemptId)) {
    fail("ERR_PANE_OWNERSHIP", "payload.attemptId", `node ${nodeId} has no attempt ${attemptId}`);
  }
  if (!requirePane && (payload.paneId === undefined || payload.paneId === null)) {
    // 没有窗格可核：这次定位只靠运行 + 节点 + 尝试。
    return { runId, nodeId, attemptId, paneId: "" };
  }
  const target: AttemptTarget = {
    runId,
    nodeId,
    attemptId,
    paneId: requiredString(payload.paneId, "payload.paneId"),
  };
  const pane = scope.snapshot.panes.find((item) => item.paneId === target.paneId);
  if (!pane) fail("ERR_PANE_OWNERSHIP", "payload.paneId", "no pane with this id in the snapshot");
  // 四段必须自洽：不能拿成员 B 的尝试去操作成员 A 的窗格。
  if (pane.nodeId !== target.nodeId) {
    fail("ERR_PANE_OWNERSHIP", "payload.nodeId", `pane ${target.paneId} belongs to node ${pane.nodeId}`);
  }
  if (pane.attemptId !== target.attemptId) {
    fail("ERR_PANE_OWNERSHIP", "payload.attemptId", `pane ${target.paneId} shows attempt ${pane.attemptId}`);
  }
  return target;
};

/** 只以运行为目标的命令。 */
const checkRunTarget: SharedPayloadCheck<"run.pause" | "run.resume" | "run.cancel" | "run.retry" | "verification.run" | "delivery.reject"> = (
  payload,
  scope,
) => {
  const runId = requiredString(payload.runId, "payload.runId");
  runOf(runId, scope.snapshot, "payload.runId");
  return { runId };
};

/**
 * 把信封字段与该命令已收紧的 payload 合成一条可以执行的命令。
 * 形状与到达时相同（信封 + payload），只是 payload 已经逐项核对过。
 */
const buildChecked = <K extends BackendCommandName>(
  type: K,
  commandId: string,
  projectId: string | undefined,
  payload: BackendPayloads[K],
  extras: { expectedRevision?: number; client?: string },
): CheckedCommand<K> => {
  const command: CheckedCommand<K> = { commandId, type, payload };
  if (projectId !== undefined) command.projectId = projectId;
  if (extras.expectedRevision !== undefined) command.expectedRevision = extras.expectedRevision;
  if (extras.client !== undefined) command.client = extras.client;
  return command;
};

/**
 * 命令执行时重新核对能力（不只是建快照时）。快照可能已经过期：用户看到
 * 的是旧画面，所以每一条需要能力的命令都要按**当前**的配置证据与节点授权
 * 再判一次。能力不看此刻有没有待决请求；请求是否待决由各自的命令校验
 * （ERR_REQUEST_NOT_PENDING）负责，两者不混用。
 */
const requireCapability = (
  pane: PaneSnapshot,
  capability: FrontendCapability,
  scope: CheckScope,
): void => {
  // 当前授权与证据：以快照此刻的内容为准，而不是窗格上一次算出的能力。
  const auth = scope.snapshot.authorisations.find((item) => item.nodeId === pane.nodeId);
  const config = scope.snapshot.configs.find((item) => item.configId === auth?.configId);
  const allowed =
    auth && config
      ? capabilitiesFor({ config, auth, inputEnabled: pane.inputEnabled, source: pane.source })
      : [];
  if (!allowed.includes(capability)) {
    fail(
      "ERR_CAPABILITY_REQUIRED", "payload.paneId",
      `${capability} is not available on pane ${pane.paneId}`,
    );
  }
};

/** 取得命令所作用的窗格，并要求它提供某个动作。 */
const requirePaneCapability = (
  paneId: string,
  capability: FrontendCapability,
  scope: CheckScope,
): PaneSnapshot => {
  const pane = scope.snapshot.panes.find((item) => item.paneId === paneId);
  if (!pane) fail("ERR_PANE_OWNERSHIP", "payload.paneId", "no pane with this id in the snapshot");
  requireCapability(pane, capability, scope);
  return pane;
};

/**
 * 用户决定：request.answer、request.approve、request.deny（§5.4）。
 *
 * 决定携带完整 RequestRef。后端在它到达 Agent 之前核对：
 * - 引用与拥有它的窗格逐段一致（错会话、错尝试的引用回不到原调用）；
 * - 请求此刻确实仍在待处理列表里（已决定、已过期的不行）；
 * - 种类与命令匹配：许可用 approve / deny，澄清用 answer；
 * - 窗格此刻确实提供这个动作（配置已证实相应能力、节点允许）；
 * - 引用里的连接代次等于会话当前代次：重连后的旧请求不得复活。
 *
 * 返回的 payload 原样保留同一个 RequestRef，答案因此能回到原调用。
 */
const checkRequestDecision: (
  payload: Record<string, unknown>,
  scope: CheckScope,
) => BackendPayloads["request.answer"] | BackendPayloads["request.approve"] | BackendPayloads["request.deny"] = (
  payload,
  scope,
) => {
  const ref = assertRequestRef(payload.request, "payload.request");
  const runId = requiredString(payload.runId, "payload.runId");
  runOf(runId, scope.snapshot, "payload.runId");
  if (ref.runId !== runId) {
    fail("ERR_REQUEST_SCOPE", "payload.request.runId", "must equal payload.runId");
  }
  if (ref.projectId !== scope.snapshot.projectId) {
    fail("ERR_PROJECT_MISMATCH", "payload.request.projectId", "request belongs to another project");
  }

  const pending = scope.snapshot.requests.find(
    (item) => requestKey(item.request) === requestKey(ref),
  );
  if (!pending) {
    fail("ERR_REQUEST_NOT_PENDING", "payload.request", "no request with this ref in the snapshot");
  }
  if (pending.status !== "pending") {
    fail("ERR_REQUEST_NOT_PENDING", "payload.request", `request is ${pending.status}`);
  }
  // 待处理条目保存的是登记时的引用；命令必须逐字段重复它。
  if (requestKey(pending.request) !== requestKey(ref) || pending.request.connectionEpoch !== ref.connectionEpoch) {
    fail("ERR_REQUEST_SCOPE", "payload.request", "must repeat the pending request exactly");
  }

  const expects: RequestRef["kind"] = scope.type === "request.answer" ? "ask" : "permit";
  if (ref.kind !== expects) {
    fail(
      "ERR_REQUEST_KIND", "payload.request.kind",
      scope.type === "request.answer"
        ? "request.answer decides an 'ask' request"
        : `${scope.type} decides a 'permit' request`,
    );
  }

  // 引用必须属于一个真实窗格，并且是它当前这次尝试上的请求。
  // 例外：Lead 转发或仅结果运行里的请求不属于任何窗格（paneId 为 null）。
  // 这类请求仍然可以决定——没有窗格就没有窗格能力可查，归属与代次照样核对。
  const unowned = pending.paneId === null;
  const pane = unowned
    ? undefined
    : scope.snapshot.panes.find((item) => item.paneId === pending.paneId);
  if (!unowned && !pane) {
    fail("ERR_PANE_OWNERSHIP", "payload.request", "request names a pane that is not in this snapshot");
  }
  if (
    pane &&
    (ref.nodeId !== pane.nodeId ||
      ref.attemptId !== pane.attemptId ||
      ref.sessionId !== pane.sessionId)
  ) {
    fail("ERR_REQUEST_SCOPE", "payload.request", "must repeat the owning pane identity");
  }
  const session = scope.snapshot.sessions.find((item) => item.sessionId === ref.sessionId);
  if (!session) fail("ERR_UNKNOWN_SESSION", "payload.request.sessionId", "request references an unknown session");
  // 重连后的旧请求不得复活。
  if (session.connectionEpoch !== ref.connectionEpoch) {
    fail(
      "ERR_CONNECTION_EPOCH", "payload.request.connectionEpoch",
      "request is from a previous connection",
    );
  }

  // 执行时重新核对能力：快照可能已过期。没有窗格的请求没有窗格能力可查，
  // 但真实成员（live 运行）的许可仍必须按尝试授权检查——视图还没写出来时
  // 跳过能力校验，会让同一请求在缺视图时被放行。合成的/转发场景保留原语义。
  if (pane) {
    requireCapability(pane, scope.type === "request.answer" ? "answer" : "approve", scope);
  } else if (pending.kind === "permit" && scope.snapshot.run?.mode === "live") {
    const decisionAuth = scope.snapshot.authorisations.find(
      (item) => item.nodeId === ref.nodeId,
    );
    const config = scope.snapshot.configs.find(
      (item) => item.configId === decisionAuth?.configId,
    );
    const allowed =
      decisionAuth && config
        ? capabilitiesFor({
            config,
            auth: decisionAuth,
            inputEnabled: false,
          })
        : [];
    if (!allowed.includes("approve")) {
      fail(
        "ERR_CAPABILITY_REQUIRED",
        "payload.request",
        `approve is not available for node ${ref.nodeId} without a pane`,
      );
    }
  }

  // 逐请求授权（P0-3/5）：许可请求必须匹配节点的审批策略。这与窗格级的
  // "有没有批准能力"分开——能力相对稳定，而请求类型与目标是每次决定时
  // 核对的：文件操作需要 allowFileApproval 且非只读；命令必须列在
  // approvalOperations 里。没有视图（paneId:null）的请求同样要检查。
  if (pending.kind === "permit") {
    const decisionAuth = scope.snapshot.authorisations.find(
      (item) => item.nodeId === ref.nodeId,
    );
    if (!decisionAuth) {
      fail("ERR_APPROVAL_NOT_ALLOWED", "payload.request", "no authorisation for the request's node");
    }
    const command = pending.command ?? null;
    const isFileOperation = command === null || command.trim() === "";
    if (isFileOperation) {
      if (decisionAuth.allowFileApproval !== true || decisionAuth.readOnly) {
        fail(
          "ERR_APPROVAL_NOT_ALLOWED",
          "payload.request",
          "file approval is not allowed by this node's policy",
        );
      }
    } else {
      const wanted = command.trim();
      const allowedOps = decisionAuth.approvalOperations ?? [];
      const matches = allowedOps.some((entry) => {
        const listed = entry.trim();
        return listed.length > 0 && (wanted === listed || wanted.startsWith(`${listed} `));
      });
      if (!matches) {
        fail(
          "ERR_APPROVAL_NOT_ALLOWED",
          "payload.request",
          "command is not listed in this node's approvalOperations",
        );
      }
    }
  }

  if (scope.type === "request.answer") {
    return { runId, request: ref, text: requiredString(payload.text, "payload.text") };
  }
  return { runId, request: ref };
};

/**
 * 三种决定命令各自的那一种返回值。`checkRequestDecision` 的返回形状取决于
 * 命令名（answer 多一个 text），所以在命令名已经确定的地方把它收窄：
 * 形状与命令不符时是后端自身的缺陷，直接报错，不悄悄丢字段。
 */
const asDecision = <K extends "request.answer" | "request.approve" | "request.deny">(
  decision: ReturnType<typeof checkRequestDecision>,
  type: K,
): BackendPayloads[K] => {
  const wantsText = "text" in decision;
  if (wantsText !== (type === "request.answer")) {
    fail("ERR_REQUEST_KIND", "payload.request.kind", `${type} produced a decision of the wrong shape`);
  }
  return decision as BackendPayloads[K];
};

const checkAnswer: PayloadCheck<"request.answer"> = (payload, scope) =>
  asDecision(checkRequestDecision(payload, scope), "request.answer");
const checkApprove: PayloadCheck<"request.approve"> = (payload, scope) =>
  asDecision(checkRequestDecision(payload, scope), "request.approve");
const checkDeny: PayloadCheck<"request.deny"> = (payload, scope) =>
  asDecision(checkRequestDecision(payload, scope), "request.deny");

/** 成员消息：窗格必须允许开启输入，且输入现在已开启。 */
const checkMemberSend: PayloadCheck<"member.send"> = (payload, scope) => {
  const target = attemptTarget(payload, scope);
  // 两个事实分开核对：能力里有 send（允许开启输入），并且 inputEnabled（现在可以发）。
  const pane = requirePaneCapability(target.paneId, "send", scope);
  if (!pane.inputEnabled) {
    fail("ERR_MEMBER_INPUT_DISABLED", "payload.paneId", "member input is disabled on this pane");
  }
  return { ...target, text: requiredString(payload.text, "payload.text") };
};

/**
 * 开启输入：能力里必须有 send（允许开启），enabled 必须是布尔值。
 * 关闭输入总是允许的——收紧权限不需要任何能力。
 */
const checkMemberInput: PayloadCheck<"member.input.enable"> = (payload, scope) => {
  const target = attemptTarget(payload, scope);
  const enabled = requiredBoolean(payload.enabled, "payload.enabled");
  if (enabled) requirePaneCapability(target.paneId, "send", scope);
  return { ...target, enabled };
};

/**
 * 停止一次尝试、重试一次尝试、撤权：与窗格来源无关的管理动作。
 *
 * 三者都按完整尝试定位，但只有重试需要能力：能否重试取决于该配置是否
 * 已被证实可以恢复会话（`resume` 证据）。停止与撤权是收紧权限，任何
 * 窗格都允许，不受证据约束。这里按**当前**授权与证据重算，不采信窗格
 * 上一次性算出的能力列表——否则旧画面就能绕过证据。
 */
/** `attempt.stop` 不需要窗格：运行 + 节点 + 尝试已唯一定位。 */
const checkAttemptStop: PayloadCheck<"attempt.stop"> = (payload, scope) =>
  (({ runId, nodeId, attemptId, paneId }) => ({
    runId,
    nodeId,
    attemptId,
    ...(paneId ? { paneId } : {}),
  }))(attemptTarget(payload, scope, false));

const checkAttemptControl: SharedPayloadCheck<"attempt.retry" | "member.revoke"> = (
  payload,
  scope,
) => {
  const target = attemptTarget(payload, scope);
  if (scope.type === "attempt.retry") {
    requirePaneCapability(target.paneId, "retry", scope);
  }
  return target;
};

/** 终端定位：runId + paneId，窗格必须是终端窗格。 */
const terminalTarget = (payload: Record<string, unknown>, scope: CheckScope): { runId: string; paneId: string; sessionId: string } => {
  const runId = requiredString(payload.runId, "payload.runId");
  const paneId = requiredString(payload.paneId, "payload.paneId");
  runOf(runId, scope.snapshot, "payload.runId");
  assertPaneOwnership(paneId, scope.type, scope.snapshot);
  const pane = scope.snapshot.panes.find((item) => item.paneId === paneId);
  if (!pane || pane.runId !== runId) {
    fail("ERR_PANE_OWNERSHIP", "payload.paneId", `pane ${paneId} does not belong to run ${runId}`);
  }
  return { runId, paneId, sessionId: pane.sessionId };
};

/**
 * 终端命令的操作者身份。
 *
 * 身份只有一个可信来源：命令信封上的 `client`。`payload.operator` 由
 * 客户端自报，只能用来**重复**它，不能用来替代它——否则任何客户端只要
 * 自称租约持有者，就能向别人的终端写入。
 */
const withOperator = (payload: Record<string, unknown>, scope: CheckScope): string => {
  const claimed = requiredString(payload.operator, "payload.operator");
  if (scope.client === undefined) {
    fail("ERR_REQUIRED_FIELD", "client", "terminal commands require a client identity");
  }
  if (claimed !== scope.client) {
    fail(
      "ERR_TAKEOVER_NOT_OWNER",
      "payload.operator",
      "operator must be the client that sent the command",
    );
  }
  return claimed;
};

/** 接入与分离：观察，不需要租约。 */
const checkTerminalAttach: SharedPayloadCheck<"terminal.attach" | "terminal.detach"> = (payload, scope) => {
  const target = terminalTarget(payload, scope);
  return { runId: target.runId, paneId: target.paneId };
};

/** 申请接管：它是取得租约的命令，所以不要求事先持有。 */
const checkTerminalTakeover: PayloadCheck<"terminal.takeover"> = (payload, scope) => {
  const target = terminalTarget(payload, scope);
  return { runId: target.runId, paneId: target.paneId, operator: withOperator(payload, scope) };
};

/**
 * 释放接管：只有当前持有者可以释放自己的租约。没有租约、或租约属于
 * 别的客户端时拒绝——否则任何人都能把别人的接管踢掉。
 */
const checkTerminalRelease: PayloadCheck<"terminal.release"> = (payload, scope) => {
  const target = terminalTarget(payload, scope);
  const operator = withOperator(payload, scope);
  const held = (scope.leases ?? []).filter(
    (lease) => lease.sessionId === target.sessionId && lease.releasedAt === null,
  );
  if (held.length === 0) {
    fail("ERR_TAKEOVER_REQUIRED", "payload.paneId", "no active takeover lease to release");
  }
  if (!held.some((lease) => lease.owner === operator)) {
    fail("ERR_TAKEOVER_NOT_OWNER", "payload.operator", "the takeover lease belongs to another client");
  }
  return { runId: target.runId, paneId: target.paneId, operator };
};

/** 向终端会话写入输入：唯一需要持有租约的终端命令。 */
const checkTerminalInput: PayloadCheck<"terminal.input"> = (payload, scope) => {
  const target = terminalTarget(payload, scope);
  const operator = withOperator(payload, scope);
  assertTerminalTakeoverOwnership(
    target.sessionId,
    operator,
    scope.leases ?? [],
    scope.snapshot.terminals,
  );
  return {
    runId: target.runId,
    paneId: target.paneId,
    operator,
    data: requiredString(payload.data, "payload.data"),
  };
};

/**
 * 调整尺寸：观察者也会做这件事（终端窗格随布局变大变小），不需要租约。
 * 只有向会话写入输入才要求持有租约。
 */
const checkTerminalResize: PayloadCheck<"terminal.resize"> = (payload, scope) => {
  const target = terminalTarget(payload, scope);
  return {
    runId: target.runId,
    paneId: target.paneId,
    columns: requiredInteger(payload.columns, "payload.columns", 1),
    rows: requiredInteger(payload.rows, "payload.rows", 1),
  };
};

/**
 * 交付批准。`selectedPaths` 的三种形态是三种不同的意图：
 * - 省略：交付全部就绪文件；
 * - 非空数组：只交付列出的文件，顺序原样保留；
 * - 空数组：不交付任何文件。
 * 校验后必须保持这三者互不折叠。
 */
const checkDeliveryApprove: PayloadCheck<"delivery.approve"> = (payload, scope) => {
  const runId = requiredString(payload.runId, "payload.runId");
  runOf(runId, scope.snapshot, "payload.runId");
  if (!("selectedPaths" in payload) || payload.selectedPaths === undefined) {
    return { runId };
  }
  const selectedPaths = stringList(payload.selectedPaths, "payload.selectedPaths");
  const paths = new Set<string>();
  for (const path of selectedPaths) {
    if (paths.has(path)) {
      fail("ERR_TYPE", "payload.selectedPaths", "selected paths must be unique");
    }
    paths.add(path);
  }
  return { runId, selectedPaths };
};

const nonEmpty = (value: unknown, path: string): string => requiredString(value, path);

const agentRole = (payload: Record<string, unknown>): "member" | "lead" =>
  oneOf(payload.role, "payload.role", "ERR_TYPE", ["member", "lead"] as const);

const nullableModel = (payload: Record<string, unknown>): string | null =>
  nullableString(payload.model, "payload.model");

/** 后端应用服务负责解释内容的命令：这里只核对已列出的字段。 */
const checkProjectOpen: PayloadCheck<"project.open"> = (payload) => ({
  root: nonEmpty(payload.root, "payload.root"),
});
const checkAgentChoice = (
  value: unknown,
  path: string,
): { candidateId: string; model: string | null } => {
  const record = requiredRecord(value, path);
  return {
    candidateId: nonEmpty(record.candidateId, `${path}.candidateId`),
    model: nullableString(record.model, `${path}.model`),
  };
};
const checkProjectConfigure: PayloadCheck<"project.configure"> = (payload) => {
  const out: BackendPayloads["project.configure"] = {
    member: checkAgentChoice(payload.member, "payload.member"),
  };
  // 省略 lead 与显式 null 是两种意图：前者沿用目标项目原值，后者解除绑定。
  if ("lead" in payload && payload.lead !== undefined) {
    out.lead =
      payload.lead === null
        ? null
        : checkAgentChoice(payload.lead, "payload.lead");
  }
  return out;
};
const checkAgentRefresh: PayloadCheck<"agent.refresh"> = () => ({});
const checkAgentSelect: PayloadCheck<"agent.select"> = (payload) => ({
  candidateId: nonEmpty(payload.candidateId, "payload.candidateId"),
  model: nullableModel(payload),
  role: agentRole(payload),
});
const checkAgentAdd: PayloadCheck<"agent.add"> = (payload) => ({
  executable: nonEmpty(payload.executable, "payload.executable"),
  product: nullableString(payload.product, "payload.product"),
  model: nullableModel(payload),
  role: agentRole(payload),
});
const checkAgentModels: PayloadCheck<"agent.models"> = (payload) => ({
  candidateId: nonEmpty(payload.candidateId, "payload.candidateId"),
});
const checkTaskCreate: PayloadCheck<"task.create"> = (payload) => {
  const out: BackendPayloads["task.create"] = {
    template: oneOf(payload.template, "payload.template", "ERR_TYPE", [
      "single-edit",
      "literature",
      "change-and-verify",
      "auto",
    ] as const),
    goal: nonEmpty(payload.goal, "payload.goal"),
  };
  if (payload.delegation !== undefined) {
    out.delegation = oneOf(payload.delegation, "payload.delegation", "ERR_TYPE", [
      "auto",
      "required",
      "lead-only",
    ] as const);
  }
  if (payload.businessGoal !== undefined) {
    out.businessGoal = nonEmpty(payload.businessGoal, "payload.businessGoal");
  }
  return out;
};
const checkGraphRevision: SharedPayloadCheck<"task.confirm"> = (payload) => ({
  graphId: nonEmpty(payload.graphId, "payload.graphId"),
  revision: requiredInteger(payload.revision, "payload.revision", 1),
});
const checkTaskUpdate: PayloadCheck<"task.update"> = (payload) => {
  const out: BackendPayloads["task.update"] = {
    graphId: nonEmpty(payload.graphId, "payload.graphId"),
    revision: requiredInteger(payload.revision, "payload.revision", 1),
  };
  if (payload.goal !== undefined) out.goal = nonEmpty(payload.goal, "payload.goal");
  if (payload.delegation !== undefined) {
    out.delegation = oneOf(payload.delegation, "payload.delegation", "ERR_TYPE", [
      "auto",
      "required",
      "lead-only",
    ] as const);
  }
  if (payload.changes !== undefined) {
    out.changes = requiredArray(payload.changes, "payload.changes").map((item, index) => {
      const at = `payload.changes[${index}]`;
      const change = requiredRecord(item, at);
      const result: NonNullable<BackendPayloads["task.update"]["changes"]>[number] = {
        nodeId: nonEmpty(change.nodeId, `${at}.nodeId`),
      };
      if (change.readScopes !== undefined) {
        result.readScopes = stringList(change.readScopes, `${at}.readScopes`);
      }
      if (change.writeScopes !== undefined) {
        result.writeScopes = stringList(change.writeScopes, `${at}.writeScopes`);
      }
      if (change.acceptance !== undefined) {
        result.acceptance = stringList(change.acceptance, `${at}.acceptance`);
      }
      return result;
    });
  }
  if (payload.answers !== undefined) {
    out.answers = requiredArray(payload.answers, "payload.answers").map((item, index) => {
      const at = `payload.answers[${index}]`;
      const answer = requiredRecord(item, at);
      const result: NonNullable<BackendPayloads["task.update"]["answers"]>[number] = {
        questionId: nonEmpty(answer.questionId, `${at}.questionId`),
      };
      if (answer.optionId !== undefined) {
        result.optionId = nullableString(answer.optionId, `${at}.optionId`);
      }
      if (answer.text !== undefined) {
        result.text = nullableString(answer.text, `${at}.text`);
      }
      return result;
    });
  }
  return out;
};
const checkRunStart: PayloadCheck<"run.start"> = (payload) => {
  const out: BackendPayloads["run.start"] = {
    graphId: nonEmpty(payload.graphId, "payload.graphId"),
    baseFrom: nullableString(payload.baseFrom, "payload.baseFrom"),
  };
  if (payload.awaitDecisions !== undefined) {
    out.awaitDecisions = requiredBoolean(payload.awaitDecisions, "payload.awaitDecisions");
  }
  return out;
};
const checkArtifactPreview: PayloadCheck<"artifact.preview"> = (payload) => ({
  runId: nonEmpty(payload.runId, "payload.runId"),
  artifactId: nonEmpty(payload.artifactId, "payload.artifactId"),
});
const checkPreferencesExport: PayloadCheck<"preferences.export"> = (payload) => ({
  out: nonEmpty(payload.out, "payload.out"),
});
const checkPreferencesImport: PayloadCheck<"preferences.import"> = (payload) => ({
  file: nonEmpty(payload.file, "payload.file"),
});
const checkReleaseAudit: PayloadCheck<"release.audit"> = (payload) => ({
  acceptance: nonEmpty(payload.acceptance, "payload.acceptance"),
  zip: nullableString(payload.zip, "payload.zip"),
  out: nullableString(payload.out, "payload.out"),
});
const checkWorkspaceInit: PayloadCheck<"workspace.init"> = (payload) => ({
  root: nonEmpty(payload.root, "payload.root"),
  branch: nonEmpty(payload.branch, "payload.branch"),
  include: stringList(payload.include, "payload.include"),
  approve: requiredBoolean(payload.approve, "payload.approve"),
});

/** 命令名到 payload 校验的映射。未登记的命令名在更早一步就被拒绝。 */
const PAYLOAD_CHECKS: { [K in BackendCommandName]: PayloadCheck<K> } = {
  "project.open": checkProjectOpen,
  "project.configure": checkProjectConfigure,
  "agent.refresh": checkAgentRefresh,
  "agent.select": checkAgentSelect,
  "agent.add": checkAgentAdd,
  "agent.models": checkAgentModels,
  "task.create": checkTaskCreate,
  "task.update": checkTaskUpdate,
  "task.confirm": checkGraphRevision,
  "run.start": checkRunStart,
  "run.pause": checkRunTarget,
  "run.resume": checkRunTarget,
  "run.cancel": checkRunTarget,
  "run.retry": checkRunTarget,
  "attempt.stop": checkAttemptStop,
  "attempt.retry": checkAttemptControl,
  "request.answer": checkAnswer,
  "request.approve": checkApprove,
  "request.deny": checkDeny,
  "member.send": checkMemberSend,
  "member.input.enable": checkMemberInput,
  "member.revoke": checkAttemptControl,
  "terminal.attach": checkTerminalAttach,
  "terminal.detach": checkTerminalAttach,
  "terminal.takeover": checkTerminalTakeover,
  "terminal.release": checkTerminalRelease,
  "terminal.input": checkTerminalInput,
  "terminal.resize": checkTerminalResize,
  "artifact.preview": checkArtifactPreview,
  "verification.run": checkRunTarget,
  "delivery.approve": checkDeliveryApprove,
  "delivery.reject": checkRunTarget,
  "preferences.export": checkPreferencesExport,
  "preferences.import": checkPreferencesImport,
  "release.audit": checkReleaseAudit,
  "workspace.init": checkWorkspaceInit,
};

/**
 * 命令校验：在命令到达任何 Agent 之前把它拒绝掉。
 *
 * 命令是信封形状：`commandId`、`type`、`projectId` 与 `payload`；该命令
 * 自己的字段全部在 `payload` 里，形状由 `type` 决定（见 `BackendPayloads`）。
 * 依次检查信封字段（commandId 必填）、命令名、项目、修订号，再按命令名核对
 * payload 与后端当前状态：路由完整性、RequestRef 绑定、窗格归属、终端接管
 * 归属，以及执行时的能力复核。通过则返回收紧后的命令。
 */
export function assertBackendCommand(
  value: unknown,
  context: CommandContext,
): CheckedCommand {
  const record = requiredRecord(value, "$");
  const commandId = requiredString(record.commandId, "commandId");
  const type = commandNameField(record, "$");
  const payload = requiredRecord(record.payload, "payload");

  // 引导命令在项目尚未绑定时发送，此时没有 projectId 可填：省略是唯一
  // 正确表达，空字符串不是（它与"真实但为空的标识"无法区分）。
  const unbound = BOOTSTRAP_COMMANDS.has(type);
  const projectId =
    unbound && (record.projectId === undefined || record.projectId === null)
      ? undefined
      : requiredString(record.projectId, "projectId");

  // 修订号：给出时必须是合法整数，且必须等于快照当前的 revision。
  let expectedRevision: number | undefined;
  if (record.expectedRevision !== undefined && record.expectedRevision !== null) {
    expectedRevision = requiredInteger(record.expectedRevision, "expectedRevision", 0);
  }

  // 命令必须针对当前打开的项目；引导命令可以没有项目。
  if (projectId !== undefined && projectId !== context.snapshot.projectId) {
    fail("ERR_PROJECT_MISMATCH", "projectId", "command targets another project");
  }
  if (expectedRevision !== undefined && expectedRevision !== context.snapshot.revision) {
    fail(
      "ERR_STALE_REVISION",
      "expectedRevision",
      `snapshot revision is ${context.snapshot.revision}`,
    );
  }

  const client =
    record.client === undefined || record.client === null
      ? undefined
      : requiredString(record.client, "client");

  // 该命令自己的字段全在 payload 里，按命令名收紧并核对。
  const checkedPayload = PAYLOAD_CHECKS[type](payload, {
    snapshot: context.snapshot,
    leases: context.leases,
    type,
    client,
  });

  return buildChecked(type, commandId, projectId, checkedPayload, { expectedRevision, client });
}

/* ------------------------------------------------------------------ */
/* 命令回执                                                             */
/* ------------------------------------------------------------------ */

/** 键按字典序、无空白的 JSON：同一内容的不同键序得到同一指纹。 */
const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys(value[key])]),
  );
};

const canonical = (value: unknown): string => JSON.stringify(sortKeys(value));

/**
 * 账本的完整状态，供持久化（Task 9）。
 *
 * 回执本身不够：跨重启的 `ERR_COMMAND_ID_REUSED` 还要靠受理时的命令指纹。
 */
export interface LedgerState {
  receipts: CommandReceipt[];
  /** 已受理命令的指纹：commandId → 规范化 JSON。被拒绝的命令不占用 ID，没有指纹。 */
  fingerprints: Record<string, string>;
}

export interface LedgerOptions {
  /** 回执时间来源；默认取系统时间。测试注入以得到确定的时间。 */
  now?: () => string;
  /** 从持久化恢复的账本状态。 */
  state?: LedgerState;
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
 * 它只记录回执与已受理命令的指纹，不执行命令。
 */
export class CommandReceiptLedger {
  #receipts = new Map<string, CommandReceipt>();
  #fingerprints = new Map<string, string>();
  readonly #now: () => string;

  constructor(options: LedgerOptions = {}) {
    this.#now = options.now ?? (() => new Date().toISOString());
    if (options.state) {
      for (const receipt of options.state.receipts) {
        this.#receipts.set(receipt.commandId, receipt);
      }
      for (const [commandId, fingerprint] of Object.entries(options.state.fingerprints)) {
        this.#fingerprints.set(commandId, fingerprint);
      }
    }
  }

  /** 读取回执；不存在时返回 undefined。 */
  get(commandId: string): CommandReceipt | undefined {
    return this.#receipts.get(commandId);
  }

  /** 当前全部回执，按受理顺序。 */
  list(): CommandReceipt[] {
    return [...this.#receipts.values()];
  }

  /** 当前账本状态（深拷贝一层，免得调用方改到账本里的对象）。 */
  state(): LedgerState {
    return {
      receipts: this.list().map((receipt) => ({ ...receipt })),
      fingerprints: Object.fromEntries(this.#fingerprints),
    };
  }

  /**
   * 某条命令受理时的指纹；被拒绝或未受理的命令没有指纹。
   *
   * 持久化用它：只存回执、不存指纹的话，重启后同一个 commandId 换内容重发
   * 就无法被认出来（`ERR_COMMAND_ID_REUSED` 失效）。
   */
  fingerprint(commandId: string): string | undefined {
    return this.#fingerprints.get(commandId);
  }

  /**
   * 登记一条**已通过校验**的命令并返回回执。重放时返回原回执。
   * 指纹取自命令**到达时**的样子，所以同一 commandId、同一内容就是重放，
   * 与当前快照无关：用户重发一条已经生效的命令，不会因为快照前进而被拒。
   *
   * 这个 ID 之前只被**拒绝**过不算用过：被拒绝的命令不占用 commandId，
   * 修正后重发会被当作新命令受理，并替换掉那张被拒绝的回执。
   */
  submit(type: BackendCommandName, raw: unknown): SubmitResult {
    const fingerprint = canonical(raw);
    const commandId = ledgerCommandId(raw);
    const existing = this.#receipts.get(commandId);
    if (existing && existing.status !== "rejected") {
      if (this.#fingerprints.get(commandId) !== fingerprint) {
        fail(
          "ERR_COMMAND_ID_REUSED",
          "commandId",
          "commandId was already used by a different command",
        );
      }
      return { replayed: true, receipt: existing };
    }
    const at = this.#now();
    const receipt: CommandReceipt = {
      commandId,
      type,
      acceptedAt: at,
      completedAt: null,
      status: "accepted",
      detail: null,
      code: null,
      result: null,
    };
    this.#receipts.set(commandId, receipt);
    this.#fingerprints.set(commandId, fingerprint);
    return { replayed: false, receipt };
  }

  /**
   * 这个 commandId 是否已经被**受理**过（不是被拒绝）。被拒绝的命令不占用
   * commandId，客户端修正后用同一个 ID 重发必须能被重新受理。
   */
  isAccepted(commandId: string): boolean {
    const receipt = this.#receipts.get(commandId);
    return receipt !== undefined && receipt.status !== "rejected";
  }

  /**
   * 一张拒绝回执，**不**登记进账本。用于 commandId 被另一条命令重用的情况：
   * 这条命令被拒绝，但原先用同一个 ID 受理的那条命令的回执必须保持不变。
   */
  refuse(
    commandId: string,
    type: BackendCommandName,
    code: string,
    detail: string,
  ): CommandReceipt {
    const at = this.#now();
    return {
      commandId,
      type,
      acceptedAt: at,
      completedAt: at,
      status: "rejected",
      detail,
      code,
      result: null,
    };
  }

  /**
   * 登记一条被拒绝的命令。被拒绝的命令不占用 commandId：客户端修正后用
   * 同一个 ID 重发，必须能被重新受理。
   */
  reject(
    commandId: string,
    type: BackendCommandName,
    code: string,
    detail: string,
  ): CommandReceipt {
    const existing = this.#receipts.get(commandId);
    // 同一个 ID 已经受理过：不覆盖已有回执，按重放返回它。
    if (existing) return existing;
    const receipt: CommandReceipt = {
      commandId,
      type,
      acceptedAt: this.#now(),
      completedAt: this.#now(),
      status: "rejected",
      detail,
      code,
      result: null,
    };
    this.#receipts.set(commandId, receipt);
    return receipt;
  }

  /**
   * 结束一张回执。已结束的回执不能再改，重复结束以 ERR_RECEIPT_STATE 拒绝。
   */
  settle(
    commandId: string,
    status: Exclude<CommandReceiptStatus, "accepted">,
    detail: string | null = null,
    code: string | null = null,
    result: Record<string, unknown> | null = null,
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
    receipt.result = result;
    receipt.completedAt = this.#now();
    return receipt;
  }
}

/** executeCommand 的结果。 */
export interface ExecuteResult extends SubmitResult {
  /** 校验通过、可以执行的命令；被拒绝时为 null。 */
  command: CheckedCommand | null;
}

/**
 * 一条命令从去重、校验到回执的全部步骤，供应用服务（Task 2）与 IPC 调用。
 *
 * 返回的永远是一张回执，**不抛异常**：契约拒绝以 `status: "rejected"` 与
 * 稳定错误码返回。客户端（如前端 client）把抛出的异常一律记为
 * `unknown`，所以拒绝必须走回执才能让用户看到原因。
 *
 * - 重放（同一 commandId、同一内容）→ 原回执，`replayed` 为 true，不执行；
 * - 内容不同但 commandId 已用过 → rejected，`ERR_COMMAND_ID_REUSED`；
 * - 校验不通过 → rejected，`command` 为 null；
 * - 通过 → accepted，`command` 是收紧后可以执行的命令，调用方负责副作用，
 *   完成后用 `settle` 结束回执。
 */
export function executeCommand(
  value: unknown,
  context: CommandContext,
  ledger: CommandReceiptLedger,
): ExecuteResult {
  // commandId 与命令名是回执能回指原命令的前提，读不出来就只能抛出：
  // 这时没有可返回给客户端的 commandId。
  const commandId = requiredString(requiredRecord(value, "$").commandId, "commandId");
  const type = commandNameField(requiredRecord(value, "$"), "$");

  // 去重放在校验之前：已经受理过的命令按原样重放，与当前快照无关。
  if (ledger.isAccepted(commandId)) {
    try {
      const replayed = ledger.submit(type, value);
      return { ...replayed, command: null };
    } catch (error) {
      // 同一个 commandId 被另一条内容不同的命令重用。这也是一种拒绝，同样
      // 以回执返回，但不登记进账本：原先那条已受理命令的回执保持不变。
      if (!(error instanceof ContractError) || error.code !== "ERR_COMMAND_ID_REUSED") throw error;
      return { replayed: false, receipt: ledger.refuse(commandId, type, error.code, error.message), command: null };
    }
  }

  let checked: CheckedCommand;
  try {
    checked = assertBackendCommand(value, context);
  } catch (error) {
    if (!(error instanceof ContractError)) throw error;
    const rejected = ledger.reject(commandId, type, error.code, error.message);
    return { replayed: false, receipt: rejected, command: null };
  }
  // 指纹取命令到达时的样子；校验后的命令用于执行。
  const accepted = ledger.submit(type, value);
  return { ...accepted, command: accepted.replayed ? null : checked };
}

/** 从原始命令里读出 commandId；账本用它做键。 */
const ledgerCommandId = (raw: unknown): string =>
  requiredString(requiredRecord(raw, "$").commandId, "commandId");

/* ------------------------------------------------------------------ */
/* 再导出：前端只需要从这里导入一次                                     */
/* ------------------------------------------------------------------ */

export {
  BACKEND_COMMAND_NAMES,
  BACKEND_CONTRACT_VERSION,
  BACKEND_EVENT_KINDS,
  FRONTEND_CAPABILITIES,
} from "../core/contracts.js";

export type {
  AgentRef,
  ArtifactSnapshot,
  AttemptTarget,
  AuditSummary,
  BackendCommand,
  BackendCommandEnvelope,
  BackendCommandName,
  BackendEvent,
  BackendPayloads,
  BackendSnapshot,
  CommandReceipt,
  CommandReceiptStatus,
  DeliverySnapshot,
  EventSource,
  FrontendCapability,
  GraphEdgeSnapshot,
  GraphNodeSnapshot,
  NodeAuthorisation,
  NodeSnapshot,
  PaneAttach,
  PaneEntry,
  PaneSnapshot,
  PaneSource,
  PaneStatus,
  PendingApproval,
  ProjectSnapshot,
  RequestSnapshot,
  RunListItem,
  RunSnapshot,
  RunStatus,
  ScreenBuffer,
  SessionSnapshot,
  TakeoverLease,
  TaskGraphSnapshot,
  TerminalAttachState,
  TerminalSession,
} from "../core/contracts.js";
