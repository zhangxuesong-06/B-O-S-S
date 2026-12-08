#!/usr/bin/env node
/**
 * 逐行脚本化的合成 agent（T01 夹具，数据来源一律标为 fixture）。
 *
 * 行为：依次输出两段正文、提出一个原生请求、派生一个会被宿主观察到的
 * 子进程，然后在 stdin 上等待答复；收到答复后输出最终正文并退出。
 *
 * NDJSON 事件：{ source: "fixture", type, ... }
 * 输入行：{ type: "answer" | "exit", ... }
 *
 * 参数：
 *   --child-marker <path>   子进程稍后写入的标记文件
 *   --native-id <id>        原生请求号，默认 7
 *   --connection-epoch <n>  连接代次，默认 1
 *   --request-kind <ask|permit> 默认 ask
 *   --exit-code <n>         退出码，默认 0
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const argv = process.argv.slice(2);
const option = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 && index + 1 < argv.length ? argv[index + 1] : null;
};

const childMarker = option("--child-marker");
const nativeId = option("--native-id") ?? "7";
const connectionEpoch = Number(option("--connection-epoch") ?? "1");
const requestKind = option("--request-kind") ?? "ask";
const exitCode = Number(option("--exit-code") ?? "0");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 逐行写出；回调确认写完，避免 process.exit 截断管道。 */
const emit = (event) =>
  new Promise((resolve, reject) => {
    process.stdout.write(
      `${JSON.stringify({ source: "fixture", ...event })}\n`,
      (error) => (error ? reject(error) : resolve()),
    );
  });

await emit({ type: "body", text: "第一段" });
await sleep(10);
await emit({ type: "body", text: "，第二段" });
await emit({
  type: "request",
  requestKind,
  nativeId,
  connectionEpoch,
  text: "要保留文件末尾换行吗？",
});

let childPid = null;
if (childMarker) {
  // 子进程在父进程退出后才写标记，宿主可据此观察“启动器已退出而子进程仍在写”。
  const child = spawn(
    process.execPath,
    [
      "-e",
      "setTimeout(() => require('node:fs').writeFileSync(process.env.BOSS_FIXTURE_MARKER, 'child-observed'), 150)",
    ],
    {
      // Windows 上 detached 才能让子进程在启动器退出后继续写，宿主可观察“停止待核实”。
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, BOSS_FIXTURE_MARKER: childMarker },
    },
  );
  childPid = child.pid ?? null;
  child.unref();
  await emit({ type: "child", pid: childPid, marker: childMarker });
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  if (line.trim().length === 0) continue;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    await emit({ type: "protocol.error", detail: "stdin line is not JSON" });
    continue;
  }
  if (message.type === "answer") {
    await emit({
      type: "final",
      text: "已按答复完成",
      answerNativeId: message.nativeId ?? null,
    });
    lines.close();
    break;
  }
  if (message.type === "exit") {
    lines.close();
    break;
  }
}

process.exit(exitCode);
