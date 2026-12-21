/**
 * 停止与取消的入口与反馈（F4）。
 *
 * 两个动作的粒度不同：`attempt.stop` 只停一个节点的**这一次尝试**，运行继续；
 * `run.cancel` 取消整次运行。中止后编排层以 `blocked` + "stopped by user" 收尾，
 * 不是 `failed`——用户主动停的，界面不能显示成成员失败。
 *
 * 入口由两件事共同决定：窗格有 `stop` 能力，且快照的 `ownerReachable` 为真。
 * 后者表示本服务实例持有这次运行的控制句柄；跨进程属主、已收尾或合成运行为
 * false——界面据此提前置灰，而不是提交后才知道不可达。
 *
 * 回执按**稳定错误码**分类，不靠 detail 文本猜：
 * - `ERR_ATTEMPT_STALE` / `ERR_RUN_NOT_RUNNING`：目标已不是当前尝试或已结束；
 * - `ERR_ATTEMPT_CONTROL_UNAVAILABLE` / `ERR_RUN_CONTROL_UNAVAILABLE`：属主在别的进程；
 * - `ERR_ATTEMPT_OWNER_EXITED` / `ERR_RUN_OWNER_EXITED`：属主进程已退出。
 */

import type { ClientReceipt } from "../frontend/contracts.js";
import type { UiPane, ViewState } from "./transcript.js";

/** 一次停止请求的结果种类。 */
export type StopFeedback =
  | "no-command"
  | "refused"
  | "stale"
  | "unavailable"
  | "owner-exited"
  | "unknown"
  | "requested";

export interface StopOutcome {
  feedback: StopFeedback;
  lines: string[];
}

/** 运行是否还在能停的状态。 */
const ACTIVE_STATUSES = new Set(["running", "awaiting_user"]);

/**
 * 停止入口是否可给。
 *
 * 后端建议：`run?.ownerReachable === true && (status running 或 awaiting_user)`。
 * 没登记能力时按未登记处理，不替后端判断。
 */
export const canRequestStop = (pane: UiPane, state: ViewState): boolean => {
  const run = state.run;
  if (!run || run.ownerReachable !== true) return false;
  if (!ACTIVE_STATUSES.has(run.status)) return false;
  return pane.capabilities === undefined || pane.capabilities.includes("stop");
};

/** 运行里可停的窗格；没有就不给“取消整轮”的入口。 */
export const cancellablePanes = (state: ViewState): UiPane[] =>
  state.panes.filter((pane) => canRequestStop(pane, state));

/** 稳定错误码 → 反馈种类。 */
const CODE_FEEDBACK: Record<string, StopFeedback> = {
  ERR_ATTEMPT_STALE: "stale",
  ERR_RUN_NOT_RUNNING: "stale",
  ERR_ATTEMPT_CONTROL_UNAVAILABLE: "unavailable",
  ERR_RUN_CONTROL_UNAVAILABLE: "unavailable",
  ERR_ATTEMPT_OWNER_EXITED: "owner-exited",
  ERR_RUN_OWNER_EXITED: "owner-exited",
};

/**
 * 把停止请求的回执说成用户能看懂的话。
 *
 * “已请求”不等于“已停”：中止是异步的，编排层收尾后运行才变成 blocked。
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
    const code = receipt.code ?? null;
    const kind = code ? CODE_FEEDBACK[code] : undefined;
    if (kind === "stale") {
      return {
        feedback: "stale",
        lines: [
          `${head}未生效：这个尝试已经不是当前尝试，或已经结束。`,
          "请刷新后重新选择要停的成员。",
        ],
      };
    }
    if (kind === "unavailable") {
      return {
        feedback: "unavailable",
        lines: [
          `${head}不可用：运行由另一个进程持有，本窗口没有控制通道。`,
          "请到发起它的那个窗口停止。",
        ],
      };
    }
    if (kind === "owner-exited") {
      return {
        feedback: "owner-exited",
        lines: [
          `${head}不可用：持有它的进程已经退出，这次尝试无法再被停止。`,
          "运行会被记为中断，不需要再手动停止。",
        ],
      };
    }
    return {
      feedback: "refused",
      lines: [`${head}未被接受${code ? `（${code}）` : ""}${detail ? `：${detail}` : ""}`],
    };
  }
  if (receipt.status === "unknown") {
    return {
      feedback: "unknown",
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
