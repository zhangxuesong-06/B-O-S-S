/**
 * 终端显示宽度：按列算，不按码元算。
 *
 * CJK 与全角标点在终端里占 2 列，但 JS 里只有 1 个码元——按 `slice`/`padEnd`
 * 算宽度会让每行超宽，真实终端里逐行折行错位。组合符号（变体选择符、零宽
 * 连接符）不占位。
 *
 * 渲染层（`transcript.ts`）与 TUI 层（`cli/watch-tui.ts`）共用这一份规则：
 * 两边各写一份迟早会分叉，而分叉只在真实终端里才显形。
 */

/** 一个字符占几列。 */
export const displayWidth = (char: string): number => {
  const code = char.codePointAt(0) ?? 0;
  // 零宽：变体选择符、零宽连接/不连接符、BOM。
  if (code === 0xfe0f || code === 0x200c || code === 0x200d || code === 0xfeff) return 0;
  // 组合用符号（重音等）不占位。
  if (code >= 0x0300 && code <= 0x036f) return 0;
  // CJK 统一表意文字、假名、韩文、全角标点与符号、表情符号区。
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0x303e) ||
    (code >= 0x3041 && code <= 0x33ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xa000 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
};

/** 整行的显示宽度（列数）。 */
export const lineWidth = (text: string): number =>
  [...text].reduce((sum, char) => sum + displayWidth(char), 0);

/**
 * 按显示宽度裁到至多 `columns` 列，不补齐。
 *
 * 放不下整个宽字符就停：截在半个宽字符中间会显示成乱码。
 */
export const clipColumns = (text: string, columns: number): string => {
  let width = 0;
  let kept = "";
  for (const char of text) {
    const next = displayWidth(char);
    if (width + next > columns) break;
    kept += char;
    width += next;
  }
  return kept;
};

/** 裁到 `columns` 列并补齐到正好 `columns` 列。 */
export const fitColumns = (text: string, columns: number): string => {
  const kept = clipColumns(text, columns);
  return kept + " ".repeat(Math.max(0, columns - lineWidth(kept)));
};

/**
 * 取 `[from, to)` 这段列，结果正好 `to - from` 列。
 *
 * 宽字符被窗口切开时只补占位空格、不留半个字符：按列拼行时半个宽字符会让
 * 后面的所有列错位。文本不够长时在尾部补空格——拼出来的每行必须正好占满
 * 自己那一格，窗格才不会互相覆盖。
 */
export const sliceColumns = (text: string, from: number, to: number): string => {
  const want = Math.max(0, to - from);
  let column = 0;
  let kept = "";
  for (const char of text) {
    const next = displayWidth(char);
    const start = column;
    column += next;
    if (column <= from) continue;
    if (start >= to) break;
    if (start < from || column > to) {
      // 宽字符跨越窗口边界：窗口内的部分用空格占位。
      kept += " ".repeat(Math.min(column, to) - Math.max(start, from));
      if (column >= to) break;
      continue;
    }
    kept += char;
  }
  return kept + " ".repeat(Math.max(0, want - lineWidth(kept)));
};
