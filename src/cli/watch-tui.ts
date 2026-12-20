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

import type { FrontendClient } from "../frontend/client.js";
import { renderView, type ViewState } from "../ui/transcript.js";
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

export async function watchTui(source: string | ViewSource): Promise<void> {
  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    throw new Error("--tui 需要交互式终端");
  }
  const view: ViewSource =
    typeof source === "string" ? fileViewSource(source) : source;
  await view.start();
  const out = process.stdout;
  const input = process.stdin;
  let stopped = false;
  const stop = (): void => {
    stopped = true;
  };
  const onKey = (chunk: Buffer | string): void => {
    const text = chunk.toString();
    // 按完整序列判断，不能用 `includes`：
    // - 方向键、功能键的序列都以 ESC 开头（`\u001b[A`、`\u001b[5~`），
    //   `includes(ESC)` 会让每按一次方向键就退出，同屏界面没法翻阅；
    // - `includes("q")` 会让任何含 q 的序列退出。
    // 退出只认三种：单独的 `q`、Ctrl+C、单独的 Esc。
    if (text === "q" || text === "\u0003" || text === "\u001b") {
      stop();
      return;
    }
    // 文本输入阶段由输入控制器接管；这里只负责退出键。
  };
  input.setRawMode?.(true);
  input.resume();
  input.on("data", onKey);
  out.write("\u001b[?1049h\u001b[?25l");

  try {
    let first = true;
    while (!stopped) {
      const state = await view.read();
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
      out.write("\nq 退出");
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
