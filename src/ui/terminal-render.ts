/**
 * 原生终端屏幕的渲染（P3）。
 *
 * 后端给的屏幕缓冲有两种形态：永远有的纯文本 `lines`，以及可选的富字段
 * `cells` / `cursor` / `scrollback`。这里把两者统一成"给定行列的一屏"：
 * 有 `cells` 就按格渲染样式（颜色、粗体、反显等）与光标，没有就退回纯文本；
 * `scrollback` 让观察者能往回翻。
 *
 * 三条口径：
 * - **行内下标就是视觉列**：宽字符占 2 列并紧跟一个 `text: ""` 的占位格，
 *   占位格不输出；尾部缺省的格按默认空白补齐。
 * - **jagged 是常态**：行数不必等于 `rows`、行内长度不必等于 `columns`；
 *   缺行退回 `lines`，越界的光标夹回画面内，畸形字段一律按"没有"读。
 * - **每行正好 `columns` 列**：调用方按列拼窗格，行宽不齐会互相覆盖。
 */

import { fitColumns, lineWidth } from "./text-width.js";

/** 屏幕缓冲的最小形状；字段都可能缺席或畸形，这里逐个判。 */
export interface ScreenLike {
  columns?: unknown;
  rows?: unknown;
  lines?: unknown;
  alternateScreen?: unknown;
  cursor?: unknown;
  cells?: unknown;
  scrollback?: unknown;
}

export interface ScreenRenderOptions {
  rows: number;
  columns: number;
  /** 往回翻的行数：0 表示看主屏底部，大于 0 时先显示历史行。 */
  scrollOffset?: number;
}

const RESET = "\u001b[0m";
const INVERSE = "\u001b[7m";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/** `#rrggbb` → 三个 0–255 的分量；认不出的颜色不输出，不猜。 */
const hexToRgb = (value: string): [number, number, number] | null => {
  const match = /^#([0-9a-f]{6})$/i.exec(value);
  if (!match) return null;
  const hex = match[1] as string;
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
};

/** 一格的样式序列；没有任何样式时返回空串（纯文本，不加转义）。 */
const styleOf = (cell: Record<string, unknown>): string => {
  const codes: number[] = [];
  if (cell.bold === true) codes.push(1);
  if (cell.dim === true) codes.push(2);
  if (cell.italic === true) codes.push(3);
  if (cell.underline === true) codes.push(4);
  if (cell.inverse === true) codes.push(7);
  if (cell.strike === true) codes.push(9);
  const fg = asString(cell.fg);
  const fgRgb = fg ? hexToRgb(fg) : null;
  if (fgRgb) codes.push(38, 2, fgRgb[0], fgRgb[1], fgRgb[2]);
  const bg = asString(cell.bg);
  const bgRgb = bg ? hexToRgb(bg) : null;
  if (bgRgb) codes.push(48, 2, bgRgb[0], bgRgb[1], bgRgb[2]);
  return codes.length > 0 ? `\u001b[${codes.join(";")}m` : "";
};

/**
 * 渲染一行格；结果正好 `columns` 列。
 *
 * 光标所在格反显；光标落在没有格的列上时补一个反显空格——位置仍然对齐，
 * 否则用户看不到原生界面把光标停在哪。
 */
const renderCells = (
  cells: unknown[],
  columns: number,
  cursorCol: number | null,
): string => {
  let out = "";
  let width = 0;
  let open = "";
  const close = (): void => {
    if (open) {
      out += RESET;
      open = "";
    }
  };
  let cursorDone = cursorCol === null;

  for (let index = 0; index < cells.length && index < columns; index += 1) {
    const cell = cells[index];
    if (!isRecord(cell)) continue;
    const text = typeof cell.text === "string" ? cell.text : "";
    // 宽字符的占位格：不输出，它占的列由前一个宽字符承担。
    if (text.length === 0) {
      if (!cursorDone && index === cursorCol) {
        // 光标正好停在占位格上：前一个宽字符已经占了这一列，不重复输出。
        cursorDone = true;
      }
      continue;
    }
    const cellWidth = lineWidth(text);
    // 放不下整个宽字符就停：半个宽字符会让后面的列全部错位。
    if (width + cellWidth > columns) break;
    let style = styleOf(cell);
    if (!cursorDone && index === cursorCol) {
      style += INVERSE;
      cursorDone = true;
    }
    if (style !== open) {
      close();
      if (style) {
        out += style;
        open = style;
      }
    }
    out += text;
    width += cellWidth;
  }

  // 光标在格之外（尾部缺省区）：补齐到那一列再放一个反显空格。
  if (!cursorDone && cursorCol !== null && cursorCol < columns && width <= cursorCol) {
    out += " ".repeat(cursorCol - width);
    width = cursorCol;
    close();
    out += `${INVERSE} ${RESET}`;
    width += 1;
  }

  close();
  return out + " ".repeat(Math.max(0, columns - width));
};

/**
 * 把一屏渲染成 `rows` 行，每行正好 `columns` 列。
 *
 * 内容按"历史 + 主屏"排：`scrollOffset` 为 0 时看主屏底部，往上翻时先露出
 * `scrollback` 的历史行。主屏有 `cells` 的行按格渲染，其余行退回纯文本。
 */
export function renderScreenLines(
  screen: ScreenLike,
  options: ScreenRenderOptions,
): string[] {
  const rows = Math.max(0, Math.trunc(options.rows));
  const columns = Math.max(1, Math.trunc(options.columns));
  if (rows === 0) return [];

  const lines = Array.isArray(screen.lines)
    ? screen.lines.filter((line): line is string => typeof line === "string")
    : [];
  const cells = Array.isArray(screen.cells) ? screen.cells : null;
  const scrollback = Array.isArray(screen.scrollback)
    ? screen.scrollback.filter((line): line is string => typeof line === "string")
    : [];
  const declaredRows = Number.isInteger(screen.rows) ? (screen.rows as number) : 0;
  const mainRowCount = Math.max(cells?.length ?? 0, lines.length, declaredRows);

  const cursor = isRecord(screen.cursor) ? screen.cursor : null;
  const cursorVisible = cursor?.visible === true;
  const cursorRow = cursor && Number.isInteger(cursor.row) ? (cursor.row as number) : null;
  const cursorCol = cursor && Number.isInteger(cursor.col) ? (cursor.col as number) : null;

  const main: string[] = [];
  for (let row = 0; row < mainRowCount; row += 1) {
    const rowCells = cells && Array.isArray(cells[row]) ? (cells[row] as unknown[]) : null;
    const plain = lines[row] ?? "";
    if (!rowCells) {
      main.push(fitColumns(plain, columns));
      continue;
    }
    const atCursor = cursorVisible && cursorRow === row && cursorCol !== null && cursorCol >= 0;
    main.push(renderCells(rowCells, columns, atCursor ? cursorCol : null));
  }

  const content = [...scrollback.map((line) => fitColumns(line, columns)), ...main];
  const offset = Math.max(0, Math.trunc(options.scrollOffset ?? 0));
  const end = Math.max(0, content.length - offset);
  const start = Math.max(0, end - rows);
  const window = content.slice(start, end);
  // 内容不够时在顶部补空行：窗口永远正好 `rows` 行，窗格不会跳动。
  while (window.length < rows) window.unshift(" ".repeat(columns));
  return window;
}
