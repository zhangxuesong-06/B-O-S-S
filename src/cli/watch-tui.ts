/**
 * `run watch --tui`：在同一个终端里重绘多窗格视图（协议事件，不是原生 TUI 镜像）。
 *
 * 两种视图来源，接口相同：
 * - `fileViewSource`：轮询 `view.json`（兼容旧运行与跨进程观察）；
 * - `clientViewSource`：订阅后端快照与事件（Task 6；不碰 `view.json`）。
 *
 * 跨进程时后端没有事件流（`BackendTransport.streams()` 为 false），
 * `--tui` 退回文件来源。
 */

import { readFile } from "node:fs/promises";

import { CLI_CLIENT_ID, type FrontendClient } from "../frontend/client.js";
import type { ClientReceipt, FrontendCapability } from "../frontend/contracts.js";
import type { TerminalAction } from "../frontend/terminal-pane.js";
import { listApprovals, type ApprovalView, type ManagementAction } from "../ui/management.js";
import { renderView, type ViewState } from "../ui/transcript.js";
import { handleKey, initialInputState } from "./dashboard-input.js";
import { describeDecision } from "../ui/decision-feedback.js";
import { describeMemberAction } from "../ui/member-feedback.js";
import { canRequestStop, describeStop } from "../ui/stop-feedback.js";
import { describeResize, describeTerminal, isCleanInput } from "../ui/terminal-feedback.js";
import { describeRunRetry } from "../ui/run-retry-feedback.js";
import {
  fitColumns,
  lineWidth as lineWidthOf,
} from "../ui/text-width.js";

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** 视图来源：启动、按需读取当前视图、关闭。 */
export interface ViewSource {
  start(): Promise<void>;
  read(): Promise<ViewState | null>;
  close(): void;
  /**
   * 要显示给用户的一行状态：未知运行、上一帧已过期。
   *
   * `read()` 只能表达"有没有画面"，表达不了"为什么没有"——把"这个运行不
   * 存在"画成"等待窗格"会让用户一直等一个永远不会来的东西。
   */
  notice?(): string | null;
  /**
   * 施加一次浏览动作（滚动、搜索、展开、切焦点）。
   *
   * 观察器的视图每次从快照重建，所以浏览状态必须由来源自己持有；没有这个
   * 入口，控制器产生的浏览动作就没有地方落。
   */
  browse?(action: ManagementAction): void;
  /** 当前待决请求，供管理区移动选中项与查看。 */
  approvals?(): ApprovalView[];
  /**
   * 在管理区对一条待办做决定：按完整引用构造并发送命令。
   *
   * 返回命令回执，由调用方用 `describeDecision` 说给用户听。
   */
  act?(action: ManagementAction): Promise<ClientReceipt[]>;
  /**
   * 对终端窗格做动作：接管、释放、输入、改变尺寸。
   *
   * 原生输入要求本客户端持有有效接管租约——没有租约时调用方不该发，控制器也
   * 不会产生这种效果。
   */
  terminal?(paneId: string, action: TerminalAction): Promise<ClientReceipt[]>;
  /**
   * 整轮重试（`run.retry`）：新建 runId 跑同一确认图，旧运行保留。
   *
   * 只对已结束的运行调用；观察器**不**自动切到新运行（事件订阅按 runId 建立）。
   */
  retryRun?(runId: string): Promise<ClientReceipt[]>;
}

/** 文件来源：读不到（运行尚未写出第一帧）时返回 null。 */
export function fileViewSource(viewPath: string): ViewSource {
  return {
    async start(): Promise<void> {
      // 文件来源不需要握手；读不到第一帧由 read() 返回 null 表达。
    },
    async read(): Promise<ViewState | null> {
      try {
        return JSON.parse(await readFile(viewPath, "utf8")) as ViewState;
      } catch {
        return null;
      }
    },
    close(): void {
      // 没有需要释放的资源。
    },
  };
}

