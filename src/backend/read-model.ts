/**
 * 快照读模型（前后端架构 Task 3）。
 *
 * 把 `ProjectState`（`<dataDir>/project.json`）与运行目录里的 `view.json`
 * 物化成一份 `BackendSnapshot`。前端只凭这份快照就能渲染任务图、窗格与
 * 管理区，不读状态文件、不持有进程句柄。
 *
 * ## 为什么从状态文件读，而不是从 SQLite
 *
 * CLI 路径上根本没有打开过 SQLite（`grep openStore src/` 在 `src/store/` 之外
 * 没有结果）：状态在 `project.json`，同屏视图在 `view.json`。SQLite 是守护
 * 进程的事件日志。把快照的唯一来源设成 SQLite，会让 CLI 路径拿不到任何东西。
 * 所以读模型的输入是状态文件，事件流（`event-stream.ts`）另行负责序号。
 *
 * ## 一条不变式
 *
 * **快照不得声称它没有证据的事。** 节点状态只从真实写入的状态来；窗格能力
 * 由 `capabilitiesFor` 按配置证据与节点授权算出，不按"看起来应该能"推断。
 * 宁可少给一个动作，也不给一个按下去没反应的动作。
 */

import { readFile } from "node:fs/promises";
import path from "node:path";

import type {
  AgentRef,
  ArtifactSnapshot,
  BackendSnapshot,
  CapabilitySet,
  DeliverySnapshot,
  GraphIssueSnapshot,
  NodeAuthorisation,
  NodeSnapshot,
  PaneSnapshot,
  PaneStatus,
  ProjectSnapshot,
  RequestSnapshot,
  RunListItem,
  RunSnapshot,
  RunAgentRef,
  RunStatus,
  SessionSnapshot,
  TakeoverLease,
  TaskGraphSnapshot,
  TerminalSession,
  VerificationSnapshot,
} from "../core/contracts.js";
import { BACKEND_CONTRACT_VERSION } from "../core/contracts.js";
import type { ProjectRunState, ProjectState } from "../cli/settings.js";
import type { SelectedAgent } from "../app/solo-run.js";
import { validateGraph, type TaskGraph } from "../planning/graph.js";
import type { UiPane, ViewState } from "../ui/transcript.js";
import type { TerminalHost, TerminalPaneRecord } from "../terminal/contracts.js";
import { capabilitiesFor } from "./contracts.js";

/** 读模型需要的输入；全部由调用方提供，读模型自己不读盘。 */
export interface SnapshotInput {
  state: ProjectState;
  /** 选中哪一次运行；省略时用最近创建的那一次。 */
  runId?: string;
  /** 选中哪一张图；省略时用选中运行对应的图。 */
  graphId?: string;
  /** 选中运行的视图；没有或读不出来时为 null。 */
  view: ViewState | null;
  /** 本项目的配置与能力证据；窗格能力按它算。 */
  configs: CapabilitySet[];
  /** 已包含的最后事件序号；没有事件流时为 0。 */
  lastSeq?: number;
  /** 快照修订号；调用方保证单调递增。 */
  revision?: number;
  /** 时钟。 */
  now?: () => string;
  /**
   * 本快照的生产者是否持有该运行的控制句柄（B5/F4）。读模型自身不持有
   * 句柄；由服务注入，缺省 false（没有证据就不声称可以停止）。
   */
  canControlRun?: (run: ProjectRunState) => boolean;
  /** 命令回执；服务层传入，读模型不自己持有。 */
  receipts?: BackendSnapshot["receipts"];
  /**
   * 交付预览的逐项清单。
   *
   * 快照里的 `delivery.pending` 必须等于清单里 ready 的条数（校验器会核对），
   * 所以只给计数是不够的——那会让带冲突的真实预览被自己的校验器拒掉。
   * 清单在预览文件里，由调用方用 `readDeliveryItems` 读出来传进来。
   */
  deliveryItems?: DeliverySnapshot["items"];
  /**
   * 终端宿主（Task 7）。给出时，选中运行的终端窗格、终端会话与接管租约
   * 并入快照；未给出时与旧快照相同（`terminals`/`leases` 为空）。
   */
  terminalHost?: TerminalHost;
}

/**
 * 从状态与视图造一份快照。
 *
 * 这是纯函数：同样的输入永远得到同样的输出（除 `now()`）。快照里的每一项
 * 都能追到输入里的一个字段——审查时据此判断有没有凭空捏造。
 */
