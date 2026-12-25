/**
 * 终端屏幕缓冲（前后端架构 Task 7；P0 屏幕格式增量为可选字段）。
 *
 * 从原生伪控制台输出的 VT 字节流维护字符网格（`ScreenBuffer`）：
 * - 处理 UTF-8 多字节分片（StringDecoder）、光标移动/清屏/擦行、自动换行；
 * - 识别备用屏幕（CSI ?1049h / ?1049l）并分别保留主/备用屏内容与样式；
 * - 解析 SGR 颜色/样式（`cells`）、光标位置与可见性（`cursor`）、宽字符与
 *   主屏滚出历史（`scrollback`），均为可选增量字段；`lines` 永远保留旧文本；
 * - 不解析终端文字里的权限提示——无法解析的提示只由宿主标成人工接管，
 *   不合成任何 RequestRef。
 */

import { StringDecoder } from "node:string_decoder";

import type { ScreenBuffer, ScreenCell, ScreenCursor } from "../core/contracts.js";

type ParserState = "normal" | "esc" | "csi" | "osc" | "oscEsc" | "charset";

interface CellStyle {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strike?: boolean;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const SCROLLBACK_LIMIT = 1000;

const ANSI_BASE: readonly string[] = [
  "#000000",
  "#cd3131",
  "#0dbc79",
  "#e5e510",
  "#2472c8",
  "#bc3fbc",
  "#11a8cd",
  "#e5e5e5",
  "#666666",
  "#f14c4c",
  "#23d18b",
  "#f5f543",
  "#3b8eea",
  "#d670d6",
  "#29b8db",
  "#e5e5e5",
];

const hexColor = (r: number, g: number, b: number): string =>
  `#${[r, g, b]
    .map((part) => clamp(part, 0, 255).toString(16).padStart(2, "0"))
    .join("")}`;

/** xterm 256 色 → `#rrggbb`。 */
const ansi256 = (value: number): string | null => {
  if (!Number.isInteger(value) || value < 0 || value > 255) return null;
  if (value < 16) return ANSI_BASE[value] ?? null;
  if (value < 232) {
    const index = value - 16;
    const levels = [0, 95, 135, 175, 215, 255];
    return hexColor(
      levels[Math.floor(index / 36)] ?? 0,
      levels[Math.floor((index % 36) / 6)] ?? 0,
      levels[index % 6] ?? 0,
    );
  }
  const gray = 8 + (value - 232) * 10;
  return hexColor(gray, gray, gray);
};

const isWideCode = (cp: number): boolean =>
  (cp >= 0x1100 && cp <= 0x115f) ||
  cp === 0x2329 ||
  cp === 0x232a ||
  (cp >= 0x2e80 && cp <= 0x303e) ||
  (cp >= 0x3040 && cp <= 0xa4cf) ||
  (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe10 && cp <= 0xfe19) ||
  (cp >= 0xfe30 && cp <= 0xfe6f) ||
  (cp >= 0xff00 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x1f300 && cp <= 0x1f64f) ||
  (cp >= 0x1f900 && cp <= 0x1f9ff) ||
  (cp >= 0x20000 && cp <= 0x3fffd);

const isZeroWidthCode = (cp: number): boolean =>
  (cp >= 0x0300 && cp <= 0x036f) ||
  (cp >= 0x1ab0 && cp <= 0x1aff) ||
  (cp >= 0x1dc0 && cp <= 0x1dff) ||
  (cp >= 0x20d0 && cp <= 0x20ff) ||
  (cp >= 0xfe20 && cp <= 0xfe2f) ||
  cp === 0x200b ||
  cp === 0x200c ||
  cp === 0x200d ||
  cp === 0xfe0e ||
  cp === 0xfe0f;

/** 终端显示宽度：宽字符 2，组合/零宽 0，其余 1。 */
const charWidth = (ch: string): 0 | 1 | 2 => {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return 0;
  if (isZeroWidthCode(cp)) return 0;
  return isWideCode(cp) ? 2 : 1;
};

export class TerminalScreen {
  #cols: number;
  #rows: number;
  #grid: string[][];
  #styles: (CellStyle | null)[][];
  #row = 0;
  #col = 0;
  #alternate = false;
  #mainGrid: string[][];
  #mainStyles: (CellStyle | null)[][];
  #mainCursor: { row: number; col: number } = { row: 0, col: 0 };
  #savedCursor: { row: number; col: number } | null = null;
  #savedStyle: CellStyle | null = null;
  #style: CellStyle = {};
  #cursorVisible = true;
  #scrollback: string[] = [];
  #decoder = new StringDecoder("utf8");
  #state: ParserState = "normal";
  #csi = "";