/** 事件来源：只读后端快照与事件，不碰 `view.json`。 */
export function clientViewSource(client: FrontendClient, runId: string): ViewSource {
  let started = false;
  return {
    async start(): Promise<void> {
      if (started) return;
      started = true;
      if (!client.runId || client.runId !== runId) {
        await client.reload({ runId });
      }
    },
    async read(): Promise<ViewState | null> {
      return client.view;
    },
    browse(action: ManagementAction): void {
      client.browse(action);
    },
    approvals(): ApprovalView[] {
      return listApprovals(client.view);
    },
    act(action: ManagementAction): Promise<ClientReceipt[]> {
      return client.act(action);
    },
    terminal(paneId: string, action: TerminalAction): Promise<ClientReceipt[]> {
      return client.terminal(paneId, action);
    },
    async retryRun(runId: string): Promise<ClientReceipt[]> {
      return [await client.send({ type: "run.retry", runId })];
    },
    close(): void {
      // 客户端的生命周期由创建它的一方负责；这里不关闭它。
    },
  };
}

/**
 * 独立观察器：按运行串行轮询后端快照。
 *
 * 另一个进程发起的运行没有事件通道可订阅（`streams(runId)` 为 false），
 * 只能反复取快照。`client.reload` 每次整份重建视图，焦点、搜索、展开和滚动
 * 位置都会归零——所以这里自己留一份，跨帧恢复。
 *
 * 同一时刻只允许一个未完成的读取：重叠的 `reload` 会互相覆盖视图，后到的
 * 旧结果还可能盖掉新结果。短暂失败保留上一帧并标过期，恢复时核对运行身份，
 * 避免把另一条运行的内容画到这条运行的窗口里。
 */
export function snapshotViewSource(client: FrontendClient, runId: string): ViewSource {
  let started = false;
  let closed = false;
  let pending: Promise<void> | null = null;
  let last: ViewState | null = null;
  let stale = false;
  let missing = false;
  // 本地浏览状态：reload 会重建视图，这些键必须自己带回去。
  const local = new Map<string, { scrollOffset: number; search: string; expanded: boolean }>();
  let focus: ViewState["focus"] = "transcript";
  let activePaneId = "";

  const apply = (view: ViewState): ViewState => {
    for (const pane of view.panes) {
      const kept = local.get(pane.id);
      if (kept) {
        pane.scrollOffset = kept.scrollOffset;
        pane.search = kept.search;
        pane.expanded = kept.expanded;
      }
    }
    if (activePaneId && view.panes.some((pane) => pane.id === activePaneId)) {
      view.activePaneId = activePaneId;
    }
    view.focus = focus;
    return view;
  };

  const capture = (view: ViewState): void => {
    for (const pane of view.panes) {
      local.set(pane.id, {
        scrollOffset: pane.scrollOffset,
        search: pane.search,
        expanded: pane.expanded,
      });
    }
    activePaneId = view.activePaneId;
    focus = view.focus;
  };

  return {
    async start(): Promise<void> {
      if (started) return;
      started = true;
      await client.reload({ runId });
    },
    async read(): Promise<ViewState | null> {
      // 观察器自己也会读 client.view：先记下当前浏览状态，重载后恢复。
      if (last) capture(last);
      if (pending) await pending;
      pending = (async () => {
        try {
          const snapshot = await client.reload({ runId });
          if (closed) return;
          // 未知运行：后端给 run: null 且不退回最近一次。必须明说，
          // 否则用户看到的是"还没开始"，而实际是"这个运行不存在"。
          if (snapshot.run === null || snapshot.run.runId !== runId) {
            missing = true;
            stale = false;
            last = null;
            return;
          }
          missing = false;
          stale = false;
          last = apply(client.view);
        } catch {
          // 短暂失败保留上一帧；下一轮再试。
          stale = true;
        } finally {
          pending = null;
        }
      })();
      await pending;
      return last;
    },
    browse(action: ManagementAction): void {
      // 观察器自己持有浏览状态：先记下，再改本帧，下一次重载后由 apply 恢复。
      if (last) capture(last);
      client.browse(action);
      if (last) {
        capture(client.view);
        last = apply(client.view);
      }
    },
    approvals(): ApprovalView[] {
      return listApprovals(client.view);
    },
    async act(action: ManagementAction): Promise<ClientReceipt[]> {
      // 观察器自己持有浏览状态；决定命令按完整引用发出，不改本地状态。
      if (last) capture(last);
      const receipts = await client.act(action);
      if (last) {
        capture(client.view);
        last = apply(client.view);
      }
      return receipts;
    },
    async terminal(paneId: string, action: TerminalAction): Promise<ClientReceipt[]> {
      // 终端动作同样不改本地浏览状态；重载后由 apply 恢复。
      if (last) capture(last);
      const receipts = await client.terminal(paneId, action);
      if (last) {
        capture(client.view);
        last = apply(client.view);
      }
      return receipts;
    },
    async retryRun(runId: string): Promise<ClientReceipt[]> {
      // 整轮重试不改本地浏览状态；观察器仍看旧运行。
      if (last) capture(last);
      const receipts = [await client.send({ type: "run.retry", runId })];
      if (last) {
        capture(client.view);
        last = apply(client.view);
      }
      return receipts;
    },
    close(): void {
      closed = true;
    },
    notice(): string | null {
      if (missing) return `运行 ${runId} 不存在（后端没有这次运行的记录）`;
      if (stale) return "上一次读取失败，显示的是旧画面";
      return null;
    },
  };
}

