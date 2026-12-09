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

import type { CheckedCommand } from "./contracts.js";
import type { BackendCommandName } from "../core/contracts.js";

/** 一次派发的结果：给客户端的可见数据，写进回执的 `result`。 */
export interface DispatchResult {
  /** 供回执 `result` 使用的结构化数据；没有结果时为 null。 */
  result: Record<string, unknown> | null;
  /** 供回执 `detail` 使用的一句话说明；没有时为 null。 */
  detail: string | null;
}

/**
 * 命令的处置方式。
 *
 * - `handled`：由本服务直接执行（读写项目状态、调用编排模块）；
 * - `unavailable`：契约允许，但当前后端还没有对应实现（例如没有终端宿主
 *   时的 `terminal.*`）。以回执 `rejected` 返回，而不是伪装成功。
 */
export type Disposition =
  | { kind: "handled"; result: DispatchResult }
  | { kind: "unavailable"; reason: string };

/**
 * 每一类命令归哪一层执行。这张表是**声明**，不是实现：
 * 服务启动时逐项核对，任何一条命令没有归属都会在启动时暴露，而不是等用户
 * 点到它才失败。
 */
export type CommandHandler = BackendCommandName;

/**
 * 目前由应用服务直接执行、不需要外部宿主的命令。
 *
 * 终端类命令需要 `PlatformTerminalHost`（Task 7），在它落地前统一返回
 * `unavailable`，并说明原因——这比假装执行成功、或让用户看到"没有反应"
 * 要好。
 */
export const TERMINAL_COMMANDS: ReadonlySet<BackendCommandName> = new Set([
  "terminal.attach",
  "terminal.detach",
  "terminal.takeover",
  "terminal.release",
  "terminal.input",
  "terminal.resize",
]);

/** 需要终端宿主的命令在当前构建里一律不可用。 */
export const unavailableWithoutTerminalHost = (
  command: CheckedCommand,
): Disposition => ({
  kind: "unavailable",
  reason: `terminal host is not available yet (${command.type} needs PlatformTerminalHost, Task 7)`,
});
