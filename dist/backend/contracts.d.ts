/**
 * 后端与前端之间的契约校验（前后端架构 Task 1）。
 *
 * 校验器都是纯函数：输入命令、快照与租约表，输出收紧后的值，或以
 * `ContractError(code, path)` 拒绝。全部校验都在命令到达任何 Agent 之前
 * 完成，不做 I/O；应用服务（Task 2）负责组合它们。
 *
 * 有状态的只有两处，且都不产生副作用：`capabilitiesFor` 是窗格能力的唯一
 * 计算规则；`CommandReceiptLedger` 只保存回执与已受理命令的指纹，用来
 * 识别重放。`executeCommand` 把一次命令从去重、校验到回执串成一步，
 * 拒绝以回执（status = rejected）返回，而不是抛异常。
 *
 * 类型定义在 `../core/contracts.ts`，本文件末尾原样再导出；运行时常量
 * 与校验器只在这里。
 */
import { type BackendCommandEnvelope, type BackendCommandName, type BackendEvent, type BackendPayloads, type BackendSnapshot, type CapabilitySet, type CommandReceipt, type CommandReceiptStatus, type FrontendCapability, type NodeAuthorisation, type PaneSource, type RequestRef, type Route, type TakeoverLease, type TerminalSession } from "../core/contracts.js";
/** 路由完整性。六段缺一不可：缺任何一段都无法把决定送回原调用。 */
export declare function assertRouteComplete(value: unknown, path?: string): Route;
/**
 * RequestRef 绑定（§5.4）。请求引用必须逐字段重复它所在的路由；命令
 * 显式携带的连接代次必须等于引用里的代次，重连后的旧请求不得复活。
 *
 * `path` 是请求引用所在的位置，`epochPath` 是命令所携带代次的位置；
 * 两者都用于把拒绝定位到真正出错的那个字段。
 */
export declare function assertRequestRefBinding(ref: unknown, route: Route, connectionEpoch: number, path?: string, epochPath?: string): RequestRef;
/** 窗格能力的输入：证据与节点授权，加上窗格自己的来源。 */
export interface CapabilityInputs {
    /** 该窗格所用的启动配置及其能力证据。 */
    config: CapabilitySet;
    /** 该节点在本次运行中的授权。 */
    auth: NodeAuthorisation;
    /** 输入现在是否已开启。它不改变能力，只是随窗格下发的事实。 */
    inputEnabled: boolean;
    /** 窗格来源；省略时按结构化窗格计算。 */
    source?: PaneSource;
}
/**
 * 窗格能力的唯一计算规则（Task 8）。它回答的是“这一个窗格允许用户对它
 * 发出哪些动作”，依据是两样不会随时变化的真实输入：配置的能力证据、
 * 节点的授权。前端只显示，不推断。
 *
 * 能力是**相对稳定的事实**，不随“此刻有没有待决请求”闪现：
 *
 * - 任何窗格都能观察、停止、撤权。
 * - `send` 表示“**允许开启输入**”，不是“输入已开启”。它要求配置已证实
 *   能收普通消息，且节点策略允许成员输入。输入现在是否已开启是另一个
 *   事实（`inputEnabled`），不靠增删 `send` 表达——否则输入关闭时前端永远
 *   无法生成“开启输入”的命令。
 * - `approve` / `answer` 表示“这个窗格可以决定许可 / 回答澄清”，只取决于
 *   证据与授权：配置必须已证实原生许可（approve）或澄清答复（answer），
 *   且节点策略允许。许可能力仍是 unknown 的配置，永远不会被提供批准。
 *   **此刻有没有东西可决定，由管理区的待决请求列表表达**，不由能力表达：
 *   请求是经事件到达的，能力若随之增删，前端在收到事件、拿到新快照之前
 *   会显示一条无法批准的请求。
 * - `retry` 表示“这个节点可以再起一次尝试”，要求配置已证实能恢复会话
 *   （`resume`）。它和 stop 一样是编排动作，不是内容通道，所以结果型窗格
 *   也有：失败的成员正需要从它的结果窗格里重试。没有这条能力，前端的
 *   重试按钮永远生成不出 `attempt.retry`。
 * - 只有终端窗格才有 `takeover`；终端窗格永远不被提供 approve/answer/send：
 *   画面文字不能变成结构化许可或消息。
 */
export declare function capabilitiesFor(inputs: CapabilityInputs): FrontendCapability[];
/**
 * 快照结构校验。逐字段收紧，再核对互相引用，最后用能力规则复核每个窗格：
 * 窗格声明的 capabilities 必须恰好等于后端按证据、授权与当前请求算出的
 * 结果，前端看到的“可以做什么”因此永远有真实依据。
 */
