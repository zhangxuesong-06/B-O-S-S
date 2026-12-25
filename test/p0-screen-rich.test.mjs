import assert from "node:assert/strict";
import { test } from "node:test";

import { TerminalScreen } from "../dist/terminal/screen.js";

test("rich_screen_preserves_legacy_lines_and_emits_sgr_cells", () => {
  const screen = new TerminalScreen(8, 3);
  screen.feed("\u001b[1;31;44m中\u001b[0m文\u001b[38;5;196m!\u001b[0m");
  const snap = screen.snapshot();
  assert.equal(snap.lines[0], "中文!");
  assert.equal(snap.cursor.row, 0);
  assert.equal(snap.cursor.col, 5);
  assert.equal(snap.cursor.visible, true);
  assert.ok(Array.isArray(snap.cells));
  // 每行按列下标存，不等长：去掉尾部默认空白格，空行保留为空数组。
  assert.equal(snap.cells.length, 3);
  assert.equal(snap.cells[0].length, 5);
  assert.deepEqual(snap.cells[1], []);
  assert.deepEqual(snap.cells[2], []);
  assert.deepEqual(snap.cells[0][0], {
    text: "中",
    width: 2,
    fg: "#cd3131",
    bg: "#2472c8",
    bold: true,
  });
  assert.deepEqual(snap.cells[0][1], {
    text: "",
    fg: "#cd3131",
    bg: "#2472c8",
    bold: true,
  });
  assert.deepEqual(snap.cells[0][2], { text: "文", width: 2 });
  assert.deepEqual(snap.cells[0][4], { text: "!", fg: "#ff0000" });
});

test("rich_screen_parses_truecolor_colon_sgr_styles_and_reset", () => {
  const screen = new TerminalScreen(10, 2);
  screen.feed(
    "\u001b[2;3;4;7;9;38;2;1;2;3;48;5;21mA\u001b[38:2::10:20:30mB\u001b[0mC",
  );
  const snap = screen.snapshot();
  assert.equal(snap.lines[0], "ABC");
  assert.deepEqual(snap.cells[0][0], {
    text: "A",
    fg: "#010203",
    bg: "#0000ff",
    dim: true,
    italic: true,
    underline: true,
    inverse: true,
    strike: true,
  });
  assert.deepEqual(snap.cells[0][1], {
    text: "B",
    fg: "#0a141e",
    bg: "#0000ff",
    dim: true,
    italic: true,
    underline: true,
    inverse: true,
    strike: true,
  });
  assert.deepEqual(snap.cells[0][2], { text: "C" });

  // 擦除会同时清掉样式；没有任何富属性时 cells 省略（旧客户端/小快照）。
  screen.feed("\u001b[2J");
  const cleared = screen.snapshot();
  assert.equal(cleared.cells, undefined);
  assert.deepEqual(cleared.lines, ["", ""]);
});

test("rich_screen_tracks_cursor_visibility_position_and_wide_overwrite", () => {
  const screen = new TerminalScreen(6, 2);
  screen.feed("\u001b[?25l中\u001b[?25h\u001b[1;2HX");
  let snap = screen.snapshot();
  // 覆盖宽字符的后半格会整格清掉，不留下半个字符；无样式时不再输出 cells。
  assert.equal(snap.lines[0], " X");
  assert.equal(snap.cells, undefined);
  assert.deepEqual(snap.cursor, { row: 0, col: 2, visible: true });

  screen.feed("\u001b[32me\u0301");
  snap = screen.snapshot();
  assert.equal(snap.cells[0][2].text, "e\u0301");
  assert.equal(snap.cells[0][2].fg, "#0dbc79");
  assert.equal(snap.lines[0], " Xe\u0301");

  screen.feed("\u001b[?25l\u001b[2;1H");
  snap = screen.snapshot();
  assert.deepEqual(snap.cursor, { row: 1, col: 0, visible: false });
});

test("rich_screen_scrollback_and_alternate_screen_preserve_style", () => {
  const screen = new TerminalScreen(6, 2);
  screen.feed("\u001b[32ma\r\nb\r\nc\r\nd");
  let snap = screen.snapshot();
  assert.deepEqual(snap.lines, ["c", "d"]);
  assert.deepEqual(snap.scrollback, ["a", "b"]);

  screen.feed("\u001b[?1049h\u001b[31mx\r\ny\r\nz");
  snap = screen.snapshot();
  assert.equal(snap.alternateScreen, true);
  assert.equal(snap.lines[0], "y");
  assert.equal(snap.cells[0][0].fg, "#cd3131");
  assert.deepEqual(snap.scrollback, ["a", "b"]);

  screen.feed("\u001b[?1049l");
  snap = screen.snapshot();
  assert.equal(snap.alternateScreen, false);
  assert.deepEqual(snap.lines, ["c", "d"]);
  assert.deepEqual(snap.scrollback, ["a", "b"]);
  assert.equal(snap.cells[0][0].fg, "#0dbc79");
  assert.equal(snap.cells[1][0].fg, "#0dbc79");

  // resize 同步保留样式格。
  screen.feed("\u001b[34mQ");
  screen.resize(10, 3);
  snap = screen.snapshot();
  assert.equal(snap.columns, 10);
  assert.equal(snap.rows, 3);
  assert.equal(snap.cells[0][0].text, "c");
  assert.equal(snap.cells[1][1].text, "Q");
  assert.equal(snap.cells[1][1].fg, "#2472c8");
});
