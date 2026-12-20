/**
 * 传输无关的前端客户端（前后端架构 Task 6）。
 *
 * 打开时先取当前快照，再从快照的 lastSeq 订阅后续事件。事件按 eventId
 * 去重、按 seq 排序；发现序号缺口就丢弃本地增量并重新取快照。命令一律带
 * commandId：同一个 commandId 只发送一次。传输失败一律报告为 unknown，
 * 客户端不改本地视图去"猜"结果。
 */

import { randomUUID } from "node:crypto";

import type { ViewState } from "../ui/transcript.js";
import {
  applyBackendEvent,
  createViewState,
  reduceView,
  viewFromSnapshot,
  type UiPane,
  type ViewEvent,
} from "../ui/transcript.js";
import {
  managementCommands,
  type ManagementAction,
} from "../ui/management.js";
import {
  assertCommandRoutable,
  validateEvent,
  validateSnapshot,
  type ClientCommand,
  type ClientReceipt,
  type BackendEvent,
  type BackendSnapshot,
  type BackendTransport,
  type BackendCommandEnvelope,
  type CommandReceipt,
  type SnapshotQuery,
} from "./contracts.js";
import {
  createTerminalPane,
  reduceTerminalPane,
  terminalCommands,
  type TerminalAction,
  type TerminalPaneInput,
  type TerminalPaneState,
} from "./terminal-pane.js";

export interface ClientStats {
  /** 已应用的唯一事件数。 */
  events: number;
  /** 因 eventId 重复而丢弃的事件数。 */
  duplicates: number;
  /** 序号不晚于已处理位置而丢弃的事件数（重放或迟到）。 */
  stale: number;
  /** 因序号缺口而触发的快照重载次数。 */
  reloads: number;
  /** 因订阅断开而触发的重连次数。 */
  reconnects: number;
  /** 重载快照失败的次数；失败时保持当前视图。 */
  reloadFailures: number;
  /** 结构不合法或载荷不完整而被忽略的事件数。 */
  rejected: number;
}

/** 去重窗口：只保留最近若干个 eventId，防止长时间运行后无限增长。 */
const SEEN_LIMIT = 512;

/** 自动重载连续不前进的次数上限；达到后停止自动重载并标记 stale。 */
const MAX_STALLED_RELOADS = 3;

/**
 * 本进程内的 CLI 客户端身份。
 *
 * 终端命令必须带身份（后端按信封核验），所以每个构造客户端的入口都要给
 * 一个。三个 CLI 入口共用这一个值：同一次运行里它们是同一个客户端。
 */
export const CLI_CLIENT_ID = "boss-cli";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type Subscriber = (snapshot: BackendSnapshot, view: ViewState) => void;