export declare function assertBackendSnapshot(value: unknown): BackendSnapshot;
/**
 * 事件校验。先沿用 PublicEvent 的信封规则（来源、序号、时间、路由与请求
 * 引用的作用域），再要求带来源标记，并保证事件能被放进正确的窗格。
 *
 * 请求事件的原调用引用**只**放在 **payload.requestRef**，这是后端与事件
 * 信封校验（assertEnvelope）共同使用的唯一字段名：
 *
 * - 只带 payload.request 的事件通不过信封校验；
 * - 同时带 payload.request 的事件在这里被拒绝。两个名字并存，读错字段的
 *   那一方会静默丢掉请求，而这正是“成员的请求到不了管理区”的原因。
 *
 * **前端必须读 `payload.requestRef`。**
 *
 * 窗格事件必须带 payload.paneId：前端按它归并，没有就找不到窗格。
 *
 * 终端事件不得携带结构化请求引用：画面文字不能伪装成许可。无法解析的
 * 终端提示只体现为 manual-takeover 状态，不进入请求列表。
 */
export declare function assertBackendEvent(value: unknown): BackendEvent;
/** 窗格归属校验的结果：命中的窗格及其来源。 */
export interface PaneOwnership {
    paneId: string;
    source: PaneSource;
}
/**
 * 窗格归属。命令只能作用于快照里真实存在的窗格，且窗格来源必须支持该命令：
 *
 * - terminal.* 只能作用于 terminal 窗格；
 * - member.send 只能作用于 structured 窗格；
 * - result-only 窗格既不接消息也不接终端输入。
 *
 * 只按通道设限：停止、重试、撤权、开启输入是管理动作，与窗格来源无关。
 */
export declare function assertPaneOwnership(paneId: unknown, type: string, snapshot: BackendSnapshot, path?: string): PaneOwnership;
/** 终端接管归属校验的结果：命中的租约。 */
export interface TakeoverOwnership {
    sessionId: string;
    owner: string;
}
/**
 * 终端接管归属（§2.3）。只有当**同一个**客户端持有**这一个**会话的、
 * 未释放的接管租约时，向该终端会话**写入输入**才成立。别的客户端的租约、
 * 别的会话的租约、已释放的租约都不授权。观察与调整尺寸不经过这里。
 */
export declare function assertTerminalTakeoverOwnership(sessionId: unknown, client: unknown, leases: readonly TakeoverLease[], terminals: readonly TerminalSession[], path?: string, operatorPath?: string): TakeoverOwnership;
/** 命令校验所依据的后端状态，由调用方提供。 */
export interface CommandContext {
    /** 命令对照的当前快照。 */
    snapshot: BackendSnapshot;
    /** 当前生效的终端接管租约；省略视为没有任何租约。 */
    leases?: readonly TakeoverLease[];
}
/**
 * 某一种命令校验后的结果：信封字段加上该命令**已收紧**的 payload。
 * 它与到达时的 `BackendCommand` 形状相同，区别只在 payload 已经逐项核对过
 * ——前者是后端可以放心执行的东西。
 */
export type CheckedCommand<K extends BackendCommandName = BackendCommandName> = Omit<BackendCommandEnvelope, "type" | "payload" | "projectId"> & {
    type: K;
    payload: BackendPayloads[K];
    /** 引导命令在项目尚未绑定时省略；其余命令一定有值。 */
    projectId?: string;
};
/**
 * 命令校验：在命令到达任何 Agent 之前把它拒绝掉。
 *
 * 命令是信封形状：`commandId`、`type`、`projectId` 与 `payload`；该命令
 * 自己的字段全部在 `payload` 里，形状由 `type` 决定（见 `BackendPayloads`）。
 * 依次检查信封字段（commandId 必填）、命令名、项目、修订号，再按命令名核对
 * payload 与后端当前状态：路由完整性、RequestRef 绑定、窗格归属、终端接管
 * 归属，以及执行时的能力复核。通过则返回收紧后的命令。
 */
export declare function assertBackendCommand(value: unknown, context: CommandContext): CheckedCommand;
export interface LedgerOptions {
    /** 回执时间来源；默认取系统时间。测试注入以得到确定的时间。 */
    now?: () => string;
}
/** submit 的结果：replayed 为 true 表示这是重放，没有产生第二次副作用。 */
export interface SubmitResult {
    replayed: boolean;
    receipt: CommandReceipt;
}
/**
 * 命令回执账本。同一 commandId 的重复提交在这里被识别：
 *
 * - 内容完全相同 → 重放，返回原回执，调用方不得再产生副作用；
 * - 内容不同 → `ERR_COMMAND_ID_REUSED`，原回执保持不变。
 *
 * 它只记录回执与已受理命令的指纹，不执行命令。
 */
