/**
 * 终端显示宽度：按列算，不按码元算。
 *
 * CJK 与全角标点在终端里占 2 列，但 JS 里只有 1 个码元——按 `slice`/`padEnd`
 * 算宽度会让每行超宽，真实终端里逐行折行错位。组合符号（变体选择符、零宽
 * 连接符）不占位。
 *
 * **转义序列占 0 列且不能被切开**：原生窗格的样式（颜色、粗体、反显）以 ANSI
 * 转义序列的形式混在文本里，按字符算宽度会把一整串转义算成十几列，裁剪时还
 * 可能把序列切成两半——那样剩下的半截会被终端当成乱码或漏到别的窗格上。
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

/** 一段文本：可见字符按列算，转义序列占 0 列。 */
interface Segment {
  text: string;
  width: number;
  escape: boolean;
}

/** CSI 与两字节转义序列；只认这两类，别的按普通字符算。 */
const ESCAPE = /\u001b\[[0-9;?]*[ -\/]*[@-~]|\u001b[@-Z\\-_]/g;

/** 把一行拆成可见字符与转义序列；转义序列整体保留，不参与宽度。 */
const segments = (text: string): Segment[] => {
  const out: Segment[] = [];
  let index = 0;
  ESCAPE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ESCAPE.exec(text)) !== null) {
    for (const char of text.slice(index, match.index)) {
      out.push({ text: char, width: displayWidth(char), escape: false });
    }
    out.push({ text: match[0], width: 0, escape: true });
    index = match.index + match[0].length;
  }
  for (const char of text.slice(index)) {
    out.push({ text: char, width: displayWidth(char), escape: false });
  }
  return out;
};

/**
 * 内容里带转义序列时补一个复位：裁剪可能把收尾的复位切掉，样式会漏到
 * 后面的窗格上。纯文本不加任何东西。
 */
const closeStyle = (text: string): string =>
  text.includes("\u001b") ? `${text}\u001b[0m` : text;

/** 整行的显示宽度（列数）。 */
export const lineWidth = (text: string): number =>
  segments(text).reduce((sum, segment) => sum + segment.width, 0);

/**
 * 按显示宽度裁到至多 `columns` 列，不补齐。
 *
 * 放不下整个宽字符就停：截在半个宽字符中间会显示成乱码。转义序列占 0 列，
 * 整段保留——裁剪不会把序列切成两半。
 */
export const clipColumns = (text: string, columns: number): string => {
  let width = 0;
  let kept = "";
  for (const segment of segments(text)) {
    if (segment.escape) {
      kept += segment.text;
      continue;
    }
    if (width + segment.width > columns) break;
    kept += segment.text;
    width += segment.width;
  }
  return closeStyle(kept);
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
 * 自己那一格，窗格才不会互相覆盖。转义序列整段保留（占 0 列），所以从别的
 * 窗格切过来的一段不会带上半截序列。
 */
export const sliceColumns = (text: string, from: number, to: number): string => {
  const want = Math.max(0, to - from);
  let column = 0;
  let kept = "";
  for (const segment of segments(text)) {
    if (segment.escape) {
      kept += segment.text;
      continue;
    }
    const next = segment.width;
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
    kept += segment.text;
  }
  return closeStyle(kept + " ".repeat(Math.max(0, want - lineWidth(kept))));
};
