/**
 * 终端宿主（前后端架构 Task 7）。
 *
 * 在 `TerminalHost` 接口之上维护一次进程会话的生命周期：
 * - 会话：创建/读屏/调整尺寸/接入/分离/停止；进程退出或停止后保留停止
 *   报告与最终证据；
 * - 接管租约：同一时刻一个会话只有一个独占租约；只有持有者能写输入；
 *   释放/分离/停止都会把租约标成已释放（`releasedAt`）；
 * - 输入审计：每次成功写入记录 会话/操作者/请求字节数/实际写入字节数/时间；
 * - 人工接管：屏幕出现无法解析的许可提示时把 `attachState` 标成
 *   `manual-takeover`——**只标状态，不合成 RequestRef**。
 *
 * 屏幕缓冲属于终端宿主，与结构化会话的 transcript 完全分开存储；读屏、
 * 取快照、观察浏览都不会向进程写入任何字节。
 *
 * Windows 实现用 `src/terminal/conpty.ts`（`boss-conpty.exe`）；进程工厂
 * 可注入，测试用假进程也能覆盖租约/审计/生命周期，真实 ConPTY 另测。
 */

import type {
  Route,
  ScreenBuffer,
  TakeoverLease,
  TerminalAttachState,
  TerminalSession,
} from "../core/contracts.js";
import { ConPtyProcess, type ConPtyProcessOptions } from "./conpty.js";
import { TerminalScreen } from "./screen.js";
import {
  TerminalStateStore,
  type StoredTerminalState,
  type StoredTerminalStatus,
} from "./store.js";
import type {
  TerminalHost,
  TerminalInputRecord,
  TerminalLaunchSpec,
  TerminalPaneRecord,
  TerminalStopReport,
} from "./contracts.js";

/** 终端宿主实现版本；写进包证据（`tools/package-evidence.mjs`）。 */
export const TERMINAL_HOST_VERSION = "0.1.0";

/** 宿主看到的进程最小面；`ConPtyProcess` 满足它，测试可替换。 */
export interface TerminalProcess {
  readonly screen: {
    snapshot(): ScreenBuffer;
    resize(columns: number, rows: number): void;
  };
  readonly exited: boolean;
  readonly exit: { code: number | null; signal: string | null };
  writeInput(data: Buffer | string): number;
  resize(columns: number, rows: number): void;
  stop(timeoutMs?: number): Promise<{
    exitCode: number | null;
    signal: string | null;
    exitedBeforeStop: boolean;
    evidence: string[];
    stderr: string;
  }>;
}

export interface ConPtyTerminalHostOptions {
  now?: () => string;
  /** 进程工厂；缺省用真实 ConPTY（`ConPtyProcess`）。 */
  spawn?: (options: ConPtyProcessOptions) => TerminalProcess;
  /** 原生辅助进程路径；缺省按候选位置查找。 */
  helperPath?: string;
  /** 提示检测器；缺省 `detectUnparsedPrompt`。 */
  detectPrompt?: (screen: ScreenBuffer) => boolean;
  /**
   * 持久化文件（通常是 `<dataDir>/terminals.json`）。给出时会话元数据、
   * 租约历史与输入审计落盘，启动时装载并把上次残留的 `running` 会话对账
   * 为 `interrupted`（Task 9）。不给出时只在内存里。
   */
  statePath?: string;
}

/** 带稳定错误码的宿主错误；消息以错误码开头，便于日志与测试辨认。 */
export interface TerminalHostError extends Error {
  code: string;
}

const hostError = (code: string, message: string): TerminalHostError =>
  Object.assign(new Error(`${code}: ${message}`), { code });

