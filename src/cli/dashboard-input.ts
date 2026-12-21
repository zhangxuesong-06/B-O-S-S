/**
 * 同屏界面的唯一输入控制器（F4）。
 *
 * 键盘只交给这一个控制器：菜单 readline、全屏 raw mode、回答文本编辑按阶段
 * 交接，异常和退出一律恢复。`watchTui` 自己不再判断按键——两处都判就会
 * 出现"这里按 q 退出、那里按 q 是文本"的错位。
 *
 * 键位：
 * - Tab 切焦点（窗格 ↔ 管理区）
 * - 方向键 / j / k 翻阅（窗格里滚动，待办区里移动选中项）
 * - `/` 进入搜索输入，Esc 退出输入
 * - Enter 展开当前窗格 / 查看选中的待办
 * - `q` 离开观察；**输入文本时按字面收录 `q`**
 *
 * 序列必须按完整字节判：方向键以 ESC 开头，用 `includes` 会把方向键当退出。
 */

import type { ManagementAction } from "../ui/management.js";
import type { ApprovalView } from "../ui/management.js";

/** 控制器当前处于哪个阶段。 */
export type InputMode = "browse" | "search";

/** 控制器对外暴露的动作；`watchTui` 照着执行。 */
export type InputEffect =
  | { type: "quit" }
  | { type: "focusToggle" }
  | { type: "browse"; action: ManagementAction }
  | { type: "searchStart" }
  | { type: "searchUpdate"; query: string }
  | { type: "searchEnd"; query: string | null }
  | { type: "selectApproval"; delta: number }
  | { type: "activateApproval"; approval: ApprovalView | null }
  /** 管理区的决定：按完整引用发出，命令由调用方构造。 */
  | { type: "decide"; action: "approve" | "reject" | "answer"; approval: ApprovalView }
  | { type: "redraw" };

export interface InputState {
  mode: InputMode;
  /** 搜索输入里已收录的文本。 */
  search: string;
  /** 管理区当前选中的下标；没有待办时为 -1。 */
  selected: number;
}

/** 初始状态：窗格焦点、没有选中项。 */
export const initialInputState = (): InputState => ({
  mode: "browse",
  search: "",
  selected: -1,
});

/**
 * 按键的语义分类。
 *
 * 返回 `text` 表示它是普通字符（搜索输入里按字面收录）；`key` 表示有语义的键。
 * 未知序列返回 null——不猜，也不当退出。
 */
const classify = (text: string): { key: string } | { text: string } | null => {
  if (text === "\u0003") return { key: "ctrl-c" };
  if (text === "\u001b") return { key: "escape" };
  if (text === "\t") return { key: "tab" };
  if (text === "\r" || text === "\n") return { key: "enter" };
  // 方向键与功能键：CSI 序列。必须按整串匹配。
  if (text === "\u001b[A") return { key: "up" };
  if (text === "\u001b[B") return { key: "down" };
  if (text === "\u001b[C") return { key: "right" };
  if (text === "\u001b[D") return { key: "left" };
  if (text === "\u001b[5~") return { key: "pageup" };
  if (text === "\u001b[6~") return { key: "pagedown" };
  // 其余以 ESC 开头的长序列（Home/End 等）不认识：不猜，不退出。
  if (text.length > 1 && text.startsWith("\u001b")) return null;
  // 其余都是普通文本：可能是单键，也可能是粘贴进来的一段。
  // 搜索阶段按字面收录整段；浏览阶段只认其中有语义的单个键（见 handleKey）。
  if (text.length > 0) return { text };
  return null;
};

/**
 * 把一次按键变成效果与新状态。
 *
 * `approvals` 是当前待办列表——管理区移动选中项与 Enter 查看都要它。
 * `activePaneId` 是当前窗格；`focus` 决定方向键作用在哪一侧。
 */