export function buildSnapshot(input: SnapshotInput): BackendSnapshot {
  const now = input.now ?? (() => new Date().toISOString());
  const state = input.state;
  let selected = selectRun(state, input.runId);

  // 查询点名了另一张图 → 取消选中运行。
  //
  // 快照里 `run.graphId` 必须等于 `graph.graphId`（校验器会核对），所以
  // "选中运行 + 另一张图"是自相矛盾的组合。原来的做法是让运行赢、忽略
  // 查询——结果 `task show <另一张图>` 拿回运行那张图，客户端比对 id 后报
  // "unknown graph"。这条在共享数据目录里必现：项目里还留着上一次运行的
  // 时候，再去看别的图就失败。
  //
  // 正确做法是让快照保持自洽：既然问的是另一张图，这次就不带运行。运行列表
  // 仍完整给出，客户端可以自己再切回去。
  if (input.graphId && selected && selected.graphId !== input.graphId) {
    selected = null;
  }

  const graph = graphOf(state, selected, input.graphId);
  const authorisations = selected ? authorisationsOf(state, graph, selected) : [];
  const structuredPanes =
    selected && input.view
      ? panesOf(state, selected, input.view, input.configs, authorisations)
      : [];
  // 终端窗格与结构化窗格并列：终端宿主给出的记录按选中运行过滤，屏幕
  // 缓冲留在宿主里（窗格只带此刻的副本），绝不变成结构化 transcript 条目。
  const terminalRecords =
    selected && input.terminalHost
      ? input.terminalHost
          .panes()
          .filter(
            (record) =>
              record.route.projectId === state.projectId &&
              record.route.runId === selected.runId,
          )
      : [];
  const terminalPanes = selected
    ? terminalPanesOf(state, selected, terminalRecords, input.configs, authorisations)
    : [];
  const panes = [...structuredPanes, ...terminalPanes];
  const terminals =
    selected && input.terminalHost
      ? terminalSessionsOf(input.terminalHost, state, selected, terminalRecords)
      : [];
  const leases =
    selected && input.terminalHost ? terminalLeasesOf(input.terminalHost, terminals) : [];
  const nodes = selected ? nodesOf(graph, selected, panes) : [];

  return {
    contractVersion: BACKEND_CONTRACT_VERSION,
    projectId: state.projectId,
    revision: input.revision ?? 0,
    lastSeq: input.lastSeq ?? 0,
    generatedAt: now(),
    project: projectOf(state),
    agents: {
      member: agentRef(state.agent),
      lead: agentRef(state.leadAgent),
    },
    configs: configsWithEvidence(input, selected, terminalRecords),
    graph,
    run: selected
      ? runOf(state, selected, input.canControlRun?.(selected) === true)
      : null,
    runs: Object.values(state.runs).map(listItemOf),
    nodes,
    authorisations,
    panes,
    // 会话不只从窗格来：待决请求引用的会话也必须在（合成运行没有 view.json）；
    // 终端窗格的会话来自终端宿主。
    sessions: selected
      ? sessionsOf(state, selected, structuredPanes, terminals, terminalRecords)
      : [],
    terminals,
    requests: selected ? requestsOf(selected, panes) : [],
    artifacts: selected ? artifactsOf(selected) : [],
    delivery: selected ? deliveryOf(selected, input.deliveryItems ?? []) : null,
    audit: { denials: 0, decisions: 0, stops: null },
    receipts: input.receipts ?? [],
    leases,
  };
}

/**
 * 读一次运行的视图文件。
 *
 * 读不出来时返回 null，而不是空视图：空视图会让界面显示"没有窗格"，
 * 而真实情况是"这个运行还没有写过视图"。两者对用户是不同的信息。
 */
export async function readRunView(run: ProjectRunState): Promise<ViewState | null> {
  if (!run.viewPath) return null;
  try {
    return JSON.parse(await readFile(run.viewPath, "utf8")) as ViewState;
  } catch {
    return null;
  }
}

/** 选中运行的视图路径；供调用方在读模型之外重新加载。 */
export function viewPathOf(state: ProjectState, runId?: string): string | null {
  const run = selectRun(state, runId);
  return run?.viewPath ?? null;
}

const selectRun = (
  state: ProjectState,
  runId?: string,
): ProjectRunState | null => {
  if (runId) return state.runs[runId] ?? null;
  // 没有指定时用最近创建的一次：用户刚发起的那次运行就是他正在看的。
  const all = Object.values(state.runs);
  if (all.length === 0) return null;
  return all.reduce((latest, item) =>
    item.createdAt >= latest.createdAt ? item : latest,
  );
};

const projectOf = (state: ProjectState): ProjectSnapshot => ({
  projectId: state.projectId,
  root: state.root,
  dataDir: state.dataDir,
  // 设置原样带出：界面只读快照，不读状态文件。
  settings: {
    filePolicy: state.settings.filePolicy,
    delegation: state.settings.delegation,
    memberInput: state.settings.memberInput,
    concurrency: state.settings.concurrency,
  },
});

const agentRef = (agent: SelectedAgent | null | undefined): AgentRef | null => {
  if (!agent) return null;
  return {
    agentId: agent.candidateId,
    product: agent.product,
    version: agent.version,
    model: agent.requestedModel ?? null,
    executable: agent.executable,
    argv: [...agent.argv],
  };
};

/** 选中运行的图；运行没有图时退回项目里的第一张图。 */
/**
 * 选中的图。
 *
 * **有选中运行时以它为准。** 快照里 `run.graphId` 必须等于 `graph.graphId`
 * （校验器会核对），所以查询点名的图与选中运行不一致时不能听查询的——那会
 * 产出一份自相矛盾的快照，整份被拒。
 *
 * 只有还没选中运行（或那次运行没有图）时，查询的 `graphId` 才起作用：
 * 客户端可能"先看图、还没跑"。
 */
const graphOf = (
  state: ProjectState,
  run: ProjectRunState | null,
  graphId?: string,
): TaskGraphSnapshot | null => {
  const graph = run
    ? state.graphs[run.graphId]
    : graphId
      ? state.graphs[graphId]
      : Object.values(state.graphs)[0];
  return graph ? graphSnapshotOf(state, graph) : null;
};

const issueSnapshot = (issue: {
  code: string;
  severity: "error" | "warning";
  message: string;
  nodeId?: string;
  path?: string;
}): GraphIssueSnapshot => {
  const out: GraphIssueSnapshot = {
    code: issue.code,
    severity: issue.severity,
    message: issue.message,
  };
  // 空串与"没有"是两件事：不给出就没有这个键。
  if (issue.nodeId) out.nodeId = issue.nodeId;
  if (issue.path) out.path = issue.path;
  return out;
};

