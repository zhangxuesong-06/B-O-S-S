/**
 * 原生终端窗格（前后端架构 Task 6/7 的前端侧）。
 *
 * 只做三件事：把后端宿主给出的屏幕缓冲画出来、按连接状态决定输入是否
 * 产生命令、把无法解析的提示显示为人工接管。这里不解析终端文字、不合成
 * RequestRef，也不持有任何进程或管道。
 */

import type { Size } from "../ui/layout.js";
import type {
  ClientCommand,
  BackendEvent,
  FrontendCapability,
  PaneAttach,
  ScreenBuffer,
} from "./contracts.js";

/** 建立终端窗格状态所需的最小输入；结构化窗格与视图窗格都能提供。 */
export interface TerminalPaneInput {
  paneId: string;
  runId: string;
  nodeId?: string;
  attemptId?: string;
  agentId?: string;
  attach?: PaneAttach;
  operator?: string | null;
  capabilities?: FrontendCapability[];
  manualTakeover?: boolean;
  screen?: ScreenBuffer | null;
}

export interface TerminalPaneState {
  paneId: string;
  runId: string;
  nodeId: string;
  attemptId: string;
  agentId: string;
  attach: PaneAttach;
  /** 当前租约持有者；没有租约时为 null。 */
  operator: string | null;
  capabilities: FrontendCapability[];
  manualTakeover: boolean;
  screen: ScreenBuffer | null;
}

export type TerminalAction =
  | { type: "input"; data: string }
  | { type: "resize"; columns: number; rows: number }
  | { type: "takeover"; operator: string }
  | { type: "release" }
  | { type: "attach" }
  | { type: "detach" }
  | { type: "scroll"; delta: number };

export const MANUAL_TAKEOVER_NOTICE =
  "人工接管：终端提示无法解析，未生成结构化请求";

const ATTACH_LABEL: Record<PaneAttach, string> = {
  detached: "未连接",
  observing: "只读观察",
  "taken-over": "已接管",
};

const isScreenBuffer = (value: unknown): value is ScreenBuffer => {
  if (typeof value !== "object" || value === null) return false;
  const screen = value as Record<string, unknown>;
  return (
    typeof screen.columns === "number" &&
    typeof screen.rows === "number" &&
    Array.isArray(screen.lines) &&
    screen.lines.every((line) => typeof line === "string")
  );
};

export function createTerminalPane(pane: TerminalPaneInput): TerminalPaneState {
  return {
    paneId: pane.paneId,
    runId: pane.runId,
    nodeId: pane.nodeId ?? "",
    attemptId: pane.attemptId ?? "",
    agentId: pane.agentId ?? "",
    attach: pane.attach ?? "detached",
    operator: pane.operator ?? null,
    capabilities: [...(pane.capabilities ?? [])],
    manualTakeover: pane.manualTakeover === true,
    screen: pane.screen ? { ...pane.screen, lines: [...pane.screen.lines] } : null,
  };
}

/** 只接受属于本窗格的事件；其他窗格或未知事件原样返回。 */
export function reduceTerminalPane(
  state: TerminalPaneState,
  event: BackendEvent,
): TerminalPaneState {
  const payload = event.payload;
  if (payload.paneId !== state.paneId) return state;
  switch (event.kind) {
    case "terminal.takeover": {
      // 没有操作者的租约不生效：接管必须能归属到人。
      const operator = payload.operator;
      if (typeof operator !== "string" || operator.length === 0) return state;
      return { ...state, attach: "taken-over", operator };
    }
    case "terminal.released":
      // 租约由后端裁定；释放后回到只读观察。
      if (state.attach !== "taken-over") return state;
      return { ...state, attach: "observing", operator: null };
    case "terminal.detached":
      return { ...state, attach: "detached", operator: null };
    case "pane.attach": {
      const attach = payload.attach;
      if (attach !== "detached" && attach !== "observing" && attach !== "taken-over") {
        return state;
      }
      const operator = payload.operator;
      return {
        ...state,
        attach,
        ...(operator === undefined
          ? {}
          : { operator: typeof operator === "string" && operator ? operator : null }),
      };
    }
    case "pane.screen": {
      if (!isScreenBuffer(payload.screen)) return state;
      // 整份透传并深拷贝数组：逐字段重建会把后端新增的可选字段
      // （cursor / cells / scrollback）静默丢掉——事件路径拿不到样式，
      // 只有快照路径能，两条路径会画出不同的屏幕。
      //
      // 这三个字段还不在共享契约里（后端待提交），所以这里按 unknown 读，
      // 不在前端自行扩 ScreenBuffer 类型。
      const screen = payload.screen as ScreenBuffer & Record<string, unknown>;
      const next: ScreenBuffer & Record<string, unknown> = {
        ...screen,
        lines: [...screen.lines],
      };
      if (Array.isArray(screen.scrollback)) next.scrollback = [...screen.scrollback];
      if (Array.isArray(screen.cells)) {
        next.cells = (screen.cells as unknown[]).map((row) =>
          Array.isArray(row) ? row.map((cell) => ({ ...(cell as object) })) : [],
        );
      }
      if (screen.cursor && typeof screen.cursor === "object") {
        next.cursor = { ...(screen.cursor as object) };
      }
      return { ...state, screen: next };
    }
    default:
      return state;
  }
}

