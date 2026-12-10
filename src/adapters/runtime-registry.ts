/**
 * 运行模式注册表（前后端架构 Task 4）。
 *
 * 一个入口（OpenCode、Codex、DSH、普通 CLI）能提供三种运行模式之一。选哪种
 * **只由实测证据决定**，不由产品名或配置里的声明推断：
 *
 * - `structured`：双向公开事件 + 原生权限请求。可以发消息、可以批准。
 * - `observe`：只有单向输出。可以看，不能发，不能批准。
 * - `result`：只有最终正文与退出码。连过程都看不到。
 *
 * 这个划分不是分类学，是**界面能力的分界**：`structured` 窗格上显示输入框
 * 与批准按钮，`observe` 只显示文本，`result` 只显示结论。把 `observe` 当成
 * `structured` 会让用户对着一个发不出消息的输入框打字。
 *
 * ## 为什么要有注册表而不是每个适配器自己判断
 *
 * `dsh.ts` 里的 `dshViewCapability` 已经做对了这件事，但只服务 DSH。调度器
 * 需要**跨入口**回答同一个问题："这个已确认的 Assignment 能用哪种模式跑？"
 * 如果每个适配器各自回答，两处判断迟早会分叉——而分叉的后果是调度器选了
 * 一个界面渲染不了的模式。
 *
 * ## 证据的严格性
 *
 * `state: "verified"` 且 `source` 不是夹具/元数据，才算证明。这条沿用
 * `contracts.ts` 里 `capabilitiesFor` 的同一规则：不知道的事不给。
 */

import type {
  CapabilityEvidence,
  CapabilityName,
  CapabilitySet,
  LaunchConfig,
} from "../core/contracts.js";

/**
 * 运行模式。
 *
 * 与 `PaneSource` 一一对应，但含义不同：`PaneSource` 说"这个窗格的数据从哪
 * 来"，`RuntimeMode` 说"这个入口能提供什么"。前者由后端在快照里写下，后者
 * 是选择入口时的判断。
 */
export type RuntimeMode = "structured" | "observe" | "result";

/** 一种模式能做什么。界面按它决定显示什么，调度器按它筛入口。 */
export interface ModeCapability {
  mode: RuntimeMode;
  /** 能否向它发普通消息。 */
  canSend: boolean;
  /** 能否批准它的原生权限请求。 */
  canApprove: boolean;
  /** 权限请求是否可见（即使不能批准，也可能要看得到）。 */
  approvalVisible: boolean;
  /** 能否取消与恢复。 */
  canCancel: boolean;
  canResume: boolean;
  /** 判断依据，供界面与日志说明"为什么是这种模式"。 */
  reasons: string[];
}

/**
 * 一个入口的注册项。
 *
 * `configId` / `version` / `profile` / `identityHash` 原样保留：能力证据是
 * 绑定到**具体这一个配置**的。只记"OpenCode 支持 ACP"会让升级版本或换
 * profile 之后沿用旧证据——那正是"证据过期却继续授予能力"的来源。
 */
export interface RuntimeEntry {
  configId: string;
  candidateId: string;
  product: string;
  version: string | null;
  profile: string | null;
  identityHash: string;
  transport: string;
  /** 这个入口能提供的最强模式。 */
  mode: RuntimeMode;
  capability: ModeCapability;
}

/**
 * 证据是否算"已证明"。
 *
 * 三个条件缺一不可：状态是 verified、来源不是夹具/元数据、带版本。没有版本
 * 的证据无法绑定到具体配置，下次升级就可能失效——那种证据不能用来选模式。
 *
 * **调度器必须用同一个函数**。它原来自己查 `state === "verified"`，不看来源
 * 与版本——于是同一份夹具证据在调度器那边能通过、在注册表这边不能。两处
 * 判断分叉正是"注册表说不该选、调度器却选了"的来源。
 */
export const isProven = (evidence: CapabilityEvidence | undefined): boolean => {
  if (!evidence) return false;
  if (evidence.state !== "verified") return false;
  // 夹具与纯元数据不授予真实能力（与 contracts.ts 的规则一致）。
  if (evidence.source === "fixture" || evidence.source === "metadata") return false;
  return typeof evidence.version === "string" && evidence.version.length > 0;
};

const proven = (
  set: CapabilitySet,
  name: CapabilityName,
): CapabilityEvidence | undefined =>
  isProven(set.capabilities[name]) ? set.capabilities[name] : undefined;

/**
 * 从能力证据推出这个入口的模式。
 *
 * 判定顺序是从强到弱，且每一步都要求**该模式必需的能力全部已证明**：
 *
 * - `structured` 需要 `conversation.send` + `conversation.read`（双向）；
 *   原生权限是可选的，有则 `canApprove`，无则只能看。
 * - `observe` 需要 `conversation.read`（单向输出）。
 * - 其余一律 `result`。
 *
 * 注意 `permission.native` 单独不构成 structured：只有权限请求没有对话通道
 * 的入口发不出消息，把它当 structured 会让界面显示一个不能用的输入框。
 */
