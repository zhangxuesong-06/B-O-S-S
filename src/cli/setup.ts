/** 首次运行向导（双击入口）。 */

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";

import type { Candidate } from "../core/contracts.js";
import { serviceTransport } from "../frontend/service-transport.js";
import { createService } from "../backend/service.js";
import { EventStream } from "../backend/event-stream.js";
import { FrontendClient, CLI_CLIENT_ID } from "../frontend/client.js";
import {
  createDecisionPrompter,
  decideDelivery,
  formatDeliveryReceipt,
  legacyWatch,
  startRun,
  type StartRunOutcome,
} from "../frontend/cli-shell.js";
import {
  agentLabel,
  discoverAgents,
  summarize,
} from "./agents.js";
import { chooseFromList, createKeyReader, keyPickAvailable, type KeyReader } from "./key-pick.js";
import { discoverModels, type ModelProvider } from "./model-catalog.js";
import { dataDirFor, loadProjectState } from "./settings.js";
import { buildUpdate, describeDraft } from "../ui/draft-confirm.js";

const ask = async (
  rl: ReturnType<typeof createInterface>,
  question: string,
  fallback = "",
): Promise<string> => {
  const answer = (await rl.question(question)).trim();
  return answer || fallback;
};

const printAgents = (agents: Array<{ candidate: Candidate; launchable: boolean }>): void => {
  agents.forEach((entry, index) => {
    const mark = entry.launchable ? "✓" : "·";
    const summary = summarize(entry.candidate);
    console.log(
      `  ${index + 1}. ${mark} ${summary.product}` +
        `${summary.version ? ` ${summary.version}` : ""}` +
        ` — ${summary.entry ?? "(无入口)"} [${entry.candidate.id}]` +
        `${summary.reason ? `（${summary.reason}）` : ""}`,
    );
  });
};

/** 一级选择的结果：选中、取消（返回上一级/用默认）、或要求手输。 */
type PickOutcome<T> =
  | { kind: "value"; value: T }
  | { kind: "cancel" }
  | { kind: "manual" };

/**
 * 一级选择：有按键读取器就按键选，否则走原来的数字输入。
 *
 * 两条路径的语义必须一致——`"0"` 是取消、`"m"` 是手输完整模型 ID。按键路径没有
 * `"m"`（它要的是一次按键、不是文本），所以 `m` 只在数字路径可用。
 *
 * `acceptsNames`：这一级的取值除了序号还可以直接写值本身（强度级的变体名）。
 * 不开这个开关时，非数字输入会被当成序号夹到范围内——那是"悄悄给了一个用户
 * 没选的值"。
 */
const pick = async <T>(
  keys: KeyReader | undefined,
  prompt: WizardPrompt,
  options: {
    title: string;
    items: string[];
    values: T[];
    question: string;
    fallback: string;
    /** 取值可直接写值本身（强度级的变体名）。 */
    acceptsNames?: boolean;
  },
): Promise<PickOutcome<T>> => {
  if (keys) {
    const picked = await chooseFromList(keys, {
      title: options.title,
      items: options.items,
      values: options.values,
      hint: "单键选择 / 方向键 + 回车 / Ctrl+C 取消",
    });
    return picked.index < 0
      ? { kind: "cancel" }
      : { kind: "value", value: picked.value as T };
  }
  options.items.forEach((text, index) => {
    console.log(`  ${index + 1}. ${text}`);
  });
  const answer = await prompt(options.question, options.fallback);
  if (answer === "0") return { kind: "cancel" };
  if (answer.toLowerCase() === "m") return { kind: "manual" };
  if (options.acceptsNames && options.values.includes(answer as T)) {
    return { kind: "value", value: answer as T };
  }
  const index = Math.min(
    Math.max(Number(answer) || 1, 1),
    options.items.length,
  ) - 1;
  return { kind: "value", value: options.values[index] as T };
};

/** 手输完整模型 ID；回车即用工具默认。 */
const manualModel = async (prompt: WizardPrompt): Promise<string | null> => {
  const manual = await prompt("输入完整模型 ID（可带 #强度）：", "");
  return manual || null;
};

/**
 * 从模型目录中选模型；返回 null 表示用工具默认。
 *
 * `keys` 给出时，供应商 / 模型 / 强度三级都改成**按键直接选**（单键数字立即
 * 选中，方向键 + 回车确认，Ctrl+C 取消）；没有 `keys`（非 TTY、`--yes`、测试
 * 注入的 prompt）时仍走原来的"输入数字再回车"。
 *
 * 按键路径不做的事：手输模型 ID（`m`）只在数字路径里可用——它要的是一行文本，
 * 不是一次按键。
 */
