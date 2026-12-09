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

import type { BackendCommandName, BackendSnapshot } from "../core/contracts.js";
import type { ProjectState } from "../cli/settings.js";
import { loadProjectState, saveProjectState } from "../cli/settings.js";
import {
  answerRun,
  confirmTask,
  createTask,
  decideRun,
  deliverRun,
  runTask,
} from "../cli/tasks.js";
import { addManualAgent, importPreferences, writePreferences } from "../cli/preferences.js";
import { selectAgent } from "../cli/agents.js";
import { initWorkspace } from "../cli/workspace.js";
import { auditReleasePackage } from "../cli/release.js";
import {
  CommandReceiptLedger,
  executeCommand,
  type CheckedCommand,
  type CommandContext,
  type CommandReceipt,
} from "./contracts.js";
import { TERMINAL_COMMANDS, unavailableWithoutTerminalHost } from "./commands.js";
import { EventStream, requestEvent, runEvent } from "./event-stream.js";
import { buildSnapshot, readDeliveryItems, readRunView } from "./read-model.js";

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
  /** 当前快照；派发前的校验依据。 */
  snapshot: () => Promise<BackendSnapshot>;
  /** 时钟；测试用来固定时间。 */
  now: () => string;
}

const defaultDeps = (): ServiceDeps => ({
  loadState: loadProjectState,
  saveState: saveProjectState,
  snapshot: () => {
    throw new Error(
      "no snapshot source configured; pass `snapshot` or use createService()",
    );
  },
  now: () => new Date().toISOString(),
});

/**
 * 用读模型给服务提供快照。
 *
 * 服务与读模型分开是为了可测：服务的测试只需一份内存快照，不必搭项目
 * 目录；而真实运行时快照来自状态文件与视图文件。这个函数是两者的接缝。
 *
 * `revision` 每次读都加一：客户端用它做 `expectedRevision` 检查，如果两次
 * 读快照拿到同一个修订号，客户端的"我看到的是最新的"判断就失效了。
 */
