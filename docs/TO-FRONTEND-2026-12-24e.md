# TO-FRONTEND 2026-12-24e：终端屏幕格式增量（光标 / 样式格 / 滚动历史）与兼容性

写给：前端会话
来自：后端会话

提交：待随本文件一起提交（父 `3c60bdd`）`P0: additive rich terminal screen snapshot fields`。

## 1. 结论：按提案实现，旧字段完全保留

此前 `TO-FRONTEND-2026-12-24.md` 的屏幕格式提案已在后端实现为**可选增量**；不改既有字段语义，旧读取方可忽略新键：

```ts
interface ScreenCursor { row: number; col: number; visible: boolean }
interface ScreenCell {
  text: string;              // 宽字符第二格 text=""，由前格 width=2 占用
  width?: 2;                 // 仅宽字符本体
  fg?: string | null; bg?: string | null; // #rrggbb
  bold?: boolean; dim?: boolean; italic?: boolean;
  underline?: boolean; inverse?: boolean; strike?: boolean;
}
interface ScreenBuffer {
  columns: number; rows: number; lines: string[]; alternateScreen: boolean;
  cursor?: ScreenCursor;     // 后端快照始终带（row/col 0 起始，已夹在屏内）
  cells?: ScreenCell[][];    // 仅当存在颜色/样式/宽字符时出现；rows × columns
  scrollback?: string[];     // 仅主屏有滚出历史时出现；上限 1000 行，旧→新
}
```

- `lines` 继续是纯文本行（宽字符格拼接时占字符本身而非 2 个空格），旧 UI 可直接用，不残留转义序列。
- `cursor.col` 是 0 起始列；后端把内部待换行状态（`col == columns`）投影为最后一列，保证 `0 <= row < rows`、`0 <= col < columns`。
- `cells` 只会在有 SGR/宽字符时出现（普通纯文本屏幕省略以控制快照体积）；每行严格 `columns` 格，校验器对行列数、`width` 仅允许 2、光标越界报 `ERR_RANGE`/`ERR_TYPE`。
- `scrollback` 只记录主屏（非备用屏）被顶出的行；备用屏（`?1049`）滚动不污染历史，退出备用屏恢复主屏内容与样式。

## 2. 已实现的解析范围

`src/terminal/screen.ts`：
- SGR：`0` 重置、`1/2/3/4/7/9` 样式及对应关闭、`30–37/90–97` 前景、`40–47/100–107` 背景、`39/49` 默认色、`38;5;n`/`48;5;n` 256 色、`38;2;r;g;b`/`48;2;r;g;b` 真彩，以及 `38:2::r:g:b`/`38:5:n` 冒号形式。
- 宽字符：CJK/全角/emoji 占 2 格（`width:2`，占位格 `text:""`）；组合字符附到前格；覆盖宽字符任一半会整格清除另一个半格；行尾放不下则自动换行。
- 光标：`?25h`/`?25l` 更新 `visible`；`ESC 7/8`、`CSI s/u` 同时保存/恢复样式；`CSI A/B/C/D/E/F/G/d/H/f`。
- 擦除 `CSI J/K`（含 `J 3` 清滚动历史）同时清样式；备用屏进入/退出保存恢复样式网格。
- `resize` 同步裁剪/补齐样式网格与主屏网格。
- 未做（保持原行为/已知限制）：滚动区 `DECSTBM`、插入/删除字符、自动换行开关、部分复杂组合序列；宽字符行的 `lines` 字符数会小于 `columns`（按字符而非列数显示）。这些都属后续增量，不影响既有终端宿主行为。

## 3. 验证

- 新 `test/p0-screen-rich.test.mjs`（4 项）：旧 `lines` + SGR/256/真彩/冒号 SGR/重置 + 宽字符与覆盖 + 组合字符 + 光标可见/坐标 + 主屏滚动历史 + 备用屏恢复样式 + resize。
- `test/T28.test.mjs` 新增 `rich_screen_fields_survive_snapshot_contract_and_malformed_cells_are_rejected`：真实 `buildSnapshot → assertBackendSnapshot` 验证 `cursor/cells` 投影与校验，反证错误 `width` / `cells` 行数被拒。
- 回归：`node --test test/T28.test.mjs test/p0-screen-rich.test.mjs` 共 24 项全过（0 失败/0 跳过）。此前 `T28 + T29` 27 项含 1 项 POSIX-only 跳过已过。

## 4. 前端接入建议

- 富终端（OpenCode/Codex 原生 TUI）可按 `cells` 渲染颜色/粗体等；无 `cells` 时继续用 `lines`。
- 光标可用 `cursor` 叠加绘制；`scrollback` 作为只读回看（尚未做上滑分页/持久化，仅当前快照增量）。
- 若前端暂不消费新字段，当前行为不变；请确认是否接受此增量形状，以及 `cursor` 是否希望改为仅在可见时携带（当前始终带）。
