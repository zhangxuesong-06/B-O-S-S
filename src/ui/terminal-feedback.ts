/**
 * 终端命令回执的反馈行（P3 接管与原生输入）。
 *
 * 后端 2026-12-25c：`terminal.input` 的回执 `result` 含
 * `runId/paneId/sessionId/operator/bytes/written/at`——`bytes` 是 UTF-8 字节长度，
 * 正常 `written === bytes`；**即使 `completed` 也不代表终端已回显或解释该输入**，
 * 画面要靠 `pane.screen` / 快照读取。所以这里只说"已写入多少字节"，绝不说
 * "已送达"或"已回显"。
 */

import type { ClientReceipt } from "../frontend/contracts.js";

export type TerminalActionKind = "takeover" | "release" | "input";

const WORD = {
  takeover: "接管",
  release: "释放",
  input: "输入",
} as const;

const numberOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** 回执是否成功完成（用于决定原生输入要不要刷反馈行）。 */
export const isCompleted = (receipt: ClientReceipt | null): boolean =>
  receipt !== null && receipt.status === "completed";

const readCounts = (
  receipt: ClientReceipt | null,
): { bytes: number | null; written: number | null } => {
  const result = receipt?.result;
  const record =
    typeof result === "object" && result !== null ? (result as Record<string, unknown>) : null;
  return {
    bytes: record ? numberOf(record.bytes) : null,
    written: record ? numberOf(record.written) : null,
  };
};

/**
 * 成功的原生输入是否**完整写入**。
 *
 * 后端 2026-12-25d：正常回执 `written === bytes`；`completed` 但两者不等
 * （进程在写入瞬间退出等竞态）不能当完整投递，要如实提示。字段缺失时按完整算
 * ——不因为读不到就报警。
 */
export const isCleanInput = (receipt: ClientReceipt | null): boolean => {
  if (!isCompleted(receipt)) return false;
  const { bytes, written } = readCounts(receipt);
  if (bytes === null || written === null) return true;
  return written === bytes;
};

/** 改尺寸的回执说明；成功不刷（屏幕自己会重画），失败与未知才说。 */
export function describeResize(paneId: string, receipt: ClientReceipt | null): string[] {
  const head = `终端 ${paneId} 改尺寸`;
  if (!receipt) return [`${head}没有发出命令`];
  if (receipt.status === "rejected" || receipt.status === "failed") {
    const code = receipt.code ? `（${receipt.code}）` : "";
    const detail = receipt.detail ? `：${receipt.detail}` : "";
    return [`${head}未被接受${code}${detail}`];
  }
  if (receipt.status === "unknown") {
    return [
      `${head}的结果未知：后端是否生效无法确认${receipt.detail ? `（${receipt.detail}）` : ""}。`,
    ];
  }
  return [`${head}已受理`];
}

/**
 * 把一条终端命令的结果说成用户能看懂的话。
 *
 * 没有回执就是"没有发出命令"——零条命令不是成功。
 */
export function describeTerminal(
  action: TerminalActionKind,
  paneId: string,
  receipt: ClientReceipt | null,
): string[] {
  const head = `终端 ${paneId} ${WORD[action]}`;
  if (!receipt) return [`${head}没有发出命令`];

  if (receipt.status === "rejected" || receipt.status === "failed") {
    const code = receipt.code ? `（${receipt.code}）` : "";
    const detail = receipt.detail ? `：${receipt.detail}` : "";
    return [`${head}未被接受${code}${detail}`];
  }

  if (receipt.status === "unknown") {
    return [
      `${head}的结果未知：后端是否写入无法确认${receipt.detail ? `（${receipt.detail}）` : ""}。`,
      "不要直接重试：先用同一 commandId 重放核验回执——重放返回原回执，不会重复执行。",
    ];
  }

  if (action === "takeover") return [`${head}已成功：按 i 进入原生输入，按 T 释放`];
  if (action === "release") return [`${head}已成功：回到只读观察`];

  const { bytes, written } = readCounts(receipt);
  const partial = bytes !== null && written !== null && written !== bytes;
  const tail =
    bytes === null
      ? ""
      : `（${written === null ? "写入字节数未知" : `已写入 ${written}`} / 应写 ${bytes} 字节）`;
  return [
    // 完成但没写满：不能当完整投递，如实说。
    partial ? `${head}未完整写入${tail}` : `${head}已受理${tail}`,
    "字节是否被终端解释或回显：以后续屏幕为准，界面此刻无法确认。",
  ];
}
