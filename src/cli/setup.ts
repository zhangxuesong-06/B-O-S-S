/** 首次运行向导（双击入口）。 */

import { mkdir, writeFile } from "node:fs/promises";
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
  legacyWatch,
  startRun,
  type StartRunOutcome,
} from "../frontend/cli-shell.js";
import {
  agentLabel,
  discoverAgents,
  selectAgent,
  summarize,
} from "./agents.js";
import { discoverModels, type ModelProvider } from "./model-catalog.js";
import { loadProjectState, rememberWorkspace, type ProjectState } from "./settings.js";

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

/** 从模型目录中选模型；返回 null 表示用工具默认。 */
const chooseModel = async (
  product: string,
  executable: string,
  prompt: WizardPrompt,
): Promise<string | null> => {
  if (!executable) return null;
  const catalog = await discoverModels({ product, executable });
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
  for (;;) {
    catalog.forEach((provider, index) => {
      console.log(
        `  ${index + 1}. ${provider.name} (${provider.id}) — ${provider.models.length} 个模型`,
      );
    });
    const providerPick = await prompt(
      `选择供应商 [1-${catalog.length}]（0 使用工具默认，m 手动输入）：`,
      "1",
    );
    if (providerPick === "0") return null;
    if (providerPick.toLowerCase() === "m") {
      const manual = await prompt("输入完整模型 ID（可带 #强度）：", "");
      return manual || null;
    }
    const providerIndex =
      Math.min(Math.max(Number(providerPick) || 1, 1), catalog.length) - 1;
    const provider = catalog[providerIndex] as ModelProvider;
    console.log("");
    console.log(`${provider.name} 的模型：`);
    provider.models.forEach((model, index) => {
      const strength =
        model.variants.length > 0
          ? `  强度：${model.variants.join("/")}`
          : model.reasoning.length > 0
            ? `  强度：${model.reasoning.join("/")}`
            : "";
      console.log(`  ${index + 1}. ${model.name}  [${model.id}]${strength}`);
    });
    const modelPick = await prompt(
      `选择模型 [1-${provider.models.length}]（0 返回供应商，m 手动输入）：`,
      "1",
    );
    if (modelPick === "0") continue;
    if (modelPick.toLowerCase() === "m") {
      const manual = await prompt("输入完整模型 ID（可带 #强度）：", "");
      return manual || null;
    }
    const modelIndex =
      Math.min(Math.max(Number(modelPick) || 1, 1), provider.models.length) - 1;
    const model = provider.models[modelIndex]!;
    const variants = model.variants.length > 0 ? model.variants : model.reasoning;
    if (variants.length === 0) return model.id;
    console.log("");
    variants.forEach((variant, index) => {
      console.log(`  ${index + 1}. ${variant}`);
    });
    const defaultVariant = variants.includes("high") ? "high" : variants[0]!;
    const variantPick = await prompt(
      `选择思考强度 [1-${variants.length}]（默认 ${defaultVariant}）：`,
      defaultVariant,
    );
    const variant = variants.includes(variantPick)
      ? variantPick
      : variants[Math.min(Math.max(Number(variantPick) || 1, 1), variants.length) - 1]!;
    return `${model.id}#${variant}`;
  }
};

export interface SetupOptions {
  /** 无人值守：所有提示取默认值，权限与交付自动批准（仅供自动化验收）。 */
  yes?: boolean;
  agentId?: string;
  leadId?: string;
  model?: string | null;
  workspace?: string;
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
  // 正式服务给扁平的 { graphId, revision, state, issues }；过渡桥接给嵌套的
  // { task: {...} }。两种都认，桥接删除后只留前者。
  const result = created.result ?? {};
  const flat = result as { graphId?: unknown; revision?: unknown };
  const nested = result.task as { graphId?: unknown; revision?: unknown } | undefined;
  const graphId = typeof flat.graphId === "string" ? flat.graphId : nested?.graphId;
  const revision = typeof flat.revision === "number" ? flat.revision : nested?.revision;
  if (typeof graphId !== "string" || !graphId || typeof revision !== "number") {
    throw new Error(created.detail ?? "task.create did not return a task");
  }
  const confirmed = await client.send({ type: "task.confirm", graphId, revision });
  if (confirmed.status !== "completed") {
    throw new Error(confirmed.detail ?? "task.confirm was refused");
  }
  console.log(`任务 ${graphId} 已确认，开始运行…`);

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
    // 服务给扁平 { status }；旧的嵌套 { delivery: { status } } 也读。
    const flat = typeof receipt.result?.status === "string" ? receipt.result.status : null;
    const nested = (receipt.result?.delivery as { status?: string } | undefined)?.status;
    console.log(`交付：${flat ?? nested ?? receipt.status}`);
  }
}