const chooseModel = async (
  product: string,
  executable: string,
  prompt: WizardPrompt,
  /** 按键读取器工厂；目录确认非空后才调用——目录为空要走 `prompt` 读文本，raw mode 下那会坏。 */
  makeKeys?: () => KeyReader,
): Promise<string | null> => {
  if (!executable) return null;
  const catalog = await discoverModels({ product, executable });
  return chooseFromCatalog(product, catalog, prompt, makeKeys);
};

/**
 * 在已知目录里选模型。
 *
 * 与 `chooseModel` 分开是为了可测：目录发现要跑真实进程（`opencode models`），
 * 而三级选择的语义（`0` 取消、`m` 手输、强度可输变体名）不该依赖本机装了什么。
 */
export const chooseFromCatalog = async (
  product: string,
  catalog: ModelProvider[],
  prompt: WizardPrompt,
  makeKeys?: () => KeyReader,
): Promise<string | null> => {
  if (catalog.length === 0) {
    console.log("");
    console.log("该 Agent 未提供可枚举的模型列表。");
    const manual = await prompt(
      "输入完整模型 ID（直接回车使用工具默认）：",
      "",
    );
    return manual || null;
  }
  console.log("");
  console.log(`${product} 可用模型（来自工具自身配置）：`);
  // 目录确认非空才建读取器：raw mode 下 `prompt` 读不了一行文本。
  const keys = makeKeys?.();
  try {
    for (;;) {
      const provider = await pick(
        keys,
        prompt,
        {
          title: "选择供应商",
          items: catalog.map(
            (entry) => `${entry.name} (${entry.id}) — ${entry.models.length} 个模型`,
          ),
          values: catalog,
          question: `选择供应商 [1-${catalog.length}]（0 使用工具默认，m 手动输入）：`,
          fallback: "1",
        },
      );
      // 供应商级取消 = 用工具默认。
      if (provider.kind === "cancel") return null;
      if (provider.kind === "manual") return manualModel(prompt);
      const chosenProvider = provider.value;
      console.log("");
      console.log(`${chosenProvider.name} 的模型：`);
      const model = await pick(
        keys,
        prompt,
        {
          title: `${chosenProvider.name} 的模型`,
          items: chosenProvider.models.map((entry) => {
            const strength =
              entry.variants.length > 0
                ? `  强度：${entry.variants.join("/")}`
                : entry.reasoning.length > 0
                  ? `  强度：${entry.reasoning.join("/")}`
                  : "";
            return `${entry.name}  [${entry.id}]${strength}`;
          }),
          values: chosenProvider.models,
          question: `选择模型 [1-${chosenProvider.models.length}]（0 返回供应商，m 手动输入）：`,
          fallback: "1",
        },
      );
      // 模型级取消 = 回到供应商；手输 = 直接采用。
      if (model.kind === "cancel") continue;
      if (model.kind === "manual") return manualModel(prompt);
      const chosenModel = model.value;
      const variants =
        chosenModel.variants.length > 0 ? chosenModel.variants : chosenModel.reasoning;
      if (variants.length === 0) return chosenModel.id;
      const defaultVariant = variants.includes("high") ? "high" : variants[0]!;
      const chosen = await pick(
        keys,
        prompt,
        {
          title: "选择思考强度",
          items: variants,
          values: variants,
          question: `选择思考强度 [1-${variants.length}]（默认 ${defaultVariant}）：`,
          fallback: defaultVariant,
          // 原来允许直接输入变体名（`variants.includes(variantPick)`），不能退化成
          // "必须输序号"——非数字输入被当序号夹到范围内，等于悄悄给了用户没选的值。
          acceptsNames: true,
        },
      );
      // 强度级没有"返回上一级"：取消即用默认强度。
      if (chosen.kind === "cancel") return `${chosenModel.id}#${defaultVariant}`;
      if (chosen.kind === "manual") {
        const answer = await prompt(
          `选择思考强度 [1-${variants.length}]（默认 ${defaultVariant}）：`,
          defaultVariant,
        );
        const variant = variants.includes(answer)
          ? answer
          : variants[Math.min(Math.max(Number(answer) || 1, 1), variants.length) - 1]!;
        return `${chosenModel.id}#${variant}`;
      }
      return `${chosenModel.id}#${chosen.value}`;
    }
  } finally {
    // 必须归还 raw mode：残留会让后面的 `prompt` 读不到输入。
    keys?.close();
  }
};

