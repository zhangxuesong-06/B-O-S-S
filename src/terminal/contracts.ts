/**
 * 终端宿主的后端接口（前后端架构 Task 7）。
 *
 * 宿主只承诺这些操作：创建、读屏、写输入、调整尺寸、接入/分离、接管/释放
 * 与停止。宿主不产生结构化事件、不合成 RequestRef——无法解析的终端提示只
 * 标记成人工接管（`manual-takeover`）。
 *
 * `src/terminal/conpty.ts` 是 Windows ConPTY 实现；`src/terminal/host.ts`
 * 在进程之上维护会话、接管租约、屏幕快照与输入审计。测试可以注入实现。
 */

import type {
  Route,
  ScreenBuffer,
  TakeoverLease,
  TerminalAttachState,
  TerminalSession,
} from "../core/contracts.js";

export interface TerminalLaunchSpec {
  sessionId: string;
  /** 会话路由；其中 sessionId 必须等于本对象的 sessionId。 */
  route: Route;
  /** 该终端会话对应的窗格 id；缺省为 `pane_<nodeId>`。 */
  paneId?: string;
  configId: string;
  /** 窗格显示用产品名。 */
  product: string;
  /** 节点角色（窗格展示/授权投影用；缺省 "terminal"）。 */
  role?: string;
  executable: string;
  argv: string[];
  cwd: string;
  env?: Record<string, string>;
  columns: number;
  rows: number;
}

/** 写入终端的审计记录：目标、操作者、字节数、时间。 */
export interface TerminalInputRecord {
  sessionId: string;
  operator: string;
  /** 请求写入的字节数（UTF-8 编码后）。 */
  bytes: number;
  /** 实际写进伪控制台输入流的字节数。 */
  written: number;
  at: string;
}

export interface TerminalStopReport {
  sessionId: string;
  exitCode: number | null;
  signal: string | null;
  stoppedAt: string;
  evidence: string[];
  /** 子进程在收到 stop 之前是否已经自行退出（自然退出 vs 被停止）。 */
  exited: boolean;
}

/** 终端窗格在快照里的投影输入（read-model 据此造 PaneSnapshot）。 */
export interface TerminalPaneRecord {
  paneId: string;
  sessionId: string;
  route: Route;
  configId: string;
  product: string;
  role: string;
  columns: number;
  rows: number;
  /** 快照 `pane.attach`：observing / taken-over / detached。 */
  attach: "detached" | "observing" | "taken-over";
  attachState: TerminalAttachState;
  leasedBy: string | null;
  manualTakeover: boolean;
  /** detached 的窗格不暴露屏幕。 */
  screen: ScreenBuffer | null;
  /** 进程是否还在运行。 */
  alive: boolean;
}

/** 终端宿主：后端服务与原生 ConPTY 之间的边界。 */
export interface TerminalHost {
  create(spec: TerminalLaunchSpec): Promise<TerminalSession>;
  readScreen(sessionId: string): Promise<ScreenBuffer | null>;
  /**
   * 向会话写入输入。只有持有有效接管租约的 operator 可以写；没有租约或
   * 租约属于别人时抛出（错误文本含 ERR_TAKEOVER_*）。
   */
  writeInput(
    sessionId: string,
    data: Buffer | string,
    operator: string,
  ): Promise<TerminalInputRecord>;
  resize(sessionId: string, columns: number, rows: number): Promise<TerminalSession>;
  /** 接入：把已分离的会话重新挂上（observing）。 */
  attach(sessionId: string): Promise<TerminalSession>;
  /** 分离：断开视图（隐藏终端会话；进程保留，可再 attach）。 */
  detach(sessionId: string): Promise<TerminalSession>;
  /** 申请接管：取得独占租约。已被别人持有时抛出。 */
  takeover(
    sessionId: string,
    operator: string,
  ): Promise<{ session: TerminalSession; lease: TakeoverLease }>;
  /** 释放自己的接管租约。 */
  release(
    sessionId: string,
    operator: string,
  ): Promise<{ session: TerminalSession; lease: TakeoverLease }>;
  stop(sessionId: string): Promise<TerminalStopReport>;
  /**
   * 已接入（未分离、未停止）的终端会话——与快照 `terminals` 对应。
   * 进程自然退出后、显式 stop/detach 之前仍算接入：最后屏幕继续可读。
   */
  sessions(): TerminalSession[];
  /** 全部终端接管租约（含已释放的）。 */
  leases(): TakeoverLease[];
  /** 全部终端窗格记录（含 detached 的）。 */
  panes(): TerminalPaneRecord[];
  /** 输入审计记录（目标会话、操作者、字节数、时间）。 */
  inputLog(): TerminalInputRecord[];
  /** 停止报告（含退出码/证据）。 */
  stopReports(): TerminalStopReport[];
}
