/**
 * 同屏界面的唯一输入控制器（F4）。
 *
 * 键盘只交给这一个控制器：菜单 readline、全屏 raw mode、文本输入按阶段交接，
 * 异常和退出一律恢复。`watchTui` 自己不再判断按键——两处都判就会出现"这里按
 * q 退出、那里按 q 是文本"的错位。
 *
 * 键位（浏览阶段）：
 * - Tab 切焦点（窗格 ↔ 管理区）
 * - 方向键 / j / k 翻阅（窗格里滚动，待办区里移动选中项）
 * - `/` 进入搜索输入，`a` 对选中的提问进入回答输入
 * - Enter 展开当前窗格 / 查看选中的待办
 * - 焦点在窗格且当前窗格是终端时：`t` 接管、`T` 释放、`i` 进入原生输入
 * - 焦点在窗格且当前窗格是结构化成员时：`s` 停止这次尝试、`x` 撤销、
 *   `m` 开关成员输入、`M` 发消息给成员（进入成员消息输入）
 * - `q` 离开观察；**输入文本时按字面收录 `q`**
 *
 * 文本输入阶段（搜索与回答共用一套编辑）：
 * - 可打印字符按字面收录，中文与粘贴进来的一段同样处理（换行按空格，控制字符丢掉）
 * - 退格 / Delete 删除，左右方向键与 Home / End 移动光标；光标按**码点**走，
 *   不会停在宽字符或代理对中间
 * - Enter 提交，Esc / Ctrl+C 取消
 * - 输入阶段只归编辑器：浏览、切焦点、退出、决定键一律不生效——输入时唯一
 *   键盘焦点就在这一行文本上
 *
 * 原生输入阶段（`native`）：
 * - 按键**原样转发**给终端窗格（`q`、Ctrl+C、方向键都是给成员的，不是给界面的），
 *   不转义、不加换行；只有 `Ctrl+]`（`\u001d`）退出原生输入，租约保留
 * - 只有本客户端持有有效接管租约才能进入；没有租约时按 `i` 只给提示，不发命令
 *
 * 四种输入的用途不同，路由也不同：搜索只改本地浏览状态；回答按**原请求的完整
 * 引用**发出 `request.answer`；成员消息走 `member.send`（需输入已开启）；原生输入
 * 走 `terminal.input`（需租约）。控制器只产生效果，命令由 `watchTui` 构造。
 *
 * 序列必须按完整字节判：方向键以 ESC 开头，用 `includes` 会把方向键当退出。
 */

import type { ManagementAction } from "../ui/management.js";
import type { ApprovalView } from "../ui/management.js";

/** 控制器当前处于哪个阶段。 */
export type InputMode = "browse" | "search" | "answer" | "member" | "native";

/** 当前窗格的终端状态；非终端窗格为 null。 */
export interface TerminalContext {
  paneId: string;
  /** 连接状态：未连接 / 只读观察 / 已接管。 */
  attach: "detached" | "observing" | "taken-over";
  /** 本客户端是否持有接管租约。 */
  leased: boolean;
  /** 窗格是否给了 takeover 能力。 */
  canTakeover: boolean;
  /**
   * 是否允许操作这个终端（接管 / 释放 / 原生输入 / 改尺寸）。
   *
   * 后端 2026-12-25d：终端句柄只在**运行属主进程**里，独立观察器拿不到；前端按
   * 快照字段判据关掉入口——`run.ownerReachable === true` 且窗格是终端、
   * `attach !== "detached"`、`screen !== null`、能力含 `takeover`。
   * `manualTakeover` 不是禁用条件（那正是需要人工接管的场景）。
   */
  operable: boolean;
  /** 不可操作时给用户看的原因。 */
  readonlyReason: string | null;
}

/** 当前窗格能做的成员控制；不是结构化窗格时为 null。 */
export interface PaneControlContext {
  paneId: string;
  /** 停止这次尝试（`attempt.stop`）：属主可达、运行进行中、窗格有 stop 能力。 */
  canStop: boolean;
  /** 撤销（`member.revoke`）：窗格有 revoke 能力。 */
  canRevoke: boolean;
  /** 成员输入开关（`member.input.enable`）：窗格有 send 能力。 */
  canToggleInput: boolean;
  /** 成员输入当前是否已开启。 */
  inputEnabled: boolean;
  /** 能否发消息给成员：send 能力 + 输入已开启。 */
  canSendMember: boolean;
}

