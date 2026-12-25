/**
 * 原生终端窗格（前后端架构 Task 6/7 的前端侧）。
 *
 * 只做三件事：把后端宿主给出的屏幕缓冲画出来、按连接状态决定输入是否
 * 产生命令、把无法解析的提示显示为人工接管。这里不解析终端文字、不合成
 * RequestRef，也不持有任何进程或管道。
 */

import type { Size } from "../ui/layout.js";
import { fitColumns } from "../ui/text-width.js";
import { renderScreenLines } from "../ui/terminal-render.js";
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

/**
 * 整份透传并深拷贝屏幕缓冲。
 *
 * 逐字段重建（旧四字段）会把可选的富字段（`cursor` / `cells` / `scrollback`）
 * 静默丢掉——事件路径拿不到样式，只有快照路径能，两条路径会画出不同的屏幕。
 * 三个富字段已在共享契约里，所以按 `ScreenBuffer` 的类型读；运行时仍逐个判
 * 数组/对象，jagged 行（行数少于 rows、行内短于 columns）与缺省字段照原样保留。
 *
 * 快照路径与事件路径共用这一份拷贝规则，避免两处各写一遍再走样。
 */
export function cloneScreen(screen: ScreenBuffer): ScreenBuffer {
  const next: ScreenBuffer = { ...screen, lines: [...screen.lines] };
  if (Array.isArray(screen.scrollback)) next.scrollback = [...screen.scrollback];
  if (Array.isArray(screen.cells)) {
    next.cells = screen.cells.map((row) =>
      Array.isArray(row) ? row.map((cell) => ({ ...cell })) : [],
    );
  }
  if (screen.cursor && typeof screen.cursor === "object") {
    next.cursor = { ...screen.cursor };
  }
  return next;
}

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
    screen: pane.screen ? cloneScreen(pane.screen) : null,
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
      return { ...state, screen: cloneScreen(payload.screen) };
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

/** 屏幕区渲染的补充参数；不给时按屏幕自己的列数、只看主屏底部。 */
export interface TerminalBodyOptions {
  /** 窗格可用的列数；每行按它补齐，拼窗格时才不会互相覆盖。 */
  columns?: number;
  /** 往回翻的行数：先露出 scrollback 的历史行。 */
  scrollOffset?: number;
}

/**
 * 屏幕区内容：人工接管提示在前，随后是屏幕缓冲渲染出的若干行。
 *
 * 渲染交给 `ui/terminal-render`：有 `cells` 就带样式与光标，没有就退回纯文本；
 * 每行正好占满列数。
 */
export function terminalBodyLines(
  pane: TerminalBodyInput,
  rows: number,
  options: TerminalBodyOptions = {},
): string[] {
  if (rows <= 0) return [];
  const lines: string[] = [];
  if (pane.manualTakeover) lines.push(MANUAL_TAKEOVER_NOTICE);
  if (pane.screen) {
    const columns = options.columns ?? Math.max(1, pane.screen.columns || 80);
    lines.push(
      ...renderScreenLines(pane.screen, {
        rows: rows - lines.length,
        columns,
        scrollOffset: options.scrollOffset ?? 0,
      }),
    );
  } else {
    lines.push("（无屏幕数据）");
  }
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
  // 按显示宽度裁：样式转义序列占 0 列，按码元切会把序列切成两半。
  return [terminalStatusLine(state), ...terminalBodyLines(state, rows - 1, { columns })]
    .slice(0, rows)
    .map((line) => fitColumns(line, columns));
}
