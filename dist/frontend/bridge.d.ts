/**
 * 进程内后端桥接（前后端架构 Task 6 的过渡实现）。
 *
 * 正式后端（`src/backend/service.ts`）落地之前，CLI 需要一个实现
 * `BackendTransport` 的东西。这里把现有的 `src/cli/tasks.ts` 等编排函数
 * 包在契约后面：快照从项目状态与 `view.json` 投影，事件在命令执行期间
 * 发布，命令回执带完整结果。**不修改任何后端负责的文件**；正式后端落地后
 * 整个文件删除。
 *
 * 边界（进程内没有终端宿主、没有事件日志）：
 * - `terminal.*`、`attempt.stop`、`attempt.retry`、`member.*` 一律拒绝；
 * - 事件只留在内存里（按 `afterSeq` 补齐），进程结束即消失；`streams()`
 *   因此返回 false，跨进程的 `run watch` 退回 `view.json`；
 * - 快照只反映持久化状态；运行中的实时窗格仍来自 `view.json`；
 * - 只读查询（`task show` / `task validate` / `settings show`）不走命令，
 *   由前端从快照读。
 */
import type { Candidate } from "../core/contracts.js";
import { type BackendTransport } from "./contracts.js";
export interface InProcessBackendOptions {
    /** 项目根目录；未绑定项目时由 `project.open` 提供。 */
    root?: string;
    /** 项目状态目录；缺省按 `dataDirFor(root)`。 */
    dataDir?: string;
    /** 注入 Agent 发现，避免每次跑 PowerShell。 */
    discover?: () => Promise<Candidate[]>;
}
export declare function createInProcessBackend(options?: InProcessBackendOptions): BackendTransport;
