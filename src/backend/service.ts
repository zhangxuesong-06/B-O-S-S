/**
 * 后端应用服务（前后端架构 Task 2）。
 *
 * 这里是**唯一**接收 `BackendCommand` 的地方。它做三件事，顺序固定：
 *
 * 1. 去重与校验交给 `executeCommand`（契约层，纯函数）；
 * 2. 把校验通过的命令派发到对应的领域模块（`src/cli/*`、`src/app/*`、
 *    `src/workspace/*`）；
 * 3. 把结果如实写进回执——成功、失败、还是"这个后端还没有实现"，都要说清。
 *
 * 领域模块保持原有身份：它们不知道"命令"或"信封"的存在，只接受各自既有的
 * 参数。这也是为什么本文件里没有一行业务逻辑——它只做翻译。
 *
 * ## 一条命令的两种失败
 *
 * - **拒绝**（`status: "rejected"`）：命令本身不成立——引用过期、参数越界、
 *   没有权限。`executeCommand` 已经处理，这里不再执行任何副作用。
 * - **失败**（`status: "failed"`）：命令成立，但执行时出错（磁盘、进程、
 *   外部工具）。领域模块抛的异常在这里转成回执，而不是继续往上抛——客户端
 *   拿到异常只会记成 `unknown`，用户就看不到原因了。
 */

import path from "node:path";

import type {
  BackendCommandName,
  BackendEvent,
  BackendSnapshot,
  Candidate,
  CapabilitySet,
  LaunchConfig,
  RequestRef,
  RuntimePort,
  SnapshotQuery,
} from "../core/contracts.js";
import { requestKey } from "../core/validate.js";
import type { ProjectRunState, ProjectState } from "../cli/settings.js";
import {
  dataDirFor,
  loadProjectState,
  rememberWorkspace,
  saveProjectState,
} from "../cli/settings.js";
import {
  answerRun,
  artifactPreview,
  confirmTask,
  createTask,
  decideRun,
  deliverRun,
  preflightRun,
  rerunVerification,
  runTask,
  updateTask,
} from "../cli/tasks.js";
import { addManualAgent, importPreferences, writePreferences } from "../cli/preferences.js";
import { agentFromChoice, selectAgent } from "../cli/agents.js";
import { initWorkspace } from "../cli/workspace.js";
import { auditReleasePackage } from "../cli/release.js";
import {
  CommandReceiptLedger,
  executeCommand,
  type CheckedCommand,
  type CommandContext,
  type CommandReceipt,
} from "./contracts.js";
import { TERMINAL_COMMANDS, unavailableWithoutTerminalHost } from "./commands.js";
import {
  EventLog,
  EventStream,
  paneEvent,
  requestEvent,
  runEvent,
  terminalEvent,
  type PendingEvent,
} from "./event-stream.js";
import { buildSnapshot, readDeliveryItems, readRunView } from "./read-model.js";
import { ReceiptStore } from "./receipt-store.js";
import { processAlive, reconcileRuns } from "./recovery.js";
import { loadCapabilityAssessments } from "./capability-evidence.js";
import type { LeadPlanner } from "../planning/graph.js";
import type { LiveMemberControl } from "../app/solo-run.js";
import type { TerminalHost, TerminalPaneRecord } from "../terminal/contracts.js";
import type { ViewState } from "../ui/transcript.js";
import { ConPtyTerminalHost } from "../terminal/host.js";
import { PosixTerminalHost } from "../terminal/pty.js";

/** 一次派发的结果：给客户端的可见数据，写进回执的 `result`。 */
export interface DispatchResult {
  result: Record<string, unknown> | null;
  detail: string | null;
}

/**
 * 服务依赖的外部能力。
 *
 * 默认值让服务在 CLI 里能直接跑；测试可以替换它们而不碰磁盘。终端宿主
 * （Task 7）通过 `ServiceOptions.terminalHost` 注入；`createService()` 默认
 * 装配 ConPTY 宿主，直接构造服务且不给宿主时 `terminal.*` 如实返回不可用。
 */
export interface ServiceDeps {
  /** 读取当前项目状态。 */
  loadState: (root: string, dataDir?: string) => Promise<ProjectState>;
  /** 写回项目状态。 */
  saveState: (state: ProjectState) => Promise<void>;
  /**
   * 当前快照；派发前的校验依据，也是客户端连上来时先要的那份。
   *
   * `query.runId` 只看某一次运行——客户端切换运行靠它；不填时取最近一次。
   */
  snapshot: (query?: SnapshotQuery) => Promise<BackendSnapshot>;
  /** 时钟；测试用来固定时间。 */
  now: () => string;
}

const defaultDeps = (): ServiceDeps => ({
  loadState: loadProjectState,
  saveState: saveProjectState,
  snapshot: () => {
    throw new Error(
      "no snapshot source configured; pass `snapshot` or use createService()",
    );
  },
  now: () => new Date().toISOString(),
});

/**
 * 用读模型给服务提供快照。
 *
 * 服务与读模型分开是为了可测：服务的测试只需一份内存快照，不必搭项目
 * 目录；而真实运行时快照来自状态文件与视图文件。这个函数是两者的接缝。
 *
 * `revision` 每次读都加一：客户端用它做 `expectedRevision` 检查，如果两次
 * 读快照拿到同一个修订号，客户端的"我看到的是最新的"判断就失效了。
 */
export const snapshotSource =
  (options: {
    root: string;
    dataDir?: string;
    loadState?: ServiceDeps["loadState"];
    /** 重启对账写回时用；缺省用 saveProjectState。 */
    saveState?: ServiceDeps["saveState"];
    now?: () => string;
    /** 已包含的最后事件序号；由事件流提供。 */
    lastSeq?: () => number;
    /** 配置与能力证据；由探测提供。 */
    configs?: () => Promise<import("../core/contracts.js").CapabilitySet[]>;
    /** 终端宿主（Task 7）；给出时选中运行的终端窗格并入快照。 */
    terminalHost?: TerminalHost;
    /** 运行是否由本服务实例持有控制句柄（B5/F4）。 */
    canControlRun?: (run: ProjectRunState) => boolean;
  }) => {
  // 修订号按快照源各自计数：两个服务实例共享一个计数器会让双方的
  // expectedRevision 互相干扰。
  let revision = 0;
  return async (
    query?: SnapshotQuery,
  ): Promise<import("../core/contracts.js").BackendSnapshot> => {
    const load = options.loadState ?? loadProjectState;
    const save = options.saveState ?? saveProjectState;
    const now = options.now ?? (() => new Date().toISOString());
    const state = await load(options.root, options.dataDir);
    // 重启对账：属主进程已经不在的未收尾运行标为中断（Task 9）。改了就
    // 写回——否则下一次读到的还是"运行中"。属主活着的运行不动，所以
    // 另一个客户端进程在运行中取快照不会把运行标死。
    const reconciled = reconcileRuns(state, { now: now() });
    if (reconciled.changed) await save(state);
    // 查询指定了运行就用它；否则取最近的一次。没有运行就没有窗格。
    const runs = Object.values(state.runs);
    const latest = query?.runId
      ? state.runs[query.runId] ?? null
      : runs.reduce<typeof runs[number] | null>(
          (best, item) => (best === null || item.createdAt >= best.createdAt ? item : best),
          null,
        );
    const view = latest ? await readRunView(latest) : null;
    const deliveryItems = latest ? await readDeliveryItems(latest) : [];
    // 能力证据默认从数据目录加载并重评估（P0-2）：调用方注入 `configs` 时
    // 以注入为准（测试/探针）；否则用真实运行现场记录的能力证据。
    const configs = options.configs
      ? await options.configs()
      : await loadCapabilityAssessments(state);
    revision += 1;
    return buildSnapshot({
      state,
      // 点名未知运行时要原样传下去，让读模型给出 `run: null`；若省略就
      // 会退回"最近一次运行"，把另一次运行的数据当成被查询的那次返回。
      ...(query?.runId
        ? { runId: query.runId }
        : latest
          ? { runId: latest.runId }
          : {}),
      ...(query?.graphId ? { graphId: query.graphId } : {}),
      view,
      configs,
      deliveryItems,
      ...(options.terminalHost ? { terminalHost: options.terminalHost } : {}),
      ...(options.canControlRun ? { canControlRun: options.canControlRun } : {}),
      lastSeq: options.lastSeq?.() ?? 0,
      revision,
      now,
    });
  };
};

export interface ServiceOptions extends Partial<ServiceDeps> {
  /** 项目根目录；命令里不带路径时用它。 */
  root: string;
  /** 该项目状态的保存目录。 */
  dataDir?: string;
  /**
   * 事件流。
   *
   * 给出时，运行期间的节点状态变化与待批请求会作为事件推进去；不给出时
   * 服务仍然工作，只是客户端只能靠重取快照看到变化。
   */
  events?: EventStream;
  /**
   * 终端宿主（Task 7）。
   *
   * 给出时 `terminal.*` 命令真正作用在宿主会话上，接管租约参与命令校验，
   * 快照由 `snapshotSource` 并入终端窗格；不给出时终端命令如实返回
   * `ERR_TERMINAL_UNAVAILABLE`，不伪装成功。
   */
  terminalHost?: TerminalHost;
  /**
   * 测试/集成注入的运行端口工厂；生产不传，`run.start` 按 Agent 配置
   * 实际创建 ACP / app-server / command 端口。
   */
  runPortFactory?: (config: LaunchConfig) => RuntimePort;
  /** 测试注入的候选发现（缺省走真实 `discoverAgents()`）。 */
  discoverCandidates?: () => Promise<Candidate[]>;
  /** 测试注入的许可往返探测；与 `RunTaskOptions.permissionProbe` 同义。 */
  permissionProbe?: import("../cli/tasks.js").RunTaskOptions["permissionProbe"];
  /** 测试注入的写边界探测；与 `RunTaskOptions.scopeProbe` 同义。 */
  scopeProbe?: import("../cli/tasks.js").RunTaskOptions["scopeProbe"];
  /** 能力评估；缺省从项目数据目录读取能力证据。 */
  configs?: () => Promise<CapabilitySet[]>;
  /** 测试/集成注入的 Lead 动态规划器（P1）。 */
  planner?: LeadPlanner;
}

