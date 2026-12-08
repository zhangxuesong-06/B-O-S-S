// 导出模块：目前只有纯文本导出。
export function exportText(rows) {
  return rows.map((row) => row.join("\t")).join("\n");
}