const graphSnapshotOf = (
  state: ProjectState,
  graph: TaskGraph,
): TaskGraphSnapshot => ({
  graphId: graph.graphId,
  revision: graph.revision,
  objective: graph.objective,
  state: graph.state,
  hash: graph.hash,
  workspace: { root: graph.workspace.root, mode: graph.workspace.mode },
  nodes: graph.nodes.map((node) => {
    const readOnlyRole =
      node.role === "lead" || node.role === "analysis" || node.role === "verification";
    const suggestedAgent = readOnlyRole
      ? (state.leadAgent ?? state.agent)
      : state.agent;
    return {
      nodeId: node.id,
      title: node.title,
      role: node.role,
      readScopes: [...node.readScopes],
      writeScopes: [...(node.writeScopes ?? [])],
      inputs: [...(node.inputs ?? [])],
      outputs: [...(node.outputs ?? [])],
      acceptance: [...(node.acceptance ?? [])],
      approvalOperations: [...(node.approvalOperations ?? [])],
      allowFileApproval: node.allowFileApproval === true,
      permissionProfile: node.permissionProfile,
      workspacePolicy: node.workspacePolicy,
      tempDir: node.tempDir,
      owner: node.owner ?? null,
      suggestedConfig: suggestedAgent
        ? {
            configId: `cfg_${suggestedAgent.candidateId}`,
            agentId: suggestedAgent.candidateId,
            product: suggestedAgent.product,
            model: suggestedAgent.requestedModel ?? null,
          }
        : null,
    };
  }),
  edges: graph.edges.map((edge) => ({
    from: edge.from,
    to: edge.to,
    kind: edge.kind,
  })),
  ...(graph.preview ? { preview: { ...graph.preview, reasons: [...graph.preview.reasons], clarifications: [...graph.preview.clarifications] } } : {}),
  delegation: {
    mode: graph.delegation.mode,
    minimumWorkers: graph.delegation.minimumWorkers,
    workerNodes: [...graph.delegation.workerNodes],
    distinctOwners: graph.delegation.distinctOwners.map((pair) => [...pair]),
  },
  finalAcceptance: {
    mode: graph.finalAcceptance.mode,
    requiredEvidence: [...graph.finalAcceptance.requiredEvidence],
  },
  requiresIndependentReview: graph.requiresIndependentReview === true,
  // 阻塞项来自草稿生成（生成时就知道要用户拍板的事），校验问题是后端对
  // 整张图的现算结果。两者是不同来源，不能互相替代。
  //
  // `validateGraph` 是纯函数、不读盘、不起进程，所以每次快照跑一遍没有代价。
  // 曾经这里写死空数组、理由是"读模型不该每次跑图校验"——那会让客户端的
  // `task validate` 对任何坏图都报"没问题"，是比多跑一次函数严重得多的错。
  blockers: (graph.blockers ?? []).map(issueSnapshot),
  issues: validateGraph(graph).map(issueSnapshot),
});

const runStatusOf = (status: ProjectRunState["status"]): RunStatus => status;

/**
 * 选中运行的头部。
 *
 * `workspace` 取运行自己的目录（运行可能在副本或 worktree 里跑），不是项目
 * 根——界面要显示"这次运行在哪里改文件"。`member` / `lead` 取运行开始时
 * 用到的 Agent，与用户此刻的选定项可能不同（运行开始后改过选择）。
 */
const runOf = (
  state: ProjectState,
  run: ProjectRunState,
  ownerReachable = false,
): RunSnapshot => ({
  runId: run.runId,
  graphId: run.graphId,
  graphRevision: run.revision,
  revision: run.revision,
  status: runStatusOf(run.status),
  // 单会话记 live，多成员记 team；都没有时按真实会话处理——合成运行不会
  // 出现在这里的生产路径上。
  mode: run.mode === "synthetic" ? "synthetic" : "team",
  createdAt: run.createdAt,
  // 运行的工作区：有视图路径时取它所在目录的上一级，否则退回项目根。
  workspace: workspaceOf(state, run),
  member: runAgentRef(state.agent),
  lead: runAgentRef(state.leadAgent),
  unresolvedRequests: run.pendingRequests.length,
  viewPath: run.viewPath ?? null,
  // 团队证据只有团队运行才有；单会话与图运行给 null，不省略字段。
  team: run.teamEvidence
    ? {
        askToolAnswer: run.teamEvidence.askToolAnswer,
        userDecisionSource: run.teamEvidence.userDecisionSource,
        executions: run.teamEvidence.executions,
      }
    : null,
  verification: verificationOf(run),
  ownerReachable,
  reason: run.reason ?? null,
});

/**
 * 这次运行实际改动文件的工作区。
 *
 * **现在一律返回 `null`**：运行的工作副本路径没有被记进运行状态。
 *
 * 曾经用 `path.dirname(viewPath)` 顶替——但 `viewPath` 是
 * `<runRoot>/view.json`，它的目录是**运行目录**，工作副本在 `<runRoot>/base`
 * 或某个 worktree 里。也就是说那个值一直是错的，不是"可能不准"。
 *
 * 用项目根顶替更糟：那会让界面告诉用户"文件改在你自己选的目录里"。
 *
 * 要给出真值，需要运行层把工作副本路径写进状态。在那之前，`null` 是唯一
 * 诚实的答案——界面显示"不知道"，而不是一个错的位置。
 */
const workspaceOf = (_state: ProjectState, _run: ProjectRunState): string | null => null;

/** 运行实际使用的 Agent；与 `agents` 里"用户当前选定"的那个不是一回事。 */
const runAgentRef = (agent: SelectedAgent | null | undefined): RunAgentRef | null => {
  if (!agent) return null;
  return {
    agentId: agent.candidateId,
    product: agent.product,
    model: agent.requestedModel ?? null,
  };
};

const verificationOf = (
  run: ProjectRunState,
): VerificationSnapshot | null => {
  if (!run.verification) return null;
  return {
    command: run.verification.command,
    exitCode: run.verification.exitCode,
    stdout: run.verification.stdout,
    stderr: run.verification.stderr,
    attempts: run.verification.attempts,
  };
};

const artifactsOf = (run: ProjectRunState): ArtifactSnapshot[] =>
  (run.artifacts ?? []).map((artifact) => ({
    artifactId: artifact.artifactId,
    nodeId: artifact.nodeId,
    attemptId: artifact.attemptId,
    path: artifact.path,
    sha256: artifact.sha256,
    verified: artifact.verified,
  }));

