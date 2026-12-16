/**
 * T28 测试用的小型 TUI 样例（真实控制台程序，跑在 ConPTY 里）。
 *
 * 不是产品代码：只用来验证终端宿主能承载真实的控制台输出/输入。
 * 用法：node tui-sample.mjs <mode> <recordFile>
 *   mode=echo    打印标题后逐行回显输入，输入 "quit" 退出
 *   mode=prompt  打印一个无法解析的许可提示，等待输入 "y" 后退出
 *   mode=screen  进入备用屏幕、画带颜色的 Unicode 界面，收到 "q" 退出
 *   mode=resize  响应窗口尺寸变化并重画
 *   mode=read    记录从 stdin 收到的每个字节到 recordFile（用于验证
 *                只读浏览没有写入任何输入字节）
 */

import { appendFileSync, writeFileSync } from "node:fs";
import process from "node:process";

const mode = process.argv[2] ?? "echo";
const recordFile = process.argv[3] ?? "";

const write = (text) => process.stdout.write(text);

if (recordFile) writeFileSync(recordFile, "", "utf8");

if (mode === "echo") {
  write("\u001b[1;32mTUI Sample ✓ 中文\u001b[0m\r\n");
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    for (const ch of chunk) {
      if (ch === "\r" || ch === "\n") {
        write(`\r\nLINE:${buffer}\r\n`);
        if (buffer === "quit") process.exit(0);
        buffer = "";
      } else if (ch === "\u0003") {
        process.exit(0);
      } else if (ch >= " ") {
        buffer += ch;
      }
    }
  });
}

if (mode === "prompt") {
  write("Do you want to allow this command? [y/N] ");
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    if (recordFile) appendFileSync(recordFile, chunk, "utf8");
    if (chunk.includes("y")) {
      write("\r\nALLOWED\r\n");
      process.exit(0);
    }
  });
}

if (mode === "screen") {
  write("\u001b[?1049h\u001b[2J\u001b[H");
  write("\u001b[36m╭─ BOSS TUI ─╮\u001b[0m\r\n");
  write("│ 选项一 ✓    │\r\n");
  write("\u001b[33m╰────────────╯\u001b[0m");
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    if (chunk.includes("q")) process.exit(0);
  });
}

if (mode === "resize") {
  let last = "";
  const paint = () => {
    const { columns, rows } = process.stdout;
    const now = `${columns}x${rows}`;
    if (now === last) return;
    last = now;
    write(`\u001b[2J\u001b[Hsize:${now}\r\n`);
  };
  paint();
  process.stdout.on("resize", paint);
  setInterval(paint, 100);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    if (recordFile) appendFileSync(recordFile, chunk, "utf8");
    if (chunk.includes("q")) process.exit(0);
  });
}

if (mode === "read") {
  write("READY-✓\r\n");
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    if (recordFile) appendFileSync(recordFile, chunk, "utf8");
    if (chunk.includes("q")) process.exit(0);
  });
}