/** 当前运行；判整轮重试能不能给入口要用它。 */
export interface RunControlContext {
  runId: string;
  /** 运行状态；只有已结束的才允许整轮重试。 */
  status: string;
  /** 整轮重试入口是否可给（后端 2026-12-26d：仅 failed/blocked/cancelled/completed）。 */
  retryable: boolean;
}

/** 控制器对外暴露的动作；`watchTui` 照着执行。 */
export type InputEffect =
  | { type: "quit" }
  | { type: "focusToggle" }
  | { type: "browse"; action: ManagementAction }
  | { type: "searchStart" }
  | { type: "searchUpdate"; query: string }
  | { type: "searchEnd"; query: string | null }
  /** 进入回答输入：绑定的待办在这里给出，提交时按它的完整引用发命令。 */
  | { type: "answerStart"; approval: ApprovalView }
  | { type: "answerUpdate"; text: string }
  | { type: "answerEnd"; approval: ApprovalView; text: string | null }
  /** 成员控制：命令由调用方按窗格归属构造。 */
  | { type: "paneStop"; paneId: string }
  | { type: "paneRevoke"; paneId: string }
  | { type: "memberInputToggle"; paneId: string }
  | { type: "memberSend"; paneId: string; text: string }
  /** 整轮重试：新建 runId 跑同一确认图，旧运行保留（后端 2026-12-26d）。 */
  | { type: "runRetry"; runId: string }
  | { type: "selectApproval"; delta: number }
  | { type: "activateApproval"; approval: ApprovalView | null }
  /** 管理区的决定：按完整引用发出，命令由调用方构造。 */
  | { type: "decide"; action: "approve" | "reject" | "answer"; approval: ApprovalView }
  /** 终端接管 / 释放；租约与操作者由调用方按客户端身份构造。 */
  | { type: "terminalTakeover"; paneId: string }
  | { type: "terminalRelease"; paneId: string }
  /** 原生输入：按键原样转发，不转义、不加换行。 */
  | { type: "terminalInput"; paneId: string; data: string }
  /** 只给用户看的一行说明，不产生命令。 */
  | { type: "notice"; lines: string[] }
  | { type: "redraw" };

export interface InputState {
  mode: InputMode;
  /** 文本输入草稿（搜索或回答）；浏览阶段为空。 */
  draft: string;
  /** 草稿里的光标位置（UTF-16 码元下标，落在码点边界上）。 */
  cursor: number;
  /** 管理区当前选中的下标；没有待办时为 -1。 */
  selected: number;
  /** 回答阶段绑定的待办；提交时按它的完整引用发命令。 */
  answering: ApprovalView | null;
  /** 原生输入阶段绑定的终端窗格。 */
  nativePaneId: string;
  /** 成员消息输入阶段绑定的窗格。 */
  memberPaneId: string;
}

/** 初始状态：窗格焦点、没有选中项。 */
export const initialInputState = (): InputState => ({
  mode: "browse",
  draft: "",
  cursor: 0,
  selected: -1,
  answering: null,
  nativePaneId: "",
  memberPaneId: "",
});

/**
 * 按键的语义分类。
 *
 * 返回 `text` 表示它是普通字符（文本输入里按字面收录）；`key` 表示有语义的键。
 * 未知序列返回 null——不猜，也不当退出。
 */
const classify = (text: string): { key: string } | { text: string } | null => {
  if (text === "\u0003") return { key: "ctrl-c" };
  if (text === "\u001b") return { key: "escape" };
  if (text === "\t") return { key: "tab" };
  if (text === "\r" || text === "\n") return { key: "enter" };
  if (text === "\u007f" || text === "\b") return { key: "backspace" };
  // 方向键与功能键：CSI 序列。必须按整串匹配。
  if (text === "\u001b[A") return { key: "up" };
  if (text === "\u001b[B") return { key: "down" };
  if (text === "\u001b[C") return { key: "right" };
  if (text === "\u001b[D") return { key: "left" };
  if (text === "\u001b[H" || text === "\u001b[1~") return { key: "home" };
  if (text === "\u001b[F" || text === "\u001b[4~") return { key: "end" };
  if (text === "\u001b[3~") return { key: "delete" };
  if (text === "\u001b[5~") return { key: "pageup" };
  if (text === "\u001b[6~") return { key: "pagedown" };
  // 其余以 ESC 开头的长序列不认识：不猜，不退出。
  if (text.length > 1 && text.startsWith("\u001b")) return null;
  // 其余都是普通文本：可能是单键，也可能是粘贴进来的一段。
  // 文本输入阶段按字面收录整段；浏览阶段只认其中有语义的单个键（见 handleKey）。
  if (text.length > 0) return { text };
  return null;
};

