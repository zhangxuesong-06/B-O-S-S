/**
 * 候选目录与帮助文本证据（T03）。
 *
 * 帮助文本只能证明入口存在、列出哪些参数；它不证明回合收发、澄清答复
 * 或原生许可。真实能力只由 T04/T05 的握手与现场回合授予。
 */

import type { Candidate, CapabilityName } from "../core/contracts.js";

const normalizePath = (value: string): string =>
  value.replace(/\\/g, "/").toLowerCase();

const basenameOf = (value: string): string => {
  const normalized = normalizePath(value);
  return normalized.slice(normalized.lastIndexOf("/") + 1);
};

/** 按产品名或启动器文件名把导出配置匹配到本机候选。 */
export function matchCandidates(
  config: { product: string; executable: string },
  candidates: Candidate[],
): Candidate[] {
  const product = normalizePath(config.product).trim();
  if (product) {
    // 产品名是绑定主键；解释器同名（如 node.exe）不能把配置带到另一款工具。
    return candidates.filter(
      (candidate) => normalizePath(candidate.product) === product,
    );
  }
  const executable = basenameOf(config.executable);
  if (!executable) return [];
  return candidates.filter(
    (candidate) =>
      candidate.sources.some((source) => basenameOf(source) === executable) ||
      basenameOf(candidate.entrypoint ?? "") === executable,
  );
}

export interface HelperEvidence {
  source: "help";
  text: string;
  flags: string[];
}

/** 从 `--help` 输出提取参数，作为“元数据”级证据。 */
export function parseHelperEvidence(text: string): HelperEvidence {
  const flags = [
    ...new Set(
      [...text.matchAll(/(?:^|\s)(--[a-z0-9][a-z0-9-]*)/gi)].map((match) =>
        (match[1] ?? "").toLowerCase(),
      ),
    ),
  ].filter((flag) => flag.length > 0);
  return { source: "help", text, flags };
}

/**
 * 帮助文本的能力等级：至多 metadata，绝不是 verified。只有确实列出
 * 结构化输出入口时，才把“可读”标为 metadata。
 */
export function resolveHelperCapability(
  evidence: HelperEvidence,
  capability: CapabilityName,
): "metadata" | "unknown" {
  if (capability !== "conversation.read") return "unknown";
  const mentionsStream =
    evidence.flags.includes("--stdio") ||
    evidence.flags.includes("--json") ||
    evidence.flags.includes("--stream-json") ||
    /app-server|acp|stream-json/i.test(evidence.text);
  return mentionsStream ? "metadata" : "unknown";
}
