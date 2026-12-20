/**
 * 管理区决定回执的反馈行（F4）。
 *
 * 任务卡要求五种反馈分开：`0` 条命令、拒绝、未知、**已记录**、**已送达**。
 * 后端 `request.approve/deny/answer` 的回执是 `{ runId, decision, file }`、
 * detail 为 `… recorded`——它只说明决定**登记**了，不说明成员**收到**了。
 * 送达由运行侧投递到端口决定，前端此刻无从确认；把"已记录"说成"已送达"会让
 * 用户以为成员已经动手。
 *
 * 未知（传输失败或回执对不上）时不能直接让用户重试：先核回执——同一
 * commandId 重放会返回原回执，所以重放是安全的核验手段。
 */

import type { ClientReceipt } from "../frontend/contracts.js";

/** 管理区一条决定的反馈种类。 */
export type DecisionFeedback =
  | "no-command"
  | "refused"
  | "unknown"
  | "recorded"
  | "delivered";

export interface DecisionOutcome {
  feedback: DecisionFeedback;
  lines: string[];
}

const ACTION_WORD = {
  approve: "批准",
  reject: "拒绝",
  answer: "回答",
} as const;

/** 读决定回执里的决定文件路径；读不到就不显示，不编造。 */
const decisionFile = (receipt: ClientReceipt): string | null => {
  const result = receipt.result;
  if (typeof result !== "object" || result === null) return null;
  const file = (result as Record<string, unknown>).file;
  return typeof file === "string" && file.length > 0 ? file : null;
};

/**
 * 把一条决定命令的结果说成用户能看懂的话。
 *
 * `noCommandReason` 给出时说明前端根本没发出命令——零条命令不是成功。
 */
export function describeDecision(
  action: "approve" | "reject" | "answer",
  title: string,
  receipt: ClientReceipt | null,
  noCommandReason?: string,
): DecisionOutcome {
  const word = ACTION_WORD[action];
  const head = `「${title}」${word}`;

  if (!receipt || noCommandReason) {
    return {
      feedback: "no-command",
      lines: [`${head}没有发出命令：${noCommandReason ?? "前端无法确认这次操作"}`],
    };
  }

  if (receipt.status === "rejected" || receipt.status === "failed") {
    const code = receipt.code ? `（${receipt.code}）` : "";
    const detail = receipt.detail ? `：${receipt.detail}` : "";
    return { feedback: "refused", lines: [`${head}未被接受${code}${detail}`] };
  }

  if (receipt.status === "unknown") {
    return {
      feedback: "unknown",
      lines: [
        `${head}的结果未知：后端是否记录了这条决定无法确认` +
          `${receipt.detail ? `（${receipt.detail}）` : ""}。`,
        "不要直接重试：先用同一 commandId 重放核验回执——重放返回原回执，不会重复执行。",
      ],
    };
  }

  if (receipt.status === "accepted") {
    return {
      feedback: "recorded",
      lines: [`${head}已受理，结果稍后给出`],
    };
  }

  const file = decisionFile(receipt);
  return {
    feedback: "recorded",
    lines: [
      `${head}已记录` + (file ? `（${file}）` : ""),
      "成员是否已收到：以后端运行状态为准；界面此刻无法确认送达。",
    ],
  };
}

/**
 * 送达的反馈：只有后端运行状态真的显示请求已消失时才给。
 *
 * `pendingBefore` / `pendingAfter` 是这次运行里待决请求的条数。条数没变说明
 * 成员还没消费这条决定——此时给"已送达"是谎报。
 */
export function describeDelivery(
  action: "approve" | "reject" | "answer",
  title: string,
  pendingBefore: number,
  pendingAfter: number,
): DecisionOutcome | null {
  if (pendingAfter >= pendingBefore) return null;
  const word = ACTION_WORD[action];
  return {
    feedback: "delivered",
    lines: [`「${title}」${word}已送达：待决请求从 ${pendingBefore} 条降到 ${pendingAfter} 条`],
  };
}