/**
 * 收进草稿的文本：换行按空格（单行输入），其余控制字符丢掉。
 *
 * 粘贴进来的一段里常带换行与控制字符；原样收下会让草稿里出现看不见的东西，
 * 提交出去也不是用户以为的内容。
 */
const sanitize = (text: string): string =>
  text.replace(/[\r\n]+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "");

/** 草稿里所有码点边界（下标），光标只停在这些位置上。 */
const codePointBounds = (text: string): number[] => {
  const bounds = [0];
  let at = 0;
  for (const char of text) {
    at += char.length;
    bounds.push(at);
  }
  return bounds;
};

/** 光标左移一个码点；已在开头时不动。 */
const moveLeft = (text: string, cursor: number): number => {
  let previous = 0;
  for (const bound of codePointBounds(text)) {
    if (bound >= cursor) break;
    previous = bound;
  }
  return previous;
};

/** 光标右移一个码点；已在末尾时不动。 */
const moveRight = (text: string, cursor: number): number => {
  for (const bound of codePointBounds(text)) {
    if (bound > cursor) return bound;
  }
  return text.length;
};

/** 一次编辑后的草稿与光标。 */
interface TextEdit {
  draft: string;
  cursor: number;
}

/**
 * 文本输入阶段的一次按键。
 *
 * 返回 null 表示这次按键不改动草稿（提交、取消、未知序列由调用方处理）。
 */
const editText = (
  draft: string,
  cursor: number,
  hit: { key: string } | { text: string },
): TextEdit | null => {
  if ("text" in hit) {
    const text = sanitize(hit.text);
    if (text.length === 0) return null;
    return {
      draft: draft.slice(0, cursor) + text + draft.slice(cursor),
      cursor: cursor + text.length,
    };
  }
  switch (hit.key) {
    case "backspace": {
      if (cursor === 0) return null;
      const at = moveLeft(draft, cursor);
      return { draft: draft.slice(0, at) + draft.slice(cursor), cursor: at };
    }
    case "delete": {
      if (cursor >= draft.length) return null;
      const to = moveRight(draft, cursor);
      return { draft: draft.slice(0, cursor) + draft.slice(to), cursor };
    }
    case "left":
      return { draft, cursor: moveLeft(draft, cursor) };
    case "right":
      return { draft, cursor: moveRight(draft, cursor) };
    case "home":
      return { draft, cursor: 0 };
    case "end":
      return { draft, cursor: draft.length };
    default:
      return null;
  }
};

/**
 * 把一次按键变成效果与新状态。
 *
 * `approvals` 是当前待办列表——管理区移动选中项与 Enter 查看都要它。
 * `activePaneId` 是当前窗格；`focus` 决定方向键作用在哪一侧。
 * `terminal` 是当前窗格的终端状态（不是终端窗格时为 null 或缺省）。
 * `pane` 是当前窗格能做的成员控制（不是结构化窗格时为 null 或缺省）。
 */