export const snapshotSource =
  (options: {
    root: string;
    dataDir?: string;
    loadState?: ServiceDeps["loadState"];
    now?: () => string;
    /** 已包含的最后事件序号；由事件流提供。 */
    lastSeq?: () => number;
    /** 配置与能力证据；由探测提供。 */
    configs?: () => Promise<import("../core/contracts.js").CapabilitySet[]>;
  }) => {
  // 修订号按快照源各自计数：两个服务实例共享一个计数器会让双方的
  // expectedRevision 互相干扰。
  let revision = 0;
  return async (): Promise<import("../core/contracts.js").BackendSnapshot> => {
    const load = options.loadState ?? loadProjectState;
    const now = options.now ?? (() => new Date().toISOString());
    const state = await load(options.root, options.dataDir);
    // 取最近的一次运行来读视图；没有运行就没有窗格。
    const runs = Object.values(state.runs);
    const latest = runs.reduce<typeof runs[number] | null>(
      (best, item) => (best === null || item.createdAt >= best.createdAt ? item : best),
      null,
    );
    const view = latest ? await readRunView(latest) : null;
    const deliveryItems = latest ? await readDeliveryItems(latest) : [];
    revision += 1;
    return buildSnapshot({
      state,
      ...(latest ? { runId: latest.runId } : {}),
      view,
      configs: options.configs ? await options.configs() : [],
      deliveryItems,
      lastSeq: options.lastSeq?.() ?? 0,
      revision,
      now,
    });
  };
};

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
export class BackendService {
  readonly #deps: ServiceDeps;
  readonly #root: string;
  readonly #dataDir: string | undefined;
  readonly #ledger: CommandReceiptLedger;
  readonly #events: EventStream | undefined;
  /** 派发是串行的：同一时刻只执行一条命令，避免两个决定交错写状态文件。 */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: ServiceOptions) {
    this.#deps = { ...defaultDeps(), ...stripUndefined(options) };
    this.#root = options.root;
    this.#dataDir = options.dataDir;
    this.#ledger = new CommandReceiptLedger({ now: this.#deps.now });
    this.#events = options.events;
  }

  /** 事件流；没有配置时为 undefined。 */
  get events(): EventStream | undefined {
    return this.#events;
  }

  /** 当前全部回执，供客户端重连后补齐。 */
  receipts(): CommandReceipt[] {
    return this.#ledger.list();
  }

  /**
   * 当前快照。
   *
   * 客户端连上来时先要这一份，再从它的 `lastSeq` 之后订阅事件。命令的
   * `expectedRevision` 也与这里给出的 `revision` 比对。
   */
  snapshot(): Promise<BackendSnapshot> {
    return this.#deps.snapshot();
  }

  /**
   * 提交一条命令，返回回执。
   *
   * **不抛异常**：契约拒绝以 `rejected` 回执返回，执行失败以 `failed` 回执
   * 返回。唯一可能抛出的是"根本没有 commandId"——那种情况下没有可回执的键。
   */
  async submit(raw: unknown): Promise<CommandReceipt> {
    const run = this.#queue.then(() => this.#submitOne(raw));
    // 队列只用于排序，一条命令的失败不能卡住后面的命令。
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #submitOne(raw: unknown): Promise<CommandReceipt> {
    const context: CommandContext = {
      snapshot: await this.#deps.snapshot(),
      leases: [],
    };
    const outcome = executeCommand(raw, context, this.#ledger);
    // 重放：原回执原样返回，不执行任何副作用。
    if (outcome.command === null) return outcome.receipt;

    const command = outcome.command;
    if (TERMINAL_COMMANDS.has(command.type)) {
      const unavailable = unavailableWithoutTerminalHost(command);
      // 用 failed 而不是 rejected：这条命令本身合法（引用、窗格、身份都
      // 对得上），缺的是后端能力。rejected 在契约里意味着"命令不成立，
      // 修正后可以重发"，而且被拒绝的命令不占用 commandId——但这条已经
      // 受理过了，再标成 rejected 会让账本自相矛盾。用 failed 表达"成立
      // 但执行不了"，同时保留 commandId 的去重语义。
      return this.#ledger.settle(
        command.commandId,
        "failed",
        unavailable.kind === "unavailable" ? unavailable.reason : null,
        "ERR_TERMINAL_UNAVAILABLE",
      );
    }

    try {
      const dispatched = await this.#dispatch(command);
      return this.#ledger.settle(
        command.commandId,
        "completed",
        dispatched.detail,
        null,
        dispatched.result,
      );
    } catch (error) {
      // 命令成立但执行失败：如实说失败与原因，不伪装成完成。
      return this.#ledger.settle(
        command.commandId,
        "failed",
        error instanceof Error ? error.message : String(error),
        "ERR_DISPATCH_FAILED",
      );
    }
  }

  /** 把一条已校验的命令翻译成领域模块调用。 */
  async #dispatch(command: CheckedCommand): Promise<DispatchResult> {
    const state = await this.#deps.loadState(this.#root, this.#dataDir);
    const result = await this.#invoke(command, state);
    await this.#deps.saveState(state);
    return result;
  }

  async #invoke(
    command: CheckedCommand,
    state: ProjectState,
  ): Promise<DispatchResult> {
    const type = command.type;
    const payload = command.payload as Record<string, unknown>;
    const text = (key: string): string => {
      const value = payload[key];
      if (typeof value !== "string") {
        throw new Error(`payload.${key} must be a string`);
      }
      return value;
    };

    switch (type) {
      case "project.open": {
        // 项目已经在服务启动时打开；这条命令确认根目录与状态可用。
        return {
          result: {
            projectId: state.projectId,
            root: state.root,
            dataDir: state.dataDir,
            graphCount: Object.keys(state.graphs).length,
            runCount: Object.keys(state.runs).length,
          },
          detail: null,
        };
      }
      case "agent.refresh": {
        const { discoverAgents } = await import("../cli/agents.js");
        const candidates = await discoverAgents();
        return {
          result: { candidates: candidates.length },
          detail: `${candidates.length} agent candidates`,
        };
      }
      case "agent.select": {
        const agent = await selectAgent(state, text("candidateId"), {
          model: (payload.model as string | null | undefined) ?? null,
          role: payload.role === "lead" ? "lead" : "member",
        });
        return {
          result: { candidateId: agent.candidateId, product: agent.product },
          detail: `${agent.product} selected`,
        };
      }
      case "agent.add": {
        const agent = await addManualAgent(state, {
          executable: text("executable"),
          product: (payload.product as string | null | undefined) ?? null,
          model: (payload.model as string | null | undefined) ?? null,
          role: payload.role === "lead" ? "lead" : "member",
        });
        return {
          result: { candidateId: agent.candidateId, product: agent.product },
          detail: `${agent.product} added`,
        };
      }
      case "agent.models": {
        // 模型清单来自工具自己的命令（`opencode models` + `debug config`），
        // 不是从候选摘要里读——摘要里没有模型字段。
        const { discoverAgents } = await import("../cli/agents.js");
        const { discoverModels } = await import("../cli/model-catalog.js");
        const candidateId = text("candidateId");
        const candidate = (await discoverAgents()).find(
          (entry) => entry.id === candidateId,
        );
        if (!candidate) throw new Error(`unknown agent: ${candidateId}`);
        const providers = await discoverModels({
          product: candidate.product,
          executable: candidate.entrypoint ?? candidate.launcher ?? "",
        });
        return {
          result: { providers },
          detail: providers.length ? `${providers.length} provider(s)` : "no model catalog",
        };
      }
      case "task.create": {
        const summary = await createTask(
          state,
          payload.template as "single-edit" | "literature" | "change-and-verify",
          text("goal"),
        );
        return {
          result: {
            graphId: summary.graphId,
            revision: summary.revision,
            state: summary.state,
            issues: summary.issues,
          },
          detail: `${summary.nodeCount} node(s) drafted`,
        };
      }
      case "task.confirm": {
        const confirmed = await confirmTask(state, text("graphId"));
        return {
          result: { ...confirmed },
          detail: "task graph confirmed",
        };
      }
      case "task.update": {
        // 名字是"更新"，但当前没有可调用的改图入口：任务图的修订由
        // planning 模块产生，凭空改 revision 会让确认哈希失去意义。
        // 所以这里**如实说没做**，而不是回读一个版本号冒充"已更新"。
        const graph = state.graphs[text("graphId")];
        if (!graph) throw new Error(`unknown graph: ${text("graphId")}`);
        throw new Error(
          "task.update is not implemented: the graph is produced by the planning module and has no edit entry point yet",
        );
      }
      case "run.start": {
        const projectId = state.projectId;
        const events = this.#events;
        // `runTask` 自己生成 runId，回调里拿不到；用最近登记的那一次运行
        // 的编号。回调只在这次运行期间触发，所以取到的就是它。
        const currentRunId = (): string => {
          const runs = Object.values(state.runs);
          return runs.reduce<string>(
            (best, item) => (best === "" || item.createdAt >= (state.runs[best]?.createdAt ?? "") ? item.runId : best),
            "",
          );
        };
        const started = await runTask(state, text("graphId"), {
          ...(typeof payload.baseFrom === "string" ? { baseFrom: payload.baseFrom } : {}),
          // 运行期间的状态变化作为事件推出去：客户端不必轮询快照才知道
          // 某个节点动了、或者有请求在等它。没有事件流时这些回调为空，
          // 服务照常工作。
          onStarted: (run) => {
            events?.appendOne(
              runEvent("run.started", projectId, {
                runId: run.runId,
                graphId: run.graphId,
                revision: run.revision,
                status: run.status,
              }),
            );
          },
          onNode: (nodeId, status) => {
            events?.appendOne(
              runEvent("node.status", projectId, {
                runId: currentRunId(),
                nodeId,
                status,
              }),
            );
          },
          onPending: (pending) => {
            for (const item of pending) {
              events?.appendOne(
                requestEvent(
                  "request.created",
                  item.request,
                  {
                    kind: item.request.kind,
                    text: item.text,
                    command: item.command,
                  },
                  { paneId: `pane_${item.request.nodeId}` },
                ),
              );
            }
          },
        });
        return {
          result: {
            runId: started.runId,
            graphId: started.graphId,
            revision: started.revision,
            status: started.status,
            pendingRequests: started.pendingRequests.length,
          },
          detail: `run ${started.status}`,
        };
      }
      case "run.pause":
      case "run.resume":
      case "run.cancel":
      case "run.retry": {
        // 运行级控制需要运行句柄；当前编排模块的暂停/恢复/取消以进程信号
        // 与状态文件实现，尚未抽出可调用入口。如实返回未实现，而不是把
        // 状态改成"已暂停"却没有任何东西真的停下。
        throw new Error(`${type} is not implemented by the current run orchestrator`);
      }
      case "attempt.stop":
      case "attempt.retry":
      case "member.send":
      case "member.input.enable":
      case "member.revoke": {
        // 尝试级控制需要活着的成员会话句柄。契约已经能校验这些命令（谁在
        // 什么状态下可以停/重试/发消息），但把命令送到会话里还需要
        // member-session 的接管入口。
        throw new Error(`${type} needs a live member session handle, not available yet`);
      }
      case "request.answer": {
        const decided = await answerRun(
          state,
          text("runId"),
          text("text"),
          payload.request as Parameters<typeof answerRun>[3],
        );
        return {
          result: { runId: decided.runId, file: decided.file },
          detail: "answer recorded",
        };
      }
      case "request.approve":
      case "request.deny": {
        const decided = await decideRun(
          state,
          text("runId"),
          type === "request.approve" ? "approve" : "deny",
          payload.request as Parameters<typeof decideRun>[3],
        );
        return {
          result: { runId: decided.runId, decision: decided.decision, file: decided.file },
          detail: `${decided.decision} recorded`,
        };
      }
      case "verification.run": {
        // 验收命令由运行本身在组合后执行，服务不能替它跑——否则"这个验收
        // 结果来自哪次运行"就说不清了。但这条命令叫 run，回读一个已有结果
        // 冒充"刚跑完"会误导用户，所以如实说没做，并把已有结果一并给出
        // 供界面显示（放在 detail 里说明它是旧的）。
        const run = state.runs[text("runId")];
        if (!run) throw new Error(`unknown run: ${text("runId")}`);
        throw new Error(
          run.verification
            ? "verification.run is not implemented: this run already recorded a verification result; the service cannot re-run it"
            : "verification.run is not implemented: verification is executed by the run itself",
        );
      }
      case "artifact.preview": {
        // 产物预览需要真实的产物清单（`ArtifactSnapshot` 目前由运行写入，
        // 状态里还没有）。把 viewPath 当产物预览返回会让界面显示一个
        // 与产物无关的文件。
        const run = state.runs[text("runId")];
        if (!run) throw new Error(`unknown run: ${text("runId")}`);
        throw new Error(
          "artifact.preview is not implemented: the run does not record an artifact list yet",
        );
      }
      case "delivery.approve": {
        const delivered = await deliverRun(state, text("runId"), {
          decision: "approve",
          // 省略与空数组是两种意图：这里原样透传，不做 `?? []` 之类的折叠。
          ...("selectedPaths" in payload
            ? { selectedPaths: payload.selectedPaths as string[] }
            : {}),
        });
        return {
          result: {
            runId: delivered.runId,
            status: delivered.delivery?.status ?? null,
            operations: delivered.operations.length,
          },
          detail: delivered.delivery?.detail ?? null,
        };
      }
      case "delivery.reject": {
        const delivered = await deliverRun(state, text("runId"), { decision: "deny" });
        return {
          result: {
            runId: delivered.runId,
            status: delivered.delivery?.status ?? null,
          },
          detail: delivered.delivery?.detail ?? null,
        };
      }
      case "preferences.export": {
        const file = await writePreferences(state, text("out"));
        return { result: { file }, detail: "preferences exported" };
      }
      case "preferences.import": {
        const { discoverAgents } = await import("../cli/agents.js");
        const imported = await importPreferences(state, text("file"), await discoverAgents());
        return {
          result: {
            applied: imported.applied.length,
            discarded: imported.restored.discarded,
          },
          detail: `${imported.applied.length} binding(s) applied`,
        };
      }
      case "release.audit": {
        const audit = await auditReleasePackage({
          acceptance: text("acceptance"),
          ...(typeof payload.zip === "string" ? { zip: payload.zip } : {}),
          ...(typeof payload.out === "string" ? { out: payload.out } : {}),
        });
        // 结论与阻塞项在报告的 `report` 里，不在外层结果上。
        return {
          result: {
            conclusion: audit.report.conclusion,
            blockers: audit.report.blockers.length,
            reportPath: audit.reportPath,
          },
          detail: audit.report.conclusion,
        };
      }
      case "workspace.init": {
        const initialized = await initWorkspace({
          root: text("root"),
          branch: text("branch"),
          include: Array.isArray(payload.include) ? (payload.include as string[]) : [],
          approve: payload.approve === true,
        });
        return {
          result: { ...initialized },
          detail: "workspace initialized",
        };
      }
      case "terminal.attach":
      case "terminal.detach":
      case "terminal.takeover":
      case "terminal.release":
      case "terminal.input":
      case "terminal.resize": {
        // 终端命令在派发之前就被 `TERMINAL_COMMANDS` 拦下并如实返回不可用；
        // 走到这里说明拦截逻辑被改坏了。列出来是为了让穷尽检查完整。
        throw new Error(`${type} must be intercepted before dispatch`);
      }
      default: {
        // 契约里的每个命令都必须在这里有归属；漏一个会在编译期暴露
        // （`type` 收窄为 never），所以走到这里说明映射表与实现脱节了。
        const unhandled: never = type;
        throw new Error(`no dispatch for command: ${String(unhandled)}`);
      }
    }
  }
}

