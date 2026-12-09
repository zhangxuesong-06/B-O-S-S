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
/**
 * 前后端公共数据（前后端架构 §4）。
 *
 * 后端是运行状态的唯一写入方。前端只凭 `BackendSnapshot` 渲染当前状态、
 * 按序消费 `BackendEvent`、用 `BackendCommand` 提交用户动作。任何前端
 * （终端界面、桌面、Web）都只经此与后端往来：不读数据库、不持有进程
 * 句柄，也不根据窗格文字推断许可结果。
 *
 * 快照按**选中的那一次运行**组织：顶层给出项目、Agent、任务图、这一次
 * 运行（`run`）、它的节点、窗格、请求与产物；另有 `runs` 列出全部运行，
 * 供客户端切换。
 */
/** 前后端契约版本；含义发生不兼容变化时递增。 */
export const BACKEND_CONTRACT_VERSION = 1;
/** 与前端约定一致的取值集合，供校验器使用。 */
export const FRONTEND_CAPABILITIES = [
    "observe",
    "approve",
    "answer",
    "stop",
    "revoke",
    "retry",
    "send",
    "takeover",
];
/**
 * 前端可以向后端提交的命令名。设计文档 §4.3 的 26 个命令全部保留；另有
 * 当前客户端已经在发送、后端必须能识别的 9 个：agent.add、agent.models、
 * attempt.stop、attempt.retry、preferences.export、preferences.import、
 * release.audit、terminal.release、workspace.init。
 */
export const BACKEND_COMMAND_NAMES = [
    "project.open",
    "agent.refresh",
    "agent.select",
    "agent.add",
    "agent.models",
    "task.create",
    "task.update",
    "task.confirm",
    "run.start",
    "run.pause",
    "run.resume",
    "run.cancel",
    "run.retry",
    "attempt.stop",
    "attempt.retry",
    "request.answer",
    "request.approve",
    "request.deny",
    "member.send",
    "member.input.enable",
    "member.revoke",
    "terminal.attach",
    "terminal.detach",
    "terminal.takeover",
    "terminal.release",
    "terminal.input",
    "terminal.resize",
    "artifact.preview",
    "verification.run",
    "delivery.approve",
    "delivery.reject",
    "preferences.export",
    "preferences.import",
    "release.audit",
    "workspace.init",
];
/**
 * 后端可以发出的事件种类。
 *
 * 两侧必须用同一份清单：前端遇到不认识的 kind 会静默丢弃（它的
 * `isKnownEventKind` 就是这么判的），后端多发一个名字就等于那条事件没发生。
 * 所以这张表是契约的一部分，不是实现细节。
 *
 * `run.*` / `node.status` / `snapshot.invalidated` / `task.confirmed` 属于整个
 * 运行或项目，前端不把它们归到任何一个窗格；其余事件必须带 `payload.paneId`。
 */
export const BACKEND_EVENT_KINDS = [
    "run.started",
    "snapshot.invalidated",
    "run.status",
    "run.finished",
    "node.status",
    "pane.joined",
    "pane.entry",
    "pane.status",
    "pane.heartbeat",
    "pane.attach",
    "pane.screen",
    "pane.input",
    "request.created",
    "request.decided",
    "request.expired",
    "request.closed",
    "scope.denied",
    "terminal.takeover",
    "terminal.released",
    "terminal.detached",
];
//# sourceMappingURL=contracts.js.map