  constructor(columns: number, rows: number) {
    this.#cols = Math.max(1, Math.floor(columns));
    this.#rows = Math.max(1, Math.floor(rows));
    this.#grid = this.#blankGrid();
    this.#styles = this.#blankStyles();
    this.#mainGrid = this.#blankGrid();
    this.#mainStyles = this.#blankStyles();
  }

  get columns(): number {
    return this.#cols;
  }

  get rows(): number {
    return this.#rows;
  }

  get alternateScreen(): boolean {
    return this.#alternate;
  }

  #blankGrid(): string[][] {
    return Array.from({ length: this.#rows }, () =>
      Array.from({ length: this.#cols }, () => " "),
    );
  }

  #blankStyles(): (CellStyle | null)[][] {
    return Array.from({ length: this.#rows }, () =>
      Array.from({ length: this.#cols }, () => null),
    );
  }

  #cloneStyles(styles: (CellStyle | null)[][]): (CellStyle | null)[][] {
    return styles.map((row) => row.map((style) => (style ? { ...style } : null)));
  }

  #styleOrNull(): CellStyle | null {
    return Object.keys(this.#style).length > 0 ? { ...this.#style } : null;
  }

  /** 喂入原生输出分片（UTF-8 字节或已解码字符串）。 */
  feed(chunk: Buffer | Uint8Array | string): void {
    const text =
      typeof chunk === "string" ? chunk : this.#decoder.write(Buffer.from(chunk));
    if (!text) return;
    for (const ch of text) this.#consume(ch);
  }

  #consume(ch: string): void {
    switch (this.#state) {
      case "normal":
        this.#normal(ch);
        return;
      case "esc":
        this.#escape(ch);
        return;
      case "csi":
        if (ch >= "@" && ch <= "~") {
          this.#handleCsi(this.#csi, ch);
          this.#csi = "";
          this.#state = "normal";
        } else if (this.#csi.length < 128) {
          this.#csi += ch;
        }
        return;
      case "osc":
        if (ch === "\u0007") this.#state = "normal";
        else if (ch === "\u001b") this.#state = "oscEsc";
        return;
      case "oscEsc":
        this.#state = ch === "\\" ? "normal" : "osc";
        return;
      case "charset":
        this.#state = "normal";
        return;
    }
  }

  #normal(ch: string): void {
    switch (ch) {
      case "\u001b":
        this.#state = "esc";
        return;
      case "\r":
        this.#col = 0;
        return;
      case "\n":
        this.#lineFeed();
        return;
      case "\b":
        this.#col = Math.max(0, this.#col - 1);
        return;
      case "\t":
        this.#col = Math.min(this.#cols - 1, (Math.floor(this.#col / 8) + 1) * 8);
        return;
      case "\u0007":
        return;
      default:
        if (ch < " " || ch === "\u007f") return;
        this.#put(ch);
    }
  }

  #escape(ch: string): void {
    this.#state = "normal";
    if (ch === "[") {
      this.#state = "csi";
      this.#csi = "";
    } else if (ch === "]") {
      this.#state = "osc";
    } else if (ch === "(" || ch === ")") {
      this.#state = "charset";
    } else if (ch === "7") {
      this.#savedCursor = { row: this.#row, col: this.#col };
      this.#savedStyle = this.#styleOrNull();
    } else if (ch === "8") {
      if (this.#savedCursor) {
        this.#row = clamp(this.#savedCursor.row, 0, this.#rows - 1);
        this.#col = clamp(this.#savedCursor.col, 0, this.#cols);
      }
      this.#style = this.#savedStyle ? { ...this.#savedStyle } : {};
    } else if (ch === "D") {
      this.#lineFeed();
    } else if (ch === "M") {
      this.#row = Math.max(0, this.#row - 1);
    }
  }