const PROMPT_PATTERNS: readonly RegExp[] = [
  /\(\s*y\s*\/\s*n\s*\)/i,
  /\[\s*y\s*\/\s*n\s*\]/i,
  /\[\s*n\s*\/\s*y\s*\]/i,
  /\bdo you want to\b/i,
  /\bwould you like to\b/i,
  /\b(allow|approve|grant)\b.{0,80}\b(yes|no|once|always|deny|reject)\b/i,
  /\bpermission (required|needed|to (run|edit|write|execute|read))\b/i,
  /\bpress (enter|y)\b.{0,30}\b(allow|approve|confirm)\b/i,
];

/**
 * 屏幕是否显示了一个无法解析的许可提示（人工接管的判据）。
 *
 * 只看屏幕文本的模式，不解析成任何结构化请求；命中时宿主只把会话标成
 * `manual-takeover`。普通输出（例如测试名里带 "permission" 的任务日志）
 * 不会仅因出现一个词就被当成提示——模式要求完整的问答/许可措辞。
 */
export const detectUnparsedPrompt = (screen: ScreenBuffer): boolean => {
  const text = screen.lines.join("\n");
  return PROMPT_PATTERNS.some((pattern) => pattern.test(text));
};

interface HostSession {
  spec: TerminalLaunchSpec;
  paneId: string;
  process: TerminalProcess;
  attached: boolean;
  columns: number;
  rows: number;
  createdAt: string;
  stoppedAt: string | null;
  report: TerminalStopReport | null;
  status: StoredTerminalStatus;
}

/** 重启后装载出来的会话：进程已经不在了，只剩元数据与停止报告。 */
const deadProcess = (
  columns: number,
  rows: number,
  report: TerminalStopReport | null,
): TerminalProcess => {
  const screen = new TerminalScreen(columns, rows);
  const exit = { code: report?.exitCode ?? null, signal: report?.signal ?? null };
  return {
    screen,
    exited: true,
    exit,
    writeInput: () => 0,
    resize: (cols, rws) => screen.resize(cols, rws),
    stop: async () => ({
      exitCode: exit.code,
      signal: exit.signal,
      exitedBeforeStop: true,
      evidence: [...(report?.evidence ?? ["restart-restored"])],
      stderr: "",
    }),
  };
};

const copyRoute = (route: Route): Route => ({
  projectId: route.projectId,
  runId: route.runId,
  revision: route.revision,
  nodeId: route.nodeId,
  attemptId: route.attemptId,
  sessionId: route.sessionId,
});

export class ConPtyTerminalHost implements TerminalHost {
  readonly #now: () => string;
  readonly #spawn: (options: ConPtyProcessOptions) => TerminalProcess;
  readonly #helperPath: string | undefined;
  readonly #detectPrompt: (screen: ScreenBuffer) => boolean;
  readonly #sessions = new Map<string, HostSession>();
  /** 创建顺序；决定 sessions()/panes() 的稳定顺序。 */
  readonly #order: string[] = [];
  readonly #leases: TakeoverLease[] = [];
  readonly #inputLog: TerminalInputRecord[] = [];
  readonly #store: TerminalStateStore | null;

