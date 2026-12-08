/**
 * 发布出口门（T26）。
 *
 * 只汇总证据，不产生证据。规则：
 *   1. 设计附录 A 的 16 项必须逐项在场；缺项不算通过。
 *   2. 回放、合成或 testOnly 证据不能顶替真实用例。
 *   3. 证据必须锁定同一构建（ZIP sha256 一致）；别的包不能作证。
 *   4. 必需项的缺口阻塞发行；可选品牌功能按实际能力记录，不阻塞。
 */
export declare const ACCEPTANCE_IDS: readonly [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
export type AcceptanceId = (typeof ACCEPTANCE_IDS)[number];
/** 证据来源：只有 live 能作为发行依据。 */
export type EvidenceMode = "live" | "replay" | "synthetic" | "missing";
export type AcceptanceStatus = "pass" | "fail" | "blocked";
export interface AcceptanceEvidence {
    /** 证据文件路径或证据目录标识。 */
    ref: string;
    mode: EvidenceMode;
    /** 产出该证据的构建 ZIP sha256。 */
    buildHash: string;
    /** testOnly / 合成标记；true 时不能作为发行依据。 */
    testOnly?: boolean;
    recordedAt?: string;
}
export interface AcceptanceRow {
    id: AcceptanceId;
    title: string;
    status: AcceptanceStatus;
    /** 必需岗位的验收项；false 表示可选品牌能力。 */
    required: boolean;
    evidence: AcceptanceEvidence[];
    note?: string;
}
export interface ReleaseBuild {
    /** 待验收的 ZIP sha256，小写十六进制。 */
    zipSha256: string;
    version: string;
    signed: boolean;
}
export interface ReleaseAuditInput {
    build: ReleaseBuild;
    rows: AcceptanceRow[];
    /**
     * 验收表里原本声明的构建哈希；与实际 ZIP 不一致时（例如表格是照着
     * 另一个包填的）必须阻塞，不能照常判定。
     */
    declaredBuildHash?: string;
    environment?: {
        windowsVersion?: string;
        hasSystemGit?: boolean;
        userProfile?: string;
        note?: string;
    };
}
export interface AuditedRow {
    id: AcceptanceId;
    title: string;
    required: boolean;
    status: AcceptanceStatus;
    /** 扣掉不可用证据后的实际结论。 */
    effective: AcceptanceStatus;
    reasons: string[];
    usableEvidence: string[];
    rejectedEvidence: Array<{
        ref: string;
        reason: string;
    }>;
}
export interface ReleaseReport {
    buildHash: string;
    version: string;
    signed: boolean;
    generatedAt: string;
    environment: Record<string, unknown>;
    rows: AuditedRow[];
    allSixteenAccountedFor: boolean;
    missingIds: number[];
    duplicateIds: number[];
    /** 验收表声明的哈希与实际包不一致；不一致时不允许发布。 */
    declaredHashMismatch: boolean;
    /** 是否有任何非 live 证据被当成通过依据（永远应为 false）。 */
    acceptReplayAsLive: false;
    /** 是否有任何异构建证据被当成通过依据（永远应为 false）。 */
    acceptOtherZipHash: false;
    liveEvidenceOk: boolean;
    conclusion: "ready" | "not-ready" | "pending";
    blockers: string[];
}
/**
 * 单项审计：一条证据只有在 live、非 testOnly、且构建哈希一致时才可用。
 * 任一项不满足就如实说明原因，绝不把回放或异构建当作通过。
 */
export declare function auditRow(row: AcceptanceRow, build: ReleaseBuild): AuditedRow;
export declare function auditRelease(input: ReleaseAuditInput): ReleaseReport;
/** ZIP 文件内容的 sha256，供发布入口核对实际分发的包。 */
export declare function buildHashOf(bytes: Uint8Array): string;
