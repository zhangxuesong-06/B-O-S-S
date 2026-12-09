/**
 * 后端应用服务（前后端架构 Task 2）。
 *
 * 这里是**唯一**接收 `BackendCommand` 的地方。它做三件事，顺序固定：
 *
 * 1. 去重与校验交给 `executeCommand`（契约层，纯函数）；
 * 2. 把校验通过的命令派发到对应的领域模块（`src/cli/*`、`src/app/*`、
 *    `src/workspace/*`）；
 * 3. 把结果如实写进回执——成功、失败、还是"这个后端还没有实现"，都要说清。
 *
 * 领域模块保持原有身份：它们不知道"命令"或"信封"的存在，只接受各自既有的
 * 参数。这也是为什么本文件里没有一行业务逻辑——它只做翻译。
 *
 * ## 一条命令的两种失败
 *
 * - **拒绝**（`status: "rejected"`）：命令本身不成立——引用过期、参数越界、
 *   没有权限。`executeCommand` 已经处理，这里不再执行任何副作用。
 * - **失败**（`status: "failed"`）：命令成立，但执行时出错（磁盘、进程、
 *   外部工具）。领域模块抛的异常在这里转成回执，而不是继续往上抛——客户端
 *   拿到异常只会记成 `unknown`，用户就看不到原因了。
 */
import type { BackendCommandName, BackendEvent, BackendSnapshot, SnapshotQuery } from "../core/contracts.js";
import type { ProjectState } from "../cli/settings.js";
import { type CommandReceipt } from "./contracts.js";
import { EventStream } from "./event-stream.js";
/** 一次派发的结果：给客户端的可见数据，写进回执的 `result`。 */
export interface DispatchResult {
    result: Record<string, unknown> | null;
    detail: string | null;
}
/**
 * 服务依赖的外部能力。
 *
 * 默认值让服务在 CLI 里能直接跑；测试可以替换它们而不碰磁盘。终端宿主
 * （Task 7）还没有实现，所以 `terminal` 相关命令一律如实返回不可用。
 */
export interface ServiceDeps {
    /** 读取当前项目状态。 */
    loadState: (root: string, dataDir?: string) => Promise<ProjectState>;
    /** 写回项目状态。 */
    saveState: (state: ProjectState) => Promise<void>;
    /**
     * 当前快照；派发前的校验依据，也是客户端连上来时先要的那份。
     *
     * `query.runId` 只看某一次运行——客户端切换运行靠它；不填时取最近一次。
     */
    snapshot: (query?: SnapshotQuery) => Promise<BackendSnapshot>;
    /** 时钟；测试用来固定时间。 */
    now: () => string;
}
/**
 * 用读模型给服务提供快照。
 *
 * 服务与读模型分开是为了可测：服务的测试只需一份内存快照，不必搭项目
 * 目录；而真实运行时快照来自状态文件与视图文件。这个函数是两者的接缝。
 *
 * `revision` 每次读都加一：客户端用它做 `expectedRevision` 检查，如果两次
 * 读快照拿到同一个修订号，客户端的"我看到的是最新的"判断就失效了。
 */
export declare const snapshotSource: (options: {
    root: string;
    dataDir?: string;
    loadState?: ServiceDeps["loadState"];
    now?: () => string;
    /** 已包含的最后事件序号；由事件流提供。 */
    lastSeq?: () => number;
    /** 配置与能力证据；由探测提供。 */
    configs?: () => Promise<import("../core/contracts.js").CapabilitySet[]>;
}) => (query?: SnapshotQuery) => Promise<import("../core/contracts.js").BackendSnapshot>;
export interface ServiceOptions extends Partial<ServiceDeps> {
    /** 项目根目录；命令里不带路径时用它。 */
    root: string;
    /** 该项目状态的保存目录。 */
    dataDir?: string;
    /**
     * 事件流。
     *
     * 给出时，运行期间的节点状态变化与待批请求会作为事件推进去；不给出时
     * 服务仍然工作，只是客户端只能靠重取快照看到变化。
     */
    events?: EventStream;
}
/**
 * 后端应用服务。
 *
 * 一次进程一个实例：命令账本（去重）与项目状态都挂在实例上。多个客户端
 * 连同一个实例，共享同一份账本——这正是"同一 commandId 重放不产生第二次
 * 副作用"能成立的前提。
 */
export declare class BackendService {
    #private;
    constructor(options: ServiceOptions);
    /** 事件流；没有配置时为 undefined。 */
    get events(): EventStream | undefined;
    /** 当前全部回执，供客户端重连后补齐。 */
    receipts(): CommandReceipt[];
    /**
     * 当前快照。
     *
     * 客户端连上来时先要这一份，再从它的 `lastSeq` 之后订阅事件。命令的
     * `expectedRevision` 也与这里给出的 `revision` 比对。
     */
    snapshot(query?: SnapshotQuery): Promise<BackendSnapshot>;
    /**
     * 等所有后台运行收尾。
     *
     * 关闭服务时调用；测试也用它确认后台运行真的结束了，而不是靠 sleep 猜。
     */
    drain(): Promise<void>;
    /**
     * 订阅事件。
     *
     * 与前端 `BackendTransport.subscribe(afterSeq, runId?)` 对齐：先补齐
     * `afterSeq` 之后已有的，再推新的；给了 `runId` 就只发那次运行的。
     *
     * 没有配置事件流时返回一个立即结束的流——客户端据此知道"这个后端不提供
     * 增量事件"，退回轮询快照，而不是挂在一个永远不会来的事件上。
     */
    subscribe(afterSeq: number, runId?: string): AsyncIterable<BackendEvent>;
    /** 能否提供增量事件；`false` 时客户端应退回轮询。 */
    streams(): boolean;
    /**
     * 关闭服务。
     *
     * 等后台运行收尾再返回，避免进程退出时把正在写状态的运行截断。前端
     * `BackendTransport.close()` 是同步签名，所以这里不要求调用方 await——
     * 真正的等待由 `drain()` 提供。
     */
    close(): void;
    /**
     * 提交一条命令，返回回执。
     *
     * **不抛异常**：契约拒绝以 `rejected` 回执返回，执行失败以 `failed` 回执
     * 返回。唯一可能抛出的是"根本没有 commandId"——那种情况下没有可回执的键。
     */
    submit(raw: unknown): Promise<CommandReceipt>;
}
export declare const IMPLEMENTED_COMMANDS: ReadonlySet<BackendCommandName>;
/**
 * 按项目根目录起一个服务。
 *
 * 这是 CLI 与将来桌面客户端共用的入口：快照来自读模型，状态来自项目文件，
 * 事件序号来自事件流（没有事件流时为 0）。
 */
export declare const createService: (options: {
    root: string;
    dataDir?: string;
    /**
     * 事件流；给出时运行期间的节点状态与待批请求会作为事件推出去，且快照的
     * `lastSeq` 与它一致，客户端才能正确续订。
     */
    events?: EventStream;
    configs?: () => Promise<import("../core/contracts.js").CapabilitySet[]>;
    now?: () => string;
}) => BackendService;