const listItemOf = (run: ProjectRunState): RunListItem => ({
  runId: run.runId,
  graphId: run.graphId,
  revision: run.revision,
  status: runStatusOf(run.status),
});

/**
 * 视图里的窗格状态到契约状态的映射。
 *
 * `UiPane` 只有五档，契约有七档。多出来的两档（`failed` / `blocked`）必须
 * 在这里产生：把它们映射成 `running` 会让失败的成员显示成"正在运行"，
 * 这是前端指出的阻塞项。视图里没有这两档，所以它们从运行与请求状态推出来。
 */
const paneStatusOf = (
  pane: UiPane,
  run: ProjectRunState | null,
  hasPending: boolean,
): PaneStatus => {
  // 有请求在等：以"等待用户"为准，比视图里的 awaiting_permission 更具体。
  if (hasPending) return "awaiting_user";
  if (pane.status === "awaiting_permission") return "awaiting_permission";
  // 视图里仍是 running，但整个运行已经失败/阻塞：这个窗格不可能还在跑。
  if (run && pane.status === "running") {
    if (run.status === "failed") return "failed";
    if (run.status === "blocked") return "blocked";
  }
  return pane.status;
};

/**
 * 窗格的真实 attemptId / sessionId。
 *
 * 优先取待决请求引用里的值（那是成员会话真正使用的标识）；其次取视图里
 * 待批项的引用；都没有时才退回合成标识。合成标识只是占位——与真实会话
 * 不一致时，窗格 `pendingApprovals[].ref` 校验（必须重复窗格身份）会把整份
 * 快照拒掉：本机真实 OpenCode 单会话运行就是这样失败的。
 */
const paneIdentity = (
  pane: UiPane,
  run: ProjectRunState,
): { attemptId: string; sessionId: string } => {
  const fromRun = run.pendingRequests.find(
    (item) => item.request.nodeId === pane.nodeId,
  )?.request;
  const fromView = pane.pendingApprovals.find(
    (approval) => approval.ref.nodeId === pane.nodeId,
  )?.ref;
  const ref = fromRun ?? fromView;
  return {
    attemptId: ref?.attemptId ?? attemptIdOf(pane.nodeId, run),
    sessionId: ref?.sessionId ?? sessionIdOf(pane.nodeId, run),
  };
};

/**
 * 终端窗格：来源固定为 terminal，没有结构化条目与待批项。
 *
 * 控制器/操作者/屏幕/人工接管状态全部来自宿主记录，读模型不推断终端画面上
 * 的任何文字；能力仍按同一规则（证据 + 节点授权）计算，终端窗格只会拿到
 * observe/stop/revoke（+ 非只读时的 takeover）。
 */
const terminalPanesOf = (
  state: ProjectState,
  run: ProjectRunState,
  records: TerminalPaneRecord[],
  configs: CapabilitySet[],
  authorisations: NodeAuthorisation[],
): PaneSnapshot[] =>
  records.map((record) => {
    const nodeId = record.route.nodeId;
    const authorisation =
      authorisations.find((item) => item.nodeId === nodeId) ??
      unverifiedAuthorisation(nodeId);
    const capabilities = capabilitiesFor({
      config: configOf(configs, authorisation.configId) ?? NO_EVIDENCE,
      auth: authorisation,
      inputEnabled: false,
      source: "terminal",
    });
    const status: PaneStatus = !record.alive
      ? "done"
      : record.manualTakeover
        ? "awaiting_user"
        : "running";
    return {
      paneId: record.paneId,
      runId: run.runId,
      nodeId,
      attemptId: record.route.attemptId,
      sessionId: record.sessionId,
      agentId: record.configId,
      role: record.role,
      product: record.product,
      source: "terminal" as const,
      status,
      attach: record.attach,
      capabilities,
      inputEnabled: false,
      entries: [],
      pendingApprovals: [],
      lastProgressAt: null,
      screen: record.screen,
      manualTakeover: record.manualTakeover,
      operator: record.leasedBy,
    };
  });

/**
 * 终端会话列表：只列已接入（未分离/未停止）且属于选中运行的会话。
 * 宿主里其它运行的终端会话不会混进这份快照；已分离/停止的会话对应的窗格
 * 是 detached，快照不为它声明终端会话。
 */
const terminalSessionsOf = (
  host: TerminalHost,
  state: ProjectState,
  run: ProjectRunState,
  records: TerminalPaneRecord[],
): TerminalSession[] => {
  const paneBySession = new Map(records.map((record) => [record.sessionId, record]));
  return host
    .sessions()
    .filter(
      (session) =>
        session.route.projectId === state.projectId &&
        session.route.runId === run.runId &&
        paneBySession.get(session.sessionId)?.attach !== "detached",
    )
    .map((session) => ({ ...session, route: { ...session.route } }));
};

/**
 * 快照里的接管租约：只保留指向本次列出终端会话的条目（含已释放的）。
 * 其余运行或已经分离/停止的会话的租约不在快照里——契约要求每条租约
 * 引用一个存在的终端会话。
 */
const terminalLeasesOf = (
  host: TerminalHost,
  terminals: TerminalSession[],
): TakeoverLease[] => {
  const ids = new Set(terminals.map((terminal) => terminal.sessionId));
  return host
    .leases()
    .filter((lease) => ids.has(lease.sessionId))
    .map((lease) => ({ ...lease }));
};

