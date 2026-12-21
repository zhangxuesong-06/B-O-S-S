/**
 * 停止与取消的入口与反馈（F4）。
 *
 * 两个动作的粒度不同：`attempt.stop` 只停一个节点的**这一次尝试**，运行继续；
 * `run.cancel` 取消整次运行。中止后编排层以 `blocked` + "stopped by user" 收尾，
 * 不是 `failed`——用户主动停的，界面不能显示成成员失败。
 *
 * 入口按窗格能力开放（`stop`），但**能不能真的触达由后端决定**：跨进程属主
 * 没有控制通道时后端如实报"不可用"，前端不能假装已经请求停止。快照不带
 * `ownerPid`，所以前端无法预先区分，只能提交后看回执。
 */

import type { ClientReceipt } from "../frontend/contracts.js";
import type { UiPane, ViewState } from "./transcript.js";

/** 一次停止请求的结果种类。 */
export type StopFeedback =
  | "no-command"
  | "refused"
  | "unavailable"
  | "requested";

export interface StopOutcome {
  feedback: StopFeedback;
  lines: string[];
}

/** 窗格是否允许发出停止请求；缺能力记录时按未登记处理，不替后端判断。 */
export const canRequestStop = (pane: UiPane): boolean =>
  pane.capabilities === undefined || pane.capabilities.includes("stop");

/** 运行里是否还有可停的窗格；没有就不给"取消整轮"的入口。 */
export const cancellablePanes = (state: ViewState): UiPane[] =>
  state.panes.filter((pane) => canRequestStop(pane));

/** 后端说"不可用"的判据：跨进程属主没有控制通道，或属主已退出。 */
const isUnavailable = (detail: string): boolean => /unavailable/i.test(detail);

/**
 * 把停止请求的回执说成用户能看懂的话。
 *
 * "已请求"不等于"已停"：中止是异步的，编排层收尾后运行才变成 blocked。
 * 这里只说请求已受理，停止证据由运行状态给出。
 */
export function describeStop(
  scope: "attempt" | "run",
  label: string,
  receipt: ClientReceipt | null,
  noCommandReason?: string,
): StopOutcome {
  const head = scope === "run" ? `取消运行 ${label}` : `停止 ${label}`;

  if (!receipt || noCommandReason) {
    return {
      feedback: "no-command",
      lines: [`${head}没有发出命令：${noCommandReason ?? "前端无法确认这次操作"}`],
    };
  }
  if (receipt.status === "rejected" || receipt.status === "failed") {
    const detail = receipt.detail ?? "";
    if (isUnavailable(detail)) {
      return {
        feedback: "unavailable",
        lines: [
          `${head}不可用：${detail}`,
          "运行由另一个进程持有，本窗口没有控制通道；请到发起它的那个窗口停止。",
        ],
      };
    }
    const code = receipt.code ? `（${receipt.code}）` : "";
    return {
      feedback: "refused",
      lines: [`${head}未被接受${code}${detail ? `：${detail}` : ""}`],
    };
  }
  if (receipt.status === "unknown") {
    return {
      feedback: "refused",
      lines: [
        `${head}的结果未知：无法确认后端是否已请求停止。`,
        "不要直接重试：先用同一 commandId 重放核验回执。",
      ],
    };
  }
  const result = receipt.result;
  const stopped =
    typeof result === "object" && result !== null
      ? (result as Record<string, unknown>).stopped
      : null;
  const count = typeof stopped === "number" ? `（中止 ${stopped} 个尝试）` : "";
  return {
    feedback: "requested",
    lines: [
      `${head}已请求${count}`,
      "停止是异步的：运行收尾后会显示为“阻塞（用户停止）”，不是失败。",
    ],
  };
}
