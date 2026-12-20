/**
 * Agent 发现与选择（T02/T03/T14 的实现入口）。
 *
 * 只读发现：列出本机真实入口、版本与状态；不探测能力、不执行产品。
 * 用户显式选择后写入项目状态，后续 `task run` 用它启动真实会话。
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";

import { createWindowsSources, discover } from "../discovery/windows.js";
import { createPosixSources, discoverPosix } from "../discovery/posix.js";
import type { Candidate } from "../core/contracts.js";
import type { SelectedAgent } from "../app/solo-run.js";
import type { ProjectState } from "./settings.js";
import { saveProjectState } from "./settings.js";

/**
 * 入口身份指纹：按实际可执行文件内容算 SHA-256。
 *
 * 以前 `identityHash` 直接填候选编号（产品名 + 路径的哈希）：同一路径被换
 * 成另一个可执行文件（升级/替换）时编号不变，旧的能力证据仍会被当成匹配。
 * 改按文件内容取哈希：内容变了指纹就变，`assess` 会把旧证据降级成 unknown。
 * 读不到文件时退回路径哈希，不编造内容指纹。
 */
export async function entryFingerprint(executable: string): Promise<string> {
  try {
    const digest = createHash("sha256");
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(executable);
      stream.on("data", (chunk) => digest.update(chunk));
      stream.on("error", reject);
      stream.on("end", () => resolve());
    });
    return `sha256:${digest.digest("hex")}`;
  } catch {
    return `path:${createHash("sha256")
      .update(path.resolve(executable))
      .digest("hex")
      .slice(0, 32)}`;
  }
}

export interface AgentSummary {
  candidateId: string;
  product: string;
  entry: string | null;
  version: string | null;
  entryState: Candidate["entryState"];
  kind: Candidate["kind"];
  /** 能否直接作为会话启动；不可用时给出原因。 */
  launchable: boolean;
  reason?: string;
}

/** 产品到启动方式的映射；未知产品只支持一次性命令。 */
export function launchFor(candidate: Candidate): {
  argv: string[];
  transport: "acp" | "app-server" | "command";
} | null {
  const product = candidate.product.toLowerCase();
  if (/opencode/.test(product)) return { argv: ["acp"], transport: "acp" };
  if (/deepseek|dsh/.test(product)) {
    return { argv: ["--profile", "acp"], transport: "acp" };
  }
  if (/codex/.test(product)) return { argv: ["app-server"], transport: "app-server" };
  return null;
}

export function summarize(candidate: Candidate): AgentSummary {
  const launch = launchFor(candidate);
  const entry = candidate.entrypoint ?? candidate.launcher ?? null;
  if (!entry) {
    return {
      candidateId: candidate.id,
      product: candidate.product,
      entry: null,
      version: candidate.version,
      entryState: candidate.entryState,
      kind: candidate.kind,
      launchable: false,
      reason: "没有可执行的入口路径",
    };
  }
  if (candidate.entryState !== "present") {
    return {
      candidateId: candidate.id,
      product: candidate.product,
      entry,
      version: candidate.version,
      entryState: candidate.entryState,
      kind: candidate.kind,
      launchable: false,
      reason: `入口状态为 ${candidate.entryState}`,
    };
  }
  if (!launch) {
    return {
      candidateId: candidate.id,
      product: candidate.product,
      entry,
      version: candidate.version,
      entryState: candidate.entryState,
      kind: candidate.kind,
      launchable: false,
      reason: "该产品尚未登记会话启动方式",
    };
  }
  return {
    candidateId: candidate.id,
    product: candidate.product,
    entry,
    version: candidate.version,
    entryState: candidate.entryState,
    kind: candidate.kind,
    launchable: true,
  };
}

/**
 * 现场发现；返回可显示的全部候选。
 *
 * Windows 用注册表/卸载记录/快捷方式/PowerShell 包根扫描（T02）；Linux/macOS
 * 用 POSIX 适配器扫描 PATH、常见用户目录与配置目录（Task 10，共用同一份
 * 产品规则）。原生 POSIX 目标尚未在本机实跑，发现结果只代表文件线索。
 */
export async function discoverAgents(): Promise<Candidate[]> {
  if (process.platform === "win32") {
    const sources = await createWindowsSources();
    return discover(sources);
  }
  const platform = process.platform === "darwin" ? "darwin" : "linux";
  return discoverPosix(createPosixSources({ platform }));
}

export interface AgentListResult {
  agents: AgentSummary[];
  candidates: number;
}

export async function listAgents(options: {
  /** 测试注入候选，避免每次跑 PowerShell 发现。 */
  candidates?: Candidate[];
} = {}): Promise<AgentListResult> {
  const candidates = options.candidates ?? (await discoverAgents());
  const agents = candidates
    .filter((candidate) => candidate.kind !== "unknown")
    .map(summarize)
    // 可启动的排前面，其余按产品名稳定排序。
    .sort(
      (left, right) =>
        Number(right.launchable) - Number(left.launchable) ||
        left.product.localeCompare(right.product) ||
        (left.entry ?? "").localeCompare(right.entry ?? ""),
    );
  return { agents, candidates: candidates.length };
}

/**
 * 从候选构造一个 SelectedAgent（纯构造，不写状态）。
 *
 * `selectAgent` 与 `project.configure` 共用这一份规则：候选存在、入口可用、
 * 启动配方与入口指纹全部核对通过才返回；调用方可以先把成员与 Lead 都解析
 * 完，再一次性保存项目状态（B3）。
 */
export async function agentFromChoice(
  candidates: Candidate[],
  choice: { candidateId: string; model: string | null },
): Promise<SelectedAgent> {
  const candidate = candidates.find((entry) => entry.id === choice.candidateId);
  if (!candidate) {
    throw new Error(`unknown agent: ${choice.candidateId}`);
  }
  const summary = summarize(candidate);
  if (!summary.launchable) {
    throw new Error(`agent ${candidate.product} is not launchable: ${summary.reason}`);
  }
  const launch = launchFor(candidate);
  if (!launch) throw new Error(`no launch recipe for ${candidate.product}`);
  return {
    candidateId: candidate.id,
    product: candidate.product,
    executable: summary.entry as string,
    argv: launch.argv,
    transport: launch.transport,
    version: candidate.version,
    profile: "default",
    identityHash: await entryFingerprint(summary.entry as string),
    selectedAt: new Date().toISOString(),
    ...(choice.model ? { requestedModel: choice.model } : {}),
  };
}

export async function selectAgent(
  state: ProjectState,
  candidateId: string,
  options: { candidates?: Candidate[]; model?: string | null; role?: "member" | "lead" } = {},
): Promise<SelectedAgent> {
  const candidates = options.candidates ?? (await discoverAgents());
  const agent = await agentFromChoice(candidates, {
    candidateId,
    model: options.model ?? null,
  });
  if (options.role === "lead") {
    state.leadAgent = agent;
  } else {
    state.agent = agent;
  }
  await saveProjectState(state);
  return agent;
}

export function agentLabel(agent: SelectedAgent | null | undefined): string {
  if (!agent) return "未选择 Agent";
  const model = agent.requestedModel ? ` · ${agent.requestedModel}` : "";
  return `${agent.product}${agent.version ? ` ${agent.version}` : ""}${model} · ${path.basename(
    agent.executable,
  )}`;
}