export interface SetupOptions {
  /** 无人值守：所有提示取默认值，权限与交付自动批准（仅供自动化验收）。 */
  yes?: boolean;
  agentId?: string;
  leadId?: string;
  model?: string | null;
  workspace?: string;
  /**
   * 目录提示的默认值；仍可改。
   *
   * 与 `workspace` 的区别：`workspace` 是固定参数（跳过问目录），这个只是
   * 默认值。重配时传当前根目录，用户改成另一个目录就是换项目。
   */
  defaultWorkspace?: string;
  /** 只保存配置，不启动首个任务。 */
  configureOnly?: boolean;
  /**
   * 候选来源（测试注入）；缺省时扫描本机。
   *
   * 向导的逻辑（取消、换目录、Lead 三选一）不该依赖本机装了什么——扫描是
   * 另一条已单独验收的路径。
   */
  candidates?: Candidate[];
  /** 模型目录来源（测试注入）；缺省时问工具自身。 */
  models?: ModelProvider[];
  /**
   * 提问函数（测试注入）；缺省时用自己的 readline。
   *
   * 向导的分支（取消、换目录、Lead 三选一）要能脱离终端验证。
   */
  ask?: WizardPrompt;
  goal?: string;
  autoApprove?: boolean;
}

export type WizardPrompt = (question: string, fallback: string) => Promise<string>;

/**
 * 从一句目标创建、确认、运行并交付；向导和主界面共用。
 *
 * 全程只经前端客户端发命令：建图、确认、启动、逐个决定、交付。运行中冒出的
 * 请求由 `createDecisionPrompter` 逐个问一次；交付前重新取快照，看后端给出的
 * 交付状态再决定是否写回。
 */