/**
 * 为 `--tui` 选视图来源。
 *
 * **有事件源就用事件源**，即使这次运行还没有 `view.json`：运行刚启动时
 * 节点还没写视图文件，那时恰恰最需要看进展。原先先要求 `viewPath` 再判断
 * 能否订阅，等于在最需要观察的时刻把用户挡在外面。
 *
 * 没有事件源时用快照轮询——它不需要 `view.json`，所以首帧未写出时也看得到
 * 进展。两者都没有才报错。
 */
export function chooseViewSource(
  client: FrontendClient,
  runId: string,
  options: { streams: boolean; viewPath: string | null | undefined },
): ViewSource {
  if (options.streams) return clientViewSource(client, runId);
  // 快照来源不依赖 viewPath：独立观察者正是要靠它跟上别的进程发起的运行。
  return snapshotViewSource(client, runId);
}

/**
 * 整行的显示宽度（列数）。
 *
 * 规则在 `src/ui/text-width.ts`，渲染层与 TUI 层共用一份：两边各写一份迟早
 * 会分叉，而分叉只在真实终端里才显形。
 */
export const lineWidth = (text: string): number => lineWidthOf(text);

/**
 * 把一行裁到 `columns` 列并补齐到正好 `columns` 列。
 *
 * 按显示宽度算，不按码元：超宽时从尾部丢字符（不在半个宽字符中间截断），
 * 不足时补空格。`renderView` 已经按显示宽度输出，这里是防御——它的每个
 * 调用方都直接写终端，不该依赖上游恰好算对。
 */
export const fitLine = (text: string, columns: number): string =>
  fitColumns(text, columns);

/** 终端输入输出；缺省用 `process.stdin` / `process.stdout`。 */
export interface TuiIo {
  input: NodeJS.ReadStream & { setRawMode?: (value: boolean) => unknown };
  output: NodeJS.WriteStream;
}

/**
 * 观察器。
 *
 * `io` 可注入：测试里改动 `process.stdin`（resume、raw mode、emit）会干扰同
 * 一个进程里其它测试的发现，实测让 7 条原有测试不再执行。注入后测试用自己
 * 的流，不碰真实终端。
 *
 * **独占 stdin**：进入时开 raw mode 并自己挂 `data` 监听，退出与异常都在
 * `finally` 里摘监听、pause、还 raw mode、恢复光标与主屏。调用方不得同时开着
 * readline——两个消费者抢同一个 stdin 会互相吃掉输入（`run watch --tui` 的
 * 入口没有 readline，向导用 readline 时不经过这里）。异步发出的命令用
 * try/catch 接住，不让未处理的拒绝把终端留在 raw mode 上。
 */
