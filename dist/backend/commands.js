/**
 * 命令派发（前后端架构 Task 2）。
 *
 * 契约层（`src/backend/contracts.ts`）只负责"这条命令能不能执行"；这里负责
 * "校验通过的这条命令该交给谁执行"。两者分开的原因：校验是纯函数、可单测、
 * 不碰磁盘与进程；派发会调用编排模块，可能产生副作用。
 *
 * 编排模块（`src/cli/tasks.ts`、`src/app/*`、`src/workspace/*`）保持领域
 * 工作者的身份：它们不知道"命令"或"信封"的存在，只接受各自既有的参数。
 */
/**
 * 目前由应用服务直接执行、不需要外部宿主的命令。
 *
 * 终端类命令需要 `PlatformTerminalHost`（Task 7），在它落地前统一返回
 * `unavailable`，并说明原因——这比假装执行成功、或让用户看到"没有反应"
 * 要好。
 */
export const TERMINAL_COMMANDS = new Set([
    "terminal.attach",
    "terminal.detach",
    "terminal.takeover",
    "terminal.release",
    "terminal.input",
    "terminal.resize",
]);
/** 需要终端宿主的命令在当前构建里一律不可用。 */
export const unavailableWithoutTerminalHost = (command) => ({
    kind: "unavailable",
    reason: `terminal host is not available yet (${command.type} needs PlatformTerminalHost, Task 7)`,
});
//# sourceMappingURL=commands.js.map