#!/usr/bin/env node
/**
 * 结构化 CLI 夹具（T07）。
 *
 * --mode result        输出一段带问号的文本后以 3 退出（结果型命令）
 * --mode stream-json   输出一行 JSON；--split 时把中文多字节字符切到两块
 */
const args = process.argv.slice(2);
const modeIndex = args.indexOf("--mode");
const mode = modeIndex >= 0 ? (args[modeIndex + 1] ?? "result") : "result";
const split = args.includes("--split");

if (mode === "result") {
  process.stdout.write("要运行检查吗？\n", () => process.exit(3));
} else if (mode === "stream-json") {
  const line =
    JSON.stringify({
      type: "message",
      text: "姓名,备注\n王明,\"甲,乙\"\n",
    }) + "\n";
  const bytes = Buffer.from(line, "utf8");
  if (!split) {
    process.stdout.write(bytes, () => process.exit(0));
  } else {
    const cut = bytes.indexOf(Buffer.from("甲", "utf8")) + 1;
    process.stdout.write(bytes.subarray(0, cut));
    setTimeout(() => {
      process.stdout.write(bytes.subarray(cut), () => process.exit(0));
    }, 20);
  }
} else {
  process.stderr.write(`unknown mode: ${mode}\n`);
  process.exit(2);
}
