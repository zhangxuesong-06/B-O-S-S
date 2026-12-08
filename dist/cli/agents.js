/**
 * Agent 发现与选择（T02/T03/T14 的实现入口）。
 *
 * 只读发现：列出本机真实入口、版本与状态；不探测能力、不执行产品。
 * 用户显式选择后写入项目状态，后续 `task run` 用它启动真实会话。
 */
import path from "node:path";
import { createWindowsSources, discover } from "../discovery/windows.js";
import { saveProjectState } from "./settings.js";
/** 产品到启动方式的映射；未知产品只支持一次性命令。 */
export function launchFor(candidate) {
    const product = candidate.product.toLowerCase();
    if (/opencode/.test(product))
        return { argv: ["acp"], transport: "acp" };
    if (/deepseek|dsh/.test(product)) {
        return { argv: ["--profile", "acp"], transport: "acp" };
    }
    if (/codex/.test(product))
        return { argv: ["app-server"], transport: "app-server" };
    return null;
}
export function summarize(candidate) {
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
/** 现场发现；返回可显示的全部候选。 */
export async function discoverAgents() {
    const sources = await createWindowsSources();
    return discover(sources);
}
export async function listAgents(options = {}) {
    const candidates = options.candidates ?? (await discoverAgents());
    const agents = candidates
        .filter((candidate) => candidate.kind !== "unknown")
        .map(summarize)
        // 可启动的排前面，其余按产品名稳定排序。
        .sort((left, right) => Number(right.launchable) - Number(left.launchable) ||
        left.product.localeCompare(right.product) ||
        (left.entry ?? "").localeCompare(right.entry ?? ""));
    return { agents, candidates: candidates.length };
}
export async function selectAgent(state, candidateId, options = {}) {
    const candidates = options.candidates ?? (await discoverAgents());
    const candidate = candidates.find((entry) => entry.id === candidateId);
    if (!candidate) {
        throw new Error(`unknown agent: ${candidateId}`);
    }
    const summary = summarize(candidate);
    if (!summary.launchable) {
        throw new Error(`agent ${candidate.product} is not launchable: ${summary.reason}`);
    }
    const launch = launchFor(candidate);
    if (!launch)
        throw new Error(`no launch recipe for ${candidate.product}`);
    const agent = {
        candidateId: candidate.id,
        product: candidate.product,
        executable: summary.entry,
        argv: launch.argv,
        transport: launch.transport,
        version: candidate.version,
        profile: "default",
        identityHash: candidate.id,
        selectedAt: new Date().toISOString(),
        ...(options.model ? { requestedModel: options.model } : {}),
    };
    if (options.role === "lead") {
        state.leadAgent = agent;
    }
    else {
        state.agent = agent;
    }
    await saveProjectState(state);
    return agent;
}
export function agentLabel(agent) {
    if (!agent)
        return "未选择 Agent";
    const model = agent.requestedModel ? ` · ${agent.requestedModel}` : "";
    return `${agent.product}${agent.version ? ` ${agent.version}` : ""}${model} · ${path.basename(agent.executable)}`;
}
//# sourceMappingURL=agents.js.map