export function handleKey(
  state: InputState,
  chunk: string,
  context: {
    focus: "transcript" | "management";
    activePaneId: string;
    approvals: ApprovalView[];
    paneEntryCount: number;
  },
): { effects: InputEffect[]; state: InputState } {
  const hit = classify(chunk);
  const next: InputState = { ...state };
  const effects: InputEffect[] = [];

  // 搜索输入阶段：字符按字面收录，`q` 也是普通字符。
  if (state.mode === "search") {
    if (!hit) return { effects, state };
    if ("key" in hit) {
      if (hit.key === "escape") {
        next.mode = "browse";
        next.search = "";
        effects.push({ type: "searchEnd", query: null });
        return { effects, state: next };
      }
      if (hit.key === "enter") {
        next.mode = "browse";
        effects.push({ type: "searchEnd", query: state.search });
        return { effects, state: next };
      }
      if (hit.key === "ctrl-c") {
        next.mode = "browse";
        next.search = "";
        effects.push({ type: "searchEnd", query: null });
        return { effects, state: next };
      }
      // 退格与其它控制键：输入阶段不处理。
      return { effects, state: next };
    }
    next.search = state.search + hit.text;
    effects.push({ type: "searchUpdate", query: next.search });
    return { effects, state: next };
  }

  if (!hit) return { effects, state };
  if ("text" in hit) {
    // 输入阶段之外的普通字符：按字面收录不了，只认有语义的几个。
    if (hit.text === "q") {
      effects.push({ type: "quit" });
      return { effects, state: next };
    }
    if (hit.text === "/") {
      next.mode = "search";
      next.search = "";
      effects.push({ type: "searchStart" });
      return { effects, state: next };
    }
    if (hit.text === "j" || hit.text === "k") {
      const delta = hit.text === "j" ? 1 : -1;
      return { effects: scrollEffects(state, delta, context), state: next };
    }
    // 管理区焦点下的决定键：y 批准、n 拒绝、a 进入回答。
    // 只在选中了一条待办时生效；窗格焦点下按这些键不是决定。
    if (context.focus === "management" && state.selected >= 0) {
      const approval = context.approvals[state.selected];
      const decide =
        hit.text === "y" ? "approve" : hit.text === "n" ? "reject" : hit.text === "a" ? "answer" : null;
      if (approval && decide) {
        effects.push({ type: "decide", action: decide, approval });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
    }
    if (hit.text === " ") {
      effects.push({ type: "browse", action: { type: "expand", paneId: context.activePaneId } });
      return { effects, state: next };
    }
    // 其余字符不认识：不猜。
    return { effects, state: next };
  }

  switch (hit.key) {
    case "ctrl-c":
    case "escape":
      effects.push({ type: "quit" });
      return { effects, state: next };
    case "tab":
      effects.push({ type: "focusToggle" });
      return { effects, state: next };
    case "enter":
      if (context.focus === "management") {
        effects.push({
          type: "activateApproval",
          approval: context.approvals[state.selected] ?? null,
        });
      } else {
        effects.push({
          type: "browse",
          action: { type: "expand", paneId: context.activePaneId },
        });
      }
      return { effects, state: next };
    case "up":
    case "down":
    case "pageup":
    case "pagedown": {
      const step = hit.key === "pageup" || hit.key === "pagedown" ? 5 : 1;
      const delta = hit.key === "up" || hit.key === "pageup" ? -step : step;
      if (context.focus === "management") {
        const total = context.approvals.length;
        if (total === 0) {
          next.selected = -1;
        } else {
          const base = state.selected < 0 ? (delta > 0 ? -1 : total) : state.selected;
          next.selected = Math.min(total - 1, Math.max(0, base + delta));
        }
        effects.push({ type: "selectApproval", delta });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
      return { effects: scrollEffects(state, delta, context), state: next };
    }
    default:
      return { effects, state: next };
  }
}

/** 窗格焦点下，方向键滚动当前窗格——只改本地状态，不产生命令。 */
const scrollEffects = (
  _state: InputState,
  delta: number,
  context: { activePaneId: string; paneEntryCount: number },
): InputEffect[] => {
  if (!context.activePaneId) return [];
  return [{ type: "browse", action: { type: "scroll", paneId: context.activePaneId, delta } }];
};