/**
 * 后端应用服务。
 *
 * 一次进程一个实例：命令账本（去重）与项目状态都挂在实例上。多个客户端
 * 连同一个实例，共享同一份账本——这正是"同一 commandId 重放不产生第二次
 * 副作用"能成立的前提。
 */
export class BackendService {
  readonly #deps: ServiceDeps;
  readonly #root: string;
  readonly #dataDir: string | undefined;
  readonly #ledger: CommandReceiptLedger;
  /** 回执落盘；没有保存目录时为 null（注入式测试只在内存里记账）。 */
  readonly #receipts: ReceiptStore | null;
  readonly #events: EventStream | undefined;
  readonly #terminalHost: TerminalHost | undefined;
  /** 原生适配器会话 → 受管原生 TUI 终端会话（内存；不把凭据写进状态）。 */
  readonly #nativeTerminals = new Map<string, string>();
  readonly #runPortFactory: ServiceOptions["runPortFactory"];
  readonly #discoverCandidates: ServiceOptions["discoverCandidates"];
  readonly #permissionProbe: ServiceOptions["permissionProbe"];
  readonly #scopeProbe: ServiceOptions["scopeProbe"];
  readonly #configs: ServiceOptions["configs"];
  readonly #planner: ServiceOptions["planner"];
  /**
   * 本通道实际启动过、且事件会持续推给订阅者的运行编号。
   *
   * `streams(runId)` 只看 `#events` 存在与否会在独立观察者那里说谎：它
   * 没有发起运行的进程的事件连接，指定一个别处启动的运行也应返回 false，
   * 让客户端退回快照轮询。
   */
  #eventRuns = new Set<string>();
  /** 本实例实际启动且仍在收尾前、持有 copy 控制句柄的运行。 */
  #ownedRuns = new Set<string>();
  /** 每个运行已发布过的窗格：paneId → 状态和已发过的条目 id。 */
  #paneState = new Map<
    string,
    Map<string, { status: string; entries: Set<string> }>
  >();
  /** 每个运行已发过 `request.created` 的待决请求：requestKey → 引用与窗格。 */
  #pendingState = new Map<string, Map<string, { ref: RequestRef; paneId: string }>>();
  /** 已通过命令决定、接下来只差发布 `request.decided` 的请求键。 */
  #decidedRequests = new Set<string>();
  /** 派发是串行的：同一时刻只执行一条命令，避免两个决定交错写状态文件。 */
  #queue: Promise<unknown> = Promise.resolve();
  /**
   * 在后台跑着的运行。
   *
   * `run.start` 不再等整个运行结束，所以必须有人持有这些 promise：不持有
   * 会让后台失败变成未处理的 rejection（直接杀进程），也无法在关闭时等它们
   * 收尾。
   */
  #background = new Set<Promise<unknown>>();
  /**
   * "运行:节点" → 它的中止控制器。
   *
   * **必须带上运行编号。** 只按 `nodeId` 索引时，两个运行若有同名节点
   * （`impl` 是模板里最常见的名字），停止 B 的 `impl` 会中止 A 的 `impl`
   * ——用户停了一个节点，另一个运行里的同名节点也死了。节点串行执行，
   * 所以同一个键上任一时刻最多一个条目；节点结束立刻删除。
   */
  #aborts = new Map<string, AbortController>();
  /** 活跃成员会话控制句柄：runId:nodeId:attemptId → 句柄。 */
  #memberControls = new Map<string, LiveMemberControl>();