const panesOf = (
  state: ProjectState,
  run: ProjectRunState,
  view: ViewState,
  configs: CapabilitySet[],
  authorisations: NodeAuthorisation[],
): PaneSnapshot[] => {
  return view.panes.map((pane) => {
    const pending = run.pendingRequests.filter(
      (item) => item.request.nodeId === pane.nodeId,
    );
    const authorisation =
      authorisations.find((item) => item.nodeId === pane.nodeId) ??
      unverifiedAuthorisation(pane.nodeId);
    const status = paneStatusOf(pane, run, pending.length > 0);
    const identity = paneIdentity(pane, run);
    // 窗格来源由入口的传输方式决定，**不能恒写 structured**：`command`
    // 传输只产出最终结果与服务端拒绝文本，标成结构化会让界面显示一个发不出
    // 消息的输入框。
    //
    // 这里用的是传输方式（配置自己声明的结构事实），不是探测证据。证据不足
    // 时退回 `structured` 是安全的：`capabilitiesFor` 仍会按证据挡住 send /
    // approve，所以标错不会换来不该有的动作。
    const source = paneSourceFor(state, authorisation.configId);
    const capabilities = capabilitiesFor({
      config: configOf(configs, authorisation.configId) ?? NO_EVIDENCE,
      auth: authorisation,
      inputEnabled: pane.inputEnabled,
      source,
    });
    return {
      paneId: pane.id,
      runId: run.runId,
      nodeId: pane.nodeId,
      attemptId: identity.attemptId,
      sessionId: identity.sessionId,
      // 配置标识按 `solo-run` 的同一条规则从选中的 Agent 推出；窗格标题栏
      // 显示的产品名是 `product`，两者不是一回事。
      agentId: configIdFor(state, run, pane.nodeId),
      role: pane.role,
      product: pane.product,
      source,
      status,
      // 结构化窗格没有终端附着这回事。
      attach: "detached" as const,
      capabilities,
      inputEnabled: pane.inputEnabled,
      entries: pane.entries.map((entry) => ({
        id: entry.id,
        kind: entry.kind,
        text: entry.text,
        time: entry.time,
        source: entry.source,
        progress: entry.progress,
      })),
      pendingApprovals: pendingApprovalsOf(pane, run),
      lastProgressAt: pane.lastProgressAt,
      screen: null,
      manualTakeover: false,
      operator: null,
    };
  });
};

/**
 * 窗格上的待批项。
 *
 * 管理区的请求与窗格上的待批项必须是同一批：契约要求"声明了 paneId 的请求
 * 必须嵌在拥有它的窗格里"。两处若不一致，用户会在管理区看到一条请求、在
 * 窗格上却看不到它，于是不知道该在哪里处理。
 *
 * 所以以运行状态里的 `pendingRequests` 为准，而不是视图里的 `pendingApprovals`
 * ——前者是后端登记的事实，后者是渲染时的快照，可能落后。
 */
const pendingApprovalsOf = (
  pane: UiPane,
  run: ProjectRunState,
): PaneSnapshot["pendingApprovals"] => {
  const fromRun = run.pendingRequests.filter(
    (item) => item.request.nodeId === pane.nodeId,
  );
  if (fromRun.length > 0) {
    return fromRun.map((item) => ({
      ref: item.request,
      title: item.text,
      command: item.command ?? null,
      scope: null,
    }));
  }
  // 运行状态里没有（例如视图是上一次运行留下的），退回视图里的待批项。
  return pane.pendingApprovals.map((approval) => ({
    ref: approval.ref,
    title: approval.title,
    command: approval.command ?? null,
    scope: approval.scope ?? null,
  }));
};

const configOf = (
  configs: CapabilitySet[],
  configId: string | undefined,
): CapabilitySet | undefined =>
  configId ? configs.find((item) => item.configId === configId) : undefined;

/**
 * 没有任何证据的配置。
 *
 * 查不到配置时不能"跳过能力计算"——那样会得到一个空数组，与"这个窗格
 * 什么都不能做"看起来一样，但其实我们只是不知道。传一份空证据进去，
 * `capabilitiesFor` 会照常给出 observe / stop / revoke，且不授予任何需要
 * 证据的动作。这正是我们想要的：不知道的事，就不要给。
 */
const NO_EVIDENCE: CapabilitySet = { configId: "", capabilities: {} };

/** 查不到节点授权时的保守默认：只读、不许输入、不许回答、没有审批项。 */
const unverifiedAuthorisation = (nodeId: string): NodeAuthorisation => ({
  nodeId,
  configId: "",
  permissionProfile: "unknown",
  readOnly: true,
  allowMemberInput: false,
  allowAnswer: false,
  allowFileApproval: false,
  approvalOperations: [],
});

/**
 * 尝试与会话标识。
 *
 * 视图里没有尝试编号——它属于运行状态，不属同屏视图。这里按节点编出一个
 * 稳定标识：同一节点的同一运行，每次读到的都一样，跨快照可用。真正的尝试
 * 编号要等运行把 attemptId 写进状态（Task 5 的范围）。
 */
const attemptIdOf = (nodeId: string, run: ProjectRunState): string =>
  run.bindings?.[nodeId]?.attemptId ?? `att_${nodeId}_${run.revision}`;

const sessionIdOf = (nodeId: string, run: ProjectRunState): string =>
  run.bindings?.[nodeId]?.sessionId ?? `sess_${nodeId}_${run.revision}`;

const nodesOf = (
  graph: TaskGraphSnapshot | null,
  run: ProjectRunState,
  panes: PaneSnapshot[],
): NodeSnapshot[] => {
  if (!graph) return [];
  return graph.nodes.map((node) => {
    const nodePanes = panes.filter((pane) => pane.nodeId === node.nodeId);
    return {
      nodeId: node.nodeId,
      title: node.title,
      role: node.role,
      // 优先用运行记下的真实结局：窗格状态把 failed 折成 done、blocked
      // 折成 awaiting_user（`UiPane.status` 只有五档），只看窗格会让失败的
      // 成员显示成"已完成"。没有记录时（运行还没收尾）才退回窗格推断。
      status: nodeResultStatusOf(run, node.nodeId) ?? nodeStatusOf(nodePanes),
      dependsOn: graph.edges
        .filter((edge) => edge.to === node.nodeId && edge.kind === "depends_on")
        .map((edge) => edge.from),
      attemptIds: attemptIdsOf(run, node.nodeId, nodePanes),
      artifactIds: (run.artifacts ?? [])
        .filter((artifact) => artifact.nodeId === node.nodeId)
        .map((artifact) => artifact.artifactId),
      paneIds: nodePanes.map((pane) => pane.paneId),
      readScopes: node.readScopes,
      writeScopes: node.writeScopes,
    };
  });
};

