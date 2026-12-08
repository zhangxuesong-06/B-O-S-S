/** 设置摘要（T14）。 */
export function renderSettings(settings) {
    return [
        `文件管理：${settings.filePolicy}`,
        `分工：${settings.delegation}`,
        `成员输入：${settings.memberInput ? "开启" : "关闭"}`,
        `并发上限：${settings.concurrency}`,
    ];
}
//# sourceMappingURL=settings.js.map