/** 去掉值为 undefined 的键，避免覆盖默认依赖。 */
const stripUndefined = <T extends object>(value: T): Partial<T> => {
  const out: Partial<T> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) (out as Record<string, unknown>)[key] = item;
  }
  return out;
};

/**
 * 命令名到"是否真的实现了"的清单，供启动自检。
 *
 * 只列**真的改变了状态或真的产出了数据**的命令。三条曾在这里但被移出：
 * `task.update`（没有改图入口）、`artifact.preview`（运行不记产物清单）、
 * `verification.run`（验收由运行本身执行）。它们仍能通过契约校验，但执行
 * 时返回 failed 并说明原因——比回读一个版本号冒充"已更新"要好。
 */
export const IMPLEMENTED_COMMANDS: ReadonlySet<BackendCommandName> = new Set([
  "project.open",
  "agent.refresh",
  "agent.select",
  "agent.add",
  "agent.models",
  "task.create",
  "task.confirm",
  "run.start",
  "request.answer",
  "request.approve",
  "request.deny",
  "delivery.approve",
  "delivery.reject",
  "preferences.export",
  "preferences.import",
  "release.audit",
  "workspace.init",
]);

/**
 * 按项目根目录起一个服务。
 *
 * 这是 CLI 与将来桌面客户端共用的入口：快照来自读模型，状态来自项目文件，
 * 事件序号来自事件流（没有事件流时为 0）。
 */
export const createService = (options: {
  root: string;
  dataDir?: string;
  /**
   * 事件流；给出时运行期间的节点状态与待批请求会作为事件推出去，且快照的
   * `lastSeq` 与它一致，客户端才能正确续订。
   */
  events?: EventStream;
  configs?: () => Promise<import("../core/contracts.js").CapabilitySet[]>;
  now?: () => string;
}): BackendService =>
  new BackendService({
    root: options.root,
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.events ? { events: options.events } : {}),
    snapshot: snapshotSource({
      root: options.root,
      ...(options.dataDir ? { dataDir: options.dataDir } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.events ? { lastSeq: () => options.events!.lastSeq } : {}),
      ...(options.configs ? { configs: options.configs } : {}),
    }),
  });
