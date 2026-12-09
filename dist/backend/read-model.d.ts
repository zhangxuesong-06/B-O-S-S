/**
 * 快照读模型（前后端架构 Task 3）。
 *
 * 把 `ProjectState`（`<dataDir>/project.json`）与运行目录里的 `view.json`
 * 物化成一份 `BackendSnapshot`。前端只凭这份快照就能渲染任务图、窗格与
 * 管理区，不读状态文件、不持有进程句柄。
 *
 * ## 为什么从状态文件读，而不是从 SQLite
 *
 * CLI 路径上根本没有打开过 SQLite（`grep openStore src/` 在 `src/store/` 之外
 * 没有结果）：状态在 `project.json`，同屏视图在 `view.json`。SQLite 是守护
 * 进程的事件日志。把快照的唯一来源设成 SQLite，会让 CLI 路径拿不到任何东西。
 * 所以读模型的输入是状态文件，事件流（`event-stream.ts`）另行负责序号。
 *
 * ## 一条不变式
 *
 * **快照不得声称它没有证据的事。** 节点状态只从真实写入的状态来；窗格能力
 * 由 `capabilitiesFor` 按配置证据与节点授权算出，不按"看起来应该能"推断。
 * 宁可少给一个动作，也不给一个按下去没反应的动作。
 */
import type { BackendSnapshot, CapabilitySet, DeliverySnapshot } from "../core/contracts.js";
import type { ProjectRunState, ProjectState } from "../cli/settings.js";
import type { ViewState } from "../ui/transcript.js";
/** 读模型需要的输入；全部由调用方提供，读模型自己不读盘。 */
export interface SnapshotInput {
    state: ProjectState;
    /** 选中哪一次运行；省略时用最近创建的那一次。 */
    runId?: string;
    /** 选中哪一张图；省略时用选中运行对应的图。 */
    graphId?: string;
    /** 选中运行的视图；没有或读不出来时为 null。 */
    view: ViewState | null;
    /** 本项目的配置与能力证据；窗格能力按它算。 */
    configs: CapabilitySet[];
    /** 已包含的最后事件序号；没有事件流时为 0。 */
    lastSeq?: number;
    /** 快照修订号；调用方保证单调递增。 */
    revision?: number;
    /** 时钟。 */
    now?: () => string;
    /** 命令回执；服务层传入，读模型不自己持有。 */
    receipts?: BackendSnapshot["receipts"];
    /**
     * 交付预览的逐项清单。
     *
     * 快照里的 `delivery.pending` 必须等于清单里 ready 的条数（校验器会核对），
     * 所以只给计数是不够的——那会让带冲突的真实预览被自己的校验器拒掉。
     * 清单在预览文件里，由调用方用 `readDeliveryItems` 读出来传进来。
     */
    deliveryItems?: DeliverySnapshot["items"];
}
/**
 * 从状态与视图造一份快照。
 *
 * 这是纯函数：同样的输入永远得到同样的输出（除 `now()`）。快照里的每一项
 * 都能追到输入里的一个字段——审查时据此判断有没有凭空捏造。
 */
export declare function buildSnapshot(input: SnapshotInput): BackendSnapshot;
/**
 * 读一次运行的视图文件。
 *
 * 读不出来时返回 null，而不是空视图：空视图会让界面显示"没有窗格"，
 * 而真实情况是"这个运行还没有写过视图"。两者对用户是不同的信息。
 */
export declare function readRunView(run: ProjectRunState): Promise<ViewState | null>;
/** 选中运行的视图路径；供调用方在读模型之外重新加载。 */
export declare function viewPathOf(state: ProjectState, runId?: string): string | null;
/**
 * 读交付预览的逐项清单。
 *
 * 预览文件读不出来时返回空清单，并让 `pending` 随之变成 0——这会让界面
 * 显示"没有待写回的文件"，而真实情况是"预览文件读不出来"。为了不把这两种
 * 情况混为一谈，调用方应当在读不到时保留运行状态里的 `pending` 并把状态
 * 说清楚；读模型这里选择"以能读到的为准"，因为声称有 N 个文件待写回、
 * 却拿不出是哪 N 个，比说"没有"更误导。
 */
export declare function readDeliveryItems(run: ProjectRunState): Promise<DeliverySnapshot["items"]>;
