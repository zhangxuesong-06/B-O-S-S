/**
 * 整轮重试（`run.retry`）的回执说明。
 *
 * 后端 2026-12-26d：只对 `failed` / `blocked` / `cancelled` / `completed` 允许，
 * 活跃运行拒 `ERR_RUN_STILL_RUNNING`；成功时**新建 runId** 跑同一 `graphId` +
 * `revision`，旧运行与它的交付原样保留。
 *
 * 前端**不自动切到新运行**：观察器的事件订阅是按 runId 建立的，切了也收不到新
 * 运行的事件。所以这里如实给出新 runId 与打开方式，不假装窗口已经跟过去。
 */

import type { ClientReceipt } from "../frontend/contracts.js";

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * 把一次整轮重试的结果说成用户能看懂的话。
 *
 * `noCommandReason` 给出时说明前端根本没发出命令——零条命令不是成功。
 */
export function describeRunRetry(
  sourceRunId: string,
  receipt: ClientReceipt | null,
  noCommandReason?: string,
): string[] {
  const head = `重试运行 ${sourceRunId}`;
  if (!receipt || noCommandReason) {
    return [`${head} 没有发出命令：${noCommandReason ?? "前端无法确认这次操作"}`];
  }

  if (receipt.status === "rejected" || receipt.status === "failed") {
    if (receipt.code === "ERR_RUN_STILL_RUNNING") {
      return [`${head} 被拒：运行还在进行。先等它结束，或取消后再重试。`];
    }
    if (receipt.code === "ERR_RUN_CONTROL_UNAVAILABLE") {
      return [`${head} 不可用：运行由另一个进程持有，本窗口没有控制通道。`];
    }
    if (receipt.code === "ERR_RUN_OWNER_EXITED") {
      return [`${head} 不可用：持有它的进程已经退出。`];
    }
    const code = receipt.code ? `（${receipt.code}）` : "";
    const detail = receipt.detail ? `：${receipt.detail}` : "";
    return [`${head} 未被接受${code}${detail}`];
  }

  if (receipt.status === "unknown") {
    return [
      `${head} 的结果未知：后端是否已新建运行无法确认${receipt.detail ? `（${receipt.detail}）` : ""}。`,
      "不要直接重试：先用同一 commandId 重放核验回执。",
    ];
  }

  const record = asRecord(receipt.result);
  const newRunId = typeof record?.runId === "string" ? record.runId : null;
  const graphId = typeof record?.graphId === "string" ? record.graphId : null;
  const revision = typeof record?.revision === "number" ? record.revision : null;
  const graph =
    graphId === null ? "" : `（同一图 ${graphId}${revision === null ? "" : ` 版本 ${revision}`}）`;
  return [
    newRunId === null
      ? `${head} 已受理，但回执没有给出新运行标识。`
      : `${head} 已受理：新建运行 ${newRunId}${graph}`,
    "旧运行与它的交付原样保留；本窗口仍显示旧运行——用 `run watch <新 runId>` 打开新运行。",
  ];
}