export class FrontendClient {
  readonly #transport: BackendTransport;
  readonly #receipts = new Map<string, Promise<ClientReceipt>>();
  /** 按到达顺序排列的最近 eventId；最老的先淘汰。 */
  readonly #seen: string[] = [];
  readonly #seenIndex = new Set<string>();
  readonly #subscribers = new Set<Subscriber>();
  #snapshot: BackendSnapshot | null = null;
  #view: ViewState = createViewState([]);
  #runId: string | undefined;
  /**
   * 订阅要按哪次运行过滤；只有调用方**显式点名**运行时才设。
   *
   * 不能直接用 `#runId`：打开已有运行的项目时它就是那次旧运行，而客户端还要
   * 能启动新运行——按旧运行过滤会把新运行的事件全部丢掉，`startRun` 等不到
   * 起始行，一直等到超时。显式点名（`run watch`）才需要只看那一次运行。
   */
  #scopedRunId: string | undefined;
  #subscription: { close(): void } | null = null;
  #closed = false;
  #lastSeq = -1;
  /** 已从订阅取到、交给处理的事件数。 */
  #arrived = 0;
  /** 已处理完的事件数；与 #arrived 相等时说明已到达的事件都处理完了。 */
  #processed = 0;
  /** 连续多少次自动重载后快照的 lastSeq 没有前进。 */
  #stalledReloads = 0;
  /** 上次重载失败：本地视图可能落后于后端，命令要等重新取到快照。 */
  #stale = false;
  /**
   * 各运行报告的终态，按 runId 保存，直到调用方取走。
   *
   * 单个槽位会被别的运行覆盖：另一次运行先结束时，本次运行等到的就是它的
   * 终态。同屏界面里多个运行同时在跑是常态，不是例外。
   */
  #finishedByRun = new Map<string, { runId: string; status: string; reason?: string }>();
  /** 最近一次报告结束的运行；旧读取方仍按"当前这次"读。 */
  #finished: { runId: string; status: string; reason?: string } | null = null;
  #stats: ClientStats = {
    events: 0,
    duplicates: 0,
    stale: 0,
    reloads: 0,
    reconnects: 0,
    reloadFailures: 0,
    rejected: 0,
  };
  #waiters: Array<{ check: () => boolean; resolve: () => void }> = [];
  /**
   * 本客户端的身份；写进每条命令的信封。
   *
   * 后端按信封核验终端命令的身份，`payload.operator` 只能重复它——客户端
   * 自报的值不作数，否则任何客户端都能冒名顶替租约持有者。省略时终端命令
   * 会被 `ERR_REQUIRED_FIELD` 拒。
   */
  readonly #client: string | undefined;

  constructor(transport: BackendTransport, options: { client?: string } = {}) {
    this.#transport = transport;
    this.#client = options.client;
  }

  get snapshot(): BackendSnapshot {
    if (!this.#snapshot) throw new Error("client is not open");
    return this.#snapshot;
  }

  get view(): ViewState {
    return this.#view;
  }

  get stats(): ClientStats {
    return { ...this.#stats };
  }

  /** 后端报告运行结束时带上运行标识；否则为 null。 */
  get finished(): { runId: string; status: string; reason?: string } | null {
    return this.#finished;
  }

  /**
   * 某次运行的终态；没报告过结束则为 null。
   *
   * 每次运行各自存一份，不受别的运行先结束影响。
   */
  finishedOf(runId: string): { runId: string; status: string; reason?: string } | null {
    return this.#finishedByRun.get(runId) ?? null;
  }

  /** 取走某次运行的终态；取走后不再保留，调用方要负责处理。 */
  takeFinished(runId: string): { runId: string; status: string; reason?: string } | null {
    const value = this.#finishedByRun.get(runId) ?? null;
    if (value) this.#finishedByRun.delete(runId);
    return value;
  }

  get runId(): string | undefined {
    return this.#runId;
  }

  /** 快照是否已过期（重载失败后为 true，直到重新取到快照）。 */
  get stale(): boolean {
    return this.#stale;
  }

  /**
   * 取快照并开始订阅。快照不可信时拒绝打开：契约版本不符、路由不完整、
   * 请求与窗格归属不一致都不允许显示成可控会话。
   */
  async open(query: SnapshotQuery = {}): Promise<BackendSnapshot> {
    if (this.#snapshot) throw new Error("client is already open");
    const snapshot = await this.#load(query);
    this.#runId = snapshot.run?.runId ?? query.runId;
    this.#scopedRunId = query.runId;
    this.#startSubscription();
    return snapshot;
  }

  /** 已到达的事件是否都处理完了。 */
  get settled(): boolean {
    return this.#arrived === this.#processed;
  }

  /**
   * 等订阅把已经到达的事件取完并处理完。
   *
   * 命令回执之前发布的事件按约定先于回执送达；回执到手时它们可能还在
   * 传输的队列里。这里空转到"一轮之内没有新事件到达也没有事件在处理"为止。
   */
  async sync(turns = 20): Promise<void> {
    let stable = 0;
    for (let index = 0; index < turns && stable < 2; index += 1) {
      const arrived = this.#arrived;
      const processed = this.#processed;
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      if (this.#arrived === arrived && this.#processed === processed && this.settled) {
        stable += 1;
      } else {
        stable = 0;
      }
    }
  }

  /** 重新取快照并从新快照的 lastSeq 重新订阅。 */
  async reload(query: SnapshotQuery = {}): Promise<BackendSnapshot> {
    const snapshot = await this.#load({ runId: this.#runId, ...query });
    this.#runId = snapshot.run?.runId ?? this.#runId;
    // 显式点名了就按那次运行过滤；没点名就保持原样（可能一直不过滤）。
    if (query.runId !== undefined) this.#scopedRunId = query.runId;
    this.#stopSubscription();
    this.#startSubscription();
    return snapshot;
  }

  onChange(subscriber: Subscriber): () => void {
    this.#subscribers.add(subscriber);
    return () => {
      this.#subscribers.delete(subscriber);
    };
  }

  /** 等到条件成立或超时；超时返回 false，不抛错。 */
  async waitFor(check: () => boolean, timeoutMs = 2_000): Promise<boolean> {
    if (check()) return true;
    return new Promise<boolean>((resolve) => {
      const waiter = {
        check,
        resolve: () => {
          clearTimeout(timer);
          this.#waiters = this.#waiters.filter((entry) => entry !== waiter);
          resolve(true);
        },
      };
      const timer = setTimeout(() => {
        this.#waiters = this.#waiters.filter((entry) => entry !== waiter);
        resolve(check());
      }, timeoutMs);
      this.#waiters.push(waiter);
    });
  }

  /** 浏览动作：只改本地视图，永远不发送命令。 */
  browse(action: ManagementAction): void {
    if (!this.#snapshot) return;
    const event = this.#localEvent(action);
    if (event) this.#view = reduceView(this.#view, event);
    this.#notify();
  }

  /** 管理区动作：先在本地确认能产生命令，再发送并返回回执。 */
  async act(action: ManagementAction): Promise<ClientReceipt[]> {
    const commands = managementCommands(this.#view, action);
    const receipts: ClientReceipt[] = [];
    for (const command of commands) {
      receipts.push(await this.send(command));
    }
    return receipts;
  }

  /** 终端动作：没有租约就没有输入命令。 */
  async terminal(paneId: string, action: TerminalAction): Promise<ClientReceipt[]> {
    const pane = this.#view.panes.find((entry) => entry.id === paneId);
    if (!pane) return [];
    // 接管请求里的 operator 必须就是本客户端：后端按信封身份核验，客户端
    // 自报别的名字只会被 ERR_TAKEOVER_NOT_OWNER 拒。与其送一条注定被拒的
    // 命令，不如在这里不产生它——用户看到的是"没有动作"，不是一条假回执。
    if (action.type === "takeover" && this.#client !== undefined && action.operator !== this.#client) {
      return [];
    }
    const state = this.#terminalState(pane);
    const commands = terminalCommands(state, action);
    const receipts: ClientReceipt[] = [];
    for (const command of commands) {
      receipts.push(await this.send(command));
    }
    return receipts;
  }

  /** 发送一条命令；同一 commandId 只发送一次。 */
  async send(command: ClientCommand): Promise<ClientReceipt> {
    const commandId = command.commandId ?? randomUUID();
    const existing = this.#receipts.get(commandId);
    if (existing) return existing;
    assertCommandRoutable({ ...command, commandId } as ClientCommand);
    // 未绑定项目时只有引导命令可以发出；其余命令没有 projectId 可带。
    const bootstrap = command.type === "project.open" || command.type === "agent.refresh";
    if (!this.#snapshot && !bootstrap) {
      throw new Error(`no project is open: ${command.type} cannot be sent`);
    }
    const acceptedAt = new Date().toISOString();
    if (this.#closed) {
      // 关闭之后不再向传输提交命令：传输可能已经释放，提交结果不可信。
      return {
        commandId,
        type: command.type,
        acceptedAt,
        completedAt: acceptedAt,
        status: "unknown",
        detail: "client is closed",
        code: null,
        result: null,
      };
    }
    if (this.#stale) {
      // 快照过期后本地视图不可信：不允许凭它发命令，必须先重新取快照。
      return {
        commandId,
        type: command.type,
        acceptedAt,
        completedAt: acceptedAt,
        status: "rejected",
        detail: "snapshot is stale; reload required",
        code: null,
        result: null,
      };
    }
    const { type, commandId: _ignored, ...payload } = command;
    const envelope: BackendCommandEnvelope = {
      commandId,
      type,
      // 未绑定项目时省略这个键：后端把"缺失"读作"尚未绑定项目"，
      // 空字符串是非法值（看起来像一个真实标识，日志与审计无法区分）。
      ...(this.#snapshot ? { projectId: this.#snapshot.project.projectId } : {}),
      // 身份只认信封；终端命令缺它会被拒，非终端命令带上也无害。
      ...(this.#client !== undefined ? { client: this.#client } : {}),
      payload,
    };
    const promise = this.#execute(envelope, acceptedAt);
    this.#receipts.set(commandId, promise);
    return promise;
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#stopSubscription();
    this.#transport.close();
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) waiter.resolve();
  }

  async #execute(
    envelope: BackendCommandEnvelope,
    acceptedAt: string,
  ): Promise<ClientReceipt> {
    try {
      const receipt = await this.#transport.execute(envelope);
      // 回执必须回指原命令；否则视为未知结果。
      if (receipt.commandId !== envelope.commandId) {
        return {
          commandId: envelope.commandId,
          type: envelope.type,
          acceptedAt,
          completedAt: null,
          status: "unknown",
          detail: "receipt does not match the command",
          code: null,
        result: null,
        };
      }
      return receipt;
    } catch (error) {
      return {
        commandId: envelope.commandId,
        type: envelope.type,
        acceptedAt,
        completedAt: null,
        status: "unknown",
        detail: error instanceof Error ? error.message : String(error),
        code: null,
        result: null,
      };
    }
  }

  async #load(query: SnapshotQuery): Promise<BackendSnapshot> {
    const snapshot = await this.#transport.snapshot(query);
    const problems = validateSnapshot(snapshot);
    if (problems.length > 0) {
      const detail = problems
        .map((problem) => `${problem.path}: ${problem.detail}`)
        .join("; ");
      throw new Error(`backend snapshot rejected: ${detail}`);
    }
    this.#snapshot = snapshot;
    this.#view = viewFromSnapshot(snapshot);
    this.#lastSeq = snapshot.lastSeq;
    this.#seen.length = 0;
    this.#seenIndex.clear();
    this.#finished = null;
    // 按运行保存的终态不随重载清空：`startRun` 等待期间视图会被重载，
    // 清掉就等于把已经到达的终态丢掉，等待方永远等不到。
    this.#stale = false;
    this.#notify();
    return snapshot;
  }

  #startSubscription(): void {
    const afterSeq = this.#lastSeq;
    const iterable = this.#transport.subscribe(afterSeq, this.#scopedRunId);
    let stopped = false;
    const iterator = iterable[Symbol.asyncIterator]();
    const close = (): void => {
      stopped = true;
      void iterator.return?.(undefined);
    };
    this.#subscription = { close };
    void (async () => {
      try {
        while (!stopped) {
          const next = await iterator.next();
          if (next.done || stopped) break;
          this.#arrived += 1;
          await this.#onEvent(next.value);
        }
      } catch {
        // 订阅断开：交给下面的重连逻辑。
      }
      if (!stopped && !this.#closed) {
        this.#stats.reconnects += 1;
        try {
          await this.reload();
        } catch {
          // 重载失败时保持当前视图，等待调用方重试。
          this.#stats.reloadFailures += 1;
          this.#stale = true;
        }
      }
    })();
  }

  #stopSubscription(): void {
    this.#subscription?.close();
    this.#subscription = null;
  }

  async #onEvent(raw: unknown): Promise<void> {
    if (this.#closed) return;
    try {
      await this.#applyEvent(raw);
    } finally {
      this.#processed += 1;
      this.#notify();
    }
  }

  async #applyEvent(raw: unknown): Promise<void> {
    const problems = validateEvent(raw);
    if (problems.length > 0) {
      this.#stats.rejected += 1;
      return;
    }
    const event = raw as BackendEvent;
    // 去重先于一切：同一个 eventId 重放（包括 snapshot.invalidated）不再处理。
    if (this.#seenIndex.has(event.eventId)) {
      this.#stats.duplicates += 1;
      return;
    }
    // 后端宣布当前快照作废：丢弃本地增量，从新快照的序号重新订阅。
    if (event.kind === "snapshot.invalidated") {
      this.#remember(event.eventId);
      // 序号不晚于当前快照：这份快照已经包含了这次作废（我们刚重载过），
      // 重放它不能再触发一次重载。窗口在重载时清空，所以不能只靠去重。
      if (event.seq <= this.#lastSeq) {
        this.#stats.stale += 1;
        return;
      }
      await this.#autoReload();
      return;
    }
    // 缺口：中间有事件没收到，不能把后面的事件直接接上。
    if (event.seq > this.#lastSeq + 1) {
      this.#remember(event.eventId);
      await this.#autoReload();
      return;
    }
    this.#remember(event.eventId);
    if (event.seq <= this.#lastSeq) {
      // 序号不前进：重放或迟到的事件，由序号拦住，不再次应用。
      this.#stats.stale += 1;
      return;
    }
    this.#lastSeq = event.seq;
    this.#stats.events += 1;
    const next = applyBackendEvent(this.#view, event);
    if (next === this.#view) {
      // 载荷不完整或不属于任何窗格：计入 rejected，序号照常前进。
      this.#stats.rejected += 1;
    } else {
      this.#view = next;
    }
    this.#view.lastSeq = event.seq;
    if (this.#snapshot) this.#snapshot = { ...this.#snapshot, lastSeq: event.seq };
    if (event.kind === "run.started") {
      // 新运行的标识以事件为准，后续重载与重连都指向它。
      // 真服务发扁平 payload，过渡桥接发嵌套的 { run: {...} }，两种都认。
      const nested = event.payload.run;
      const run = isRecord(nested) ? nested : event.payload;
      if (typeof run.runId === "string" && run.runId) {
        this.#runId = run.runId;
      }
    }
    if (event.kind === "run.finished") {
      const runId = String(event.payload.runId ?? this.#runId ?? "");
      const reason = event.payload.reason;
      const finished = {
        runId,
        status: String(event.payload.status ?? ""),
        // 失败或阻塞的原因随事件到达；正常运行为 null。
        ...(typeof reason === "string" && reason ? { reason } : {}),
      };
      this.#finished = finished;
      // 同时按运行存一份：别的运行先结束不能顶掉这次运行的终态。
      if (runId) this.#finishedByRun.set(runId, finished);
    }
  }

  /**
   * 事件触发的自动重载。
   *
   * 重载不保证消除不一致：快照的 lastSeq 不前进时缺口判定会永远成立。实测未加
   * 保护时 1.5 秒内触发 5000 次重载并耗尽堆。所以这里只在快照确实前进时继续，
   * 连续不前进达到上限就停止并标记 stale，把控制权交回调用方。
   */
  async #autoReload(): Promise<void> {
    // 已判定过期：不再自动重载，等调用方显式 reload()。
    if (this.#closed || this.#stale) return;
    const before = this.#lastSeq;
    this.#stats.reloads += 1;
    try {
      await this.reload();
    } catch {
      this.#stats.reloadFailures += 1;
      this.#stale = true;
      return;
    }
    if (this.#lastSeq > before) {
      this.#stalledReloads = 0;
      return;
    }
    this.#stalledReloads += 1;
    if (this.#stalledReloads >= MAX_STALLED_RELOADS) {
      // 快照不再前进：继续重载只会打满 CPU 并把后端用快照请求打爆。
      this.#stats.reloadFailures += 1;
      this.#stale = true;
    }
  }

  #remember(eventId: string): void {
    this.#seen.push(eventId);
    this.#seenIndex.add(eventId);
    while (this.#seen.length > SEEN_LIMIT) {
      const oldest = this.#seen.shift();
      if (oldest !== undefined) this.#seenIndex.delete(oldest);
    }
  }

  #terminalState(pane: UiPane): TerminalPaneState {
    const input: TerminalPaneInput = {
      paneId: pane.id,
      runId: pane.runId ?? "",
      nodeId: pane.nodeId,
      attemptId: pane.attemptId,
      agentId: pane.agentId,
      attach: pane.attach,
      operator: pane.operator,
      capabilities: pane.capabilities,
      manualTakeover: pane.manualTakeover,
      screen: pane.screen,
    };
    let state = createTerminalPane(input);
    // 终端状态由后端事件驱动；这里用当前视图里的等价事件重建，保证与归并结果一致。
    if (pane.attach === "taken-over" && pane.operator) {
      state = reduceTerminalPane(state, {
        eventId: "view",
        seq: 0,
        time: "",
        origin: "user",
        source: "terminal",
        // 本地重建用的等价事件：补上通道，形状与真后端事件一致。
        channel: { kind: "project", projectId: pane.runId ?? "" },
        kind: "terminal.takeover",
        payload: { paneId: pane.id, operator: pane.operator },
      });
    } else if (pane.attach === "observing" || pane.attach === "detached") {
      state = reduceTerminalPane(state, {
        eventId: "view",
        seq: 0,
        time: "",
        origin: "host",
        source: "terminal",
        channel: { kind: "project", projectId: pane.runId ?? "" },
        kind: "pane.attach",
        payload: { paneId: pane.id, attach: pane.attach, operator: null },
      });
    }
    return state;
  }

  #localEvent(action: ManagementAction): ViewEvent | null {
    switch (action.type) {
      case "scroll":
        return { type: "scroll", paneId: action.paneId, delta: action.delta };
      case "search":
        return { type: "search", paneId: action.paneId, query: action.query };
      case "expand":
        return { type: "expand", paneId: action.paneId };
      case "focusPane":
        return { type: "focus", paneId: action.paneId };
      case "focus":
        // 切到管理区（Tab）；不带 focus 时回到窗格。
        return action.focus === undefined
          ? { type: "focus", paneId: action.paneId }
          : { type: "focus", paneId: action.paneId, focus: action.focus };
      default:
        return null;
    }
  }

  #notify(): void {
    if (this.#snapshot) {
      for (const subscriber of this.#subscribers) {
        try {
          subscriber(this.#snapshot, this.#view);
        } catch {
          // 订阅者自己的错误（渲染 bug）不能杀掉事件流或把客户端置为 stale：
          // 那会让此后所有命令被拒，而问题只在这一个订阅者身上。
          this.#stats.rejected += 1;
        }
      }
    }
    const ready = this.#waiters.filter((waiter) => waiter.check());
    for (const waiter of ready) waiter.resolve();
  }
}