  #memberKey(runId: string, nodeId: string, attemptId: string): string {
    return `${runId}:${nodeId}:${attemptId}`;
  }

  #requireLiveMember(runId: string, nodeId: string, attemptId: string): LiveMemberControl {
    const control = this.#memberControls.get(this.#memberKey(runId, nodeId, attemptId));
    if (!control) {
      throw new Error(
        `no live member session for node ${nodeId} attempt ${attemptId} in run ${runId}`,
      );
    }
    return control;
  }

  #clearRunMemberControls(runId: string): void {
    for (const key of [...this.#memberControls.keys()]) {
      if (key.startsWith(`${runId}:`)) this.#memberControls.delete(key);
    }
  }

  constructor(options: ServiceOptions) {
    this.#deps = { ...defaultDeps(), ...stripUndefined(options) };
    this.#root = options.root;
    this.#dataDir = options.dataDir;
    // 有保存目录时回执落盘：重启后同一个 commandId 的重放仍返回原回执，
    // 不会再执行第二次（Task 9）。没有 dataDir 的注入式服务只在内存里记账。
    this.#receipts = this.#dataDir ? new ReceiptStore(this.#dataDir) : null;
    const restored = this.#receipts ? this.#receipts.load() : [];
    const fingerprints: Record<string, string> = {};
    for (const entry of restored) {
      if (entry.fingerprint !== null) {
        fingerprints[entry.receipt.commandId] = entry.fingerprint;
      }
    }
    this.#ledger = new CommandReceiptLedger({
      now: this.#deps.now,
      state: { receipts: restored.map((entry) => entry.receipt), fingerprints },
    });
    // 上一个进程留下的 accepted 回执：命令被受理了，但没等到结束。
    // 属主进程还活着 → 是另一个进程正在执行它，原样保留；否则结果未知，
    // 标成 failed + ERR_RECEIPT_INTERRUPTED——重放它不会重新执行，客户端
    // 要重试必须换一个新的 commandId。
    for (const entry of restored) {
      if (entry.receipt.status !== "accepted" || entry.receipt.completedAt !== null) continue;
      const owner = entry.ownerPid;
      if (owner !== null && owner !== process.pid && processAlive(owner)) continue;
      const settled = this.#ledger.settle(
        entry.receipt.commandId,
        "failed",
        "the backend process exited before this command finished; its outcome is unknown",
        "ERR_RECEIPT_INTERRUPTED",
      );
      this.#receipts?.save(settled, this.#ledger.fingerprint(entry.receipt.commandId));
    }
    this.#events = options.events;
    this.#terminalHost = options.terminalHost;
    this.#runPortFactory = options.runPortFactory;
    this.#discoverCandidates = options.discoverCandidates;
    this.#permissionProbe = options.permissionProbe;
    this.#scopeProbe = options.scopeProbe;
    this.#configs = options.configs;
    this.#planner = options.planner;
  }

  /** 把一条已登记的回执写盘（没有保存目录时什么也不做）。 */
  #persist(receipt: CommandReceipt): void {
    this.#receipts?.save(receipt, this.#ledger.fingerprint(receipt.commandId));
  }

  /** 事件流；没有配置时为 undefined。 */
  get events(): EventStream | undefined {
    return this.#events;
  }

  /** 终端宿主；没有配置时为 undefined。 */
  get terminalHost(): TerminalHost | undefined {
    return this.#terminalHost;
  }

  /** 终端命令需要宿主；没有时如实失败，不假装执行。 */
  #requireTerminalHost(): TerminalHost {
    if (!this.#terminalHost) {
      throw new Error("terminal host is not available in this service");
    }
    return this.#terminalHost;
  }

  /** 按运行与窗格找到终端宿主记录；找不到说明命令指向的窗格已不在宿主里。 */
  #terminalRecord(
    host: TerminalHost,
    runId: string,
    paneId: string,
  ): TerminalPaneRecord {
    const record = host
      .panes()
      .find((item) => item.paneId === paneId && item.route.runId === runId);
    if (!record) throw new Error(`no terminal pane ${paneId} in run ${runId}`);
    return record;
  }

  #emitEvents(events: PendingEvent[]): void {
    for (const event of events) this.#events?.appendOne(event);
  }

  /** 当前全部回执，供客户端重连后补齐。 */
  receipts(): CommandReceipt[] {
    return this.#ledger.list();
  }

  /**
   * 当前快照。
   *
   * 客户端连上来时先要这一份，再从它的 `lastSeq` 之后订阅事件。命令的
   * `expectedRevision` 也与这里给出的 `revision` 比对。
   */
  snapshot(query?: SnapshotQuery): Promise<BackendSnapshot> {
    return this.#deps.snapshot(query);
  }

  /**
   * 等所有后台运行收尾。
   *
   * 关闭服务时调用；测试也用它确认后台运行真的结束了，而不是靠 sleep 猜。
   */
  async drain(): Promise<void> {
    // 后台运行可能再派生新的后台运行，所以循环到空为止。
    while (this.#background.size > 0) {
      await Promise.allSettled([...this.#background]);
    }
  }

  /**
   * 订阅事件。
   *
   * 与前端 `BackendTransport.subscribe(afterSeq, runId?)` 对齐：先补齐
   * `afterSeq` 之后已有的，再推新的；给了 `runId` 就只发那次运行的。
   *
   * 没有配置事件流时返回一个立即结束的流——客户端据此知道"这个后端不提供
   * 增量事件"，退回轮询快照，而不是挂在一个永远不会来的事件上。
   */
  subscribe(afterSeq: number, runId?: string): AsyncIterable<BackendEvent> {
    if (!this.#events) {
      return {
        async *[Symbol.asyncIterator]() {
          return;
        },
      };
    }
    return this.#events.subscribe(afterSeq, runId);
  }

  /** 本实例是否持有这次运行的控制句柄（B5/F4 快照 ownerReachable 用）。 */
  controlsRun(runId: string): boolean {
    return this.#ownedRuns.has(runId);
  }

  /**
   * 能否提供增量事件；`false` 时客户端应退回轮询。
   *
   * 未指定运行时报告"本进程有事件通道"。指定运行时只有在本次运行确实
   * 在本通道启动过（事件会继续推给订阅者）时才返回 true——独立观察进程
   * 没有发起运行的进程的事件连接，必须如实返回 false 并靠快照跟随。
   */
  streams(runId?: string): boolean {
    if (!this.#events) return false;
    if (runId === undefined) return true;
    return this.#eventRuns.has(runId);
  }

  /** 当前可用的能力评估；读取失败时退回空数组（不阻断事件发布）。 */
  async #paneConfigs(state: ProjectState): Promise<CapabilitySet[]> {
    try {
      return this.#configs ? await this.#configs() : await loadCapabilityAssessments(state);
    } catch {
      return [];
    }
  }

  /**
   * 按运行视图发布窗格差量事件（B4）。
   *
   * 视图每一帧都由串行写入器落盘；这里把新帧与上一次发布过的窗格状态比较，
   * 只在窗格第一次出现（pane.joined，带完整 PaneSnapshot）、条目新增
   * （pane.entry）或状态变化（pane.status）时发事件，不重复发送整段历史。
   * 发出去之前用读模型构造 PaneSnapshot，保证事件和快照看到的是同一个
   * 对象（状态、能力、绑定一致），而不是手抄一份字段。
   */
  #emitPaneDiff(
    projectId: string,
    runId: string,
    state: ProjectState,
    view: ViewState,
    configs: CapabilitySet[],
  ): void {
    if (!this.#events) return;
    const run = state.runs[runId];
    if (!run) return;
    const snapshot = buildSnapshot({
      state,
      runId,
      view,
      configs,
      now: this.#deps.now,
      ...(this.#events ? { lastSeq: this.#events.lastSeq } : {}),
    });
    let tracked = this.#paneState.get(runId);
    if (!tracked) {
      tracked = new Map();
      this.#paneState.set(runId, tracked);
    }
    const routeFor = (pane: BackendSnapshot["panes"][number]) => ({
      projectId,
      runId,
      revision: run.revision ?? 1,
      nodeId: pane.nodeId,
      attemptId: pane.attemptId,
      sessionId: pane.sessionId,
    });
    for (const pane of snapshot.panes) {
      const route = routeFor(pane);
      const prior = tracked.get(pane.paneId);
      if (!prior) {
        const entryIds = new Set(pane.entries.map((entry) => entry.id));
        tracked.set(pane.paneId, { status: pane.status, entries: entryIds });
        this.#events.appendOne(
          paneEvent("pane.joined", route, pane.paneId, { pane }, { source: pane.source }),
        );
        continue;
      }
      if (prior.status !== pane.status) {
        prior.status = pane.status;
        this.#events.appendOne(
          paneEvent("pane.status", route, pane.paneId, { status: pane.status }, { source: pane.source }),
        );
      }
      for (const entry of pane.entries) {
        if (prior.entries.has(entry.id)) continue;
        prior.entries.add(entry.id);
        this.#events.appendOne(
          paneEvent("pane.entry", route, pane.paneId, { entry }, { source: pane.source }),
        );
      }
    }
  }

  /**
   * 按待决请求列表发布新增/关闭差量（B4）。
   *
   * 新增键发 `request.created`；从列表消失的旧键若不是刚刚由命令决定
   * （已发 `request.decided`），发 `request.closed` 说明它已不再待决。
   * `decided` 由决定命令自己发出并登记，避免同一请求同时出现 decided 和
   * closed 两种终结事件。
   */
  #emitPendingDiff(
    projectId: string,
    runId: string,
    state: ProjectState,
    pending: readonly { request: RequestRef; text?: string; command?: string | null }[],
  ): void {
    if (!this.#events) return;
    const run = state.runs[runId];
    const previous = this.#pendingState.get(runId) ?? new Map<string, { ref: RequestRef; paneId: string }>();
    const current = new Map<string, { ref: RequestRef; paneId: string }>();
    for (const item of pending) {
      const key = requestKey(item.request);
      if (current.has(key)) continue;
      const paneId =
        run?.bindings?.[item.request.nodeId]?.paneId ??
        previous.get(key)?.paneId ??
        `pane_${item.request.nodeId}`;
      current.set(key, { ref: item.request, paneId });
      if (!previous.has(key)) {
        this.#events.appendOne(
          requestEvent(
            "request.created",
            item.request,
            {
              kind: item.request.kind,
              text: item.text ?? "",
              command: item.command ?? null,
            },
            { paneId },
          ),
        );
      }
    }
    for (const [key, prior] of previous) {
      if (current.has(key)) continue;
      if (this.#decidedRequests.has(key)) {
        this.#decidedRequests.delete(key);
        continue;
      }
      this.#events.appendOne(
        requestEvent(
          "request.closed",
          prior.ref,
          { reason: "request is no longer pending" },
          { paneId: prior.paneId, origin: "scheduler" },
        ),
      );
    }
    this.#pendingState.set(runId, current);
  }

  /** 决定命令成功后发布 request.decided（按原请求引用）。 */
  #emitRequestDecided(
    projectId: string,
    runId: string,
    state: ProjectState,
    ref: RequestRef,
    decision: "approve" | "deny" | "answer",
    extra: Record<string, unknown> = {},
  ): void {
    if (!this.#events) return;
    const run = state.runs[runId];
    const paneId =
      run?.bindings?.[ref.nodeId]?.paneId ?? `pane_${ref.nodeId}`;
    this.#decidedRequests.add(requestKey(ref));
    this.#events.appendOne(
      requestEvent(
        "request.decided",
        ref,
        { decision, ...extra },
        { paneId, origin: "user" },
      ),
    );
  }

  /**
   * 关闭服务。
   *
   * 等后台运行收尾再返回，避免进程退出时把正在写状态的运行截断。前端
   * `BackendTransport.close()` 是同步签名，所以这里不要求调用方 await——
   * 真正的等待由 `drain()` 提供。
   */
  close(): void {
    void this.drain();
  }

  /** 某张图最近一次运行的编号；回调里拿不到 runId 时用。 */
  #runIdOf(state: ProjectState, graphId: string): string {
    const runs = Object.values(state.runs).filter((run) => run.graphId === graphId);
    return runs.reduce<string>(
      (best, item) =>
        best === "" || item.createdAt >= (state.runs[best]?.createdAt ?? "")
          ? item.runId
          : best,
      "",
    );
  }

  /**
   * 提交一条命令，返回回执。
   *
   * **不抛异常**：契约拒绝以 `rejected` 回执返回，执行失败以 `failed` 回执
   * 返回。唯一可能抛出的是"根本没有 commandId"——那种情况下没有可回执的键。
   */
  async submit(raw: unknown): Promise<CommandReceipt> {
    const run = this.#queue.then(() => this.#submitOne(raw));
    // 队列只用于排序，一条命令的失败不能卡住后面的命令。
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #submitOne(raw: unknown): Promise<CommandReceipt> {
    const context: CommandContext = {
      // 按命令指向的那次运行取快照。不带查询时总是取"最近一次运行"，于是项目
      // 里有两次运行之后，针对旧运行的命令必被拒（`ERR_UNKNOWN_RUN: the
      // selected run is run_bad`）——客户端明明看着那一次运行、也传了它的
      // runId，却因为校验用错了快照而失败。
      snapshot: await this.#deps.snapshot(this.#queryFor(raw)),
      // 接管租约来自终端宿主：校验器据此判断 terminal.input 是否由持有者
      // 发出、terminal.release 是否有租约可释放。没有宿主时为空。
      leases: this.#terminalHost?.leases() ?? [],
    };
    const outcome = executeCommand(raw, context, this.#ledger);
    // 重放：原回执原样返回，不执行任何副作用。被拒绝的命令不占 commandId，
    // 修正后会被重新受理；`ERR_COMMAND_ID_REUSED` 的拒绝回执（refuse）不在
    // 账本里，也不能覆盖账本里那条原回执——只写账本登记着的这张。
    if (outcome.command === null) {
      if (this.#ledger.get(outcome.receipt.commandId) === outcome.receipt) {
        this.#persist(outcome.receipt);
      }
      return outcome.receipt;
    }
    // 受理即落盘：命令若在派发中途随进程一起结束，磁盘上留着这张 accepted
    // 回执，下一个进程能认出它"结果未知"，而不是当成从未发生再执行一次。
    this.#persist(outcome.receipt);

    const command = outcome.command;
    if (TERMINAL_COMMANDS.has(command.type) && !this.#terminalHost) {
      const unavailable = unavailableWithoutTerminalHost(command);
      // 用 failed 而不是 rejected：这条命令本身合法（引用、窗格、身份都
      // 对得上），缺的是后端能力。rejected 在契约里意味着"命令不成立，
      // 修正后可以重发"，而且被拒绝的命令不占用 commandId——但这条已经
      // 受理过了，再标成 rejected 会让账本自相矛盾。用 failed 表达"成立
      // 但执行不了"，同时保留 commandId 的去重语义。
      const settled = this.#ledger.settle(
        command.commandId,
        "failed",
        unavailable.kind === "unavailable" ? unavailable.reason : null,
        "ERR_TERMINAL_UNAVAILABLE",
      );
      this.#persist(settled);
      return settled;
    }

    try {
      const dispatched = await this.#dispatch(command);
      const settled = this.#ledger.settle(
        command.commandId,
        "completed",
        dispatched.detail,
        null,
        dispatched.result,
      );
      this.#persist(settled);
      return settled;
    } catch (error) {
      // 命令成立但执行失败：如实说失败与原因，不伪装成完成。
      const serviceCode =
        error !== null &&
        typeof error === "object" &&
        typeof (error as { serviceCode?: unknown }).serviceCode === "string"
          ? ((error as { serviceCode: string }).serviceCode)
          : "ERR_DISPATCH_FAILED";
      const settled = this.#ledger.settle(
        command.commandId,
        "failed",
        error instanceof Error ? error.message : String(error),
        serviceCode,
      );
      this.#persist(settled);
      return settled;
    }
  }

  /**
   * 这条命令指向哪一次运行。
   *
   * 从**原始信封**里读，而不是从校验后的命令：校验需要快照，快照要先知道
   * 选哪次运行，所以必须在 `executeCommand` 之前拿到。读不到就给 undefined
   * （引导命令、`run.start`、`project.open` 之类本来就没有 runId）。
   */
  #queryFor(raw: unknown): SnapshotQuery | undefined {
    if (typeof raw !== "object" || raw === null) return undefined;
    const payload = (raw as { payload?: unknown }).payload;
    if (typeof payload !== "object" || payload === null) return undefined;
    const runId = (payload as { runId?: unknown }).runId;
    return typeof runId === "string" && runId.length > 0 ? { runId } : undefined;
  }

  /** 把一条已校验的命令翻译成领域模块调用。 */
  async #dispatch(command: CheckedCommand): Promise<DispatchResult> {
    const state = await this.#deps.loadState(this.#root, this.#dataDir);
    const result = await this.#invoke(command, state);
    // 后台化的命令自己负责持久化：`runTask` 已经把这次运行登记进 `state`
    // 并且会在整个运行期间持续改它。这里再保存一次，写回的是命令加载时
    // 那份快照，会把后台进度覆盖掉。
    // 旁路命令（决定/澄清）只写决定文件，同样不能保存项目状态。
    if (
      !BACKGROUND_COMMANDS.has(command.type) &&
      !SIDECAR_COMMANDS.has(command.type) &&
      !LIVE_CONTROL_COMMANDS.has(command.type) &&
      !READ_ONLY_COMMANDS.has(command.type) &&
      !PRE_SAVED_COMMANDS.has(command.type) &&
      !TERMINAL_COMMANDS.has(command.type)
    ) {
      await this.#deps.saveState(state);
    }
    return result;
  }

  /**
   * 后台启动一次运行并等启动信号：run.start 与 run.retry 共用同一路径。
   */
  async #startRun(
    state: ProjectState,
    graphId: string,
    baseFrom: string | undefined,
  ): Promise<DispatchResult> {
    const projectId = state.projectId;
    const events = this.#events;
    // 先做与 runTask 相同的同步预检：图不存在或未确认时它会在第一个
    // await 之前抛错，若只等 `onStarted` 就永远等不到，只能靠超时。
    // 这里提前失败，用户立刻拿到精确原因，而不是等 5 秒后一句笼统的话。
    const graph = state.graphs[graphId];
    if (!graph) throw new Error(`unknown graph: ${graphId}`);
    if (graph.state !== "confirmed") {
      throw new Error("task graph must be confirmed before run");
    }
    // 启动预检失败要立刻返回具体原因（缺 Lead、缺执行器、不支持的节点），
    // 不登记运行、不启动端口，也不进入后台等待超时。
    const preflightIssues = preflightRun(state, graph);
    if (preflightIssues.length > 0) {
      throw new Error(
        `run preflight failed: ${preflightIssues
          .map((issue) => issue.message)
          .join("; ")}`,
      );
    }
    // `runTask` 是阻塞调用：它要等整个运行结束才返回。客户端需要的是
    // "运行已启动、这是 runId"，所以这里把它放到后台，等 `onStarted`
    // 交出 runId 就先回执，运行继续在后台跑。
    //
    // 启动信号要区分两种结果：`onStarted` 前就失败（例如预检外的参数
    // 错误、baseFrom 不存在）必须立刻返回那个具体原因，不能干等 5 秒；
    // `onStarted` 后的异常则要先把这次运行的终态落盘、清掉待决与中止
    // 控制器，再用这次运行自己的 runId 发 `run.finished`。
    type StartSignal =
      | { kind: "started"; runId: string }
      | { kind: "failed"; error: Error };
    let settleStart: (signal: StartSignal) => void = () => undefined;
    const startSignal = new Promise<StartSignal>((resolve) => {
      settleStart = resolve;
    });
    let startSettled = false;
    const signalStart = (signal: StartSignal): void => {
      if (startSettled) return;
      startSettled = true;
      settleStart(signal);
    };
    // 回调里拿不到运行编号（`runTask` 内部生成），但 `onAbort` / `onNode`
    // 需要它做索引与事件归属。`onStarted` 一定先于任何节点启动，所以这里
    // 赋的值在节点跑起来时已经有效。
    const runIdRef: { value: string | null } = { value: null };
    const paneConfigs = events ? await this.#paneConfigs(state) : [];
    const background = runTask(state, graphId, {
      ...(baseFrom !== undefined ? { baseFrom } : {}),
      ...(this.#runPortFactory ? { portFactory: this.#runPortFactory } : {}),
      ...(this.#permissionProbe ? { permissionProbe: this.#permissionProbe } : {}),
      ...(this.#scopeProbe ? { scopeProbe: this.#scopeProbe } : {}),
      onSession: async (session) => {
        // P0 路线 A：同一真实会话的原生 TUI 由受管终端宿主启动；只把
        // 启动参数放在内存 spec，不出现在快照或 terminals.json 中。
        const attach = session.nativeAttach;
        if (!attach || !this.#terminalHost) return;
        const terminalSessionId = `${session.sessionId}_native`;
        try {
          await this.#terminalHost.create({
            sessionId: terminalSessionId,
            route: { ...session.route, sessionId: terminalSessionId },
            paneId: `pane_${session.route.nodeId}_native`,
            configId: session.configId,
            product: attach.product ?? "Agent",
            role: "terminal",
            executable: attach.executable,
            argv: [...attach.argv],
            cwd: attach.cwd,
            ...(attach.env ? { env: { ...attach.env } } : {}),
            columns: 120,
            rows: 32,
          });
          this.#nativeTerminals.set(session.sessionId, terminalSessionId);
        } catch {
          // 原生 TUI 窗格启动失败不影响结构化会话本身。
        }
      },
      onMemberControl: (control) => {
        this.#memberControls.set(
          this.#memberKey(control.route.runId, control.route.nodeId, control.route.attemptId),
          control,
        );
      },
      onSessionEnd: async (session) => {
        this.#memberControls.delete(
          this.#memberKey(session.route.runId, session.route.nodeId, session.route.attemptId),
        );
        const terminalSessionId = this.#nativeTerminals.get(session.sessionId);
        if (!terminalSessionId) return;
        this.#nativeTerminals.delete(session.sessionId);
        try {
          if (this.#terminalHost?.panes().some((pane) => pane.sessionId === terminalSessionId)) {
            await this.#terminalHost.stop(terminalSessionId);
          }
        } catch {
          // 已退出/已清理。
        }
      },
      onStarted: (run) => {
        events?.appendOne(
          runEvent("run.started", projectId, {
            runId: run.runId,
            graphId: run.graphId,
            revision: run.revision,
            status: run.status,
          }),
        );
        this.#eventRuns.add(run.runId);
        this.#ownedRuns.add(run.runId);
        runIdRef.value = run.runId;
        signalStart({ kind: "started", runId: run.runId });
      },
      onView: (view) => {
        const runId = runIdRef.value;
        if (!runId) return;
        this.#emitPaneDiff(projectId, runId, state, view, paneConfigs);
      },
      onNode: (nodeId, status) => {
        events?.appendOne(
          runEvent("node.status", projectId, {
            runId: runIdRef.value ?? this.#runIdOf(state, graphId),
            nodeId,
            status,
          }),
        );
      },
      onPending: (pending) => {
        const runId = runIdRef.value;
        if (runId) this.#emitPendingDiff(projectId, runId, state, pending);
      },
      // 登记/注销中止控制器，`attempt.stop` 据此找到要停的节点。
      // 键带上运行编号：两个运行可能有同名节点。
      onAbort: (nodeId, controller, attemptId) => {
        // 键必须带尝试号：只按 runId:nodeId 时，同一节点重试后旧尝试
        // 的注销会删掉新尝试的控制器，迟到的停止也会停错对象。
        const runId = runIdRef.value ?? "";
        if (controller) {
          this.#aborts.set(`${runId}:${nodeId}:${attemptId ?? ""}`, controller);
        } else if (attemptId !== undefined) {
          this.#aborts.delete(`${runId}:${nodeId}:${attemptId}`);
        } else {
          for (const key of [...this.#aborts.keys()]) {
            if (key.startsWith(`${runId}:${nodeId}:`)) this.#aborts.delete(key);
          }
        }
      },
    })
      .then(async (finished) => {
        this.#ownedRuns.delete(finished.runId);
        this.#clearRunMemberControls(finished.runId);
        // 终态事件之前先把最终视图与待决差量补齐：运行已经落盘，这里
        // 从磁盘读最后一次视图，确保独立观察者收到的最后一帧与快照一致。
        let finalState = state;
        try {
          finalState = await this.#deps.loadState(this.#root, this.#dataDir);
        } catch {
          // 读不到就退回内存状态；事件仍然按已知状态发布。
        }
        const finalRun = finalState.runs[finished.runId];
        if (finalRun) {
          try {
            const view = await readRunView(finalRun);
            if (view) {
              this.#emitPaneDiff(projectId, finished.runId, finalState, view, paneConfigs);
            }
          } catch {
            // 最终视图读不出来不影响终态事件。
          }
          this.#emitPendingDiff(projectId, finished.runId, finalState, []);
        }
        // 运行结束：发 run.finished，让客户端知道不用再等。
        events?.appendOne(
          runEvent("run.finished", projectId, {
            runId: finished.runId,
            status: finished.status,
            reason: finished.reason ?? null,
          }),
        );
        return finished;
      })
      .catch(async (error: unknown) => {
        // 后台失败不能变成未处理的 rejection——那会杀掉进程。
        const message =
          error instanceof Error ? error.message : String(error);
        const capturedRunId = runIdRef.value;
        if (capturedRunId) {
          this.#ownedRuns.delete(capturedRunId);
          this.#clearRunMemberControls(capturedRunId);
          // 已登记的运行要把终态落盘：只标内存里的 state 不够——服务
          // 命令每次从 project.json 重读；同时失效待决、注销控制器，并
          // 用**这次**运行的 runId 发终态（不能用"同图最近一次运行"，
          // 否则旧运行会被误报失败）。
          try {
            const latest = await this.#deps.loadState(
              this.#root,
              this.#dataDir,
            );
            const target = latest.runs[capturedRunId];
            if (target) {
              if (
                target.status === "running" ||
                target.status === "awaiting_user"
              ) {
                target.status = "failed";
                target.reason = message;
              }
              target.pendingRequests = [];
              const targetGraph = latest.graphs[target.graphId];
              if (targetGraph) {
                const results = new Map(
                  (target.nodeResults ?? []).map((item) => [
                    item.nodeId,
                    { ...item },
                  ]),
                );
                for (const node of targetGraph.nodes) {
                  const current = results.get(node.id);
                  if (
                    !current ||
                    current.status === "running" ||
                    current.status === "waiting" ||
                    current.status === "pending"
                  ) {
                    results.set(node.id, {
                      nodeId: node.id,
                      status: "failed",
                      reason: message,
                    });
                  }
                }
                target.nodeResults = [...results.values()];
              }
              await this.#deps.saveState(latest);
            }
          } catch {
            // 落盘失败不改变本次终态事件；内存状态仍会反映失败。
            const fallback = state.runs[capturedRunId];
            if (fallback) {
              fallback.status = "failed";
              fallback.reason = message;
              fallback.pendingRequests = [];
            }
          }
          for (const key of [...this.#aborts.keys()]) {
            if (key.startsWith(`${capturedRunId}:`)) this.#aborts.delete(key);
          }
          try {
            const failedState = await this.#deps.loadState(this.#root, this.#dataDir);
            this.#emitPendingDiff(projectId, capturedRunId, failedState, []);
          } catch {
            this.#emitPendingDiff(projectId, capturedRunId, state, []);
          }
          events?.appendOne(
            runEvent("run.finished", projectId, {
              runId: capturedRunId,
              status: "failed",
              reason: message,
            }),
          );
        }
        signalStart({ kind: "failed", error: new Error(message) });
      });
    // 不 await：让它在后台跑。但记下来，服务关闭时可以等它。
    this.#background.add(background);
    void background.finally(() => this.#background.delete(background));

    // 等启动信号；超时只作为最后的兜底（正常失败会立即给出原因）。
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      startSignal,
      new Promise<null>((resolve) => {
        startTimer = setTimeout(() => resolve(null), 5_000);
      }),
    ]);
    if (startTimer !== undefined) clearTimeout(startTimer);
    if (outcome === null) {
      throw new Error(
        "run did not start: the graph may not be confirmed, or no agent is selected",
      );
    }
    if (outcome.kind === "failed") throw outcome.error;
    return {
      result: {
        runId: outcome.runId,
        graphId,
        status: "running",
        /** 运行在后台继续；客户端从 runId 之后订阅事件。 */
        background: true,
      },
      detail: "run started",
    };
  }

  async #invoke(
    command: CheckedCommand,
    state: ProjectState,
  ): Promise<DispatchResult> {
    const type = command.type;
    const payload = command.payload as Record<string, unknown>;
    const text = (key: string): string => {
      const value = payload[key];
      if (typeof value !== "string") {
        throw new Error(`payload.${key} must be a string`);
      }
      return value;
    };

    switch (type) {
      case "project.open": {
        // 项目已经在服务启动时打开；这条命令确认根目录与状态可用。
        return {
          result: {
            projectId: state.projectId,
            root: state.root,
            dataDir: state.dataDir,
            graphCount: Object.keys(state.graphs).length,
            runCount: Object.keys(state.runs).length,
          },
          detail: null,
        };
      }
      case "project.configure": {
        // 成员与（可选）只读 Lead 一次保存（B3）。根由服务构造参数绑定。
        // 正在运行的运行冻结了原绑定：重配会破坏活动运行，先拒绝并说明。
        const activeRun = Object.values(state.runs).find(
          (run) =>
            (run.status === "running" || run.status === "awaiting_user") &&
            run.mode !== "synthetic",
        );
        if (activeRun) {
          throw new Error(
            `cannot reconfigure while run ${activeRun.runId} is ${activeRun.status}; finish or cancel it first`,
          );
        }
        const { discoverAgents } = await import("../cli/agents.js");
        const candidates = this.#discoverCandidates
          ? await this.#discoverCandidates()
          : await discoverAgents();
        const memberChoice = payload.member as {
          candidateId: string;
          model: string | null;
        };
        const memberAgent = await agentFromChoice(candidates, memberChoice);
        const hasLead =
          Object.prototype.hasOwnProperty.call(payload, "lead") &&
          payload.lead !== undefined;
        let selectedLead: typeof memberAgent | null | undefined;
        if (hasLead) {
          selectedLead =
            payload.lead === null
              ? null
              : await agentFromChoice(
                  candidates,
                  payload.lead as { candidateId: string; model: string | null },
                );
        }
        const finalLead =
          hasLead ? selectedLead ?? null : state.leadAgent ?? null;
        // 两个选择都校验通过后才写：新状态副本先落盘，失败时旧项目原样保留。
        const nextState: ProjectState = {
          ...state,
          agent: memberAgent,
          leadAgent: finalLead,
        };
        await this.#deps.saveState(nextState);
        // 最近目录是独立副作用：写失败不回滚已保存的项目，只如实报告
        // remembered:false；重试同一条命令会再次尝试记录。
        let remembered = true;
        let rememberedError: string | undefined;
        try {
          await rememberWorkspace(nextState.root);
        } catch (error) {
          remembered = false;
          rememberedError = error instanceof Error ? error.message : String(error);
        }
        const refOf = (agent: NonNullable<typeof finalLead> | typeof memberAgent) => ({
          agentId: agent.candidateId,
          product: agent.product,
          version: agent.version,
          model: agent.requestedModel ?? null,
          executable: agent.executable,
          argv: [...agent.argv],
        });
        return {
          result: {
            projectId: nextState.projectId,
            root: nextState.root,
            member: refOf(memberAgent),
            lead: finalLead ? refOf(finalLead) : null,
            remembered,
            ...(rememberedError ? { rememberedError } : {}),
          },
          detail: remembered
            ? "project configured"
            : `project configured; recent workspace not updated: ${rememberedError}`,
        };
      }
      case "agent.refresh": {
        const { discoverAgents, summarize } = await import("../cli/agents.js");
        const candidates = this.#discoverCandidates
          ? await this.#discoverCandidates()
          : await discoverAgents();
        // 客户端（`main.ts` 的 `agent list`）读 `result.agents` 数组并逐项显示
        // 产品、版本、入口与不可用原因；只给一个计数等于让它显示"找到 0 个"。
        return {
          result: {
            agents: candidates.map((candidate) => summarize(candidate)),
            candidates: candidates.length,
          },
          detail: `${candidates.length} agent candidates`,
        };
      }
      case "agent.select": {
        const agent = await selectAgent(state, text("candidateId"), {
          model: (payload.model as string | null | undefined) ?? null,
          role: payload.role === "lead" ? "lead" : "member",
          ...(this.#discoverCandidates ? { candidates: await this.#discoverCandidates() } : {}),
        });
        return {
          // 前端 `agent select` 读 `result.agent` 的完整 SelectedAgent（executable/
          // argv/version/model 等）来显示“已选择 / 启动”；只给扁平 candidateId+
          // product 会让它解引用 undefined 报 `reading 'executable'`。扁平字段
          // 保留给旧读取方。
          result: { agent, candidateId: agent.candidateId, product: agent.product },
          detail: `${agent.product} selected`,
        };
      }
      case "agent.add": {
        const agent = await addManualAgent(state, {
          executable: text("executable"),
          product: (payload.product as string | null | undefined) ?? null,
          model: (payload.model as string | null | undefined) ?? null,
          role: payload.role === "lead" ? "lead" : "member",
        });
        return {
          result: { agent, candidateId: agent.candidateId, product: agent.product },
          detail: `${agent.product} added`,
        };
      }
      case "agent.models": {
        // 模型清单来自工具自己的命令（`opencode models` + `debug config`），
        // 不是从候选摘要里读——摘要里没有模型字段。
        const { discoverAgents } = await import("../cli/agents.js");
        const { discoverModels } = await import("../cli/model-catalog.js");
        const candidateId = text("candidateId");
        const candidates = this.#discoverCandidates
          ? await this.#discoverCandidates()
          : await discoverAgents();
        const candidate = candidates.find(
          (entry) => entry.id === candidateId,
        );
        if (!candidate) throw new Error(`unknown agent: ${candidateId}`);
        const providers = await discoverModels({
          product: candidate.product,
          executable: candidate.entrypoint ?? candidate.launcher ?? "",
        });
        return {
          result: { providers },
          detail: providers.length ? `${providers.length} provider(s)` : "no model catalog",
        };
      }
      case "task.create": {
        const summary = await createTask(
          state,
          payload.template as
            | "single-edit"
            | "literature"
            | "change-and-verify"
            | "auto",
          text("goal"),
          {
            ...(typeof payload.delegation === "string"
              ? {
                  delegation: payload.delegation as
                    | "auto"
                    | "required"
                    | "lead-only",
                }
              : {}),
            ...(typeof payload.businessGoal === "string"
              ? { businessGoal: payload.businessGoal }
              : {}),
            ...(this.#planner ? { planner: this.#planner } : {}),
            ...(this.#runPortFactory ? { portFactory: this.#runPortFactory } : {}),
          },
        );
        return {
          // 客户端读 `result.task.graphId` / `.revision` / `.state`（向导）
          // 与 `result.task.nodeCount`（T14 的 CLI 输出）；压成扁平字段会让
          // 它打印 `task undefined revision undefined`。
          result: { task: summary, daemonCount: 1 },
          detail: `${summary.nodeCount} node(s) drafted`,
        };
      }
      case "task.confirm": {
        const confirmed = await confirmTask(
          state,
          text("graphId"),
          Number(payload.revision),
        );
        // 客户端读 `result.plan`。
        return {
          result: { plan: confirmed, daemonCount: 1 },
          detail: "task graph confirmed",
        };
      }
      case "task.update": {
        const updated = await updateTask(state, {
          graphId: text("graphId"),
          revision: Number(payload.revision),
          ...(typeof payload.goal === "string" ? { goal: payload.goal } : {}),
          ...(typeof payload.delegation === "string"
            ? {
                delegation: payload.delegation as
                  | "auto"
                  | "required"
                  | "lead-only",
              }
            : {}),
          ...(Array.isArray(payload.changes)
            ? {
                changes: payload.changes as Array<{
                  nodeId: string;
                  readScopes?: string[];
                  writeScopes?: string[];
                  acceptance?: string[];
                }>,
              }
            : {}),
          ...(Array.isArray(payload.answers)
            ? {
                answers: payload.answers as Array<{
                  questionId: string;
                  optionId?: string | null;
                  text?: string | null;
                }>,
              }
            : {}),
        }, {
          ...(this.#planner ? { planner: this.#planner } : {}),
          ...(this.#runPortFactory ? { portFactory: this.#runPortFactory } : {}),
        });
        return {
          result: { task: updated, daemonCount: 1 },
          detail: `task graph updated to revision ${updated.revision}`,
        };
      }
      case "run.start": {
        const baseFrom =
          typeof payload.baseFrom === "string" ? payload.baseFrom : undefined;
        return this.#startRun(state, text("graphId"), baseFrom);
      }
      case "run.retry": {
        const sourceRunId = text("runId");
        const oldRun = state.runs[sourceRunId];
        if (!oldRun) throw new Error(`unknown run: ${sourceRunId}`);
        const oldStatus = oldRun.status as string;
        if (
          oldStatus === "running" ||
          oldStatus === "awaiting_user" ||
          oldStatus === "paused"
        ) {
          throw Object.assign(
            new Error(
              `run.retry refused: run ${sourceRunId} is still ${oldStatus}; only a finished run can be retried`,
            ),
            { serviceCode: "ERR_RUN_STILL_RUNNING" },
          );
        }
        const graph = state.graphs[oldRun.graphId];
        if (!graph) throw new Error(`unknown graph: ${oldRun.graphId}`);
        // 新运行从当前工作区重新开始：不继承 baseFrom/旧前置或旧待写回预览。
        const started = await this.#startRun(state, oldRun.graphId, undefined);
        const newRunId =
          started.result && typeof started.result.runId === "string"
            ? started.result.runId
            : "";
        return {
          result: {
            runId: newRunId,
            sourceRunId,
            graphId: oldRun.graphId,
            revision: graph.revision,
          },
          detail: `retrying run ${sourceRunId} as ${newRunId}`,
        };
      }
      case "run.cancel": {
        // 取消整次运行：中止它当前登记的全部节点尝试。编排层收到中止后
        // 以 blocked + "stopped by user" 收尾（不是 failed：用户主动停）。
        const runId = text("runId");
        const controllers: Array<[string, AbortController]> = [];
        for (const [key, controller] of this.#aborts) {
          if (!key.startsWith(`${runId}:`)) continue;
          if (!controller.signal.aborted) controllers.push([key, controller]);
        }
        if (controllers.length === 0) {
          const run = state.runs[runId];
          if (
            run &&
            (run.status === "running" || run.status === "awaiting_user") &&
            run.ownerPid !== undefined &&
            run.ownerPid !== process.pid
          ) {
            if (processAlive(run.ownerPid)) {
              throw Object.assign(
                new Error(
                  `run.cancel is unavailable: run ${runId} is owned by process ${run.ownerPid} and there is no cross-process control channel`,
                ),
                { serviceCode: "ERR_RUN_CONTROL_UNAVAILABLE" },
              );
            }
            throw Object.assign(
              new Error(
                `run.cancel is unavailable: owner process ${run.ownerPid} of run ${runId} has exited`,
              ),
              { serviceCode: "ERR_RUN_OWNER_EXITED" },
            );
          }
          throw Object.assign(
            new Error(
              `no running attempt for run ${runId}; it may have finished already`,
            ),
            { serviceCode: "ERR_RUN_NOT_RUNNING" },
          );
        }
        for (const [, controller] of controllers) controller.abort();
        return {
          result: { runId, stopped: controllers.length },
          detail: `cancelling ${controllers.length} attempt(s)`,
        };
      }
      case "run.pause":
      case "run.resume": {
        // 暂停/恢复需要运行循环显式停在安全点；当前编排模块没有这组
        // 控制接口，尚未抽出可调用入口。如实返回未实现，而不是把状态
        // 改成"已暂停/已重试"却没有任何东西真的停下或重跑。
        throw new Error(`${type} is not implemented by the current run orchestrator`);
      }
      case "attempt.stop": {
        // 只停这一个节点的**这一次尝试**。运行本身继续：其他节点照常跑，
        // 用户可以在管理区继续处理别的请求。迟到/过期尝试号绝不能落到
        // 同节点的新尝试上——因此按 runId:nodeId:attemptId 精确寻址。
        const nodeId = text("nodeId");
        const runId = text("runId");
        const attemptId = text("attemptId");
        const controller = this.#aborts.get(`${runId}:${nodeId}:${attemptId}`);
        if (!controller) {
          const run = state.runs[runId];
          if (run?.ownerPid !== undefined && run.ownerPid !== process.pid) {
            // 没有属主控制通道时如实说不可用，不能假装已经请求停止。
            if (processAlive(run.ownerPid)) {
              throw Object.assign(
              new Error(
                `attempt.stop is unavailable: run ${runId} is owned by process ${run.ownerPid} and there is no cross-process control channel`,
              ),
              { serviceCode: "ERR_ATTEMPT_CONTROL_UNAVAILABLE" },
            );
            }
            throw Object.assign(
              new Error(
                `attempt.stop is unavailable: owner process ${run.ownerPid} of run ${runId} has exited; the attempt cannot be stopped`,
              ),
              { serviceCode: "ERR_ATTEMPT_OWNER_EXITED" },
            );
          }
          const bound = run?.bindings?.[nodeId]?.attemptId;
          if (bound && bound !== attemptId) {
            throw Object.assign(
              new Error(
                `attempt ${attemptId} is no longer current for node ${nodeId} in run ${runId} (current attempt ${bound}); late stop refused`,
              ),
              { serviceCode: "ERR_ATTEMPT_STALE" },
            );
          }
          throw Object.assign(
            new Error(
              `no running attempt for node ${nodeId} in run ${runId} (attempt ${attemptId}); it may have finished already`,
            ),
            { serviceCode: "ERR_ATTEMPT_STALE" },
          );
        }
        controller.abort();
        return {
          result: { runId, nodeId, attemptId },
          detail: `stopping ${nodeId} attempt ${attemptId}`,
        };
      }
      case "member.input.enable": {
        const runId = text("runId");
        const nodeId = text("nodeId");
        const attemptId = text("attemptId");
        const paneId = text("paneId");
        const enabled = payload.enabled === true;
        const control = this.#requireLiveMember(runId, nodeId, attemptId);
        await control.setInputEnabled(enabled);
        this.#emitEvents([
          paneEvent(
            "pane.input",
            control.route,
            paneId,
            { sessionId: control.route.sessionId, enabled: control.inputEnabled() },
            { origin: "user", source: "structured" },
          ),
        ]);
        return {
          result: { runId, nodeId, attemptId, paneId, enabled: control.inputEnabled() },
          detail: `member input ${control.inputEnabled() ? "enabled" : "disabled"}`,
        };
      }
      case "member.send": {
        const runId = text("runId");
        const nodeId = text("nodeId");
        const attemptId = text("attemptId");
        const paneId = text("paneId");
        const message = text("text");
        const control = this.#requireLiveMember(runId, nodeId, attemptId);
        if (!control.inputEnabled()) {
          throw new Error(`member input is disabled for pane ${paneId}`);
        }
        const delivery = await control.sendMessage(message);
        return {
          result: { runId, nodeId, attemptId, paneId, delivery },
          detail: `member message ${delivery.state}`,
        };
      }
      case "member.revoke": {
        const runId = text("runId");
        const nodeId = text("nodeId");
        const attemptId = text("attemptId");
        const paneId = text("paneId");
        const control = this.#requireLiveMember(runId, nodeId, attemptId);
        await control.setInputEnabled(false);
        this.#emitEvents([
          paneEvent(
            "pane.input",
            control.route,
            paneId,
            { sessionId: control.route.sessionId, enabled: false },
            { origin: "user", source: "structured" },
          ),
        ]);
        const controller = this.#aborts.get(`${runId}:${nodeId}:${attemptId}`);
        if (controller && !controller.signal.aborted) controller.abort();
        return {
          result: { runId, nodeId, attemptId, paneId, revoked: true },
          detail: `revoked member ${nodeId} attempt ${attemptId} and stopped its attempt`,
        };
      }
      case "attempt.retry": {
        throw new Error(`${type} needs a live member session handle, not available yet`);
      }
      case "request.answer": {
        const requestRef = payload.request as RequestRef;
        const decided = await answerRun(
          state,
          text("runId"),
          text("text"),
          requestRef,
        );
        this.#emitRequestDecided(
          state.projectId,
          text("runId"),
          state,
          requestRef,
          "answer",
          { text: text("text") },
        );
        // **扁平**：与 `request.approve` / `request.deny` 同形，客户端不必为
        // 两条决定命令记两套形状。曾经包了一层 `{ result: ... }`，而 approve
        // 是扁平的——同一个概念两种形状，只会让读取方写双兼容。
        // `file` 是决定文件路径，丢了它用户就不知道答案写到哪。
        return {
          result: { ...decided },
          detail: "answer recorded",
        };
      }
      case "request.approve":
      case "request.deny": {
        const requestRef = payload.request as RequestRef;
        const decided = await decideRun(
          state,
          text("runId"),
          type === "request.approve" ? "approve" : "deny",
          requestRef,
        );
        this.#emitRequestDecided(
          state.projectId,
          text("runId"),
          state,
          requestRef,
          type === "request.approve" ? "approve" : "deny",
        );
        return {
          result: { runId: decided.runId, decision: decided.decision, file: decided.file },
          detail: `${decided.decision} recorded`,
        };
      }
      case "verification.run": {
        // 只重跑运行记录的真实测试文件并更新状态；无法重跑的旧结果标 source:"recorded"。
        const result = await rerunVerification(state, text("runId"));
        const exit = result.exitCode === null || result.exitCode === undefined ? "unknown" : String(result.exitCode);
        return {
          result,
          detail:
            result.source === "rerun"
              ? `verification re-run: exit ${exit}`
              : `verification not re-run; recorded result returned (exit ${exit})`,
        };
      }
      case "artifact.preview": {
        // 只读预览：按运行登记的真实产物读受限文本差异或二进制摘要。
        const preview = await artifactPreview(state, text("runId"), text("artifactId"));
        const pathText = typeof preview.path === "string" ? preview.path : "";
        const suffix = preview.binary ? " (binary summary)" : preview.truncated ? " (truncated)" : "";
        return {
          result: preview,
          detail: `artifact preview: ${pathText}${suffix}`,
        };
      }
      case "delivery.approve": {
        const delivered = await deliverRun(state, text("runId"), {
          decision: "approve",
          // 省略与空数组是两种意图：这里原样透传，不做 `?? []` 之类的折叠。
          ...("selectedPaths" in payload
            ? { selectedPaths: payload.selectedPaths as string[] }
            : {}),
        });
        // 逐项明细不能压成计数：客户端要按 `status` 打印 applied / conflict，
        // T14 也要用 `operations.filter(op => op.status === "applied")` 区分
        // 真正写进去的文件与冲突项。给一个数字，这些判断全做不了。
        return {
          result: {
            runId: delivered.runId,
            decision: delivered.decision,
            status: delivered.delivery?.status ?? null,
            operations: delivered.operations,
            applied: delivered.operations.filter((item) => item.status === "applied").length,
            conflicted: delivered.operations.filter((item) => item.status === "conflict").length,
          },
          detail: delivered.delivery?.detail ?? null,
        };
      }
      case "delivery.reject": {
        const delivered = await deliverRun(state, text("runId"), { decision: "deny" });
        return {
          result: {
            runId: delivered.runId,
            decision: delivered.decision,
            status: delivered.delivery?.status ?? null,
            operations: delivered.operations,
            applied: 0,
            conflicted: 0,
          },
          detail: delivered.delivery?.detail ?? null,
        };
      }
      case "preferences.export": {
        const file = await writePreferences(state, text("out"));
        return { result: { file }, detail: "preferences exported" };
      }
      case "preferences.import": {
        const { discoverAgents } = await import("../cli/agents.js");
        const imported = await importPreferences(state, text("file"), await discoverAgents());
        // 与 `importPreferences` 的返回结构逐字段一致：客户端读
        // `result.bindings`、`result.restored.discarded` 与 `result.applied`，
        // 把它们压成计数会让界面只剩一句话、看不到每一项的绑定状态。
        return {
          result: {
            bindings: imported.bindings,
            restored: { discarded: imported.restored.discarded },
            applied: imported.applied,
          },
          detail: `${imported.applied.length} binding(s) applied`,
        };
      }
      case "release.audit": {
        const audit = await auditReleasePackage({
          acceptance: text("acceptance"),
          ...(typeof payload.zip === "string" ? { zip: payload.zip } : {}),
          ...(typeof payload.out === "string" ? { out: payload.out } : {}),
        });
        // 结论与阻塞项在报告的 `report` 里，不在外层结果上。
        return {
          result: {
            conclusion: audit.report.conclusion,
            blockers: audit.report.blockers.length,
            reportPath: audit.reportPath,
          },
          detail: audit.report.conclusion,
        };
      }
      case "workspace.init": {
        const initialized = await initWorkspace({
          root: text("root"),
          branch: text("branch"),
          include: Array.isArray(payload.include) ? (payload.include as string[]) : [],
          approve: payload.approve === true,
        });
        return {
          result: { ...initialized },
          detail: "workspace initialized",
        };
      }
      case "terminal.attach": {
        // 接入/分离是观察动作，不需要租约；分离后进程继续运行，可再接入。
        const host = this.#requireTerminalHost();
        const runId = text("runId");
        const paneId = text("paneId");
        const record = this.#terminalRecord(host, runId, paneId);
        const session = await host.attach(record.sessionId);
        this.#emitEvents([
          paneEvent(
            "pane.attach",
            record.route,
            paneId,
            { attach: "observing", operator: null, sessionId: record.sessionId },
            { origin: "user", source: "terminal" },
          ),
        ]);
        return {
          result: {
            runId,
            paneId,
            sessionId: session.sessionId,
            attachState: session.attachState,
            leasedBy: session.leasedBy,
          },
          detail: "terminal attached",
        };
      }
      case "terminal.detach": {
        const host = this.#requireTerminalHost();
        const runId = text("runId");
        const paneId = text("paneId");
        const record = this.#terminalRecord(host, runId, paneId);
        const session = await host.detach(record.sessionId);
        this.#emitEvents([
          terminalEvent("terminal.detached", record.route, paneId, {
            sessionId: record.sessionId,
          }),
          paneEvent(
            "pane.attach",
            record.route,
            paneId,
            { attach: "detached", operator: null, sessionId: record.sessionId },
            { origin: "user", source: "terminal" },
          ),
        ]);
        return {
          result: {
            runId,
            paneId,
            sessionId: session.sessionId,
            attachState: session.attachState,
            leasedBy: session.leasedBy,
          },
          detail: "terminal detached",
        };
      }
      case "terminal.takeover": {
        // 取得独占租约；已被别人持有时宿主抛出（校验层也会先挡）。
        const host = this.#requireTerminalHost();
        const runId = text("runId");
        const paneId = text("paneId");
        const operator = text("operator");
        const record = this.#terminalRecord(host, runId, paneId);
        const { session, lease } = await host.takeover(record.sessionId, operator);
        this.#emitEvents([
          terminalEvent("terminal.takeover", record.route, paneId, {
            sessionId: record.sessionId,
            operator,
            acquiredAt: lease.acquiredAt,
          }),
          paneEvent(
            "pane.attach",
            record.route,
            paneId,
            { attach: "taken-over", operator, sessionId: record.sessionId },
            { origin: "user", source: "terminal" },
          ),
        ]);
        return {
          result: {
            runId,
            paneId,
            sessionId: session.sessionId,
            operator,
            acquiredAt: lease.acquiredAt,
            leasedBy: session.leasedBy,
          },
          detail: `${operator} took over the terminal`,
        };
      }
      case "terminal.release": {
        const host = this.#requireTerminalHost();
        const runId = text("runId");
        const paneId = text("paneId");
        const operator = text("operator");
        const record = this.#terminalRecord(host, runId, paneId);
        const { session, lease } = await host.release(record.sessionId, operator);
        this.#emitEvents([
          terminalEvent("terminal.released", record.route, paneId, {
            sessionId: record.sessionId,
            operator,
            releasedAt: lease.releasedAt,
          }),
          paneEvent(
            "pane.attach",
            record.route,
            paneId,
            { attach: "observing", operator: null, sessionId: record.sessionId },
            { origin: "user", source: "terminal" },
          ),
        ]);
        return {
          result: {
            runId,
            paneId,
            sessionId: session.sessionId,
            operator,
            releasedAt: lease.releasedAt,
            leasedBy: session.leasedBy,
          },
          detail: `${operator} released the terminal`,
        };
      }
      case "terminal.input": {
        // 校验器已经核对过租约与操作者；宿主再核对一次并记录输入审计。
        const host = this.#requireTerminalHost();
        const runId = text("runId");
        const paneId = text("paneId");
        const operator = text("operator");
        const data = text("data");
        const record = this.#terminalRecord(host, runId, paneId);
        const written = await host.writeInput(record.sessionId, data, operator);
        // 这里**不发 `pane.input`**：该事件在契约/前端里表示结构化窗格的
        // 「成员输入开关」（payload.enabled），不是终端字节审计；终端输入
        // 的审计在宿主 inputLog 与命令回执 result（operator/bytes/written/at）。
        return {
          result: {
            runId,
            paneId,
            sessionId: record.sessionId,
            operator,
            bytes: written.bytes,
            written: written.written,
            at: written.at,
          },
          detail: `${written.written} byte(s) delivered`,
        };
      }
      case "terminal.resize": {
        const host = this.#requireTerminalHost();
        const runId = text("runId");
        const paneId = text("paneId");
        const record = this.#terminalRecord(host, runId, paneId);
        const columns = payload.columns as number;
        const rows = payload.rows as number;
        const session = await host.resize(record.sessionId, columns, rows);
        const screen = await host.readScreen(record.sessionId);
        if (screen) {
          this.#emitEvents([
            paneEvent(
              "pane.screen",
              record.route,
              paneId,
              { sessionId: record.sessionId, screen },
              { origin: "user", source: "terminal" },
            ),
          ]);
        }
        return {
          result: {
            runId,
            paneId,
            sessionId: session.sessionId,
            columns: session.columns,
            rows: session.rows,
          },
          detail: `terminal resized to ${session.columns}x${session.rows}`,
        };
      }
      default: {
        // 契约里的每个命令都必须在这里有归属；漏一个会在编译期暴露
        // （`type` 收窄为 never），所以走到这里说明映射表与实现脱节了。
        const unhandled: never = type;
        throw new Error(`no dispatch for command: ${String(unhandled)}`);
      }
    }
  }
}

