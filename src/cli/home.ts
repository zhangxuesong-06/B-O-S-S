/** 桌面快捷方式的日常入口：读取上次工作区，显示状态和操作菜单。 */

import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";

import { serviceTransport } from "../frontend/service-transport.js";
import { createService } from "../backend/service.js";
import { EventStream } from "../backend/event-stream.js";
import { FrontendClient, CLI_CLIENT_ID } from "../frontend/client.js";
import {
  decideDelivery,
  formatDeliveryReceipt,
  legacyWatch,
} from "../frontend/cli-shell.js";
import { agentLabel } from "./agents.js";
import { runGoalWizard, runSetup, type WizardPrompt } from "./setup.js";
import { lastWorkspace, loadProjectState } from "./settings.js";

const ask = async (
  rl: ReturnType<typeof createInterface>,
  question: string,
  fallback = "",
): Promise<string> => {
  const answer = (await rl.question(question)).trim();
  return answer || fallback;
};

const latestRun = (state: Awaited<ReturnType<typeof loadProjectState>>) =>
  Object.values(state.runs)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .at(0);

/**
 * 无参数启动：有上次工作区就进主界面，否则进首次运行向导。
 * 主界面保持窗口不关闭，直到用户选择退出。
 */
export async function runHome(): Promise<void> {
  const remembered = await lastWorkspace();
  if (!remembered || !existsSync(remembered)) {
    console.log("");
    console.log("尚未配置工作区，进入首次运行向导…");
    await runSetup();
    return;
  }

  const state = await loadProjectState(remembered);
  if (!state.agent) {
    console.log("");
    console.log(`上次工作区：${state.root}`);
    console.log("尚未选择成员 Agent，进入配置向导…");
    await runSetup({ workspace: state.root });
    return;
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const prompt: WizardPrompt = async (question, fallback) =>
    ask(rl, question, fallback);
  // 菜单本身读项目状态；任务流程与交付一律经前端客户端发命令。
  // 客户端必须先打开（取快照并订阅），否则 send() 会因未绑定项目而拒绝。
  let client = new FrontendClient(
    serviceTransport(createService({ root: state.root, events: new EventStream() })),
    { client: CLI_CLIENT_ID },
  );
  // 当前会话绑定的根：重配成功后换成新根，不依赖最近目录是否写成功。
  let activeRoot = remembered;
  try {
    await client.open();
    for (;;) {
      // 每轮从头读磁盘：向导跑完一次任务后 `project.json` 已被服务写回，
      // 进菜单时读的那份就过期了——任务数、最近运行（以及选项 2 用的
      // `last`）都会停在进入时的旧值。服务自己每条命令都重读状态，这里
      // 与它保持同一份数据。
      const current = await loadProjectState(activeRoot);
      const last = latestRun(current);
      console.log("");
      console.log("==============================================");
      console.log("  B-O-S-S");
      console.log("==============================================");
      console.log(`工作目录：${current.root}`);
      console.log(`成员：${agentLabel(current.agent)}`);
      console.log(`Lead：${agentLabel(current.leadAgent ?? null)}`);
      console.log(`任务：${Object.keys(current.graphs).length} 个`);
      console.log(
        last
          ? `最近运行：${last.runId} · ${last.status}${last.reason ? `（${last.reason}）` : ""}`
          : "最近运行：暂无",
      );
      console.log("");
      console.log("1. 新建任务");
      console.log("2. 查看上次运行");
      console.log("3. 重新配置（扫描 Agent / 更换工作区）");
      console.log("4. 命令行帮助");
      console.log("q. 退出");
      const choice = (await ask(rl, "选择 [1-4/q]：", "q")).toLowerCase();

      if (choice === "q" || choice === "quit") return;
      if (choice === "4") {
        console.log("");
        console.log("常用命令（在安装目录或任意终端）：");
        console.log("  boss.cmd agent list");
        console.log("  boss.cmd agent select <id> --model <model>");
        console.log("  boss.cmd agent select <id> --role lead");
        console.log("  boss.cmd task create --template change-and-verify --goal \"...\"");
        console.log("  boss.cmd task run <graph-id>");
        console.log("  boss.cmd run watch <run-id>");
        console.log("  boss.cmd run deliver <run-id> approve|deny");
        continue;
      }
      if (choice === "2") {
        if (!last) {
          console.log("还没有运行记录。");
          continue;
        }
        const viewed = legacyWatch(await client.reload({ runId: last.runId }));
        console.log("");
        console.log(`运行 ${viewed.runId} · ${viewed.status}`);
        if (viewed.reason) console.log(`原因：${viewed.reason}`);
        if (viewed.view) console.log(viewed.view.lines.join("\n"));
        if (viewed.delivery) {
          console.log(
            `交付：${viewed.delivery.status}，待应用 ${viewed.delivery.pending} 项`,
          );
          if (viewed.delivery.status === "pending") {
            const receipt = await decideDelivery(client, last.runId, prompt);
            if (receipt) {
              for (const line of formatDeliveryReceipt(receipt)) console.log(line);
            }
          }
        }
        continue;
      }
      if (choice === "3") {
        // 重配：目录给当前根作**默认值**（仍可改），只保存不启动任务。
        // 旧实现传固定 `workspace`，等于不让换目录，而且保存后直接冲进首任务。
        // 取消或失败都回到原菜单；只有保存成功才换绑新根的客户端。
        // 提问函数要传下去：两个 readline 抢同一个 stdin 会互相吃掉输入。
        // 传了 `ask` 之后向导不会再自建接口，所以菜单这层也不必先关——
        // 先 close 再把 prompt 递进去，等于递给它一个已关闭的接口。
        const result = await runSetup({
          defaultWorkspace: current.root,
          configureOnly: true,
          ask: prompt,
        });
        if (result.root === null) {
          console.log("回到主菜单（配置未改动）。");
        } else {
          // 取消、保存被拒或新项目打开失败时，原客户端仍能接收下一条命令。
          const next = new FrontendClient(
            serviceTransport(createService({ root: result.root, events: new EventStream() })),
            { client: CLI_CLIENT_ID },
          );
          try {
            await next.open();
          } catch (error) {
            await next.close();
            console.error(`配置已保存，打开目标项目失败，继续使用原工作目录。${String(error)}`);
            continue;
          }
          const previous = client;
          activeRoot = result.root;
          client = next;
          await previous.close();
        }
        continue;
      }

      // 默认按 1 处理：直接输入目标。
      const goal = await prompt(
        "要做什么？（默认：在 hello.txt 写入 Hello，并给出可审阅的差异）",
        "在 hello.txt 写入 Hello，并给出可审阅的差异",
      );
      let template: "single-edit" | "change-and-verify" = "single-edit";
      if (current.leadAgent) {
        const mode = await prompt(
          "执行方式：1 单人修改，2 实现加独立验收（默认 2）：",
          "2",
        );
        template = mode === "1" ? "single-edit" : "change-and-verify";
      }
      await runGoalWizard(client, goal, prompt, false, template);
    }
  } catch (error) {
    console.error("");
    console.error(`启动失败：${error instanceof Error ? error.message : String(error)}`);
    try {
      await ask(rl, "按回车退出…");
    } catch {
      // stdin 已关闭。
    }
  } finally {
    rl.close();
    await client.close();
  }
}
