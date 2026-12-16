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
 * 每一类命令归哪一层执行。这张表是**声明**，不是实现。
 *
 * 谁负责把声明与实现对齐：`src/backend/service.ts` 的 `#invoke` 按命令名
 * 派发，`IMPLEMENTED_COMMANDS` 列出它真正实现的那些，测试
 * `every_command_name_is_either_implemented_or_explicitly_not` 把两者与
 * `BACKEND_COMMAND_NAMES` 对照。新增一条命令却忘了实现，测试会指出它落在
 * "既不在已实现清单、也不在终端/未实现清单"里——而不是等用户点到它才失败。
 */
export type CommandHandler = BackendCommandName;

/**
 * 需要终端宿主（Task 7）的命令。
 *
 * `createService()` 默认装配 `ConPtyTerminalHost`，这些命令在其上真正执行；
 * 直接构造的服务如果没有给出 `terminalHost`，统一返回 `unavailable` 并说明
 * 原因——这比假装执行成功、或让用户看到"没有反应"要好。
 */
export const TERMINAL_COMMANDS: ReadonlySet<BackendCommandName> = new Set([
  "terminal.attach",
  "terminal.detach",
  "terminal.takeover",
  "terminal.release",
  "terminal.input",
  "terminal.resize",
]);

/** 服务没有装配终端宿主时，终端类命令如实不可用。 */
export const unavailableWithoutTerminalHost = (
  command: CheckedCommand,
): Disposition => ({
  kind: "unavailable",
  reason: `terminal host is not available in this service (${command.type} needs a terminalHost)`,
});