export async function runGoalWizard(
  client: FrontendClient,
  goal: string,
  prompt: WizardPrompt,
  autoApprove = false,
  template: "single-edit" | "change-and-verify" = "single-edit",
): Promise<void> {
  console.log("");
  console.log("创建任务…");
  const created = await client.send({ type: "task.create", template, goal });
  // 服务与过渡桥接现在都给嵌套的 { task: {...} }（服务由 c308e9a 对齐）。
  // 服务一度给扁平、回执里没有 task 这一层，向导会在发 task.confirm 之前退出。
  const task = (created.result ?? {}).task as
    | { graphId?: unknown; revision?: unknown }
    | undefined;
  const graphId = task?.graphId;
  const revision = task?.revision;
  if (typeof graphId !== "string" || !graphId || typeof revision !== "number") {
    throw new Error(created.detail ?? "task.create did not return a task");
  }

  // 确认页：把草案摊开给人看，旧向导是创建后立刻确认并启动——用户看到的图
  // 只是通知，不是可审阅的草案。多节点待确认、含澄清或有阻塞项时必须拍板；
  // 明确的小修改且后端判定可直接开始时保留短路径。
  const previewTask = task as { preview?: { requiresConfirmation?: boolean } };
  const hintNeedsConfirm = previewTask.preview?.requiresConfirmation === true;
  if (!autoApprove && hintNeedsConfirm) {
    // 修订循环：每次调整由后端生成新版本，重新取图再显示；确认用**刚显示的**
    // 版本。用户看到的草案与确认的图必须一致。
    let confirmedRevision = revision;
    for (let round = 0; round < 8; round += 1) {
      const snapshot = await client.reload({ graphId });
      const draft = describeDraft(snapshot, graphId);
      console.log("");
      for (const line of draft.lines) console.log(line);
      // 拿到的图不是刚生成的那张：不能确认，旧运行可能让旧图顶替草案。
      if (draft.graphId !== graphId) {
        throw new Error(`任务图对不上：要的是 ${graphId}，拿到的是 ${draft.graphId}`);
      }
      if (draft.blockers.length > 0) {
        console.log("");
        console.log("有阻塞项，请先补配 Agent、改目标或调整范围后再确认。");
        return;
      }
      if (draft.clarifications.length > 0) {
        console.log("");
        console.log("需要先回答上面的问题；本向导暂不支持在确认页内回答。");
        return;
      }

      const answer = (
        await prompt("确认这张任务图并开始？[y=确认 / a=调整 / N=取消]：", "n")
      ).trim();

      if (/^y(es)?$/i.test(answer)) {
        confirmedRevision = draft.revision;
        break;
      }
      if (!/^a(djust)?$/i.test(answer)) {
        console.log("已取消：任务图保留为草案，没有启动运行。");
        return;
      }

      // 调整：改目标或改分工，由后端生成新版本。
      const what = (
        await prompt("调整什么？[1=改目标 / 2=改分工 / N=返回]：", "n")
      ).trim();
      let update: ReturnType<typeof buildUpdate> | null = null;
      if (what === "1") {
        const goalText = (await prompt("新的目标：", goal)).trim();
        if (goalText) update = buildUpdate(draft, { kind: "goal", goal: goalText });
      } else if (what === "2") {
        const mode = (
          await prompt("分工方式？[1=自动 / 2=必须委派 / 3=仅 Lead]：", "1")
        ).trim();
        const delegation =
          mode === "2" ? "required" : mode === "3" ? "lead-only" : "auto";
        update = buildUpdate(draft, { kind: "delegation", delegation });
      }
      if (!update) {
        console.log("没有改动：继续显示当前草案。");
        continue;
      }

      const updated = await client.send(update);
      if (updated.status !== "completed") {
        // 修订被拒（版本过期、分工与独立复核冲突等）：如实说原因，草案原样保留。
        console.log(`调整未被接受：${updated.detail ?? updated.status}`);
        continue;
      }
      console.log("已生成新版本，请重新审阅。");
    }

    const confirmed = await client.send({
      type: "task.confirm",
      graphId,
      revision: confirmedRevision,
    });
    if (confirmed.status !== "completed") {
      throw new Error(confirmed.detail ?? "task.confirm was refused");
    }
    console.log(`任务 ${graphId} 已确认，开始运行…`);
  } else {
    const confirmed = await client.send({ type: "task.confirm", graphId, revision });
    if (confirmed.status !== "completed") {
      throw new Error(confirmed.detail ?? "task.confirm was refused");
    }
    console.log(`任务 ${graphId} 已确认，开始运行…`);
  }

  const prompter = createDecisionPrompter(client, prompt, autoApprove);
  // 运行中的请求：命令执行期间到达的事件先处理，再由提示器逐个问。
  // 等启动命令真正送出之后再订阅，否则请求会在 run.start 之前就被决定。
  const asking: { off: (() => void) | null } = { off: null };
  let outcome: StartRunOutcome;
  try {
    outcome = await startRun(
      client,
      { type: "run.start", graphId, baseFrom: null, awaitDecisions: prompter.awaitDecisions },
      (started) => {
        console.log(`运行 ${started.runId} 已启动`);
        if (!asking.off) asking.off = client.onChange(() => void prompter.drain());
      },
    );
  } finally {
    asking.off?.();
  }
  // 回执到手时最后一批请求可能还没问完。
  await prompter.drain();

  console.log("");
  console.log(`运行结束：${outcome.status}${outcome.reason ? `（${outcome.reason}）` : ""}`);
  const snapshot = await client.reload({ runId: outcome.runId });
  const watched = legacyWatch(snapshot);
  if (watched.view) {
    console.log("");
    console.log(watched.view.lines.join(String.fromCharCode(10)));
  }
  const receipt = await decideDelivery(client, outcome.runId, prompt, autoApprove);
  if (receipt) {
    for (const line of formatDeliveryReceipt(receipt)) console.log(line);
  }
}

/**
 * 向导的结果。`root` 为 null 表示**没有保存任何东西**（取消、认不出的输入、
 * 没有可启动的 Agent）。
 *
 * 取消必须发生在任何写入之前：边选边写的话，取消会留下半套配置（B 的目录
 * 已记住、成员已改，Lead 还没选），用户以为取消了却已经换了项目。
 */
export interface SetupResult {
  /** 保存成功后的项目根；没有保存时为 null。 */
  root: string | null;
  /** 最近目录是否更新成功。 */
  remembered: boolean;
}

/** 没有保存任何东西时的返回值。 */
const NONE: SetupResult = { root: null, remembered: false };