/**
 * 这个节点的尝试编号。
 *
 * 两个来源都要并：窗格自己的 `attemptId`，以及**待决请求引用里的真实
 * `attemptId`**（例如脚本化运行的 `att_scripted_A`）。
 *
 * 只用窗格推出来的合成编号（`att_<node>_<rev>`）不够：没有 `view.json` 的
 * 运行根本没有窗格，而 `attempt.stop` 要按"节点 + 尝试"定位——拿请求引用里
 * 的 `attemptId` 来对，两者必须能对上。
 */
const attemptIdsOf = (
  run: ProjectRunState,
  nodeId: string,
  nodePanes: PaneSnapshot[],
): string[] => {
  const ids = new Set<string>(nodePanes.map((pane) => pane.attemptId));
  for (const item of run.pendingRequests) {
    if (item.request.nodeId === nodeId) ids.add(item.request.attemptId);
  }
  for (const attempt of run.attemptHistory ?? []) {
    if (attempt.nodeId === nodeId) ids.add(attempt.attemptId);
  }
  if (ids.size === 0 && nodePanes.length > 0) ids.add(attemptIdOf(nodeId, run));
  return [...ids];
};

/**
 * 运行记录里这个节点的结局。
 *
 * 把运行层的结果词翻成契约的节点状态。`blocked` 与 `failed` 必须分开：前者
 * 是被权限或边界挡住，后者是尝试失败——界面要显示不同的下一步。
 *
 * 不认识的词返回 undefined（退回窗格推断），而不是硬塞进某个已知状态——
 * 猜错的代价是把"不知道"显示成确定的结论。
 */
const nodeResultStatusOf = (
  run: ProjectRunState,
  nodeId: string,
): NodeSnapshot["status"] | undefined => {
  const recorded = run.nodeResults?.find((item) => item.nodeId === nodeId);
  if (!recorded) return undefined;
  switch (recorded.status) {
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "blocked":
      return "blocked";
    case "paused":
      return "paused";
    case "running":
      return "running";
    default:
      return undefined;
  }
};

const nodeStatusOf = (panes: PaneSnapshot[]): NodeSnapshot["status"] => {
  if (panes.length === 0) return "pending";
  if (panes.some((pane) => pane.status === "running" || pane.status === "awaiting_user" || pane.status === "awaiting_permission")) {
    return "running";
  }
  if (panes.some((pane) => pane.status === "blocked")) return "blocked";
  if (panes.every((pane) => pane.status === "failed")) return "failed";
  if (panes.every((pane) => pane.status === "done")) return "done";
  return "running";
};

/**
 * 节点授权。
 *
 * 只给出**确实有启动配置**的节点：`configId` 是必填且不得为空的字段，
 * 用一个占位串填进去会通过不了校验，也确实没有意义——没有配置就没有
 * 能力证据，也就谈不上"这个节点允许做什么"。缺条目本身就是"不知道"。
 */
/**
 * 节点授权。
 *
 * `configId` 直接从选中的 Agent 推（`configIdFor`），**不再从窗格里找**。
 * 之前从 `panes` 里找，而 `panesOf` 构造窗格时又需要授权——于是调用方只能
 * 传空数组进来，`authorisationsOf` 永远返回 `[]`。后果是每个窗格都落到
 * "未验证、只读"的默认授权：**即使有已验证的能力证据，也永远不会给出
 * send / answer / approve**。
 *
 * 授权依据的是"这个节点这次用哪个配置"，那是运行状态里的事实，不依赖窗格。
 */
const authorisationsOf = (
  state: ProjectState,
  graph: TaskGraphSnapshot | null,
  run: ProjectRunState,
): NodeAuthorisation[] => {
  if (!graph) return [];
  const rawGraph = state.graphs[run.graphId];
  return graph.nodes.flatMap((node) => {
    const rawNode = rawGraph?.nodes.find((item) => item.id === node.nodeId);
    const binding = run.bindings?.[node.nodeId];
    const configId = configIdFor(state, run, node.nodeId);
    if (!configId || configId === "cfg_unknown") return [];
    // 有效只读看节点策略与实际绑定，不是看角色名：single-edit 的节点角色是
    // lead，但配置是 workspace-write 且有写范围，把它投成只读会让合法的文件
    // 审批永远拿不到能力。没有绑定的旧运行才回退到节点策略/角色。
    const policyReadOnly = rawNode
      ? /read-only|readonly|read-with/i.test(rawNode.workspacePolicy ?? "") ||
        /read-only|readonly|read-with/i.test(rawNode.permissionProfile ?? "") ||
        (rawNode.writeScopes ?? []).length === 0
      : isReadOnlyRole(node.role);
    const readOnly = binding?.readOnly ?? policyReadOnly;
    return [
      {
        nodeId: node.nodeId,
        configId,
        permissionProfile:
          binding?.permissionProfile ??
          rawNode?.permissionProfile ??
          (readOnly ? "read-only" : "standard"),
        readOnly,
        allowMemberInput: binding?.allowMemberInput ?? !readOnly,
        allowAnswer: binding?.allowAnswer ?? true,
        // 文件操作审批与命令审批清单分开：single-edit 的节点命令清单为空，
        // 但允许在写范围内申请文件编辑审批。
        allowFileApproval:
          binding?.allowFileApproval ?? rawNode?.allowFileApproval === true,
        // 逐次审批的命令来自**任务图里的节点定义**，不能给空数组：空数组在
        // 契约里表示"这个节点没有需要逐次决定的许可"，`capabilitiesFor`
        // 据此不授予 approve。恒给空数组等于把这一档能力永久关掉。
        approvalOperations: binding?.approvalOperations ?? [
          ...(rawNode?.approvalOperations ?? []),
        ],
      },
    ];
  });
};

