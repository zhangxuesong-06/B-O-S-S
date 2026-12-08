/**
 * 入口解析（T02）。
 *
 * 把发现来源给出的线索收敛为 Candidate：桌面包内的真实 CLI、npm/脚本
 * 包装器背后的模块、快捷方式目标与已知用户目录。只读文件系统，不执行
 * 产品，不声明任何会话能力。
 */
import type { CandidateKind, EntryState, EvidenceRef } from "../core/contracts.js";
import type { DiscoverySources } from "./windows.js";
export interface EntryHint {
    /** 发现记录中的路径；快捷方式为 .lnk 本身。 */
    path: string | null;
    /** 快捷方式目标或安装记录声明的实际文件。 */
    target?: string | null;
    arguments?: string | null;
    workingDirectory?: string | null;
    /** 来源标签，如 path:user、uninstall:HKCU:64、process:1234。 */
    source: string;
    version: string | null;
    productHint?: string | null;
    /** 只有目录线索时明确标为 unresolved。 */
    configOnly?: boolean;
}
export interface ResolvedEntry {
    product: string;
    kind: CandidateKind;
    launcher: string | null;
    entrypoint: string | null;
    arguments: string | null;
    entryState: EntryState;
    version: string | null;
    sources: string[];
    evidence: EvidenceRef[];
}
/** 解析 .cmd/.bat 里指向同目录模块或 EXE 的目标。 */
export declare const parseWrapperTargets: (text: string, wrapperPath: string) => string[];
export declare const resolveHint: (hint: EntryHint, sources: DiscoverySources) => Promise<ResolvedEntry>;
export declare const mergeEntries: (entries: ResolvedEntry[]) => ResolvedEntry[];