export async function watchTui(
  source: string | ViewSource,
  io?: TuiIo,
): Promise<void> {
  const out = io?.output ?? process.stdout;
  const input = io?.input ?? process.stdin;
  if (!out.isTTY || !input.isTTY) {
    throw new Error("--tui 需要交互式终端");
  }
  const view: ViewSource =
    typeof source === "string" ? fileViewSource(source) : source;
  await view.start();
  let stopped = false;
  const stop = (): void => {
    stopped = true;
  };
  // 键盘只交给输入控制器：它决定这次按键是退出、切焦点、浏览还是输入文本。
  // 两处都判按键就会出现"这里 q 退出、那里 q 是文本"的错位。
  let inputState = initialInputState();
  /** 控制器要求重绘；下一轮循环立即画。 */
  let redraw = false;
  /** 上一条命令的反馈行；画在底部，替代会被下一帧盖掉的 console.log。 */
  let feedback: string[] = [];
  /** 当前窗格（用于终端接管与原生输入的判定）；没有视图时为 null。 */
  let lastPane: ViewState["panes"][number] | null = null;
  /** 当前运行头；判"属主是否可达"要用它。 */
  let lastRun: ViewState["run"] | null = null;
  /** 当前整份视图；成员控制入口（停止）要按运行状态判。 */
  let lastState: ViewState | null = null;
  /**
   * 终端上下文：只有当前窗格是终端时才有。
   *
   * 可操作判据按后端 2026-12-25d：`run.ownerReachable === true`（终端句柄只在
   * 属主进程里，独立观察器拿不到）且窗格是终端、`attach !== "detached"`、
   * `screen !== null`、能力含 `takeover`。`manualTakeover` 不禁用——那正是需要
   * 人工接管的场景。
   */
  const terminalContext = () => {
    const pane = lastPane;
    if (!pane || pane.source !== "terminal") return null;
    const attach = pane.attach ?? "detached";
    const canTakeover = (pane.capabilities ?? []).includes("takeover");
    const ownerReachable = lastRun?.ownerReachable === true;
    const hasScreen = pane.screen !== null && pane.screen !== undefined;
    const reason = !ownerReachable
      ? "这个运行由别的进程持有（属主不可达），终端句柄不在本进程"
      : attach === "detached"
        ? "终端未连接"
        : !hasScreen
          ? "还没有屏幕数据"
          : !canTakeover
            ? "窗格没有 takeover 能力"
            : null;
    return {
      paneId: pane.id,
      attach,
      leased: attach === "taken-over" && pane.operator === CLI_CLIENT_ID,
      canTakeover,
      operable: reason === null,
      readonlyReason: reason,
      // 改尺寸不要求租约（后端 2026-12-25d）：属主进程内只读观察也能调，但仍要
      // 属主可达、已连接、有屏幕数据，并且窗格给了 observe 能力。
      canResize:
        ownerReachable &&
        attach !== "detached" &&
        hasScreen &&
        (pane.capabilities ?? []).includes("observe"),
    };
  };
  /** 终端尺寸：按窗格几何取整、钳到 [1, 1000]（后端建议的安全上限）。 */
  const clampSize = (value: number): number =>
    Math.min(1000, Math.max(1, Math.floor(value)));
  /**
   * 运行级控制：整轮重试只对已结束的运行开放（后端 2026-12-26d：活跃运行会被
   * `ERR_RUN_STILL_RUNNING` 拒），所以入口先按状态挡掉。
   */
  const runControlContext = () => {
    const run = lastRun;
    if (!run) return null;
    const retryable = ["failed", "blocked", "cancelled", "completed"].includes(run.status);
    return { runId: run.runId, status: run.status, retryable };
  };
  /**
   * 成员控制上下文：只有当前窗格是结构化成员时才有。
   *
   * 判据与 `managementCommands` 对齐——不满足就不给入口，避免"点了却没发命令"。
   * 后端 2026-12-26：三条命令只对本进程内活着的成员会话生效，跨进程或已结束的
   * 尝试会 `failed`，所以停止入口还要求属主可达且运行进行中。
   */
  const paneControlContext = () => {
    const pane = lastPane;
    if (!pane || pane.source === "terminal") return null;
    const allows = (capability: FrontendCapability): boolean =>
      pane.capabilities === undefined || pane.capabilities.includes(capability);
    const canSend = pane.canSend === true && allows("send");
    return {
      paneId: pane.id,
      canStop: lastState ? canRequestStop(pane, lastState) : false,
      canRevoke: allows("revoke"),
      canToggleInput: canSend,
      inputEnabled: pane.inputEnabled === true,
      canSendMember: canSend && pane.inputEnabled === true,
    };
  };
  /** 每个窗格上次发出去的尺寸；同尺寸不重发（后端建议防抖）。 */
  const lastResize = new Map<string, { columns: number; rows: number }>();
  /** 发一条终端命令并把回执说给用户听；原生输入只在需要时才刷反馈行。 */
  const runTerminal = (
    paneId: string,
    action: TerminalAction,
    kind: "takeover" | "release" | "input" | "resize",
  ): void => {
    void (async () => {
      try {
        const receipts = (await view.terminal?.(paneId, action)) ?? [];
        const receipt = receipts[0] ?? null;
        // 完整写入的原生输入与成功的改尺寸不刷反馈：屏幕上就能看到效果，每敲一键
        // 刷一行会把画面冲掉。没写满（written !== bytes）要如实提示。
        if ((kind === "input" || kind === "resize") && isCleanInput(receipt)) {
          redraw = true;
          return;
        }
        feedback =
          kind === "resize"
            ? describeResize(paneId, receipt)
            : describeTerminal(kind, paneId, receipt);
      } catch (error) {
        feedback = [
          `终端 ${paneId} ${kind === "input" ? "输入" : kind === "takeover" ? "接管" : kind === "release" ? "释放" : "改尺寸"}没有发出去：${error instanceof Error ? error.message : String(error)}`,
        ];
      }
      redraw = true;
    })();
  };
  const onKey = (chunk: Buffer | string): void => {
    const text = chunk.toString();
    const context = {
      focus: lastFocus,
      activePaneId: lastActivePaneId,
      approvals: view.approvals?.() ?? [],
      paneEntryCount: lastEntryCount,
      terminal: terminalContext(),
      pane: paneControlContext(),
      run: runControlContext(),
    };
    const result = handleKey(inputState, text, context);
    inputState = result.state;
    for (const effect of result.effects) {
      switch (effect.type) {
        case "quit":
          stop();
          return;
        case "notice":
          feedback = effect.lines;
          redraw = true;
          break;
        case "runRetry": {
          const runId = effect.runId;
          void (async () => {
            try {
              const receipts = (await view.retryRun?.(runId)) ?? [];
              feedback = describeRunRetry(
                runId,
                receipts[0] ?? null,
                receipts.length === 0 ? "当前视图来源不支持整轮重试" : undefined,
              );
            } catch (error) {
              feedback = [
                `重试运行 ${runId} 没有发出去：${error instanceof Error ? error.message : String(error)}`,
              ];
            }
            redraw = true;
          })();
          break;
        }
        case "paneStop": {
          const paneId = effect.paneId;
          void (async () => {
            try {
              const receipts = (await view.act?.({ type: "stop", paneId })) ?? [];
              feedback = describeStop(
                "attempt",
                paneId,
                receipts[0] ?? null,
                receipts.length === 0 ? "窗格没有 stop 能力，或路由不完整" : undefined,
              ).lines;
            } catch (error) {
              feedback = [
                `停止 ${paneId} 没有发出去：${error instanceof Error ? error.message : String(error)}`,
              ];
            }
            redraw = true;
          })();
          break;
        }
        case "paneRevoke":
        case "memberInputToggle":
        case "memberSend": {
          const paneId = effect.paneId;
          const action: ManagementAction =
            effect.type === "paneRevoke"
              ? { type: "revoke", paneId }
              : effect.type === "memberInputToggle"
                ? { type: "toggleMemberInput", paneId }
                : { type: "sendMember", paneId, text: effect.text };
          const kind =
            effect.type === "paneRevoke" ? "revoke" : effect.type === "memberInputToggle" ? "input" : "send";
          void (async () => {
            try {
              const receipts = (await view.act?.(action)) ?? [];
              feedback = describeMemberAction(
                kind,
                paneId,
                receipts[0] ?? null,
                receipts.length === 0 ? "窗格能力或路由不满足，没有产生命令" : undefined,
              );
            } catch (error) {
              feedback = [
                `窗格 ${paneId} 的成员命令没有发出去：${error instanceof Error ? error.message : String(error)}`,
              ];
            }
            redraw = true;
          })();
          break;
        }
        case "terminalTakeover":
          // 操作者必须是本客户端：后端按信封身份核验租约归属。
          runTerminal(effect.paneId, { type: "takeover", operator: CLI_CLIENT_ID }, "takeover");
          break;
        case "terminalRelease":
          runTerminal(effect.paneId, { type: "release" }, "release");
          break;
        case "terminalInput":
          // 按键原样转发：不转义、不加换行（后端 2026-12-25c）。
          runTerminal(effect.paneId, { type: "input", data: effect.data }, "input");
          break;
        case "focusToggle":
          view.browse?.({
            type: "focus",
            paneId: lastActivePaneId,
            focus: lastFocus === "management" ? "transcript" : "management",
          });
          redraw = true;
          break;
        case "browse":
          view.browse?.(effect.action);
          redraw = true;
          break;
        case "searchStart":
        case "searchUpdate":
        case "searchEnd":
          // 搜索只改本地浏览状态：提交时把查询写进当前窗格，不产生任何命令。
          if (effect.type === "searchEnd" && effect.query !== null) {
            view.browse?.({
              type: "search",
              paneId: lastActivePaneId,
              query: effect.query,
            });
          }
          redraw = true;
          break;
        case "answerStart":
        case "answerUpdate":
          redraw = true;
          break;
        case "answerEnd": {
          // 回答走 request.answer，绑**原请求的完整引用**；空回答不发命令——
          // 空白回答不是"回答了"，发出去等于替用户回了一句空话。
          const answer = (effect.text ?? "").trim();
          if (answer.length === 0) {
            feedback = [`「${effect.approval.title}」回答为空：没有发出命令`];
            redraw = true;
            break;
          }
          const approval = effect.approval;
          void (async () => {
            try {
              const receipts =
                (await view.act?.({
                  type: "answer",
                  requestRef: approval.request,
                  text: answer,
                })) ?? [];
              const receipt = receipts[0] ?? null;
              const outcome = describeDecision(
                "answer",
                approval.title,
                receipt,
                receipts.length === 0 ? "当前授权下无法发出这条命令" : undefined,
              );
              feedback = outcome.lines;
            } catch (error) {
              // 命令抛错不能把 raw mode 留在终端上：这里接住并说给用户听。
              feedback = [
                `「${approval.title}」回答没有发出去：${error instanceof Error ? error.message : String(error)}`,
              ];
            }
            redraw = true;
          })();
          break;
        }
        case "selectApproval":
          redraw = true;
          break;
        case "activateApproval":
          // 查看选中待办：当前只把焦点留在管理区，命令由调用方按完整引用发出。
          redraw = true;
          break;
        case "decide": {
          // 管理区的决定：按完整引用构造命令。批准/拒绝只用于许可；
          // 提问走回答输入（a），这里收到的 answer 只可能是许可请求上误按的——
          // 那种情况没有可回答的内容，不发命令，由 describeDecision 如实说明。
          const { approval } = effect;
          if (effect.action === "answer") {
            feedback = describeDecision(
              "answer",
              approval.title,
              null,
              "只有提问才能用回答处理；许可请求请用 y 批准或 n 拒绝",
            ).lines;
            redraw = true;
            break;
          }
          const action: ManagementAction = { type: effect.action, requestRef: approval.request };
          void (async () => {
            try {
              const receipts = (await view.act?.(action)) ?? [];
              const receipt = receipts[0] ?? null;
              const outcome = describeDecision(
                effect.action,
                approval.title,
                receipt,
                receipts.length === 0
                  ? approval.request.kind === "ask"
                    ? "澄清请求只能用回答处理"
                    : "当前授权下无法发出这条命令"
                  : undefined,
              );
              // 回执写进画面底部：全屏模式下 console.log 会被下一帧盖掉。
              feedback = outcome.lines;
            } catch (error) {
              feedback = [
                `「${approval.title}」决定没有发出去：${error instanceof Error ? error.message : String(error)}`,
              ];
            }
            redraw = true;
          })();
          break;
        }
        case "redraw":
          redraw = true;
          break;
      }
    }
  };
  // 控制器需要知道当前焦点与窗格；每轮绘制前更新。
  let lastFocus: "transcript" | "management" = "transcript";
  let lastActivePaneId = "";
  let lastEntryCount = 0;
  input.setRawMode?.(true);
  input.resume();
  input.on("data", onKey);
  out.write("\u001b[?1049h\u001b[?25l");

  try {
    let first = true;
    while (!stopped) {
      const state = await view.read();
      // 控制器要按当前焦点与窗格分派按键；每轮更新。
      if (state) {
        lastFocus = state.focus;
        lastActivePaneId = state.activePaneId;
        const active = state.panes.find((pane) => pane.id === state.activePaneId);
        lastEntryCount = active ? active.entries.length : 0;
        lastPane = active ?? null;
        lastRun = state.run;
        lastState = state;
      }
      // 原生输入的前提是租约仍在、且这个终端仍可操作：租约被释放、窗格换了、
      // 断线或属主不可达，就退回浏览并说明，否则按键会继续发给一个已经不属于
      // 我们的终端。
      if (inputState.mode === "native") {
        const terminal = terminalContext();
        const lostPaneId = inputState.nativePaneId;
        const stillOurs =
          terminal !== null &&
          terminal.operable &&
          terminal.leased &&
          terminal.paneId === lostPaneId;
        if (!stillOurs) {
          inputState = { ...inputState, mode: "browse", nativePaneId: "" };
          feedback = [
            `终端 ${lostPaneId} 的接管租约已失效：退出原生输入，按键回到浏览`,
          ];
        }
      }
      const columns = Math.max(40, out.columns ?? 120);
      const rows = Math.max(10, out.rows ?? 32);
      const notice = view.notice?.() ?? null;
      const frame = state
        ? renderView(state, { columns, rows })
        : {
            lines: [
              notice ?? "B-O-S-S  等待窗格…",
              ...Array.from({ length: rows - 1 }, () => ""),
            ],
          };
      if (first) {
        out.write("\u001b[2J");
        first = false;
      }
      out.write("\u001b[H");
      out.write(
        frame.lines
          .slice(0, rows)
          .map((line) => fitLine(line, columns))
          .join("\n"),
      );
      // 底部提示跟着模式走：输入阶段里 q 是普通字符，不能提示"q 退出"；
      // 草稿里的光标用竖线标出——插在两半文本之间，终端按显示宽度排版，
      // 宽字符后面的光标位置与实际列一致。
      const draft = inputState.draft;
      const marked =
        draft.slice(0, inputState.cursor) + "|" + draft.slice(inputState.cursor);
      const terminal = terminalContext();
      // 终端尺寸跟随窗格几何：只在尺寸真的变了、且这个终端可改尺寸时发一次
      // （后端无限频，但同尺寸重发只会放大事件与快照体积）。取整并钳到 [1, 1000]。
      const rects = "panes" in frame ? frame.panes : [];
      const activeRect = rects.find((rect) => rect.paneId === lastActivePaneId) ?? null;
      if (terminal && terminal.canResize && activeRect) {
        const want = {
          columns: clampSize(activeRect.width - 1),
          rows: clampSize(activeRect.height - 3),
        };
        const sent = lastResize.get(terminal.paneId);
        if (!sent || sent.columns !== want.columns || sent.rows !== want.rows) {
          lastResize.set(terminal.paneId, want);
          runTerminal(
            terminal.paneId,
            { type: "resize", columns: want.columns, rows: want.rows },
            "resize",
          );
        }
      }
      const paneControl = paneControlContext();
      const runControl = runControlContext();
      const browseHint =
        "Tab 切焦点  方向键翻阅  / 搜索  y 批准  n 拒绝  a 回答  q 退出" +
        (terminal?.operable ? "  t 接管  T 释放  i 原生输入" : "") +
        (paneControl ? "  s 停止  x 撤销  m 成员输入  M 发消息" : "") +
        (runControl?.retryable ? "  R 整轮重试" : "");
      const hint =
        inputState.mode === "search"
          ? `搜索：${marked}（Enter 确认，Esc 取消）`
          : inputState.mode === "answer"
            ? `回答「${inputState.answering?.title ?? ""}」：${marked}（Enter 提交，Esc 取消）`
            : inputState.mode === "member"
              ? `发给成员 ${inputState.memberPaneId}：${marked}（Enter 发送，Esc 取消）`
              : inputState.mode === "native"
                ? `原生输入 → ${inputState.nativePaneId}：按键原样转发（Ctrl+] 退出输入，租约保留）`
                : browseHint;
      // 反馈行画在提示之上：全屏模式下 console.log 会被下一帧盖掉。
      if (feedback.length > 0) {
        for (const line of feedback) out.write(`\n${fitLine(line, columns)}`);
      }
      out.write(`\n${fitLine(hint, columns)}`);
      // 有按键要求重绘时不睡满一轮：用户按键后要立刻看到结果。
      if (redraw) {
        redraw = false;
        continue;
      }
      await wait(250);
    }
  } finally {
    input.off("data", onKey);
    // 必须 pause：只摘监听不暂停，stdin 仍处于 flowing，Node 事件循环不空，
    // 进程会一直挂着（实测 active handles: ReadStream flowing=true）。
    input.pause();
    input.setRawMode?.(false);
    out.write("\u001b[?25h\u001b[?1049l");
    view.close();
  }
}