/**
 * 把用户动作翻译成后端命令。没有租约就没有输入字节：只读观察、人工接管
 * 提示、浏览动作都不产生命令。
 */
export function terminalCommands(
  state: TerminalPaneState,
  action: TerminalAction,
): ClientCommand[] {
  const base = { runId: state.runId, paneId: state.paneId };
  const canObserve = state.capabilities.includes("observe");
  const canTakeover = state.capabilities.includes("takeover");
  switch (action.type) {
    case "input":
      if (state.attach !== "taken-over" || !state.operator || action.data.length === 0) {
        return [];
      }
      return [
        { type: "terminal.input", ...base, operator: state.operator, data: action.data },
      ];
    case "resize": {
      if (state.attach === "detached" || !canObserve) return [];
      if (
        !Number.isInteger(action.columns) ||
        action.columns < 1 ||
        !Number.isInteger(action.rows) ||
        action.rows < 1
      ) {
        return [];
      }
      return [
        { type: "terminal.resize", ...base, columns: action.columns, rows: action.rows },
      ];
    }
    case "takeover":
      if (state.attach !== "observing" || !canTakeover || action.operator.length === 0) {
        return [];
      }
      return [{ type: "terminal.takeover", ...base, operator: action.operator }];
    case "release":
      if (state.attach !== "taken-over" || !state.operator) return [];
      return [{ type: "terminal.release", ...base, operator: state.operator }];
    case "attach":
      if (state.attach !== "detached" || !canObserve) return [];
      return [{ type: "terminal.attach", ...base }];
    case "detach":
      if (state.attach === "detached" || !canObserve) return [];
      return [{ type: "terminal.detach", ...base }];
    default:
      // 滚动等浏览动作只在本地改视图。
      return [];
  }
}

/** 屏幕区内容只需要这两项；旧式窗格没有 runId 也能调用。 */
export interface TerminalBodyInput {
  manualTakeover?: boolean;
  screen?: ScreenBuffer | null;
}

/** 屏幕区内容：人工接管提示在前，随后是屏幕缓冲的最近若干行。 */
export function terminalBodyLines(
  pane: TerminalBodyInput,
  rows: number,
): string[] {
  if (rows <= 0) return [];
  const lines: string[] = [];
  if (pane.manualTakeover) lines.push(MANUAL_TAKEOVER_NOTICE);
  if (pane.screen) lines.push(...pane.screen.lines);
  else lines.push("（无屏幕数据）");
  return lines.slice(-rows);
}

export function terminalStatusLine(pane: TerminalPaneInput): string {
  const attach = pane.attach ? ATTACH_LABEL[pane.attach] : "未知连接";
  const parts = [`终端 · ${attach}`, `pane ${pane.paneId}`];
  if (pane.operator) parts.push(`操作者 ${pane.operator}`);
  if (pane.manualTakeover) parts.push("人工接管");
  return parts.join(" · ");
}

export function renderTerminalPane(
  state: TerminalPaneState,
  size: Size,
): string[] {
  const columns = Math.max(1, size.columns);
  const rows = Math.max(1, size.rows);
  return [terminalStatusLine(state), ...terminalBodyLines(state, rows - 1)]
    .slice(0, rows)
    .map((line) => line.slice(0, columns));
}
