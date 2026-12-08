/**
 * 候选目录与帮助文本证据（T03）。
 *
 * 帮助文本只能证明入口存在、列出哪些参数；它不证明回合收发、澄清答复
 * 或原生许可。真实能力只由 T04/T05 的握手与现场回合授予。
 */
import type { Candidate, CapabilityName } from "../core/contracts.js";
/** 按产品名或启动器文件名把导出配置匹配到本机候选。 */
export declare function matchCandidates(config: {
    product: string;
    executable: string;
}, candidates: Candidate[]): Candidate[];
export interface HelperEvidence {
    source: "help";
    text: string;
    flags: string[];
}
/** 从 `--help` 输出提取参数，作为“元数据”级证据。 */
export declare function parseHelperEvidence(text: string): HelperEvidence;
/**
 * 帮助文本的能力等级：至多 metadata，绝不是 verified。只有确实列出
 * 结构化输出入口时，才把“可读”标为 metadata。
 */
export declare function resolveHelperCapability(evidence: HelperEvidence, capability: CapabilityName): "metadata" | "unknown";
