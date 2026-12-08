#!/usr/bin/env node
/** 开发 CLI 入口（T14）。 */
import { composeProject } from "../app/compose.js";
import { renderSettings } from "../ui/settings.js";
import { agentLabel, discoverAgents, listAgents, selectAgent } from "./agents.js";
import { addManualAgent, importPreferences, writePreferences, } from "./preferences.js";
import { runHome } from "./home.js";
import { watchTui } from "./watch-tui.js";
import { runSetup } from "./setup.js";
import { initWorkspace } from "./workspace.js";
import { auditReleasePackage } from "./release.js";
import { answerRun, confirmTask, createTask, decideRun, deliverRun, runTask, showTask, validateTask, watchRun, } from "./tasks.js";
const raw = process.argv.slice(2);
const json = raw.includes("--json");
const args = raw.filter((arg) => arg !== "--json");
const cwd = process.cwd();
const option = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
};
const emit = (value, human = []) => {
    if (json)
        process.stdout.write(`${JSON.stringify(value)}\n`);
    else
        process.stdout.write(`${human.length > 0 ? human.join("\n") : JSON.stringify(value, null, 2)}\n`);
};
const fail = (error) => {
    const message = error instanceof Error ? error.message : String(error);
    if (json)
        process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`);
    else
        process.stderr.write(`error: ${message}\n`);
    process.exit(1);
};
async function main() {
    const [group, command, ...rest] = args;
    // 发布出口只读验收表与 ZIP，不初始化项目状态。
    if (group === "release" && command === "audit") {
        const acceptance = option("--acceptance") ?? rest[0];
        if (!acceptance) {
            throw new Error("release audit requires --acceptance <file>");
        }
        const result = await auditReleasePackage({
            acceptance,
            zip: option("--zip"),
            out: option("--out"),
        });
        const { report } = result;
        emit({ ok: report.conclusion === "ready", ...result }, [
            `build ${report.buildHash || "(missing)"} version ${report.version} signed=${report.signed}`,
            `conclusion ${report.conclusion}; blockers ${report.blockers.length}`,
            ...report.blockers.map((line) => `  - ${line}`),
            `report ${result.reportPath}`,
        ]);
        if (report.conclusion !== "ready")
            process.exitCode = 1;
        return;
    }
    // 无参数启动：首次进向导，之后进主界面（桌面快捷方式走这里）。
    if (!group && !json) {
        await runHome();
        return;
    }
    if (group === "setup") {
        await runSetup({
            yes: raw.includes("--yes"),
            agentId: option("--agent") ?? undefined,
            leadId: option("--lead") ?? undefined,
            model: option("--model") ?? null,
            workspace: option("--workspace") ?? undefined,
            goal: option("--goal") ?? undefined,
            autoApprove: raw.includes("--approve"),
        });
        return;
    }
    const { state, daemonCount } = await composeProject(cwd);
    if (!group || group === "help" || group === "--help") {
        emit({
            ok: true,
            commands: [
                "setup [--yes] [--agent <id>] [--lead <id>] [--model <m>] [--workspace <dir>] [--goal <text>]",
                "workspace init [--root <dir>] --branch <name> [--include a,b] --yes",
                "agent list",
                "agent select <candidate-id> [--model <model>] [--role member|lead]",
                "agent add --path <exe> [--product <name>] [--model <model>] [--role member|lead]",
                "preferences export --out <file>",
                "preferences import <file>",
                "task create --template single-edit --goal <text>",
                "task show <graph-id>",
                "task validate <graph-id>",
                "task confirm <graph-id>",
                "task run <graph-id> [--base-from <run-id>]",
                "run watch <run-id> [--tui]",
                "run decide <run-id> approve|deny",
                "run answer <run-id> --text <answer>",
                "run deliver <run-id> approve|deny [--only path]",
                "release audit --acceptance <file> [--zip <package.zip>]",
                "settings show",
            ],
        }, [
            "boss setup（首次运行向导）",
            "boss workspace init --branch main --include a.txt --yes",
            "boss agent list / select <id>",
            "boss agent add --path <exe>",
            "boss preferences export/import",
            "boss task create/show/validate/confirm/run",
            "boss run watch/decide/answer <run-id>",
            "boss run deliver <run-id> approve|deny",
            "boss release audit --acceptance <file> [--zip <package.zip>]",
        ]);
        return;
    }
    if (group === "workspace" && command === "init") {
        const result = await initWorkspace({
            root: option("--root") ?? cwd,
            branch: option("--branch") ?? "main",
            include: (option("--include") ?? "")
                .split(",")
                .map((p) => p.trim())
                .filter(Boolean),
            approve: raw.includes("--yes"),
        });
        emit({ ok: true, result }, [
            `initialized ${result.root} on ${result.branch}`,
            `git ${result.git.source} ${result.git.version ?? ""}`.trim(),
            `commit ${result.commit || "(none)"} files ${result.included.join(", ") || "0"}`,
        ]);
        return;
    }
    if (group === "agent" && command === "list") {
        const result = await listAgents();
        emit({ ok: true, ...result }, [
            `找到 ${result.agents.length} 个 Agent（候选 ${result.candidates} 个）`,
            ...result.agents.map((agent) => `${agent.launchable ? "✓" : "·"} ${agent.product}  ${agent.version ?? "版本未报告"}  ${agent.entry ?? "(无入口)"}${agent.reason ? `  — ${agent.reason}` : ""}`),
            "",
            "用 `boss agent select <candidate-id>` 选定后即可 task run",
        ]);
        return;
    }
    if (group === "agent" && command === "select") {
        const candidateId = rest[0];
        if (!candidateId)
            throw new Error("agent select requires a candidate-id");
        const agent = await selectAgent(state, candidateId, {
            model: option("--model") ?? null,
            role: option("--role") === "lead" ? "lead" : "member",
        });
        emit({ ok: true, agent }, [
            `已选择：${agentLabel(agent)}`,
            `启动：${agent.executable} ${agent.argv.join(" ")}`,
        ]);
        return;
    }
    if (group === "agent" && command === "add") {
        const executable = option("--path");
        if (!executable)
            throw new Error("agent add requires --path <exe>");
        const agent = await addManualAgent(state, {
            executable,
            product: option("--product") ?? null,
            model: option("--model") ?? null,
            role: option("--role") === "lead" ? "lead" : "member",
        });
        emit({ ok: true, agent }, [`已补录：${agentLabel(agent)}`]);
        return;
    }
    if (group === "preferences" && command === "export") {
        const out = option("--out");
        if (!out)
            throw new Error("preferences export requires --out <file>");
        const file = await writePreferences(state, out);
        emit({ ok: true, file }, [`已导出偏好：${file}（不含凭据与授权）`]);
        return;
    }
    if (group === "preferences" && command === "import") {
        const file = rest[0];
        if (!file)
            throw new Error("preferences import requires <file>");
        const candidates = await discoverAgents();
        const result = await importPreferences(state, file, candidates);
        emit({ ok: true, ...result }, [
            `已导入偏好；重新绑定 ${result.bindings.length} 项，应用 ${result.applied.length} 项`,
            ...result.bindings.map((binding) => `${binding.status} ${binding.product}${binding.reasons.length ? ` — ${binding.reasons.join(",")}` : ""}`),
            `未随偏好导入：${result.restored.discarded.join("、")}`,
        ]);
        return;
    }
    if (group === "agent" && command === "show") {
        emit({ ok: true, agent: state.agent ?? null }, [agentLabel(state.agent)]);
        return;
    }
    if (group === "settings" && command === "show") {
        emit({ ok: true, settings: state.settings, projectId: state.projectId }, renderSettings(state.settings));
        return;
    }
    if (group === "task" && command === "create") {
        const template = (option("--template") ?? "single-edit");
        const goal = option("--goal") ?? "完成一个单节点任务";
        const task = await createTask(state, template, goal);
        emit({ ok: true, task, daemonCount }, [`task ${task.graphId} revision ${task.revision} state ${task.state}`]);
        return;
    }
    if (group === "task" && command === "show") {
        const graphId = rest[0];
        if (!graphId)
            throw new Error("task show requires a graph-id");
        emit({ ok: true, task: showTask(state, graphId), daemonCount });
        return;
    }
    if (group === "task" && command === "validate") {
        const graphId = rest[0];
        if (!graphId)
            throw new Error("task validate requires a graph-id");
        const issues = validateTask(state, graphId);
        emit({ ok: issues.every((issue) => issue.severity !== "error"), issues });
        return;
    }
    if (group === "task" && command === "confirm") {
        const graphId = rest[0];
        if (!graphId)
            throw new Error("task confirm requires a graph-id");
        const plan = await confirmTask(state, graphId);
        emit({ ok: true, plan, daemonCount });
        return;
    }
    if (group === "task" && command === "run") {
        const graphId = rest[0];
        if (!graphId)
            throw new Error("task run requires a graph-id");
        let emitted = false;
        const run = await runTask(state, graphId, {
            ...(option("--base-from") ? { baseFrom: option("--base-from") } : {}),
            onStarted: (started) => {
                emitted = true;
                emit({ ok: true, run: started }, [
                    `run ${started.runId} started; ${started.pendingRequests.length} pending request(s)`,
                ]);
            },
        });
        if (!emitted) {
            emit({ ok: true, run }, [
                `run ${run.runId} started; ${run.pendingRequests.length} pending request(s)`,
            ]);
        }
        else if (run.status !== "awaiting_user") {
            // 真实会话在 onStarted 之后才结束；把最终状态再报一行，
            // 否则用户只看到 "running"。合成的待答路径保持单行输出。
            emit({ ok: run.status === "completed", final: true, run }, [
                `run ${run.runId} ${run.status}${run.reason ? `: ${run.reason}` : ""}`,
            ]);
        }
        if (run.status === "failed" || run.status === "blocked") {
            throw new Error(run.reason ?? `run ${run.runId} ${run.status}`);
        }
        return;
    }
    if (group === "run" && command === "decide") {
        const runId = rest[0];
        const decision = rest[1];
        if (!runId || (decision !== "approve" && decision !== "deny")) {
            throw new Error("run decide requires <run-id> approve|deny");
        }
        emit({ ok: true, result: await decideRun(state, runId, decision) });
        return;
    }
    if (group === "run" && command === "answer") {
        const runId = rest[0];
        const text = option("--text") ?? rest.slice(1).join(" ");
        if (!runId || !text) {
            throw new Error("run answer requires <run-id> --text <answer>");
        }
        emit({ ok: true, result: await answerRun(state, runId, text) });
        return;
    }
    if (group === "run" && command === "watch") {
        const runId = rest[0];
        if (!runId)
            throw new Error("run watch requires a run-id");
        if (raw.includes("--tui") && state.runs[runId]?.viewPath) {
            await watchTui(state.runs[runId].viewPath);
            return;
        }
        const run = await watchRun(state, runId);
        emit({ ok: true, run }, [
            `run ${run.runId}; pending ${run.pendingRequests.length}`,
            ...(run.reason ? [`reason: ${run.reason}`] : []),
            ...(run.view ? [""].concat(run.view.lines) : []),
        ]);
        return;
    }
    if (group === "run" && command === "deliver") {
        const runId = rest[0];
        const decision = rest[1];
        if (!runId || (decision !== "approve" && decision !== "deny")) {
            throw new Error("run deliver requires <run-id> approve|deny");
        }
        const only = option("--only");
        const result = await deliverRun(state, runId, {
            decision,
            ...(only ? { selectedPaths: only.split(",").map((p) => p.trim()).filter(Boolean) } : {}),
        });
        emit({ ok: result.delivery?.status !== "blocked", result }, [
            `deliver ${result.decision}: ${result.delivery?.status ?? "unknown"}`,
            ...result.operations.map((op) => `  ${op.status} ${op.path}`),
        ]);
        return;
    }
    throw new Error(`unknown command: ${args.join(" ")}`);
}
main().catch(fail);
//# sourceMappingURL=main.js.map