/** 去掉值为 undefined 的键，避免覆盖默认依赖。 */
const stripUndefined = <T extends object>(value: T): Partial<T> => {
  const out: Partial<T> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) (out as Record<string, unknown>)[key] = item;
  }
  return out;
};

/**
 * 命令名到"是否真的实现了"的清单，供启动自检。
 *
 * 只列**真的改变了状态或真的产出了数据**的命令。`task.update` 与
 * `artifact.preview` 曾在没有真实实现时被移出，现已补齐并重新列入；
 * `verification.run` 仍由运行自身执行，保持未实现并如实失败。
 */
/**
 * 会留下后台工作的命令。
 *
 * `run.start` 不再等运行结束，它把运行交给后台并立刻回执。这类命令自己
 * 负责持久化——`#dispatch` 不能再保存一次，否则会写回命令加载时的旧状态。
 */
const BACKGROUND_COMMANDS: ReadonlySet<BackendCommandName> = new Set(["run.start"]);

/**
 * 只读项目状态、只写旁路文件的命令。
 *
 * 决定与澄清写的是决定文件，不写 `project.json`。它们必须**在运行期间**
 * 可用——运行正等着用户决定——所以不能保存项目状态：后台运行正在改它，
 * 保存会写回命令加载时的旧快照，把运行进度抹掉。
 */
