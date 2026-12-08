/** 发布出口命令（T26）。 */
import { type ReleaseReport } from "../app/release-audit.js";
export interface ReleaseAuditOptions {
    /** 验收表 JSON（含 16 行与构建声明）。 */
    acceptance: string;
    /** 实际分发的 ZIP；存在时以它的字节哈希为准。 */
    zip?: string;
    /** 报告输出路径；缺省写到验收表同目录的 release-report.json。 */
    out?: string;
}
export interface ReleaseAuditResult {
    report: ReleaseReport;
    reportPath: string;
    /** 验收表声明的哈希与实际 ZIP 是否一致。 */
    hashVerified: boolean;
    hashMismatch: boolean;
}
export declare function auditReleasePackage(options: ReleaseAuditOptions): Promise<ReleaseAuditResult>;