export function handleKey(
  state: InputState,
  chunk: string,
  context: {
    focus: "transcript" | "management";
    activePaneId: string;
    approvals: ApprovalView[];
    paneEntryCount: number;
    terminal?: TerminalContext | null;
    pane?: PaneControlContext | null;
    run?: RunControlContext | null;
  },
): { effects: InputEffect[]; state: InputState } {
  const next: InputState = { ...state };
  const effects: InputEffect[] = [];

  // 原生输入阶段：按键原样转发，不分类、不转义、不加换行——`q`、Ctrl+C、方向键
  // 都是给成员的。只有 Ctrl+] 退出原生输入，租约保留。
  if (state.mode === "native") {
    if (chunk === "\u001d") {
      next.mode = "browse";
      next.nativePaneId = "";
      effects.push({ type: "redraw" });
      return { effects, state: next };
    }
    if (chunk.length === 0 || !state.nativePaneId) return { effects, state };
    effects.push({ type: "terminalInput", paneId: state.nativePaneId, data: chunk });
    return { effects, state: next };
  }

  const hit = classify(chunk);

  // 成员消息输入阶段：与搜索/回答共用一套编辑，但提交的是 `member.send`。
  if (state.mode === "member") {
    if (!hit) return { effects, state };
    if (!state.memberPaneId) return { effects, state };
    if ("key" in hit && (hit.key === "escape" || hit.key === "ctrl-c")) {
      next.mode = "browse";
      next.draft = "";
      next.cursor = 0;
      next.memberPaneId = "";
      effects.push({ type: "redraw" });
      return { effects, state: next };
    }
    if ("key" in hit && hit.key === "enter") {
      const text = state.draft.trim();
      next.mode = "browse";
      next.draft = "";
      next.cursor = 0;
      next.memberPaneId = "";
      if (text.length === 0) {
        // 空白内容不发给成员：只含空白的字符串不算"用户说了什么"。
        effects.push({ type: "notice", lines: ["没有发送：内容是空的。"] });
      } else {
        effects.push({ type: "memberSend", paneId: state.memberPaneId, text });
      }
      effects.push({ type: "redraw" });
      return { effects, state: next };
    }
    const edited = editText(state.draft, state.cursor, hit);
    if (!edited) return { effects, state };
    next.draft = edited.draft;
    next.cursor = edited.cursor;
    effects.push({ type: "redraw" });
    return { effects, state: next };
  }

  // 文本输入阶段（搜索与回答共用一套编辑）：字符按字面收录，`q` 也是普通字符；
  // 浏览、切焦点、退出、决定键在输入阶段一律不生效——输入时唯一焦点就是这行文本。
  if (state.mode === "search" || state.mode === "answer") {
    if (!hit) return { effects, state };
    const answering = state.mode === "answer" ? state.answering : null;
    // 回答阶段必须绑着一条待办：没有绑定就没有可回应的原请求，不产生效果。
    if (state.mode === "answer" && !answering) return { effects, state };
    if ("key" in hit && (hit.key === "escape" || hit.key === "ctrl-c")) {
      next.mode = "browse";
      next.draft = "";
      next.cursor = 0;
      next.answering = null;
      effects.push(
        state.mode === "search"
          ? { type: "searchEnd", query: null }
          : { type: "answerEnd", approval: answering as ApprovalView, text: null },
      );
      return { effects, state: next };
    }
    if ("key" in hit && hit.key === "enter") {
      next.mode = "browse";
      next.draft = "";
      next.cursor = 0;
      next.answering = null;
      effects.push(
        state.mode === "search"
          ? { type: "searchEnd", query: state.draft }
          : { type: "answerEnd", approval: answering as ApprovalView, text: state.draft },
      );
      return { effects, state: next };
    }
    const edited = editText(state.draft, state.cursor, hit);
    if (!edited) return { effects, state };
    next.draft = edited.draft;
    next.cursor = edited.cursor;
    effects.push(
      state.mode === "search"
        ? { type: "searchUpdate", query: next.draft }
        : { type: "answerUpdate", text: next.draft },
    );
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
      next.draft = "";
      next.cursor = 0;
      next.answering = null;
      effects.push({ type: "searchStart" });
      return { effects, state: next };
    }
    if (hit.text === "j" || hit.text === "k") {
      const delta = hit.text === "j" ? 1 : -1;
      return { effects: scrollEffects(state, delta, context), state: next };
    }
    // 整轮重试（后端 2026-12-26d）：只有已结束的运行允许；活跃运行只给提示，
    // 不发命令——后端会拒 `ERR_RUN_STILL_RUNNING`，不让用户点了才知道。
    const run = context.run ?? null;
    if (run && hit.text === "R") {
      if (!run.retryable) {
        effects.push({
          type: "notice",
          lines: [`运行 ${run.runId} 还在进行（${run.status}）：先等它结束，或取消后再重试`],
        });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
      effects.push({ type: "runRetry", runId: run.runId });
      effects.push({ type: "redraw" });
      return { effects, state: next };
    }
    // 管理区焦点下的决定键：y 批准、n 拒绝、a 回答。
    // 只在选中了一条待办时生效；窗格焦点下按这些键不是决定。
    if (context.focus === "management" && state.selected >= 0) {
      const approval = context.approvals[state.selected];
      if (approval && hit.text === "a" && approval.request.kind === "ask") {
        // 提问才进回答输入：回答要绑原请求的完整引用，许可请求没有可回答的东西。
        next.mode = "answer";
        next.draft = "";
        next.cursor = 0;
        next.answering = approval;
        effects.push({ type: "answerStart", approval });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
      const decide =
        hit.text === "y" ? "approve" : hit.text === "n" ? "reject" : hit.text === "a" ? "answer" : null;
      if (approval && decide) {
        effects.push({ type: "decide", action: decide, approval });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
    }
    // 成员控制入口（后端 2026-12-26 起三条命令真生效）：焦点在窗格一侧时
    // `s` 停止这次尝试、`x` 撤销、`m` 切换成员输入、`M` 发消息给成员。
    // 入口不满足就只给提示，不发命令——不让用户点了才被拒。
    const pane = context.pane ?? null;
    if (
      context.focus === "transcript" &&
      pane &&
      (hit.text === "s" || hit.text === "x" || hit.text === "m" || hit.text === "M")
    ) {
      const deny = (reason: string) => {
        effects.push({ type: "notice", lines: [`窗格 ${pane.paneId}：${reason}`] });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      };
      if (hit.text === "s") {
        if (!pane.canStop) {
          return deny("现在不能停止（属主不可达、运行已结束，或窗格没有 stop 能力）");
        }
        effects.push({ type: "paneStop", paneId: pane.paneId });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
      if (hit.text === "x") {
        if (!pane.canRevoke) return deny("没有 revoke 能力，不能撤销");
        effects.push({ type: "paneRevoke", paneId: pane.paneId });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
      if (hit.text === "m") {
        if (!pane.canToggleInput) return deny("没有 send 能力，不能开关成员输入");
        effects.push({ type: "memberInputToggle", paneId: pane.paneId });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
      // `M`：只有输入已开启才能发消息。
      if (!pane.canSendMember) {
        return deny(
          pane.canToggleInput
            ? "成员输入还没开启：先按 m 开启，再按 M 发消息"
            : "没有 send 能力，不能给成员发消息",
        );
      }
      next.mode = "member";
      next.draft = "";
      next.cursor = 0;
      next.memberPaneId = pane.paneId;
      effects.push({ type: "redraw" });
      return { effects, state: next };
    }
    // 终端窗格的接管与原生输入入口：焦点在窗格一侧时才生效，避免和管理区的
    // 决定键撞车。没有租约就不进原生输入——只给提示，不发命令。
    const terminal = context.terminal ?? null;
    if (context.focus === "transcript" && terminal && (hit.text === "t" || hit.text === "T" || hit.text === "i")) {
      // 不可操作就只读：终端句柄只在运行属主进程里（后端 2026-12-25d），独立
      // 观察器发了也只会失败——不给入口，只说原因。
      if (!terminal.operable) {
        effects.push({
          type: "notice",
          lines: [
            `窗格 ${terminal.paneId} 只能只读观察：${terminal.readonlyReason ?? "当前不能操作这个终端"}`,
          ],
        });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
      if (hit.text === "t") {
        if (terminal.attach === "observing" && terminal.canTakeover) {
          effects.push({ type: "terminalTakeover", paneId: terminal.paneId });
          effects.push({ type: "redraw" });
          return { effects, state: next };
        }
        effects.push({
          type: "notice",
          lines: [
            terminal.attach === "taken-over"
              ? `窗格 ${terminal.paneId} 已被接管：${terminal.leased ? "按 i 进入原生输入，按 T 释放" : "租约在别人手里，先让对方释放"}`
              : `窗格 ${terminal.paneId} 没有 takeover 能力`,
          ],
        });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
      if (hit.text === "T") {
        if (terminal.leased) {
          effects.push({ type: "terminalRelease", paneId: terminal.paneId });
          effects.push({ type: "redraw" });
          return { effects, state: next };
        }
        effects.push({
          type: "notice",
          lines: [`窗格 ${terminal.paneId} 没有本客户端持有的租约：没有可释放的东西`],
        });
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
      // `i`：只有本客户端持有有效租约才能进原生输入。
      if (terminal.leased) {
        next.mode = "native";
        next.nativePaneId = terminal.paneId;
        effects.push({ type: "redraw" });
        return { effects, state: next };
      }
      effects.push({
        type: "notice",
        lines: [
          `窗格 ${terminal.paneId} 还没有本客户端的接管租约：先按 t 接管，再按 i 进入原生输入`,
        ],
      });
      effects.push({ type: "redraw" });
      return { effects, state: next };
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