export async function runSetup(options: SetupOptions = {}): Promise<SetupResult> {
  let client: FrontendClient | undefined;
  let saved: SetupResult | undefined;
  const rl = options.ask ? null : createInterface({ input: process.stdin, output: process.stdout });
  // 注入的提问函数直接用；否则走自己的 readline。
  const askUser: WizardPrompt = async (question, fallback) => {
    if (options.ask) return options.ask(question, fallback);
    if (options.yes) return fallback;
    return ask(rl as ReturnType<typeof createInterface>, question, fallback);
  };
  try {
    console.log("");
    console.log(
      options.configureOnly
        ? "  B-O-S-S 重新配置"
        : "  B-O-S-S 首次运行向导",
    );
    console.log("==============================================");
    console.log("");

    const prompt = askUser;

    console.log("正在扫描本机 Agent…");
    const candidates = options.candidates ?? (await discoverAgents());
    const entries = candidates
      .filter((candidate) => candidate.kind !== "unknown")
      .map((candidate) => ({ candidate, launchable: summarize(candidate).launchable }));
    const launchable = entries.filter((entry) => entry.launchable);
    if (launchable.length === 0) {
      console.log("没有找到可启动的 Agent。请先安装并登录 OpenCode 或 DeepSeek Harness，再运行本向导。");
      if (!options.yes) await askUser("按回车退出…", "");
      return NONE;
    }

    // ── 收集阶段：只读不写 ────────────────────────────────────────────
    // 目录先问：重配要能换目录，而旧实现把当前根当固定参数传进来，等于不让换。
    const defaultWorkspace =
      options.defaultWorkspace ??
      options.workspace ??
      path.join(os.homedir(), "Documents", "B-O-S-S Workspace");
    const workspace = options.workspace
      ? options.workspace
      : await prompt(`工作目录（默认 ${defaultWorkspace}）：`, defaultWorkspace);
    // 空白输入不等于换目录：空串会让 mkdir 落到当前目录，记住的也是当前目录。
    if (!workspace.trim()) {
      console.log("目录为空，已取消：没有改动任何配置。");
      return NONE;
    }
    const root = path.resolve(workspace);

    // loadProjectState 会为新目录建档。只预览已有项目，用户取消时不留下空项目。
    const target = existsSync(path.join(dataDirFor(root), "project.json"))
      ? await loadProjectState(root)
      : undefined;

    printAgents(launchable);
    console.log("");
    const pickAnswer = await prompt(
      `选择成员 Agent [1-${launchable.length}]（0 取消，默认 1）：`,
      "1",
    );
    // 取消要发生在任何写入之前。
    if (pickAnswer.trim() === "0") {
      console.log("已取消：没有改动任何配置。");
      return NONE;
    }
    const member = options.agentId !== undefined
      ? launchable.find((entry) => entry.candidate.id === options.agentId)
      : launchable[Number(pickAnswer) - 1];
    if (!member) {
      console.log(`找不到可用的成员「${options.agentId ?? pickAnswer}」，配置未改动。`);
      return NONE;
    }
    const memberSummary = summarize(member.candidate);
    console.log("");
    console.log("已选成员：");
    console.log(`  产品：${memberSummary.product}${memberSummary.version ? ` ${memberSummary.version}` : ""}`);
    console.log(`  入口：${memberSummary.entry ?? "(无入口)"}`);
    console.log(`  候选：${member.candidate.id}`);
    const model =
      options.model ??
      (options.models
        ? await chooseFromCatalog(member.candidate.product, options.models, prompt)
        : await chooseModel(
            member.candidate.product,
            memberSummary.entry ?? "",
            prompt,
            // 只有真实 TTY 且非 `--yes` 才按键选择；其余情况一律走数字输入，
            // 否则会打穿无人值守与既有测试。工厂延迟到目录确认非空才调用。
            keyPickAvailable({ input: process.stdin, yes: options.yes })
              ? () => createKeyReader(process.stdin)
              : undefined,
          ));

    // Lead 三选一：沿用目标项目原值 / 解除绑定 / 另选。
    // 旧实现的 "0 跳过" 落在 `undefined` 分支上，而 `selectAgent` 从不清空，
    // 所以选 0 之后旧 Lead 还在——用户以为解除了。
    let lead: { candidate: Candidate; model: string | null } | null | undefined;
    if (options.leadId !== undefined) {
      const leadEntry = launchable.find((entry) => entry.candidate.id === options.leadId);
      if (!leadEntry) {
        console.log(`找不到可用的 Lead「${options.leadId}」，配置未改动。`);
        return NONE;
      }
      lead = { candidate: leadEntry.candidate, model: null };
    } else if (options.yes) {
      lead = undefined;
    } else {
      const leads = launchable.filter((entry) => /dsh|deepseek/i.test(entry.candidate.product));
      const current = target?.leadAgent ?? null;
      console.log("");
      console.log(`目标项目当前 Lead：${agentLabel(current)}`);
      console.log("  0. 沿用目标项目当前设置");
      console.log("  1. 解除绑定（不配只读 Lead）");
      leads.forEach((entry, index) => {
        const summary = summarize(entry.candidate);
        console.log(
          `  L${index + 1}. ${summary.product}` +
            `${summary.version ? ` ${summary.version}` : ""}` +
            ` — ${summary.entry ?? "(无入口)"} [${entry.candidate.id}]`,
        );
      });
      const leadPick = await askUser(
        "选择只读 Lead（0 沿用，1 解除，Lx 另选；默认 0）：",
        "0",
      );
      if (leadPick === "0") lead = undefined;
      else if (leadPick === "1") lead = null;
      else if (/^l\d+$/i.test(leadPick)) {
        const index = Number(leadPick.slice(1)) - 1;
        const chosen = leads[index];
        // 认不出的编号不猜：既不能当成沿用（用户想换），也不能当成解除。
        if (!chosen) {
          console.log(`无法识别 Lead 编号「${leadPick}」：没有改动任何配置。`);
          return NONE;
        }
        lead = { candidate: chosen.candidate, model: null };
      } else {
        console.log(`无法识别「${leadPick}」：没有改动任何配置。`);
        return NONE;
      }
    }

    // ── 落盘阶段 ──────────────────────────────────────────────────────
    await mkdir(root, { recursive: true });
    // 在目标项目提交一条命令，两个选择都通过后由服务保存并更新最近目录。
    // 正式运行时服务重新核实候选，测试提供与展示阶段相同的发现结果。
    if (!options.candidates) console.log("正在核实所选 Agent 并保存配置…");
    client = new FrontendClient(
      serviceTransport(createService({
        root,
        events: new EventStream(),
        ...(options.candidates ? { discoverCandidates: async () => candidates } : {}),
      })),
      { client: CLI_CLIENT_ID },
    );
    const opened = await client.open();
    const receipt = await client.send({
      type: "project.configure",
      member: { candidateId: member.candidate.id, model: model || null },
      ...(lead === undefined ? {} : {
        lead: lead === null ? null : { candidateId: lead.candidate.id, model: lead.model },
      }),
    });
    if (receipt.status !== "completed") {
      throw new Error(receipt.detail ?? `配置保存失败（${receipt.status}）`);
    }
    const result = receipt.result;
    if (!result || result.projectId !== opened.project.projectId || result.root !== root ||
        typeof result.remembered !== "boolean") {
      throw new Error("无法核实保存回执，请重新打开目标项目检查配置。");
    }
    const remembered = result.remembered;
    saved = { root, remembered };
    const state = await loadProjectState(root);
    console.log(`成员：${agentLabel(state.agent)}`);
    console.log(lead === null ? "Lead：已解除绑定" : `Lead：${agentLabel(state.leadAgent)}`);
    if (!remembered) {
      console.log("项目已保存，但最近目录没有更新。下次启动请核对工作目录。" +
        (result.rememberedError ? ` 原因：${result.rememberedError}` : ""));
    }

    // 只保存不启动任务：重配不该被强推进首任务。
    if (options.configureOnly) {
      console.log("");
      console.log(`配置已保存。工作目录：${root}`);
      return { root, remembered };
    }

    const goal = options.goal
      ? options.goal
      : await prompt(
          "第一个任务要做什么？（默认：在 hello.txt 写入 Hello）",
          "在 hello.txt 写入 Hello，并给出可审阅的差异",
        );
    await runGoalWizard(client, goal, prompt, options.autoApprove === true);
    console.log("");
    console.log("完成。以后可以双击桌面「B-O-S-S」快捷方式打开主界面。");
    console.log(`工作目录：${root}`);
    if (!options.yes) await askUser("按回车退出…", "");
    return { root, remembered };
  } catch (error) {
    // 双击入口没有父终端可保留输出：出错时先打印原因并停住，避免窗口一闪而过。
    console.error("");
    console.error(`启动失败：${error instanceof Error ? error.message : String(error)}`);
    if (!options.yes) {
      try {
        await askUser("按回车退出…", "");
      } catch {
        // stdin 已关闭（自动化/管道）：直接退出。
      }
    }
    // 首任务失败不撤销此前已经完成的项目配置。
    return saved ?? NONE;
  } finally {
    rl?.close();
    await client?.close();
  }
}
