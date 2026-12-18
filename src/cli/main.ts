#!/usr/bin/env node
/** 开发 CLI 入口（T14；前后端架构 Task 6：命令经前端客户端发出）。 */

import { renderSettings } from "../ui/settings.js";
import { serviceTransport } from "../frontend/service-transport.js";
import { createService } from "../backend/service.js";
import { EventStream } from "../backend/event-stream.js";
import { FrontendClient, CLI_CLIENT_ID } from "../frontend/client.js";
import { legacyWatch, pickPendingRequest, startRun, type StartedRunLine } from "../frontend/cli-shell.js";
import type { RequestRef } from "../core/contracts.js";
import type { ClientReceipt } from "../frontend/contracts.js";
import { agentLabel } from "./agents.js";
import { runHome } from "./home.js";
import { auditReleasePackage } from "./release.js";
import { watchTui, chooseViewSource } from "./watch-tui.js";
import { runSetup } from "./setup.js";
import type { ProjectState } from "./settings.js";

const raw = process.argv.slice(2);
const json = raw.includes("--json");
const args = raw.filter((arg) => arg !== "--json");
const cwd = process.cwd();

/**
 * 取具名选项的值。
 *
 * 缺值时报错而不是误取下一个参数：`run answer run_1 --request-key --text 答`
 * 若把 `--text` 当成 key，用户会得到一条"key 不匹配"的假拒绝，而真正的问题
 * 是选项没写全。
 */
const option = (name: string): string | undefined => {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return value;
};

const emit = (value: unknown, human: string[] = []): void => {
  if (json) process.stdout.write(`${JSON.stringify(value)}\n`);
  else process.stdout.write(`${human.length > 0 ? human.join("\n") : JSON.stringify(value, null, 2)}\n`);
};