const SIDECAR_COMMANDS: ReadonlySet<BackendCommandName> = new Set([
  "request.answer",
  "request.approve",
  "request.deny",
]);

/** 只操作活跃会话句柄的控制命令：不触发整份项目状态回写。 */
const LIVE_CONTROL_COMMANDS: ReadonlySet<BackendCommandName> = new Set([
  "member.send",
  "member.input.enable",
  "member.revoke",
]);

/** 不改变项目状态、只读取文件产物的命令：不触发整份状态回写。 */
const READ_ONLY_COMMANDS: ReadonlySet<BackendCommandName> = new Set(["artifact.preview"]);

/**
 * 自己在处理函数内完成持久化的命令。
 *
 * `project.configure` 要先校验两个选择再把一份完整状态落盘，成功后才更新
 * 最近目录；派发层不能再保存一次（会绕过失败时保留旧项目的语义）。
 */
const PRE_SAVED_COMMANDS: ReadonlySet<BackendCommandName> = new Set([
  "project.configure",
]);

export const IMPLEMENTED_COMMANDS: ReadonlySet<BackendCommandName> = new Set([
  "project.open",
  "project.configure",
  "agent.refresh",
  "agent.select",
  "agent.add",
  "agent.models",
  "task.create",
  "task.update",
  "task.confirm",
  "run.start",
  "run.cancel",
  "run.retry",
  "request.answer",
  "request.approve",
  "request.deny",
  "attempt.stop",
  "member.send",
  "member.input.enable",
  "member.revoke",
  "artifact.preview",
  "verification.run",
  "terminal.attach",
  "terminal.detach",
  "terminal.takeover",
  "terminal.release",
  "terminal.input",
  "terminal.resize",
  "delivery.approve",
  "delivery.reject",
  "preferences.export",
  "preferences.import",
  "release.audit",
  "workspace.init",
]);

