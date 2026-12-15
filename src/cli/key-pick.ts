/**
 * 向导里的按键选择。
 *
 * 用户请求"给模型选择加个按键"：单键数字立即选中，或方向键高亮 + 回车确认。
 *
 * 约束：
 * - **只在真实 TTY 且没开 `--yes` 时启用**。管道、测试注入的 prompt、无人值守
 *   都必须走原来的"输入数字再回车"，否则会打穿自动化与既有测试。
 * - 回调必须清理干净：`readline` 的 `pause()` 只是暂停输入流、**不阻止**
 *   keypress（Node 24 的 `_ttyWrite` 里 `if (!this.paused)` 只管 SIGCONT），
 *   残留监听会吃掉后续输入。
 *
 * 未验证的部分：真机 Windows 控制台 raw mode 的稳定性。本模块的逻辑用假输入流
 * 测过（单键、方向键、回车、Esc、越界数字、监听清理），但开发环境造不出 TTY
 * （winpty 在 Git Bash 里报 `stdin is not a tty`），所以"按下去稳不稳"没有实测。
 */

import { emitKeypressEvents } from "node:readline";

import type { Readable, Writable } from "node:stream";

interface KeyLike {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  sequence?: string;
}

/** 一次按键读取器；`close()` 之后不再监听。 */
export interface KeyReader {
  /** 等一个按键；流结束或已关闭时返回 null。 */
  read(): Promise<KeyLike | null>;
  close(): void;
}

/** 至少能读、可选支持 TTY 的输入流。 */
export interface KeyInput extends Readable {
  isTTY?: boolean;
  isRaw?: boolean;
  setRawMode?: (value: boolean) => unknown;
}

/**
 * 在输入流上挂 keypress 监听，并**接管 raw mode**。
 *
 * 为什么必须开 raw mode：`readline` 的 `pause()` 只是暂停输入流，按键**不会**
 * 触发监听、但字节仍进缓冲区——实测 `pause()` 期间按 `2` 再 `resume()`，下一条
 * `question()` 收到的是 `"2abc"`（那个 `2` 混进了回答）。所以按键选择期间必须
 * 自己开 raw mode，结束后归还。
 *
 * `close()` 归还 raw mode 并摘掉监听；重复调用无害。
 */
export const createKeyReader = (input: KeyInput): KeyReader => {
  const rawCapable = typeof input.setRawMode === "function";
  const previousRaw = input.isRaw === true;
  if (rawCapable) input.setRawMode?.(true);

  emitKeypressEvents(input);
  const queue: KeyLike[] = [];
  const waiting: Array<(key: KeyLike | null) => void> = [];
  let closed = false;

  const onKey = (_chunk: string | undefined, key: KeyLike | undefined): void => {
    if (closed) return;
    const next = key ?? { sequence: _chunk ?? "" };
    const waiter = waiting.shift();
    if (waiter) waiter(next);
    else queue.push(next);
  };
  const onEnd = (): void => {
    while (waiting.length > 0) waiting.shift()?.(null);
  };

  input.on("keypress", onKey);
  input.on("end", onEnd);
  input.on("close", onEnd);

  return {
    read: () =>
      new Promise<KeyLike | null>((resolve) => {
        if (closed) {
          resolve(null);
          return;
        }
        const ready = queue.shift();
        if (ready) {
          resolve(ready);
          return;
        }
        waiting.push(resolve);
      }),
    close: () => {
      if (closed) return;
      closed = true;
      input.off("keypress", onKey);
      input.off("end", onEnd);
      input.off("close", onEnd);
      // 归还调用方原来的 raw 状态，不擅自改变它。
      if (rawCapable) input.setRawMode?.(previousRaw);
      while (waiting.length > 0) waiting.shift()?.(null);
    },
  };
};

/** 能不能用按键选择：需要真实 TTY，且不能是无人值守。 */
export const keyPickAvailable = (options: {
  input?: { isTTY?: boolean } | undefined;
  yes?: boolean;
}): boolean => options.yes !== true && options.input?.isTTY === true;

export type PickHow = "digit" | "enter" | "cancel";

export interface PickResult<T> {
  /** 选中的下标；取消或流结束时为 -1。 */
  index: number;
  value: T | undefined;
  how: PickHow;
}

export interface ListPickOptions<T> {
  title: string;
  /** 每一项的显示文本。 */
  items: string[];
  /** 逐项渲染的原始值；缺省时用下标。 */
  values?: T[];
  hint?: string;
  output?: Writable;
}

/**
 * 渲染一张可按键选择的列表并等用户选。
 *
 * 单键数字立即选中（不回车）；方向键移动高亮、回车确认；Esc 取消。
 * 数字超出列表范围时被忽略——不"夹到"最近的一项，否则用户以为选了第 9 项。
 */
export const chooseFromList = async <T>(
  reader: KeyReader,
  options: ListPickOptions<T>,
): Promise<PickResult<T>> => {
  const { title, items, values, hint } = options;
  const out = options.output ?? process.stdout;
  const valueAt = (index: number): T | undefined =>
    (values ? values[index] : (index as unknown as T));
  const total = items.length;
  let cursor = 0;

  const render = (): void => {
    out.write(`${title}${hint ? `  （${hint}）` : ""}\n`);
    items.forEach((text, index) => {
      out.write(`${index === cursor ? "▶" : " "} ${index + 1}. ${text}\n`);
    });
  };
  render();

  for (;;) {
    const key = await reader.read();
    if (key === null) return { index: -1, value: undefined, how: "cancel" };
    if (key.ctrl && key.name === "c") {
      return { index: -1, value: undefined, how: "cancel" };
    }
    if (key.name === "escape") {
      return { index: -1, value: undefined, how: "cancel" };
    }
    if (key.name === "up" || key.name === "k") {
      // 高亮不出界：不绕到末尾，否则用户会以为列表是循环的。
      cursor = Math.max(0, cursor - 1);
      render();
      continue;
    }
    if (key.name === "down" || key.name === "j") {
      cursor = Math.min(total - 1, cursor + 1);
      render();
      continue;
    }
    if (key.name === "return" || key.name === "enter") {
      return { index: cursor, value: valueAt(cursor), how: "enter" };
    }
    // 单键数字：立即选中，不等回车。
    const digit = key.sequence ?? "";
    if (/^[1-9]$/.test(digit)) {
      const index = Number(digit) - 1;
      // 超出列表的数字被忽略，而不是夹到最近一项。
      if (index >= total) continue;
      return { index, value: valueAt(index), how: "digit" };
    }
  }
};
