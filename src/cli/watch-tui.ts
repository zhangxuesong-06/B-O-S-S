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
 * 为 `--tui` 选视图来源。
 *
 * **有事件源就用事件源**，即使这次运行还没有 `view.json`：运行刚启动时
 * 节点还没写视图文件，那时恰恰最需要看进展。原先先要求 `viewPath` 再判断
 * 能否订阅，等于在最需要观察的时刻把用户挡在外面。
 *
 * 只有没有事件源时才退回文件来源；两者都没有才报错。
 */
export function chooseViewSource(
  client: FrontendClient,
  runId: string,
  options: { streams: boolean; viewPath: string | null | undefined },
): ViewSource {
  if (options.streams) return clientViewSource(client, runId);
  if (options.viewPath) return fileViewSource(options.viewPath);
  throw new Error(`run ${runId} has no view to render`);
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
    if (text.includes("q") || text.includes("\u0003") || text.includes("\u001b")) {
      stop();
    }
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
      const frame = state
        ? renderView(state, { columns, rows })
        : {
            lines: [
              "B-O-S-S  等待窗格…",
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
