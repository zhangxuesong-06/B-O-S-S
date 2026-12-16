/**
 * 终端屏幕缓冲（前后端架构 Task 7）。
 *
 * 从原生伪控制台输出的 VT 字节流维护一份字符网格（`ScreenBuffer`），只做
 * 显示：
 * - 处理 UTF-8 多字节分片（StringDecoder）、光标移动/清屏/擦行、自动换行；
 * - 识别备用屏幕（CSI ?1049h / ?1049l）并分别保留主/备用屏内容；
 * - 忽略 SGR 颜色等显示属性（契约的 ScreenBuffer 只有文本行，不存颜色）；
 * - 不解析终端文字里的权限提示——无法解析的提示只由宿主标成人工接管，
 *   不合成任何 RequestRef。
 */

import { StringDecoder } from "node:string_decoder";

import type { ScreenBuffer } from "../core/contracts.js";

type ParserState = "normal" | "esc" | "csi" | "osc" | "oscEsc" | "charset";

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export class TerminalScreen {
  #cols: number;
  #rows: number;
  #grid: string[][];
  #row = 0;
  #col = 0;
  #alternate = false;
  #mainGrid: string[][];
  #mainCursor: { row: number; col: number } = { row: 0, col: 0 };
  #savedCursor: { row: number; col: number } | null = null;
  #decoder = new StringDecoder("utf8");
  #state: ParserState = "normal";
  #csi = "";

  constructor(columns: number, rows: number) {
    this.#cols = Math.max(1, Math.floor(columns));
    this.#rows = Math.max(1, Math.floor(rows));
    this.#grid = this.#blankGrid();
    this.#mainGrid = this.#blankGrid();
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
    } else if (ch === "8") {
      if (this.#savedCursor) {
        this.#row = clamp(this.#savedCursor.row, 0, this.#rows - 1);
        this.#col = clamp(this.#savedCursor.col, 0, this.#cols - 1);
      }
    } else if (ch === "D") {
      this.#lineFeed();
    } else if (ch === "M") {
      this.#row = Math.max(0, this.#row - 1);
    }
  }

  #put(ch: string): void {
    if (this.#col >= this.#cols) {
      this.#col = 0;
      this.#lineFeed();
    }
    this.#grid[this.#row]![this.#col] = ch;
    this.#col += 1;
  }

  #lineFeed(): void {
    if (this.#row < this.#rows - 1) {
      this.#row += 1;
      return;
    }
    this.#grid.shift();
    this.#grid.push(Array.from({ length: this.#cols }, () => " "));
  }

  #eraseRow(row: number): void {
    this.#grid[row] = Array.from({ length: this.#cols }, () => " ");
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
          this.#mainCursor = { row: this.#row, col: this.#col };
          this.#grid = this.#blankGrid();
          this.#row = 0;
          this.#col = 0;
          this.#alternate = true;
        } else if (final === "l" && this.#alternate) {
          this.#grid = this.#mainGrid.map((row) => [...row]);
          this.#row = clamp(this.#mainCursor.row, 0, this.#rows - 1);
          this.#col = clamp(this.#mainCursor.col, 0, this.#cols - 1);
          this.#alternate = false;
        }
      }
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
        this.#col = Math.min(this.#cols - 1, this.#col + param(0, 1));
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
        } else if (mode === 0) {
          for (let row = this.#row; row < this.#rows; row += 1) {
            if (row === this.#row) {
              for (let col = this.#col; col < this.#cols; col += 1) {
                this.#grid[row]![col] = " ";
              }
            } else {
              this.#eraseRow(row);
            }
          }
        } else if (mode === 1) {
          for (let row = 0; row <= this.#row; row += 1) {
            if (row === this.#row) {
              for (let col = 0; col <= Math.min(this.#col, this.#cols - 1); col += 1) {
                this.#grid[row]![col] = " ";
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
          for (let col = this.#col; col < this.#cols; col += 1) {
            this.#grid[this.#row]![col] = " ";
          }
        } else if (mode === 1) {
          for (let col = 0; col <= Math.min(this.#col, this.#cols - 1); col += 1) {
            this.#grid[this.#row]![col] = " ";
          }
        } else if (mode === 2) {
          this.#eraseRow(this.#row);
        }
        return;
      }
      case "s":
        this.#savedCursor = { row: this.#row, col: this.#col };
        return;
      case "u":
        if (this.#savedCursor) {
          this.#row = clamp(this.#savedCursor.row, 0, this.#rows - 1);
          this.#col = clamp(this.#savedCursor.col, 0, this.#cols - 1);
        }
        return;
      default:
        // SGR（m）、滚动区（r）等其余序列不影响文本网格，忽略。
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
    if (this.#alternate) {
      this.#mainGrid = this.#resizeGrid(this.#mainGrid, nextCols, nextRows);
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

  /** 当前屏幕快照（与契约的 ScreenBuffer 同形）。 */
  snapshot(): ScreenBuffer {
    return {
      columns: this.#cols,
      rows: this.#rows,
      lines: this.#grid.map((row) => row.join("").replace(/\s+$/u, "")),
      alternateScreen: this.#alternate,
    };
  }

  /** 屏幕文本（调试/测试用）。 */
  text(): string {
    return this.snapshot().lines.join("\n");
  }
}
