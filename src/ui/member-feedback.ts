/**
 * 成员控制回执的反馈行（`member.revoke` / `member.input.enable` / `member.send`）。
 *
 * 后端 2026-12-26：三条命令只对**本服务进程内活着**的结构化成员会话生效；独立
 * 观察器、跨进程或已结束的尝试没有句柄，回执是 `failed`（`no live member
 * session for node ...`）——不能当成功显示。
 *
 * `member.send` 的 `delivery.state` 由适配器如实给出（后端 2026-12-26b 确认只有四个
 * 稳定值）：`delivered` 只表示交到协议调用，**不代表成员执行完成或已读**；
 * `queued` 是已进入队列、尚未执行；`unknown` 是结果不确定、**不应盲目重发**；
 * `unsupported` 是当前适配器不支持、未送达。这里照实说，不升级成"已送达"。
 * `member.input.enable` 的 `enabled` 是显式目标值，后端幂等设为该值、不自行翻转。
 */

import type { ClientReceipt } from "../frontend/contracts.js";

export type MemberActionKind = "revoke" | "input" | "send";

const WORD: Record<MemberActionKind, string> = {
  revoke: "撤销",
  input: "成员输入开关",
  send: "发给成员",
};

const DELIVERY_WORD: Record<string, string> = {
  delivered: "已交到协议调用",
  queued: "已排队，尚未执行",
  unknown: "投递结果不确定，不要盲目重发",
  unsupported: "当前适配器不支持，未送达",
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * 把一条成员控制命令的结果说成用户能看懂的话。
 *
 * `noCommandReason` 给出时说明前端根本没发出命令——零条命令不是成功。
 */
export function describeMemberAction(
  kind: MemberActionKind,
  paneId: string,
  receipt: ClientReceipt | null,
  noCommandReason?: string,
): string[] {
  const head = `窗格 ${paneId} ${WORD[kind]}`;

  if (!receipt || noCommandReason) {
    return [`${head}没有发出命令：${noCommandReason ?? "前端无法确认这次操作"}`];
  }

  if (receipt.status === "rejected" || receipt.status === "failed") {
    const code = receipt.code ? `（${receipt.code}）` : "";
    const detail = receipt.detail ?? "";
    if (receipt.code === "ERR_MEMBER_INPUT_DISABLED") {
      return [`${head}被拒：成员输入还没开启，先开启再发。`];
    }
    if (/no live member session/i.test(detail)) {
      return [
        `${head}不可用：本进程没有这个成员的活会话（跨进程观察或尝试已结束）。`,
        "要到发起这次运行的那个窗口里操作。",
      ];
    }
    return [`${head}未被接受${code}${detail ? `：${detail}` : ""}`];
  }

  if (receipt.status === "unknown") {
    return [
      `${head}的结果未知：后端是否执行无法确认${receipt.detail ? `（${receipt.detail}）` : ""}。`,
      "不要直接重试：先用同一 commandId 重放核验回执。",
    ];
  }

  const result = asRecord(receipt.result);

  if (kind === "revoke") {
    const revoked = result?.revoked === true;
    return [
      revoked
        ? `${head}已完成：输入已关闭，并停止了当前这次尝试。`
        : `${head}已受理，但回执没有确认撤销。`,
      "撤销只影响当前活跃尝试：以后的新运行仍按项目配置与确认图重新授权。",
    ];
  }

  if (kind === "input") {
    const enabled = result?.enabled;
    return [
      enabled === true
        ? `${head}：成员输入已开启（按 M 发消息）。`
        : enabled === false
          ? `${head}：成员输入已关闭。`
          : `${head}已受理，但回执没有给出开关状态。`,
    ];
  }

  const delivery = asRecord(result?.delivery);
  const state = typeof delivery?.state === "string" ? delivery.state : null;
  const reason = typeof delivery?.detail === "string" && delivery.detail ? `（${delivery.detail}）` : "";
  const lines = [
    `${head}已受理：${state ? (DELIVERY_WORD[state] ?? state) : "投递状态未报告"}${reason}。`,
  ];
  // 只有"交到协议调用"这句需要提醒：queued / unknown / unsupported 各自的措辞已经说清。
  if (state === "delivered" || state === null) {
    lines.push("交到协议调用不代表成员已经执行或已读；结果以后续运行状态为准。");
  }
  return lines;
}
