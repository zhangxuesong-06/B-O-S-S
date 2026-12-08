/** 设置摘要（T14）。 */

export interface ProjectSettings {
  filePolicy: "auto" | "files" | "git";
  delegation: "auto" | "required" | "lead-only";
  memberInput: boolean;
  concurrency: number;
}

export function renderSettings(settings: ProjectSettings): string[] {
  return [
    `文件管理：${settings.filePolicy}`,
    `分工：${settings.delegation}`,
    `成员输入：${settings.memberInput ? "开启" : "关闭"}`,
    `并发上限：${settings.concurrency}`,
  ];
}