export const modeOf = (set: CapabilitySet): ModeCapability => {
  const read = proven(set, "conversation.read");
  const send = proven(set, "conversation.send");
  const reply = proven(set, "conversation.reply");
  const permission = proven(set, "permission.native");
  const cancel = proven(set, "cancel");
  const resume = proven(set, "resume");

  const reasons: string[] = [];
  const bidirectional = Boolean(read && (send || reply));

  if (bidirectional) {
    reasons.push("双向对话通道已实测");
    if (permission) {
      reasons.push("原生权限请求已实测，可批准");
    } else {
      reasons.push("没有原生权限证据：只显示消息，不显示批准");
    }
    return {
      mode: "structured",
      canSend: true,
      canApprove: Boolean(permission),
      approvalVisible: Boolean(permission),
      canCancel: Boolean(cancel),
      canResume: Boolean(resume),
      reasons,
    };
  }

  if (read) {
    reasons.push("只有单向输出：可以看，不能发消息也不能批准");
    return {
      mode: "observe",
      canSend: false,
      canApprove: false,
      // 单向通道里即使收到权限请求文本，也无法把决定送回去，所以不显示
      // 批准按钮——显示了按下去也没有效果。
      approvalVisible: false,
      canCancel: Boolean(cancel),
      canResume: Boolean(resume),
      reasons,
    };
  }

  reasons.push("没有对话通道证据：只有最终结果与退出码");
  return {
    mode: "result",
    canSend: false,
    canApprove: false,
    approvalVisible: false,
    canCancel: Boolean(cancel),
    canResume: Boolean(resume),
    reasons,
  };
};

/**
 * 把一个配置与其能力证据登记成一项。
 *
 * `product` 必须由调用方给出：`LaunchConfig` 里没有产品名，从 `candidateId`
 * 拆一个出来是猜的（编号格式不保证含产品名），而猜错会让界面把 OpenCode 的
 * 窗格标成别的产品。
 */
export const entryOf = (
  config: LaunchConfig,
  set: CapabilitySet,
  product: string,
): RuntimeEntry => ({
  configId: set.configId,
  candidateId: config.candidateId,
  product,
  // 版本与 profile 原样保留：证据绑定的是具体配置，不是产品。
  version: config.version,
  profile: config.profile,
  identityHash: config.identityHash,
  transport: config.transport,
  ...(() => {
    const capability = modeOf(set);
    return { mode: capability.mode, capability };
  })(),
});

/**
 * 运行模式注册表。
 *
 * 一次进程一个实例；调度器问它"这个 Assignment 需要的能力，哪些入口能提供"。
 */
export class RuntimeRegistry {
  readonly #entries = new Map<string, RuntimeEntry>();

  /** 登记（或替换）一个入口。同一个 configId 后登记覆盖先登记的。 */
  register(entry: RuntimeEntry): RuntimeEntry {
    this.#entries.set(entry.configId, entry);
    return entry;
  }

  /** 按配置登记；证据的 `configId` 必须与配置一致，否则拒绝。 */
  registerConfig(
    config: LaunchConfig,
    set: CapabilitySet,
    product: string,
  ): RuntimeEntry {
    if (set.configId !== config.id) {
      throw new Error(
        `capability evidence is for ${set.configId}, not for config ${config.id}`,
      );
    }
    return this.register(entryOf(config, set, product));
  }

  get(configId: string): RuntimeEntry | undefined {
    return this.#entries.get(configId);
  }

  list(): RuntimeEntry[] {
    return [...this.#entries.values()];
  }

  /** 撤掉一个入口（例如配置被删除或证据失效）。 */
  forget(configId: string): boolean {
    return this.#entries.delete(configId);
  }

  /**
   * 哪些入口能满足这组要求。
   *
   * 返回按模式强弱排序（structured 优先）：用户更愿意看到能对话的入口，
   * 而不是被降级成只能看结果的。
   */
  candidatesFor(requirements: {
    canSend?: boolean;
    canApprove?: boolean;
    canCancel?: boolean;
    canResume?: boolean;
  }): RuntimeEntry[] {
    const order: Record<RuntimeMode, number> = { structured: 0, observe: 1, result: 2 };
    return this.list()
      .filter((entry) => {
        const capability = entry.capability;
        if (requirements.canSend && !capability.canSend) return false;
        if (requirements.canApprove && !capability.canApprove) return false;
        if (requirements.canCancel && !capability.canCancel) return false;
        if (requirements.canResume && !capability.canResume) return false;
        return true;
      })
      .sort((left, right) => order[left.mode] - order[right.mode]);
  }

  /**
   * 为这组要求挑一个入口。
   *
   * 挑不到时返回 `null` 并给出原因——调度器据此如实报告"没有入口能满足"，
   * 而不是随便挑一个然后把失败推给用户。
   */
  choose(requirements: {
    canSend?: boolean;
    canApprove?: boolean;
    canCancel?: boolean;
    canResume?: boolean;
  }): { entry: RuntimeEntry | null; reason: string } {
    const candidates = this.candidatesFor(requirements);
    if (candidates.length > 0) {
      return { entry: candidates[0]!, reason: `chose ${candidates[0]!.configId} (${candidates[0]!.mode})` };
    }
    const missing = Object.entries(requirements)
      .filter(([, needed]) => needed)
      .map(([name]) => name);
    const known = this.list();
    if (known.length === 0) {
      return { entry: null, reason: "no runtime is registered" };
    }
    return {
      entry: null,
      reason: `no runtime provides ${missing.join(" + ")}; registered: ${known
        .map((entry) => `${entry.configId}=${entry.mode}`)
        .join(", ")}`,
    };
  }
}

/**
 * 把注册项投影成快照里的 `CapabilitySet`。
 *
 * 快照需要的是"这个配置能提供哪些动作"，注册表存的是"哪种模式"。两者从同一
 * 份证据来，所以不该出现注册表说 structured、快照却算出 send 不可用的情况。
 */
export const capabilitySetOf = (entry: RuntimeEntry): CapabilitySet => ({
  configId: entry.configId,
  capabilities: {},
  remainingGaps: entry.capability.reasons,
});
