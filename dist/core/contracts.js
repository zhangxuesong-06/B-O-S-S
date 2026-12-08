/**
 * B-O-S-S 公共契约（T01）。
 *
 * 这些类型是后台、适配器、宿主与界面之间的冻结接口。字段名的含义见
 * `docs/superpowers/plans/2026-12-03-windows-agent-orchestrator.md` 第 3 节。
 * 新增字段必须同时更新生产者、消费者与回放样本。
 */
export const CAPABILITY_NAMES = [
    "conversation.read",
    "conversation.send",
    "conversation.reply",
    "permission.native",
    "cancel",
    "resume",
    "workspace.read",
    "workspace.write",
    "artifact.report",
];
//# sourceMappingURL=contracts.js.map