export async function runSetup(options: SetupOptions = {}): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("");
    console.log("==============================================");
    console.log("  B-O-S-S 首次运行向导");
    console.log("==============================================");
    console.log("");

    const prompt = async (question: string, fallback: string): Promise<string> =>
      options.yes ? fallback : ask(rl, question, fallback);

    console.log("正在扫描本机 Agent…");
    const candidates = await discoverAgents();
    const entries = candidates
      .filter((candidate) => candidate.kind !== "unknown")
      .map((candidate) => ({ candidate, launchable: summarize(candidate).launchable }));
    const launchable = entries.filter((entry) => entry.launchable);
    if (launchable.length === 0) {
      console.log("没有找到可启动的 Agent。请先安装并登录 OpenCode 或 DeepSeek Harness，再运行本向导。");
      if (!options.yes) await ask(rl, "按回车退出…");
      return;
    }
    printAgents(launchable);
    console.log("");
    const pick = Number(
      await prompt(`选择成员 Agent [1-${launchable.length}]（默认 1）：`, "1"),
    );
    const byId = options.agentId
      ? launchable.find((entry) => entry.candidate.id === options.agentId)
      : undefined;
    const member = byId ?? launchable[Math.min(Math.max(pick, 1), launchable.length) - 1];
    if (!member) return;
    const memberSummary = summarize(member.candidate);
    console.log("");
    console.log("已选成员：");
    console.log(`  产品：${memberSummary.product}${memberSummary.version ? ` ${memberSummary.version}` : ""}`);
    console.log(`  入口：${memberSummary.entry ?? "(无入口)"}`);
    console.log(`  候选：${member.candidate.id}`);
    const model =
      options.model ??
      (await chooseModel(
        member.candidate.product,
        memberSummary.entry ?? "",
        prompt,
      ));

    const workspace = options.workspace
      ? options.workspace
      : await prompt(
          `工作目录（默认 ${path.join(os.homedir(), "Documents", "B-O-S-S Workspace")}）：`,
          path.join(os.homedir(), "Documents", "B-O-S-S Workspace"),
        );
    await mkdir(workspace, { recursive: true });
    const state = await loadProjectState(workspace);
    await rememberWorkspace(workspace);

    const chosenMember = await selectAgent(state, member.candidate.id, {
      candidates,
      model: model || null,
    });
    console.log(`成员：${agentLabel(chosenMember)}`);

    const leads = launchable.filter((entry) => /dsh|deepseek/i.test(entry.candidate.product));
    let leadNote = "未选择只读 Lead（单人体任务不需要）";
    if (options.leadId) {
      const leadEntry = launchable.find((entry) => entry.candidate.id === options.leadId);
      if (leadEntry) {
        await selectAgent(state, leadEntry.candidate.id, { candidates, role: "lead" });
        leadNote = `Lead：${agentLabel(state.leadAgent ?? null)}`;
      }
    } else if (leads.length > 0 && !options.yes) {
      leads.forEach((entry, index) => {
        const summary = summarize(entry.candidate);
        console.log(
          `  L${index + 1}. ${summary.product}` +
            `${summary.version ? ` ${summary.version}` : ""}` +
            ` — ${summary.entry ?? "(无入口)"} [${entry.candidate.id}]`,
        );
      });
      const leadPick = await ask(
        rl,
        "选择只读 Lead（输 0 跳过，默认 1）：",
        "1",
      );
      if (leadPick !== "0") {
        const index = Math.min(Math.max(Number(leadPick) || 1, 1), leads.length) - 1;
        const lead = leads[index];
        if (lead) {
          await selectAgent(state, lead.candidate.id, {
            candidates,
            role: "lead",
          });
          leadNote = `Lead：${agentLabel(state.leadAgent ?? null)}`;
        }
      }
    }
    console.log(leadNote);

    const goal = options.goal
      ? options.goal
      : await prompt(
          "第一个任务要做什么？（默认：在 hello.txt 写入 Hello）",
          "在 hello.txt 写入 Hello，并给出可审阅的差异",
        );
    // 任务流程全部经前端客户端发命令。真后端没有 discover 注入口，`agent.refresh`
    // 会自己再扫一次——结果等价，只是多一次扫描。
    const client = new FrontendClient(
      serviceTransport(createService({ root: workspace, events: new EventStream() })),
      { client: CLI_CLIENT_ID },
    );
    try {
      await client.open();
      await runGoalWizard(client, goal, prompt, options.autoApprove === true);
    } finally {
      await client.close();
    }
    console.log("");
    console.log("完成。以后可以双击桌面「B-O-S-S」快捷方式打开主界面。");
    console.log(`工作目录：${workspace}`);
    if (!options.yes) await ask(rl, "按回车退出…");
  } catch (error) {
    // 双击入口没有父终端可保留输出：出错时先打印原因并停住，避免窗口一闪而过。
    console.error("");
    console.error(`启动失败：${error instanceof Error ? error.message : String(error)}`);
    if (!options.yes) {
      try {
        await ask(rl, "按回车退出…");
      } catch {
        // stdin 已关闭（自动化/管道）：直接退出。
      }
    }
  } finally {
    rl.close();
  }
}