/**
 * 按项目根目录起一个服务。
 *
 * 这是 CLI 与将来桌面客户端共用的入口：快照来自读模型，状态来自项目文件，
 * 事件序号来自事件流（没有事件流时为 0）。
 */
export const createService = (options: {
  root: string;
  dataDir?: string;
  /**
   * 事件流；给出时运行期间的节点状态与待批请求会作为事件推出去，且快照的
   * `lastSeq` 与它一致，客户端才能正确续订。
   */
  events?: EventStream;
  /**
   * 事件日志文件（JSONL）。与 `events` 二选一：
   *
   * 给出时新建一个挂在该文件上的事件流——启动从日志恢复（序号续接），
   * 每条新事件同步追加。没有它时事件只在内存里，**重启后序号从 0 重来**，
   * 客户端带着旧的 `afterSeq` 重连会读到另一条时间线。
   */
  eventLogPath?: string;
  configs?: () => Promise<import("../core/contracts.js").CapabilitySet[]>;
  /** 终端宿主（Task 7）；缺省新建一个 ConPTY 宿主（创建时不启动进程）。 */
  terminalHost?: TerminalHost;
  /** 测试/集成注入的运行端口工厂；生产不传。 */
  runPortFactory?: (config: LaunchConfig) => RuntimePort;
  /** 测试/集成注入的候选发现；生产不传（真实扫描本机）。 */
  discoverCandidates?: () => Promise<Candidate[]>;
  /** 测试/集成注入的许可往返探测；生产不传（真实探测）。 */
  permissionProbe?: import("../cli/tasks.js").RunTaskOptions["permissionProbe"];
  /** 测试/集成注入的写边界探测；生产不传（真实探测）。 */
  scopeProbe?: import("../cli/tasks.js").RunTaskOptions["scopeProbe"];
  /** 测试/集成注入的 Lead 动态规划器（P1）；生产不传走选定 Lead 运行时。 */
  planner?: LeadPlanner;
  now?: () => string;
}): BackendService => {
  const events =
    options.events ??
    (options.eventLogPath
      ? new EventStream({ log: new EventLog(options.eventLogPath), ...(options.now ? { now: options.now } : {}) })
      : undefined);
  // 保存目录缺省时与 loadProjectState 的缺省保持一致：回执持久化与状态
  // 必须落在同一个目录，否则重启后既读不回执、也不知道该对账哪个项目。
  const dataDir = options.dataDir ?? dataDirFor(options.root);
  const terminalHost =
    options.terminalHost ??
    (process.platform === "win32"
      ? new ConPtyTerminalHost({
          ...(options.now ? { now: options.now } : {}),
          statePath: path.join(dataDir, "terminals.json"),
        })
      : new PosixTerminalHost({
          ...(options.now ? { now: options.now } : {}),
          statePath: path.join(dataDir, "terminals.json"),
        }));
  let service: BackendService | undefined;
  const snapshot = snapshotSource({
    root: options.root,
    dataDir,
    ...(options.now ? { now: options.now } : {}),
    ...(events ? { lastSeq: () => events!.lastSeq } : {}),
    ...(options.configs ? { configs: options.configs } : {}),
    terminalHost,
    canControlRun: (run) => service?.controlsRun(run.runId) === true,
  });
  service = new BackendService({
    root: options.root,
    dataDir,
    ...(options.now ? { now: options.now } : {}),
    ...(events ? { events } : {}),
    terminalHost,
    ...(options.runPortFactory ? { runPortFactory: options.runPortFactory } : {}),
    ...(options.discoverCandidates ? { discoverCandidates: options.discoverCandidates } : {}),
    ...(options.permissionProbe ? { permissionProbe: options.permissionProbe } : {}),
    ...(options.scopeProbe ? { scopeProbe: options.scopeProbe } : {}),
    ...(options.configs ? { configs: options.configs } : {}),
    ...(options.planner ? { planner: options.planner } : {}),
    snapshot,
  });
  return service;
};