  /** 清除覆盖到宽字符任意一半时的整格，避免留下半个字符。 */
  #clearWideAt(row: number, col: number): void {
    if (col < 0 || col >= this.#cols) return;
    const cell = this.#grid[row]?.[col];
    if (cell === undefined) return;
    if (cell === "") {
      if (col > 0) {
        this.#grid[row]![col - 1] = " ";
        this.#styles[row]![col - 1] = null;
      }
      this.#grid[row]![col] = " ";
      this.#styles[row]![col] = null;
      return;
    }
    if (charWidth(cell) === 2 && col + 1 < this.#cols) {
      this.#grid[row]![col + 1] = " ";
      this.#styles[row]![col + 1] = null;
    }
  }

  #put(ch: string): void {
    const width = charWidth(ch);
    if (width === 0) {
      // 组合字符附着在前一格；若前格是宽字符的延续格，附到宽字符本体上。
      let target = this.#col > 0 ? this.#col - 1 : 0;
      if (this.#grid[this.#row]?.[target] === "" && target > 0) target -= 1;
      this.#grid[this.#row]![target] =
        `${this.#grid[this.#row]![target] ?? ""}${ch}`;
      return;
    }
    if (this.#col + width > this.#cols) {
      this.#col = 0;
      this.#lineFeed();
    }
    // 单列网格放不下宽字符时按普通字符写入，避免越界。
    const actualWidth = width === 2 && this.#col + 1 >= this.#cols ? 1 : width;
    this.#clearWideAt(this.#row, this.#col);
    if (actualWidth === 2) this.#clearWideAt(this.#row, this.#col + 1);
    const style = this.#styleOrNull();
    this.#grid[this.#row]![this.#col] = ch;
    this.#styles[this.#row]![this.#col] = style;
    if (actualWidth === 2) {
      this.#grid[this.#row]![this.#col + 1] = "";
      this.#styles[this.#row]![this.#col + 1] = style;
    }
    this.#col += actualWidth;
  }

  #lineFeed(): void {
    if (this.#row < this.#rows - 1) {
      this.#row += 1;
      return;
    }
    if (!this.#alternate) {
      const line = this.#grid[0]!.join("").replace(/\s+$/u, "");
      this.#scrollback.push(line);
      if (this.#scrollback.length > SCROLLBACK_LIMIT) this.#scrollback.shift();
    }
    this.#grid.shift();
    this.#styles.shift();
    this.#grid.push(Array.from({ length: this.#cols }, () => " "));
    this.#styles.push(Array.from({ length: this.#cols }, () => null));
  }

  #eraseCell(row: number, col: number): void {
    this.#grid[row]![col] = " ";
    this.#styles[row]![col] = null;
  }