/**
 * 补齐窗格引用到的配置条目。
 *
 * 契约要求"有窗格 → 有节点授权 → 授权引用一个真实存在的配置"。窗格出现在
 * 视图里，说明那次运行确实启动过会话，也就确实有配置。调用方没给证据时，
 * 读模型补一条**没有能力证据**的条目：它让引用成立，但 `capabilitiesFor`
 * 查不到任何 verified 证据，因此只给 observe / stop / revoke——不授予 send、
 * answer、approve、takeover、retry。宁可少给，不给按下去没反应的动作。
 */
const configsWithEvidence = (
  input: SnapshotInput,
  selected: ProjectRunState | null,
  terminalRecords: TerminalPaneRecord[] = [],
): CapabilitySet[] => {
  const known = new Map(input.configs.map((item) => [item.configId, item]));
  const view = input.view;
  if (!selected) return [...known.values()];
  const state = input.state;
  for (const pane of view?.panes ?? []) {
    const configId = configIdFor(state, selected, pane.nodeId);
    if (known.has(configId)) continue;
    known.set(configId, { configId, capabilities: {} });
  }
  for (const record of terminalRecords) {
    if (known.has(record.configId)) continue;
    known.set(record.configId, { configId: record.configId, capabilities: {} });
  }
  return [...known.values()];
};

/** 只读角色；与 `graph-team.ts` 用同一份判断，避免两处不一致。 */
const isReadOnlyRole = (role: string): boolean =>
  role === "lead" || role === "analysis" || role === "verification";

/**
 * 窗格来源：由产生它的入口传输方式决定。
 *
 * - `acp` / `app-server`：双向通道，能收能发 → `structured`
 * - `command`：只给最终结果 → `result-only`
 * - 查不到入口时退回 `structured`（见调用处的说明：能力仍由证据把关）
 */
const paneSourceFor = (
  state: ProjectState,
  configId: string,
): PaneSnapshot["source"] => {
  // 配置编号的规则与 `solo-run.ts` 造 `LaunchConfig` 时一致：`cfg_<candidateId>`。
  const agent =
    configId === `cfg_${state.agent?.candidateId}`
      ? state.agent
      : configId === `cfg_${state.leadAgent?.candidateId}`
        ? state.leadAgent
        : null;
  if (!agent) return "structured";
  return agent.transport === "command" ? "result-only" : "structured";
};

/**
 * 某个节点本次运行用的配置标识。
 *
 * 规则与 `solo-run.ts` 造 `LaunchConfig` 时相同：`cfg_${candidateId}`。
 * 只读角色（lead / analysis / verification）用 Lead 的配置，其余用成员的——
 * 与 `graph-team.ts` 选 agent 的判断一致。没有选中 Agent 时用一个明确说
 * "未知"的标识，而不是编一个看起来像配置的字符串。
 */
const configIdFor = (
  state: ProjectState,
  run: ProjectRunState,
  nodeId: string,
): string => {
  const bound = run.bindings?.[nodeId]?.configId;
  if (bound) return bound;
  // 回退（旧运行没有 bindings）：按本次运行的图找节点角色，不能取第一张图。
  const graph = state.graphs[run.graphId];
  const role = graph?.nodes.find((node) => node.id === nodeId)?.role;
  const agent =
    role && isReadOnlyRole(role) ? state.leadAgent ?? state.agent : state.agent;
  return agent ? `cfg_${agent.candidateId}` : "cfg_unknown";
};

/**
 * 窗格对应的会话。
 *
 * 非终端窗格必须引用一个真实存在的会话（校验器会拒），所以窗格与会话是
 * 成对出现的：有几个结构化窗格就有几个会话。`connectionEpoch` 从 1 起算，
 * 与 `solo-run` 建立会话时的初值一致。
 */
const sessionsOf = (
  state: ProjectState,
  run: ProjectRunState,
  panes: PaneSnapshot[],
  terminals: TerminalSession[] = [],
  terminalRecords: TerminalPaneRecord[] = [],
): SessionSnapshot[] => {
  const byId = new Map<string, SessionSnapshot>();
  const recordBySession = new Map(
    terminalRecords.map((record) => [record.sessionId, record]),
  );
  for (const terminal of terminals) {
    const record = recordBySession.get(terminal.sessionId);
    byId.set(terminal.sessionId, {
      sessionId: terminal.sessionId,
      route: { ...terminal.route },
      configId: terminal.configId,
      agentId: terminal.configId,
      role: record?.role ?? "terminal",
      source: "terminal",
      connectionEpoch: 1,
      state: record && !record.alive ? "closed" : "running",
      inputEnabled: false,
    });
  }
  for (const pane of panes) {
    if (pane.source !== "structured" && pane.source !== "result-only") continue;
    byId.set(pane.sessionId, {
      sessionId: pane.sessionId,
      route: {
        projectId: state.projectId,
        runId: run.runId,
        revision: run.revision,
        nodeId: pane.nodeId,
        attemptId: pane.attemptId,
        sessionId: pane.sessionId,
      },
      configId: pane.agentId,
      agentId: pane.agentId,
      role: pane.role,
      source: pane.source,
      connectionEpoch: 1,
      state: sessionStateOf(pane.status),
      inputEnabled: pane.inputEnabled,
    });
  }
  // 待决请求引用的会话也必须存在，哪怕这次运行还没写过 view.json。
  //
  // 合成运行（单节点 `task run`）根本不建 `runs/<runId>/` 目录，于是没有
  // 窗格、`panes` 为空。但请求是从运行状态给出的——用户看得见一条待办，
  // 点批准却被 `ERR_UNKNOWN_SESSION` 拒，因为快照里没有那个会话。这正是
  // 之前 paneId 缺陷的同一形态：看得见却批不了。
  //
  // 请求引用本身带着 sessionId / connectionEpoch / 完整路由，足够补一条会话。
  for (const item of run.pendingRequests) {
    const ref = item.request;
    if (byId.has(ref.sessionId)) continue;
    const configId = configIdFor(state, run, ref.nodeId);
    byId.set(ref.sessionId, {
      sessionId: ref.sessionId,
      route: {
        projectId: state.projectId,
        runId: run.runId,
        revision: ref.revision,
        nodeId: ref.nodeId,
        attemptId: ref.attemptId,
        sessionId: ref.sessionId,
      },
      configId,
      agentId: configId,
      role: roleOfNode(state, run, ref.nodeId),
      source: "structured",
      // 用引用自己的代次：校验器要求它等于会话当前代次，重连后的旧请求不得复活。
      connectionEpoch: ref.connectionEpoch,
      // 它有一条待决请求，所以状态是等待用户。
      state: "waiting",
      inputEnabled: false,
    });
  }
  return [...byId.values()];
};

