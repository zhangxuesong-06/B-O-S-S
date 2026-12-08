/** 交付预览文本（T21）。 */

import type { DeliveryPreview } from "./apply-git.js";

export function renderDeliveryPreview(preview: DeliveryPreview): string[] {
  return [
    `目标：${preview.target.root}`,
    `分支：${preview.target.branch ?? "分离 HEAD"}`,
    `提交：${preview.target.commit}`,
    `文件：${preview.selected.map((artifact) => artifact.purposePath).join(", ")}`,
    `可应用：${preview.accepted ? "是" : `否（${preview.reason ?? "未知原因"}）`}`,
    "交付只写工作区，不自动暂存、提交或推送。",
  ];
}