  constructor(options: ConPtyTerminalHostOptions = {}) {
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#spawn =
      options.spawn ??
      ((processOptions) =>
        new ConPtyProcess({
          ...processOptions,
          ...(options.helperPath ? { helperPath: options.helperPath } : {}),
        }));
    this.#helperPath = options.helperPath;
    this.#detectPrompt = options.detectPrompt ?? detectUnparsedPrompt;
    this.#store = options.statePath ? new TerminalStateStore(options.statePath) : null;
    if (this.#store) this.#restore(this.#store.load());
  }

  /**
   * 装载上次留下的终端状态并对账（Task 9）。
   *
   * 上一进程的伪控制台进程已经随属主一起结束：标着 `running` 的会话改成
   * `interrupted` 并补停止报告，未释放的租约补 `releasedAt`（否则重启后
   * 一个已经不存在的进程还"持有"租约，谁也无法接管）；窗格以 detached 的
   * 形式留在记录里，不能被 attach/input（宿主没有它的进程句柄）。对账结果
   * 写回磁盘。
   */
  #restore(stored: StoredTerminalState): void {
    let changed = false;
    for (const entry of stored.sessions) {
      if (
        !entry ||
        typeof entry.sessionId !== "string" ||
        typeof entry.route !== "object" ||
        entry.route === null
      ) {
        continue;
      }
      const columns = Math.max(1, Math.floor(Number(entry.columns) || 80));
      const rows = Math.max(1, Math.floor(Number(entry.rows) || 24));
      const interrupted = entry.status === "running" || !entry.status;
      let report: TerminalStopReport | null = entry.report
        ? { ...entry.report, evidence: [...(entry.report.evidence ?? [])] }
        : null;
      if (interrupted) {
        report = {
          sessionId: entry.sessionId,
          exitCode: null,
          signal: null,
          stoppedAt: this.#now(),
          evidence: ["restart-reconciled:owner-process-gone"],
          exited: true,
        };
        changed = true;
      } else if (!report) {
        report = {
          sessionId: entry.sessionId,
          exitCode: null,
          signal: null,
          stoppedAt: typeof entry.lastSeenAt === "string" ? entry.lastSeenAt : this.#now(),
          evidence: [`restart-restored:${entry.status}`],
          exited: entry.status !== "stopped",
        };
        changed = true;
      }
      const status: StoredTerminalStatus = interrupted
        ? "interrupted"
        : entry.status;
      const session: HostSession = {
        spec: {
          sessionId: entry.sessionId,
          route: copyRoute(entry.route),
          paneId: entry.paneId,
          configId: entry.configId ?? "",
          product: entry.product ?? "",
          role: entry.role ?? "terminal",
          executable: entry.executable ?? "",
          argv: Array.isArray(entry.argv) ? [...entry.argv] : [],
          cwd: entry.cwd ?? "",
          columns,
          rows,
        },
        paneId: entry.paneId ?? `pane_${entry.route.nodeId}`,
        process: deadProcess(columns, rows, report),
        attached: false,
        columns,
        rows,
        createdAt: entry.createdAt ?? this.#now(),
        stoppedAt: report.stoppedAt,
        report,
        status,
      };
      this.#sessions.set(entry.sessionId, session);
      this.#order.push(entry.sessionId);
    }
    for (const lease of stored.leases) {
      if (!lease || typeof lease.sessionId !== "string") continue;
      if (lease.releasedAt === null) {
        this.#leases.push({ ...lease, releasedAt: this.#now() });
        changed = true;
      } else {
        this.#leases.push({ ...lease });
      }
    }
    for (const record of stored.inputLog) {
      if (record && typeof record.sessionId === "string") {
        this.#inputLog.push({ ...record });
      }
    }
    if (changed) this.#persist();
  }