/** 节点在任务图里的角色；查不到时给一个明确的占位而不是空串。 */
const roleOfNode = (
  state: ProjectState,
  run: ProjectRunState,
  nodeId: string,
): string =>
  state.graphs[run.graphId]?.nodes.find((node) => node.id === nodeId)?.role ??
  "unknown";

const sessionStateOf = (status: PaneStatus): SessionSnapshot["state"] => {
  switch (status) {
    case "running":
      return "running";
    case "waiting":
    case "awaiting_user":
    case "awaiting_permission":
      return "waiting";
    case "done":
    case "failed":
    case "blocked":
      return "closed";
  }
};

/**
 * 选中运行的待处理请求。
 *
 * `paneId` 只在那个窗格**确实出现在快照里**时才声明。契约要求"声明了
 * paneId 的请求必须引用一个存在的窗格"，而运行刚启动时节点还没写视图文件
 * ——这时按 `pane_${nodeId}` 硬算出一个 id，会让整份快照被前端拒绝，用户
 * 连任务图都打不开。
 *
 * 声明 null 是诚实的：这条请求此刻没有可归属的窗格，界面在管理区显示它
 * 就够，不必假装它挂在某个窗格上。
 */
const requestsOf = (
  run: ProjectRunState,
  panes: PaneSnapshot[],
): RequestSnapshot[] => {
  // 按 nodeId 找实际窗格。窗格 id 不总是 `pane_${nodeId}`——单会话运行的
  // 窗格叫 `pane_lead`，而它的 nodeId 是图节点 id（如 `edit`）。按
  // `pane_${nodeId}` 硬算会得出 null，与窗格上已嵌入的待批项矛盾，整份快照
  // 被校验器拒绝（"request is embedded in a pane but listed with paneId null"）。
  const byNode = new Map(panes.map((pane) => [pane.nodeId, pane.paneId]));
  return run.pendingRequests.map((item) => ({
    request: item.request,
    paneId: item.request.nodeId ? byNode.get(item.request.nodeId) ?? null : null,
    kind: item.request.kind,
    text: item.text,
    command: item.command ?? null,
    scope: null,
    status: "pending",
  }));
};

/**
 * 交付状态。
 *
 * `pending` 必须等于 `items` 里 ready 的条数——校验器会核对。所以这里不用
 * 状态文件里的 `pending` 计数，而是从清单数出来：两者若不一致，说明状态
 * 文件与预览文件已经分叉，此时以清单为准（清单才是用户要批准的东西）。
 */
const deliveryOf = (
  run: ProjectRunState,
  items: DeliverySnapshot["items"],
): DeliverySnapshot | null => {
  if (!run.delivery) return null;
  const ready = items.filter((item) => item.status === "ready").length;
  return {
    status: run.delivery.status,
    pending: ready,
    deletions: run.delivery.deletions,
    ...(run.delivery.detail ? { detail: run.delivery.detail } : {}),
    items,
  };
};

/**
 * 读交付预览的逐项清单。
 *
 * 预览文件读不出来时返回空清单，并让 `pending` 随之变成 0——这会让界面
 * 显示"没有待写回的文件"，而真实情况是"预览文件读不出来"。为了不把这两种
 * 情况混为一谈，调用方应当在读不到时保留运行状态里的 `pending` 并把状态
 * 说清楚；读模型这里选择"以能读到的为准"，因为声称有 N 个文件待写回、
 * 却拿不出是哪 N 个，比说"没有"更误导。
 */
export async function readDeliveryItems(
  run: ProjectRunState,
): Promise<DeliverySnapshot["items"]> {
  if (!run.delivery?.previewPath) return [];
  // 已写入/已拒绝的交付不再有待写回项：preview.json 里的 status 是预览时
  // 的快照，不会随写回更新。继续按 preview 的 ready 项计数，会让快照出现
  // `status: "applied"` 同时 `pending: 1`——界面就会显示"已写回、待应用 1 项"。
  if (run.delivery.status === "applied" || run.delivery.status === "denied") {
    return [];
  }
  try {
    const preview = JSON.parse(
      await readFile(run.delivery.previewPath, "utf8"),
    ) as {
      items?: Array<{ relativePath?: string; mode?: string; status?: string }>;
    };
    return (preview.items ?? []).flatMap((item) => {
      if (!item.relativePath) return [];
      if (item.status !== "ready" && item.status !== "conflict") return [];
      return [
        {
          path: item.relativePath,
          // 预览里逐项记着 create 还是 replace，照抄即可，不按"看起来像新文件"猜。
          mode: item.mode === "replace" ? ("replace" as const) : ("create" as const),
          status: item.status,
        },
      ];
    });
  } catch {
    return [];
  }
}