  #eraseRow(row: number): void {
    this.#grid[row] = Array.from({ length: this.#cols }, () => " ");
    this.#styles[row] = Array.from({ length: this.#cols }, () => null);
  }

  #parseExtendedColor(target: "fg" | "bg", mode: number, args: (number | null)[]): number {
    // 返回消耗的参数个数（不含 38/48 自身）。
    if (mode === 5) {
      const value = args[0];
      const hex = value === null || value === undefined ? null : ansi256(value);
      if (hex) this.#style[target] = hex;
      return 1;
    }
    if (mode === 2) {
      const r = args[0];
      const g = args[1];
      const b = args[2];
      if (r === null || r === undefined || g === null || g === undefined || b === null || b === undefined) {
        return 3;
      }
      this.#style[target] = hexColor(r, g, b);
      return 3;
    }
    return 0;
  }

  #applyColonSgr(token: string): void {
    const parts = token.split(":");
    const head = Number.parseInt(parts[0] ?? "", 10);
    if (head !== 38 && head !== 48) return;
    const target = head === 38 ? "fg" : "bg";
    const mode = Number.parseInt(parts[1] ?? "", 10);
    if (mode === 5) {
      const value = Number.parseInt(parts[2] ?? "", 10);
      const hex = Number.isFinite(value) ? ansi256(value) : null;
      if (hex) this.#style[target] = hex;
      return;
    }
    if (mode === 2) {
      // 兼容 `38:2:r:g:b` 与带色彩空间空段的 `38:2::r:g:b`。
      const numbers = parts
        .slice(2)
        .map((part) => Number.parseInt(part, 10))
        .filter((value) => Number.isFinite(value));
      const rgb = numbers.slice(-3);
      if (rgb.length === 3) {
        this.#style[target] = hexColor(rgb[0]!, rgb[1]!, rgb[2]!);
      }
    }
  }

  #handleSgr(body: string): void {
    if (body === "") {
      this.#style = {};
      return;
    }
    const tokens = body.split(";");
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index] ?? "";
      if (token.includes(":")) {
        this.#applyColonSgr(token);
        continue;
      }
      const parsed = Number.parseInt(token, 10);
      const code = Number.isFinite(parsed) ? parsed : 0;
      if (code === 0) {
        this.#style = {};
      } else if (code === 1) {
        this.#style.bold = true;
      } else if (code === 2) {
        this.#style.dim = true;
      } else if (code === 3) {
        this.#style.italic = true;
      } else if (code === 4) {
        this.#style.underline = true;
      } else if (code === 7) {
        this.#style.inverse = true;
      } else if (code === 9) {
        this.#style.strike = true;
      } else if (code === 21 || code === 22) {
        delete this.#style.bold;
        delete this.#style.dim;
      } else if (code === 23) {
        delete this.#style.italic;
      } else if (code === 24) {
        delete this.#style.underline;
      } else if (code === 27) {
        delete this.#style.inverse;
      } else if (code === 29) {
        delete this.#style.strike;
      } else if (code >= 30 && code <= 37) {
        this.#style.fg = ANSI_BASE[code - 30]!;
      } else if (code === 39) {
        delete this.#style.fg;
      } else if (code >= 40 && code <= 47) {
        this.#style.bg = ANSI_BASE[code - 40]!;
      } else if (code === 49) {
        delete this.#style.bg;
      } else if (code >= 90 && code <= 97) {
        this.#style.fg = ANSI_BASE[code - 90 + 8]!;
      } else if (code >= 100 && code <= 107) {
        this.#style.bg = ANSI_BASE[code - 100 + 8]!;
      } else if (code === 38 || code === 48) {
        const target = code === 38 ? "fg" : "bg";
        const mode = Number.parseInt(tokens[index + 1] ?? "", 10);
        if (Number.isFinite(mode)) {
          const args: (number | null)[] = [];
          const count = mode === 5 ? 1 : mode === 2 ? 3 : 0;
          for (let offset = 0; offset < count; offset += 1) {
            const value = Number.parseInt(tokens[index + 2 + offset] ?? "", 10);
            args.push(Number.isFinite(value) ? value : null);
          }
          const consumed = this.#parseExtendedColor(target, mode, args);
          index += 1 + consumed;
        }
      }
    }
  }

  #handleCsi(raw: string, final: string): void {
    const isPrivate = raw.startsWith("?");
    const body = isPrivate ? raw.slice(1) : raw;
    const parts = body.split(";").map((part) => {
      const value = Number.parseInt(part, 10);
      // 省略的参数（如 CSI K / CSI J）按 0 处理；`param()` 再把 0 换成它的
      // 默认值。若留成 NaN，`parts[0] ?? 0` 得到 NaN，擦除分支一个都不命中。
      return Number.isFinite(value) ? value : 0;
    });
    const param = (index: number, fallback: number): number => {
      const value = parts[index];
      return Number.isFinite(value) && (value as number) > 0 ? (value as number) : fallback;
    };

    if (isPrivate && (final === "h" || final === "l")) {
      // 备用屏幕切换：?1049h 进入并清屏，?1049l 返回主屏。
      if (parts.includes(1049)) {
        if (final === "h" && !this.#alternate) {
          this.#mainGrid = this.#grid.map((row) => [...row]);
          this.#mainStyles = this.#cloneStyles(this.#styles);
          this.#mainCursor = { row: this.#row, col: this.#col };
          this.#grid = this.#blankGrid();
          this.#styles = this.#blankStyles();
          this.#row = 0;
          this.#col = 0;
          this.#alternate = true;
        } else if (final === "l" && this.#alternate) {
          this.#grid = this.#mainGrid.map((row) => [...row]);
          this.#styles = this.#cloneStyles(this.#mainStyles);
          this.#row = clamp(this.#mainCursor.row, 0, this.#rows - 1);
          this.#col = clamp(this.#mainCursor.col, 0, this.#cols);
          this.#alternate = false;
        }
      }
      if (parts.includes(25)) this.#cursorVisible = final === "h";
      return;
    }

    switch (final) {
      case "A":
        this.#row = Math.max(0, this.#row - param(0, 1));
        return;
      case "B":
        this.#row = Math.min(this.#rows - 1, this.#row + param(0, 1));
        return;
      case "C":
        this.#col = Math.min(this.#cols, this.#col + param(0, 1));
        return;
      case "D":
        this.#col = Math.max(0, this.#col - param(0, 1));
        return;
      case "E":
        this.#row = Math.min(this.#rows - 1, this.#row + param(0, 1));
        this.#col = 0;
        return;
      case "F":
        this.#row = Math.max(0, this.#row - param(0, 1));
        this.#col = 0;
        return;
      case "G":
        this.#col = clamp(param(0, 1) - 1, 0, this.#cols - 1);
        return;
      case "d":
        this.#row = clamp(param(0, 1) - 1, 0, this.#rows - 1);
        return;
      case "H":
      case "f":
        this.#row = clamp(param(0, 1) - 1, 0, this.#rows - 1);
        this.#col = clamp(param(1, 1) - 1, 0, this.#cols - 1);
        return;
      case "J": {
        const mode = parts[0] ?? 0;
        if (mode === 2 || mode === 3) {
          this.#grid = this.#blankGrid();
          this.#styles = this.#blankStyles();
          if (mode === 3) this.#scrollback = [];
        } else if (mode === 0) {
          for (let row = this.#row; row < this.#rows; row += 1) {
            if (row === this.#row) {
              for (let col = Math.min(this.#col, this.#cols); col < this.#cols; col += 1) {
                this.#eraseCell(row, col);
              }
            } else {
              this.#eraseRow(row);
            }
          }
        } else if (mode === 1) {
          for (let row = 0; row <= this.#row; row += 1) {
            if (row === this.#row) {
              for (let col = 0; col <= Math.min(this.#col, this.#cols - 1); col += 1) {
                this.#eraseCell(row, col);
              }
            } else {
              this.#eraseRow(row);
            }
          }
        }
        return;
      }
      case "K": {
        const mode = parts[0] ?? 0;
        if (mode === 0) {
          for (let col = Math.min(this.#col, this.#cols); col < this.#cols; col += 1) {
            this.#eraseCell(this.#row, col);
          }
        } else if (mode === 1) {
          for (let col = 0; col <= Math.min(this.#col, this.#cols - 1); col += 1) {
            this.#eraseCell(this.#row, col);
          }
        } else if (mode === 2) {
          this.#eraseRow(this.#row);
        }
        return;
      }
      case "s":
        this.#savedCursor = { row: this.#row, col: this.#col };
        this.#savedStyle = this.#styleOrNull();
        return;
      case "u":
        if (this.#savedCursor) {
          this.#row = clamp(this.#savedCursor.row, 0, this.#rows - 1);
          this.#col = clamp(this.#savedCursor.col, 0, this.#cols);
        }
        this.#style = this.#savedStyle ? { ...this.#savedStyle } : {};
        return;
      case "m":
        this.#handleSgr(body);
        return;
      default:
        // 滚动区（r）、模式（DECAWM）等其余序列暂不影响网格，忽略。
        return;
    }
  }

  /** 调整尺寸：保留左上角已有内容，坐标夹到新范围内。 */
  resize(columns: number, rows: number): void {
    const nextCols = Math.max(1, Math.floor(columns));
    const nextRows = Math.max(1, Math.floor(rows));
    if (nextCols === this.#cols && nextRows === this.#rows) return;
    const resized = this.#resizeGrid(this.#grid, nextCols, nextRows);
    this.#grid = resized;
    this.#styles = this.#resizeStyles(this.#styles, nextCols, nextRows);
    if (this.#alternate) {
      this.#mainGrid = this.#resizeGrid(this.#mainGrid, nextCols, nextRows);
      this.#mainStyles = this.#resizeStyles(this.#mainStyles, nextCols, nextRows);
    }
    this.#cols = nextCols;
    this.#rows = nextRows;
    this.#row = clamp(this.#row, 0, nextRows - 1);
    this.#col = clamp(this.#col, 0, nextCols - 1);
  }

  #resizeGrid(grid: string[][], cols: number, rows: number): string[][] {
    const next: string[][] = [];
    for (let row = 0; row < rows; row += 1) {
      const source = grid[row] ?? [];
      const line: string[] = [];
      for (let col = 0; col < cols; col += 1) line.push(source[col] ?? " ");
      next.push(line);
    }
    return next;
  }

  #resizeStyles(
    styles: (CellStyle | null)[][],
    cols: number,
    rows: number,
  ): (CellStyle | null)[][] {
    const next: (CellStyle | null)[][] = [];
    for (let row = 0; row < rows; row += 1) {
      const source = styles[row] ?? [];
      const line: (CellStyle | null)[] = [];
      for (let col = 0; col < cols; col += 1) line.push(source[col] ?? null);
      next.push(line);
    }
    return next;
  }

  #hasRichCells(): boolean {
    for (let row = 0; row < this.#rows; row += 1) {
      for (let col = 0; col < this.#cols; col += 1) {
        if (this.#styles[row]![col] !== null) return true;
        const cell = this.#grid[row]![col]!;
        if (cell === "" || charWidth(cell) === 2) return true;
      }
    }
    return false;
  }

  #cells(): ScreenCell[][] {
    const styleAttrs = [
      "fg",
      "bg",
      "bold",
      "dim",
      "italic",
      "underline",
      "inverse",
      "strike",
    ] as const;
    // 不强制等长二维数组：每行按列下标存放，去掉尾部默认空白格；
    // 行数仍保留 rows 以维持行下标，但契约/校验允许行数少于 rows 或行内更短。
    return this.#grid.map((row, rowIndex) => {
      let lastRich = -1;
      for (let col = 0; col < this.#cols; col += 1) {
        const text = row[col]!;
        const style = this.#styles[rowIndex]?.[col];
        if ((style !== null && style !== undefined) || text !== " ") {
          lastRich = col;
        }
      }
      const out: ScreenCell[] = [];
      for (let col = 0; col <= lastRich; col += 1) {
        const text = row[col]!;
        const cell: ScreenCell = { text };
        if (text !== "" && charWidth(text) === 2) cell.width = 2;
        const style = this.#styles[rowIndex]?.[col];
        if (style) {
          for (const attr of styleAttrs) {
            const value = style[attr];
            if (value !== undefined) {
              (cell as unknown as Record<string, unknown>)[attr] = value;
            }
          }
        }
        out.push(cell);
      }
      return out;
    });
  }

  /** 当前屏幕快照（与契约的 ScreenBuffer 同形；富字段为可选增量）。 */
  snapshot(): ScreenBuffer {
    const screen: ScreenBuffer = {
      columns: this.#cols,
      rows: this.#rows,
      lines: this.#grid.map((row) => row.join("").replace(/\s+$/u, "")),
      alternateScreen: this.#alternate,
      cursor: this.#cursor(),
    };
    if (this.#hasRichCells()) screen.cells = this.#cells();
    if (this.#scrollback.length > 0) screen.scrollback = [...this.#scrollback];
    return screen;
  }

  #cursor(): ScreenCursor {
    return {
      row: clamp(this.#row, 0, this.#rows - 1),
      col: clamp(this.#col, 0, this.#cols - 1),
      visible: this.#cursorVisible,
    };
  }

  /** 屏幕文本（调试/测试用）。 */
  text(): string {
    return this.snapshot().lines.join("\n");
  }
}
