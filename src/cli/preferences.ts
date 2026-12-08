/**
 * 偏好导出/导入与手工补录（T03/T26 验收 9）。
 *
 * 导出只含项目偏好与配置描述，不带凭据、授权和本机绝对路径以外的材料；
 * 导入后按本机候选重新绑定，旧授权不随偏好迁移。
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Candidate } from "../core/contracts.js";
import {
  rebind,
  restorePreferences,
  type Binding,
  type ExportedConfig,
  type ExportedPreferences,
} from "../profiles/preferences.js";
import type { SelectedAgent } from "../app/solo-run.js";
import { launchFor, summarize } from "./agents.js";
import type { ProjectState } from "./settings.js";
import { saveProjectState } from "./settings.js";

const ROLE_BY_ID: Record<string, "member" | "lead"> = {
  cfg_member: "member",
  cfg_lead: "lead",
};

export function exportPreferences(state: ProjectState): ExportedPreferences {
  const configs: ExportedConfig[] = [];
  for (const [id, agent] of [
    ["cfg_member", state.agent],
    ["cfg_lead", state.leadAgent],
  ] as const) {
    if (!agent) continue;
    configs.push({
      id,
      product: agent.product,
      executable: agent.executable,
      argv: agent.argv,
      profile: agent.profile,
      version: agent.version,
      requestedModel: agent.requestedModel ?? null,
      identityHash: agent.identityHash,
      // 授权不随偏好导出。
      grant: null,
    });
  }
  return {
    projectId: state.projectId,
    preferences: {
      concurrency: state.settings.concurrency,
      delegation: state.settings.delegation,
      memberInput: state.settings.memberInput,
      filePolicy: state.settings.filePolicy,
      disabledCandidates: [],
    },
    configs,
  };
}

export interface ImportResult {
  restored: ReturnType<typeof restorePreferences>;
  bindings: Binding[];
  applied: Array<{ role: "member" | "lead"; candidateId: string; product: string }>;
}

export async function writePreferences(
  state: ProjectState,
  file: string,
): Promise<string> {
  const out = path.resolve(file);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(
    out,
    `${JSON.stringify(exportPreferences(state), null, 2)}
`,
    "utf8",
  );
  return out;
}

export async function importPreferences(
  state: ProjectState,
  file: string,
  candidates: Candidate[],
): Promise<ImportResult> {
  const exported = JSON.parse(await readFile(path.resolve(file), "utf8")) as ExportedPreferences;
  const restored = restorePreferences(exported);
  state.settings = {
    ...state.settings,
    concurrency: restored.concurrency,
    delegation: restored.delegation,
    memberInput: restored.memberInput,
    filePolicy: restored.filePolicy,
  };
  const bindings = rebind(exported, candidates);
  const applied: ImportResult["applied"] = [];
  for (const binding of bindings) {
    const role = ROLE_BY_ID[binding.exportedConfigId];
    if (!role || binding.status === "missing" || binding.status === "disabled") continue;
    const candidate = candidates.find((entry) => entry.id === binding.candidateId);
    if (!candidate) continue;
    const summary = summarize(candidate);
    const launch = launchFor(candidate);
    if (!summary.launchable || !launch) continue;
    const config = exported.configs.find(
      (entry) => entry.id === binding.exportedConfigId,
    );
    const agent: SelectedAgent = {
      candidateId: candidate.id,
      product: candidate.product,
      executable: summary.entry as string,
      argv: launch.argv,
      transport: launch.transport,
      version: candidate.version,
      profile: config?.profile ?? "default",
      identityHash: candidate.id,
      selectedAt: new Date().toISOString(),
      ...(config?.requestedModel ? { requestedModel: config.requestedModel } : {}),
    };
    if (role === "lead") state.leadAgent = agent;
    else state.agent = agent;
    applied.push({ role, candidateId: candidate.id, product: candidate.product });
  }
  await saveProjectState(state);
  return { restored, bindings, applied };
}

/** 手工补录：用户指定的便携入口（验收 9 的“便携程序补录”）。 */
export async function addManualAgent(
  state: ProjectState,
  options: {
    executable: string;
    product?: string | null;
    model?: string | null;
    role?: "member" | "lead";
  },
): Promise<SelectedAgent> {
  // CMD 传参可能带包裹引号，先剥掉再解析路径。
  const executable = path.resolve(options.executable.replace(/^"+|"+$/g, ""));
  const product = options.product?.trim() || path.basename(executable, path.extname(executable));
  const candidate: Candidate = {
    id: `cand_manual_${randomUUID().slice(0, 8)}`,
    product,
    kind: "agent",
    sources: [`manual:${executable}`],
    launcher: executable,
    entrypoint: executable,
    entryState: "present",
    version: null,
    probeState: "unprobed",
    approvalState: "approved",
    evidence: [
      {
        source: "manual",
        locator: executable,
        checkedAt: new Date().toISOString(),
        detail: "user-supplied portable entry",
      },
    ],
  };
  const summary = summarize(candidate);
  if (!summary.launchable) {
    throw new Error(
      `manual entry is not launchable: ${summary.reason ?? "unknown product"}`,
    );
  }
  const launch = launchFor(candidate)!;
  const agent: SelectedAgent = {
    candidateId: candidate.id,
    product,
    executable,
    argv: launch.argv,
    transport: launch.transport,
    version: null,
    profile: "default",
    identityHash: candidate.id,
    selectedAt: new Date().toISOString(),
    ...(options.model ? { requestedModel: options.model } : {}),
  };
  if (options.role === "lead") state.leadAgent = agent;
  else state.agent = agent;
  await saveProjectState(state);
  return agent;
}