const fail = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error);
  if (json) process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`);
  else process.stderr.write(`error: ${message}\n`);
  process.exit(1);
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** 命令回执 → CLI 结果：拒绝/失败/未知一律报错，不假装成功。 */
const resultOf = (receipt: ClientReceipt): Record<string, unknown> => {
  if (receipt.status !== "completed") {
    throw new Error(receipt.detail ?? `${receipt.type} ${receipt.status}`);
  }
  return receipt.result ?? {};
};

/** 旧命令沿用的运行记录形状（`task run` 的首行与结束行）。 */
const legacyRun = (run: Record<string, unknown>): Record<string, unknown> => ({
  runId: run.runId,
  graphId: run.graphId,
  revision: run.revision,
  daemonCount: 1,
  pendingRequests: run.pendingRequests ?? [],
  status: run.status,
  ...(typeof run.reason === "string" ? { reason: run.reason } : {}),
});

/**
 * 挑出这次决定要作用于的那条待办请求。
 *
 * 前端不能凭空造 RequestRef：只对快照里确实待决的请求发决定。同一 `kind`
 * 有多条时拒绝并列出候选——静默取第一条会让用户以为在批准 A、实际批准 B。
 * 候选顺序与快照 `requests[]` 一致（与后端歧义回执同序）。
 *
 * `--request-key` 指定哪一条：多条时必须给，单条时给了也无害。给的 key
 * 匹配不上（不存在，或已不再是待决）时报出原因，不落回"取第一条"。
 */
const resolveDecision = async (
  client: FrontendClient,
  runId: string,
  kind: "ask" | "permit",
  noun: string,
): Promise<{ request: RequestRef; text: string }> => {
  const snapshot = await client.reload({ runId });
  const picked = snapshot.run
    ? pickPendingRequest(snapshot, runId, kind, option("--request-key"))
    : null;
  if (!picked) throw new Error(`no pending ${noun} for run ${runId}`);
  if (picked.ok) return { request: picked.request, text: picked.text };
  const candidates = picked.candidates;
  if (candidates.length > 1) {
    throw new Error(
      `${candidates.length} pending ${noun}s for run ${runId}; choose one with --request-key: ${candidates
        .map((entry) => entry.requestKey)
        .join(", ")}`,
    );
  }
  // 给了 key 却匹配不上时给原因；没给 key 而落空时沿用既有文案。
  throw new Error(picked.reason ?? `no pending ${noun} for run ${runId}`);
};

async function main(): Promise<void> {
  const [group, command, ...rest] = args;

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

  if (!group || group === "help" || group === "--help") {
    emit(
      {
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
      },
      [
        "boss setup（首次运行向导）",
        "boss workspace init --branch main --include a.txt --yes",
        "boss agent list / select <id>",
        "boss agent add --path <exe>",
        "boss preferences export/import",
        "boss task create/show/validate/confirm/run",
        "boss run watch/decide/answer <run-id>",
        "boss run deliver <run-id> approve|deny",
        "boss release audit --acceptance <file> [--zip <package.zip>]",
      ],
    );
    return;
  }

  // 发布出口只读验收表与 ZIP，不初始化项目状态：它不绑定项目，
  // 所以不经前端客户端（未绑定项目时只有 project.open / agent.refresh 可发）。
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
    const report = result.report;
    emit(
      { ok: report.conclusion === "ready", ...result },
      [
        `build ${report.buildHash || "(missing)"} version ${report.version} signed=${report.signed}`,
        `conclusion ${report.conclusion}; blockers ${report.blockers.length}`,
        ...report.blockers.map((line) => `  - ${line}`),
        `report ${result.reportPath}`,
      ],
    );
    if (report.conclusion !== "ready") process.exitCode = 1;
    return;
  }

  // 其余命令都绑定当前目录的项目；所有状态经后端快照与命令回执读取。
  // 传输是真后端服务：给出事件流时 `run watch --tui` 直接订阅，不再退回
  // 轮询 view.json。
  const transport = serviceTransport(createService({ root: cwd, events: new EventStream() }));
  const client = new FrontendClient(transport, { client: CLI_CLIENT_ID });
  try {
    const snapshot = await client.open();
    const project = snapshot.project;

    if (group === "workspace" && command === "init") {
      // `resultOf()` 已经取出回执里的 `result`。这里直接使用扁平的
      // `InitWorkspaceResult`，再取一层会让正常初始化报
      // "Cannot read properties of undefined (reading 'git')"。
      const result = resultOf(
        await client.send({
          type: "workspace.init",
          root: option("--root") ?? cwd,
          branch: option("--branch") ?? "main",
          include: (option("--include") ?? "")
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean),
          approve: raw.includes("--yes"),
        }),
      ) as Record<string, unknown>;
      const git = asRecord(result.git);
      emit({ ok: true, result }, [
        `initialized ${String(result.root)} on ${String(result.branch)}`,
        `git ${String(git.source)} ${String(git.version ?? "")}`.trim(),
        `commit ${String(result.commit || "(none)")} files ${(result.included as string[]).join(", ") || "0"}`,
      ]);
      return;
    }

    if (group === "agent" && command === "list") {
      const result = resultOf(await client.send({ type: "agent.refresh" }));
      const agents = (result.agents ?? []) as Array<Record<string, unknown>>;
      emit({ ok: true, agents, candidates: result.candidates }, [
        `找到 ${agents.length} 个 Agent（候选 ${String(result.candidates)} 个）`,
        ...agents.map(
          (agent) =>
            `${agent.launchable ? "✓" : "·"} ${String(agent.product)}  ${String(agent.version ?? "版本未报告")}  ${String(agent.entry ?? "(无入口)")}${agent.reason ? `  — ${String(agent.reason)}` : ""}`,
        ),
        "",
        "用 `boss agent select <candidate-id>` 选定后即可 task run",
      ]);
      return;
    }

    if (group === "agent" && command === "select") {
      const candidateId = rest[0];
      if (!candidateId) throw new Error("agent select requires a candidate-id");
      const agent = resultOf(
        await client.send({
          type: "agent.select",
          candidateId,
          model: option("--model") ?? null,
          role: option("--role") === "lead" ? "lead" : "member",
        }),
      ).agent as Record<string, unknown>;
      emit({ ok: true, agent }, [
        `已选择：${agentLabel(agent as never)}`,
        `启动：${String(agent.executable)} ${(agent.argv as string[]).join(" ")}`,
      ]);
      return;
    }

    if (group === "agent" && command === "add") {
      const executable = option("--path");
      if (!executable) throw new Error("agent add requires --path <exe>");
      const agent = resultOf(
        await client.send({
          type: "agent.add",
          executable,
          product: option("--product") ?? null,
          model: option("--model") ?? null,
          role: option("--role") === "lead" ? "lead" : "member",
        }),
      ).agent as Record<string, unknown>;
      emit({ ok: true, agent }, [`已补录：${agentLabel(agent as never)}`]);
      return;
    }

    if (group === "preferences" && command === "export") {
      const out = option("--out");
      if (!out) throw new Error("preferences export requires --out <file>");
      const file = resultOf(await client.send({ type: "preferences.export", out })).file;
      emit({ ok: true, file }, [`已导出偏好：${String(file)}（不含凭据与授权）`]);
      return;
    }

    if (group === "preferences" && command === "import") {
      const file = rest[0];
      if (!file) throw new Error("preferences import requires <file>");
      const result = resultOf(await client.send({ type: "preferences.import", file }));
      const bindings = (result.bindings ?? []) as Array<Record<string, unknown>>;
      const restored = asRecord(result.restored);
      const discarded = (restored.discarded ?? []) as string[];
      emit({ ok: true, ...result }, [
        `已导入偏好；重新绑定 ${bindings.length} 项，应用 ${(result.applied as unknown[]).length} 项`,
        ...bindings.map(
          (binding) =>
            `${String(binding.status)} ${String(binding.product)}${(binding.reasons as string[]).length ? ` — ${(binding.reasons as string[]).join(",")}` : ""}`,
        ),
        `未随偏好导入：${discarded.join("、")}`,
      ]);
      return;
    }

    if (group === "agent" && command === "show") {
      const agent = snapshot.agents.member;
      emit({ ok: true, agent }, [agentLabel(agent as never)]);
      return;
    }

    if (group === "settings" && command === "show") {
      emit(
        { ok: true, settings: project.settings, projectId: project.projectId },
        renderSettings(project.settings as never),
      );
      return;
    }

    if (group === "task" && command === "create") {
      const template = (option("--template") ?? "single-edit") as
        | "single-edit"
        | "literature"
        | "change-and-verify";
      const goal = option("--goal") ?? "完成一个单节点任务";
      const result = resultOf(await client.send({ type: "task.create", template, goal }));
      const task = result.task as Record<string, unknown>;
      emit({ ok: true, task, daemonCount: result.daemonCount }, [
        `task ${String(task.graphId)} revision ${String(task.revision)} state ${String(task.state)}`,
      ]);
      return;
    }

    if (group === "task" && command === "show") {
      const graphId = rest[0];
      if (!graphId) throw new Error("task show requires a graph-id");
      // 只读查询：从快照读，不发命令。
      // 契约：blockers 是生成草稿时就知道、确认时要用户拍板的事（task show 显示它）；
      // issues 是后端对整张图的校验结果（task validate 读它）。两者语义不同，不混用。
      // 两个字段都必填（空数组 = 没有），不必写 ?? []。
      const graph = (await client.reload({ graphId })).graph;
      if (!graph || graph.graphId !== graphId) throw new Error(`unknown graph: ${graphId}`);
      emit(
        {
          ok: true,
          task: {
            graphId: graph.graphId,
            revision: graph.revision,
            state: graph.state,
            objective: graph.objective,
            nodeCount: graph.nodes.length,
            issues: graph.blockers,
            preview: {
              mode: graph.workspace?.mode ?? "files",
              requiresConfirmation: graph.state !== "confirmed",
              clarifications: [],
            },
          },
          daemonCount: 1,
        },
      );
      return;
    }

    if (group === "task" && command === "validate") {
      const graphId = rest[0];
      if (!graphId) throw new Error("task validate requires a graph-id");
      const graph = (await client.reload({ graphId })).graph;
      if (!graph || graph.graphId !== graphId) throw new Error(`unknown graph: ${graphId}`);
      const issues = graph.issues;
      emit({ ok: issues.every((issue) => issue.severity !== "error"), issues });
      return;
    }

    if (group === "task" && command === "confirm") {
      const graphId = rest[0];
      if (!graphId) throw new Error("task confirm requires a graph-id");
      const graph = (await client.reload({ graphId })).graph;
      if (!graph || graph.graphId !== graphId) throw new Error(`unknown graph: ${graphId}`);
      const result = resultOf(
        await client.send({ type: "task.confirm", graphId, revision: graph.revision }),
      );
      emit({ ok: true, plan: result.plan, daemonCount: result.daemonCount });
      return;
    }

    if (group === "task" && command === "run") {
      const graphId = rest[0];
      if (!graphId) throw new Error("task run requires a graph-id");
      let emitted = false;
      const announce = (run: StartedRunLine): void => {
        emitted = true;
        emit({ ok: true, run: legacyRun(run as unknown as Record<string, unknown>) }, [
          `run ${run.runId} started; ${run.pendingRequests.length} pending request(s)`,
        ]);
      };
      const outcome = await startRun(
        client,
        {
          type: "run.start",
          graphId,
          baseFrom: option("--base-from") ?? null,
        },
        announce,
      );
      const result = asRecord(outcome.result);
      const run = legacyRun(asRecord(result.run ?? outcome));
      if (!emitted) {
        emit({ ok: true, run }, [
          `run ${String(run.runId)} started; ${(run.pendingRequests as unknown[]).length} pending request(s)`,
        ]);
      } else if (run.status !== "awaiting_user") {
        // 真实会话在起始行之后才结束；把最终状态再报一行，
        // 否则用户只看到 "running"。合成的待答路径保持单行输出。
        emit({ ok: run.status === "completed", final: true, run }, [
          `run ${String(run.runId)} ${String(run.status)}${run.reason ? `: ${String(run.reason)}` : ""}`,
        ]);
      }
      if (run.status === "failed" || run.status === "blocked") {
        throw new Error(String(run.reason ?? `run ${String(run.runId)} ${String(run.status)}`));
      }
      return;
    }

    if (group === "run" && command === "decide") {
      const runId = rest[0];
      const decision = rest[1];
      if (!runId || (decision !== "approve" && decision !== "deny")) {
        throw new Error("run decide requires <run-id> approve|deny");
      }
      const picked = await resolveDecision(client, runId, "permit", "permission request");
      // resultOf 已经返回 receipt.result；再取一层 .result 会得到 undefined，
      // 输出就只剩 {"ok":true}，用户看不到决定了哪条。
      const result = resultOf(
        await client.send({
          type: decision === "approve" ? "request.approve" : "request.deny",
          runId,
          request: picked.request,
        }),
      );
      emit({ ok: true, result });
      return;
    }

    if (group === "run" && command === "answer") {
      const runId = rest[0];
      // 位置参数拼成回答文本时要跳过具名选项及其值：否则
      // `run answer <id> --request-key <key> 保留换行` 会把选项当回答发出去。
      const positional: string[] = [];
      for (let index = 1; index < rest.length; index += 1) {
        const token = rest[index] as string;
        if (token === "--text" || token === "--request-key") {
          index += 1;
          continue;
        }
        positional.push(token);
      }
      const text = option("--text") ?? positional.join(" ");
      if (!runId || !text) {
        throw new Error("run answer requires <run-id> --text <answer>");
      }
      const picked = await resolveDecision(client, runId, "ask", "question");
      const result = resultOf(
        await client.send({ type: "request.answer", runId, request: picked.request, text }),
      );
      // 服务给嵌套 { result: { runId, answer } }，也认扁平的 { runId, answer }。
      const nested = asRecord(result.result);
      emit({ ok: true, result: Object.keys(nested).length > 0 ? nested : result });
      return;
    }

    if (group === "run" && command === "watch") {
      const runId = rest[0];
      if (!runId) throw new Error("run watch requires a run-id");
      const watched = await client.reload({ runId });
      if (raw.includes("--tui")) {
        // 有事件源就用事件源，即使这次运行还没写 view.json；两者都没有才报错。
        await watchTui(
          chooseViewSource(client, runId, {
            streams: transport.streams?.(runId) === true,
            viewPath: watched.run?.viewPath,
          }),
        );
        return;
      }
      const run = legacyWatch(watched);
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
      // 冻结契约：省略 = 交付全部就绪文件；空数组 = 不交付任何文件。
      // `--only` 解析不出任何文件名是无效输入：既不能当成省略（会写回全部），
      // 也不能当成空数组（会静默什么都不做），必须报参数错误。
      const selectedPaths =
        only === undefined
          ? undefined
          : (() => {
              const paths = only.split(",").map((p) => p.trim()).filter(Boolean);
              if (paths.length === 0) {
                throw new Error("run deliver --only requires at least one path");
              }
              return paths;
            })();
      // resultOf 已经返回 receipt.result；再取一层 .result 会得到 undefined。
      const result = resultOf(
        await client.send(
          decision === "approve"
            ? {
                type: "delivery.approve",
                runId,
                ...(selectedPaths ? { selectedPaths } : {}),
              }
            : { type: "delivery.reject", runId },
        ),
      );
      // 服务给的回执是扁平的 { runId, status, operations: 条数 }；旧的嵌套
      // { delivery: { status } } 形状已不再产出，两种都读以免换接时断裂。
      const delivery = asRecord(result.delivery);
      const status = typeof result.status === "string" ? result.status : String(delivery.status ?? "unknown");
      const operations = Array.isArray(result.operations)
        ? (result.operations as Array<{ status: string; path: string }>)
        : [];
      emit({ ok: status !== "blocked", result }, [
        `deliver ${String(result.decision)}: ${status}`,
        ...operations.map((op) => `  ${op.status} ${op.path}`),
      ]);
      return;
    }

    throw new Error(`unknown command: ${args.join(" ")}`);
  } finally {
    await client.close();
  }
}

main().catch(fail);
