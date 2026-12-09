/** 桌面快捷方式的日常入口：读取上次工作区，显示状态和操作菜单。 */
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { createInProcessBackend } from "../frontend/bridge.js";
import { FrontendClient } from "../frontend/client.js";
import { decideDelivery, legacyWatch } from "../frontend/cli-shell.js";
import { agentLabel } from "./agents.js";
import { runGoalWizard, runSetup } from "./setup.js";
import { lastWorkspace, loadProjectState } from "./settings.js";
const ask = async (rl, question, fallback = "") => {
    const answer = (await rl.question(question)).trim();
    return answer || fallback;
};
const latestRun = (state) => Object.values(state.runs)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .at(0);
/**
 * 无参数启动：有上次工作区就进主界面，否则进首次运行向导。
 * 主界面保持窗口不关闭，直到用户选择退出。
 */
export async function runHome() {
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
    const prompt = async (question, fallback) => ask(rl, question, fallback);
    // 菜单本身读项目状态；任务流程与交付一律经前端客户端发命令。
    // 客户端必须先打开（取快照并订阅），否则 send() 会因未绑定项目而拒绝。
    const client = new FrontendClient(createInProcessBackend({ root: state.root }));
    try {
        await client.open();
        for (;;) {
            const last = latestRun(state);
            console.log("");
            console.log("==============================================");
            console.log("  B-O-S-S");
            console.log("==============================================");
            console.log(`工作目录：${state.root}`);
            console.log(`成员：${agentLabel(state.agent)}`);
            console.log(`Lead：${agentLabel(state.leadAgent ?? null)}`);
            console.log(`任务：${Object.keys(state.graphs).length} 个`);
            console.log(last
                ? `最近运行：${last.runId} · ${last.status}${last.reason ? `（${last.reason}）` : ""}`
                : "最近运行：暂无");
            console.log("");
            console.log("1. 新建任务");
            console.log("2. 查看上次运行");
            console.log("3. 重新配置（扫描 Agent / 更换工作区）");
            console.log("4. 命令行帮助");
            console.log("q. 退出");
            const choice = (await ask(rl, "选择 [1-4/q]：", "q")).toLowerCase();
            if (choice === "q" || choice === "quit")
                return;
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
                if (viewed.reason)
                    console.log(`原因：${viewed.reason}`);
                if (viewed.view)
                    console.log(viewed.view.lines.join("\n"));
                if (viewed.delivery) {
                    console.log(`交付：${viewed.delivery.status}，待应用 ${viewed.delivery.pending} 项`);
                    if (viewed.delivery.status === "pending") {
                        const receipt = await decideDelivery(client, last.runId, prompt);
                        if (receipt) {
                            const delivery = receipt.result?.result?.delivery?.status;
                            console.log(`交付：${delivery ?? receipt.status}`);
                        }
                    }
                }
                continue;
            }
            if (choice === "3") {
                rl.close();
                await client.close();
                await runSetup({ workspace: state.root });
                return;
            }
            // 默认按 1 处理：直接输入目标。
            const goal = await prompt("要做什么？（默认：在 hello.txt 写入 Hello，并给出可审阅的差异）", "在 hello.txt 写入 Hello，并给出可审阅的差异");
            let template = "single-edit";
            if (state.leadAgent) {
                const mode = await prompt("执行方式：1 单人修改，2 实现加独立验收（默认 2）：", "2");
                template = mode === "1" ? "single-edit" : "change-and-verify";
            }
            await runGoalWizard(client, goal, prompt, false, template);
        }
    }
    catch (error) {
        console.error("");
        console.error(`启动失败：${error instanceof Error ? error.message : String(error)}`);
        try {
            await ask(rl, "按回车退出…");
        }
        catch {
            // stdin 已关闭。
        }
    }
    finally {
        rl.close();
        await client.close();
    }
}
//# sourceMappingURL=home.js.map