export declare class CommandReceiptLedger {
    #private;
    constructor(options?: LedgerOptions);
    /** 读取回执；不存在时返回 undefined。 */
    get(commandId: string): CommandReceipt | undefined;
    /** 当前全部回执，按受理顺序。 */
    list(): CommandReceipt[];
    /**
     * 登记一条**已通过校验**的命令并返回回执。重放时返回原回执。
     * 指纹取自命令**到达时**的样子，所以同一 commandId、同一内容就是重放，
     * 与当前快照无关：用户重发一条已经生效的命令，不会因为快照前进而被拒。
     *
     * 这个 ID 之前只被**拒绝**过不算用过：被拒绝的命令不占用 commandId，
     * 修正后重发会被当作新命令受理，并替换掉那张被拒绝的回执。
     */
    submit(type: BackendCommandName, raw: unknown): SubmitResult;
    /**
     * 这个 commandId 是否已经被**受理**过（不是被拒绝）。被拒绝的命令不占用
     * commandId，客户端修正后用同一个 ID 重发必须能被重新受理。
     */
    isAccepted(commandId: string): boolean;
    /**
     * 一张拒绝回执，**不**登记进账本。用于 commandId 被另一条命令重用的情况：
     * 这条命令被拒绝，但原先用同一个 ID 受理的那条命令的回执必须保持不变。
     */
    refuse(commandId: string, type: BackendCommandName, code: string, detail: string): CommandReceipt;
    /**
     * 登记一条被拒绝的命令。被拒绝的命令不占用 commandId：客户端修正后用
     * 同一个 ID 重发，必须能被重新受理。
     */
    reject(commandId: string, type: BackendCommandName, code: string, detail: string): CommandReceipt;
    /**
     * 结束一张回执。已结束的回执不能再改，重复结束以 ERR_RECEIPT_STATE 拒绝。
     */
    settle(commandId: string, status: Exclude<CommandReceiptStatus, "accepted">, detail?: string | null, code?: string | null, result?: Record<string, unknown> | null): CommandReceipt;
}
/** executeCommand 的结果。 */
export interface ExecuteResult extends SubmitResult {
    /** 校验通过、可以执行的命令；被拒绝时为 null。 */
    command: CheckedCommand | null;
}
/**
 * 一条命令从去重、校验到回执的全部步骤，供应用服务（Task 2）与 IPC 调用。
 *
 * 返回的永远是一张回执，**不抛异常**：契约拒绝以 `status: "rejected"` 与
 * 稳定错误码返回。客户端（如前端 client）把抛出的异常一律记为
 * `unknown`，所以拒绝必须走回执才能让用户看到原因。
 *
 * - 重放（同一 commandId、同一内容）→ 原回执，`replayed` 为 true，不执行；
 * - 内容不同但 commandId 已用过 → rejected，`ERR_COMMAND_ID_REUSED`；
 * - 校验不通过 → rejected，`command` 为 null；
 * - 通过 → accepted，`command` 是收紧后可以执行的命令，调用方负责副作用，
 *   完成后用 `settle` 结束回执。
 */
export declare function executeCommand(value: unknown, context: CommandContext, ledger: CommandReceiptLedger): ExecuteResult;
export { BACKEND_COMMAND_NAMES, BACKEND_CONTRACT_VERSION, BACKEND_EVENT_KINDS, FRONTEND_CAPABILITIES, } from "../core/contracts.js";
export type { AgentRef, ArtifactSnapshot, AttemptTarget, AuditSummary, BackendCommand, BackendCommandEnvelope, BackendCommandName, BackendEvent, BackendPayloads, BackendSnapshot, CommandReceipt, CommandReceiptStatus, DeliverySnapshot, EventSource, FrontendCapability, GraphEdgeSnapshot, GraphNodeSnapshot, NodeAuthorisation, NodeSnapshot, PaneAttach, PaneEntry, PaneSnapshot, PaneSource, PaneStatus, PendingApproval, ProjectSnapshot, RequestSnapshot, RunListItem, RunSnapshot, RunStatus, ScreenBuffer, SessionSnapshot, TakeoverLease, TaskGraphSnapshot, TerminalAttachState, TerminalSession, } from "../core/contracts.js";