  /** 把当前元数据写回持久化文件（未配置 statePath 时不做任何事）。 */
  #persist(): void {
    if (!this.#store) return;
    const state: StoredTerminalState = {
      version: 1,
      sessions: this.#order.flatMap((sessionId) => {
        const session = this.#sessions.get(sessionId);
        if (!session) return [];
        return [
          {
            sessionId,
            paneId: session.paneId,
            route: copyRoute(session.spec.route),
            configId: session.spec.configId,
            product: session.spec.product,
            role: session.spec.role ?? "terminal",
            executable: session.spec.executable,
            argv: [...session.spec.argv],
            cwd: session.spec.cwd,
            columns: session.columns,
            rows: session.rows,
            createdAt: session.createdAt,
            lastSeenAt: this.#now(),
            ownerPid: process.pid,
            status: session.status,
            attached: session.attached,
            report: session.report
              ? { ...session.report, evidence: [...session.report.evidence] }
              : null,
          },
        ];
      }),
      leases: this.leases(),
      inputLog: this.inputLog(),
    };
    this.#store.save(state);
  }

  /** 创建并启动一个终端会话。`paneId` 缺省为 `pane_<nodeId>`。 */
  async create(spec: TerminalLaunchSpec): Promise<TerminalSession> {
    const existing = this.#sessions.get(spec.sessionId);
    if (existing) {
      throw hostError("ERR_DUPLICATE_SESSION", `terminal session ${spec.sessionId} already exists`);
    }
    if (spec.route.sessionId !== spec.sessionId) {
      throw hostError(
        "ERR_PANE_OWNERSHIP",
        "the launch route sessionId must equal the terminal sessionId",
      );
    }
    const columns = Math.max(1, Math.floor(spec.columns));
    const rows = Math.max(1, Math.floor(spec.rows));
    const process = this.#spawn({
      executable: spec.executable,
      argv: [...spec.argv],
      cwd: spec.cwd,
      ...(spec.env ? { env: { ...spec.env } } : {}),
      columns,
      rows,
      ...(this.#helperPath ? { helperPath: this.#helperPath } : {}),
    });
    const session: HostSession = {
      spec: {
        ...spec,
        route: copyRoute(spec.route),
        argv: [...spec.argv],
        ...(spec.env ? { env: { ...spec.env } } : {}),
        columns,
        rows,
      },
      paneId: spec.paneId ?? `pane_${spec.route.nodeId}`,
      process,
      attached: true,
      columns,
      rows,
      createdAt: this.#now(),
      stoppedAt: null,
      report: null,
      status: "running",
    };
    this.#sessions.set(spec.sessionId, session);
    this.#order.push(spec.sessionId);
    this.#persist();
    return this.#sessionView(session);
  }

  async readScreen(sessionId: string): Promise<ScreenBuffer | null> {
    const session = this.#require(sessionId);
    this.#refresh(session);
    if (!session.attached) return null;
    return session.process.screen.snapshot();
  }

  async writeInput(
    sessionId: string,
    data: Buffer | string,
    operator: string,
  ): Promise<TerminalInputRecord> {
    const session = this.#require(sessionId);
    this.#refresh(session);
    if (!session.attached) {
      throw hostError("ERR_TERMINAL_DETACHED", `terminal session ${sessionId} is detached`);
    }
    if (session.process.exited || session.report !== null) {
      throw hostError("ERR_TERMINAL_EXITED", `terminal session ${sessionId} has exited`);
    }
    // 只有本会话的有效租约持有者能写；校验器已经挡过一次，宿主再挡一次
    // ——宿主是可被直接调用的边界，不能把安全寄托在调用方。
    const lease = this.#activeLease(sessionId);
    if (!lease) {
      throw hostError("ERR_TAKEOVER_REQUIRED", `no active takeover lease for ${sessionId}`);
    }
    if (lease.owner !== operator) {
      throw hostError("ERR_TAKEOVER_NOT_OWNER", `the takeover lease belongs to another client`);
    }
    const bytes = typeof data === "string" ? Buffer.byteLength(data, "utf8") : data.length;
    const written = session.process.writeInput(data);
    const record: TerminalInputRecord = {
      sessionId,
      operator,
      bytes,
      written,
      at: this.#now(),
    };
    this.#inputLog.push(record);
    this.#persist();
    return record;
  }

  async resize(sessionId: string, columns: number, rows: number): Promise<TerminalSession> {
    const session = this.#require(sessionId);
    this.#refresh(session);
    if (!session.attached) {
      throw hostError("ERR_TERMINAL_DETACHED", `terminal session ${sessionId} is detached`);
    }
    const cols = Math.max(1, Math.floor(columns));
    const rws = Math.max(1, Math.floor(rows));
    session.columns = cols;
    session.rows = rws;
    session.spec.columns = cols;
    session.spec.rows = rws;
    session.process.resize(cols, rws);
    this.#persist();
    return this.#sessionView(session);
  }

  async attach(sessionId: string): Promise<TerminalSession> {
    const session = this.#require(sessionId);
    this.#refresh(session);
    if (session.process.exited || session.report !== null) {
      throw hostError("ERR_TERMINAL_EXITED", `terminal session ${sessionId} has exited`);
    }
    session.attached = true;
    this.#persist();
    return this.#sessionView(session);
  }

  async detach(sessionId: string): Promise<TerminalSession> {
    const session = this.#require(sessionId);
    this.#refresh(session);
    if (session.attached) {
      const lease = this.#activeLease(sessionId);
      if (lease) lease.releasedAt = this.#now();
      session.attached = false;
    }
    this.#persist();
    return this.#sessionView(session);
  }

  async takeover(
    sessionId: string,
    operator: string,
  ): Promise<{ session: TerminalSession; lease: TakeoverLease }> {
    const session = this.#require(sessionId);
    this.#refresh(session);
    if (!session.attached) {
      throw hostError("ERR_TERMINAL_DETACHED", `terminal session ${sessionId} is detached`);
    }
    if (session.process.exited || session.report !== null) {
      throw hostError("ERR_TERMINAL_EXITED", `terminal session ${sessionId} has exited`);
    }
    const active = this.#activeLease(sessionId);
    if (active) {
      if (active.owner !== operator) {
        throw hostError(
          "ERR_TAKEOVER_NOT_OWNER",
          `terminal session ${sessionId} is already taken over by another client`,
        );
      }
      return { session: this.#sessionView(session), lease: { ...active } };
    }
    const lease: TakeoverLease = {
      sessionId,
      owner: operator,
      acquiredAt: this.#now(),
      releasedAt: null,
    };
    this.#leases.push(lease);
    this.#persist();
    return { session: this.#sessionView(session), lease: { ...lease } };
  }

  async release(
    sessionId: string,
    operator: string,
  ): Promise<{ session: TerminalSession; lease: TakeoverLease }> {
    const session = this.#require(sessionId);
    this.#refresh(session);
    const active = this.#activeLease(sessionId);
    if (!active) {
      throw hostError("ERR_TAKEOVER_REQUIRED", `no active takeover lease to release`);
    }
    if (active.owner !== operator) {
      throw hostError("ERR_TAKEOVER_NOT_OWNER", `the takeover lease belongs to another client`);
    }
    active.releasedAt = this.#now();
    this.#persist();
    return { session: this.#sessionView(session), lease: { ...active } };
  }

  async stop(sessionId: string): Promise<TerminalStopReport> {
    const session = this.#require(sessionId);
    this.#refresh(session);
    const active = this.#activeLease(sessionId);
    if (active) {
      active.releasedAt = this.#now();
    }
    if (!session.report) {
      const result = await session.process.stop();
      const report: TerminalStopReport = {
        sessionId,
        exitCode: result.exitCode,
        signal: result.signal,
        stoppedAt: this.#now(),
        evidence: [...result.evidence],
        exited: result.exitedBeforeStop,
      };
      session.report = report;
      session.stoppedAt = report.stoppedAt;
    }
    session.status = session.report.exited ? "exited" : "stopped";
    // 停止后窗格进入 detached：快照里不再挂着活着的终端会话。
    session.attached = false;
    this.#persist();
    return { ...session.report, evidence: [...session.report.evidence] };
  }

  sessions(): TerminalSession[] {
    const out: TerminalSession[] = [];
    for (const id of this.#order) {
      const session = this.#sessions.get(id);
      if (!session) continue;
      this.#refresh(session);
      if (!session.attached) continue;
      out.push(this.#sessionView(session));
    }
    return out;
  }

  leases(): TakeoverLease[] {
    return this.#leases.map((lease) => ({ ...lease }));
  }

  /** 生效的接管租约（`releasedAt === null`）。 */
  activeLeases(): TakeoverLease[] {
    return this.#leases
      .filter((lease) => lease.releasedAt === null)
      .map((lease) => ({ ...lease }));
  }

  panes(): TerminalPaneRecord[] {
    const out: TerminalPaneRecord[] = [];
    for (const id of this.#order) {
      const session = this.#sessions.get(id);
      if (!session) continue;
      this.#refresh(session);
      const active = session.attached ? this.#activeLease(id) : undefined;
      const manual = session.attached && this.#manualTakeover(session);
      const attachState: TerminalAttachState = !session.attached
        ? "observe"
        : manual
          ? "manual-takeover"
          : active
            ? "takeover"
            : "observe";
      const attach: TerminalPaneRecord["attach"] = !session.attached
        ? "detached"
        : active
          ? "taken-over"
          : "observing";
      out.push({
        paneId: session.paneId,
        sessionId: id,
        route: copyRoute(session.spec.route),
        configId: session.spec.configId,
        product: session.spec.product,
        role: session.spec.role ?? "terminal",
        columns: session.columns,
        rows: session.rows,
        attach,
        attachState,
        leasedBy: active ? active.owner : null,
        manualTakeover: manual,
        screen: session.attached ? session.process.screen.snapshot() : null,
        alive:
          session.status === "running" &&
          !session.process.exited &&
          session.report === null,
      });
    }
    return out;
  }

  inputLog(): TerminalInputRecord[] {
    return this.#inputLog.map((record) => ({ ...record }));
  }

  stopReports(): TerminalStopReport[] {
    const out: TerminalStopReport[] = [];
    for (const id of this.#order) {
      const session = this.#sessions.get(id);
      if (!session) continue;
      this.#refresh(session);
      if (session.report) {
        out.push({ ...session.report, evidence: [...session.report.evidence] });
      }
    }
    return out;
  }

  #require(sessionId: string): HostSession {
    const session = this.#sessions.get(sessionId);
    if (!session) {
      throw hostError("ERR_UNKNOWN_SESSION", `no terminal session with this id: ${sessionId}`);
    }
    return session;
  }

  #activeLease(sessionId: string): TakeoverLease | undefined {
    for (let index = this.#leases.length - 1; index >= 0; index -= 1) {
      const lease = this.#leases[index]!;
      if (lease.sessionId === sessionId && lease.releasedAt === null) return lease;
    }
    return undefined;
  }

  #manualTakeover(session: HostSession): boolean {
    if (!session.attached) return false;
    return this.#detectPrompt(session.process.screen.snapshot());
  }

  #sessionView(session: HostSession): TerminalSession {
    const id = session.spec.sessionId;
    const active = session.attached ? this.#activeLease(id) : undefined;
    const manual = session.attached && this.#manualTakeover(session);
    const attachState: TerminalAttachState = !session.attached
      ? "observe"
      : manual
        ? "manual-takeover"
        : active
          ? "takeover"
          : "observe";
    return {
      sessionId: id,
      route: copyRoute(session.spec.route),
      configId: session.spec.configId,
      columns: session.columns,
      rows: session.rows,
      attachState,
      leasedBy: active ? active.owner : null,
    };
  }

  /**
   * 读取时的惰性同步：进程若已自行退出，记录一份自然退出报告（只记一次），
   * 屏幕最后内容继续可读，直到显式 stop/detach；不改变 attached。
   */
  #refresh(session: HostSession): void {
    if (session.report || !session.process.exited) return;
    const exit = session.process.exit;
    session.report = {
      sessionId: session.spec.sessionId,
      exitCode: exit.code,
      signal: exit.signal,
      stoppedAt: this.#now(),
      evidence: [`conpty:exited-before-stop:${exit.code ?? "null"}`],
      exited: true,
    };
    session.stoppedAt = session.report.stoppedAt;
    session.status = "exited";
    this.#persist();
  }
}

/** 工厂：按平台/选项造宿主；当前只有 Windows ConPTY 实现。 */
export const createTerminalHost = (
  options: ConPtyTerminalHostOptions = {},
): TerminalHost => new ConPtyTerminalHost(options);
