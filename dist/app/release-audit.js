/**
 * 发布出口门（T26）。
 *
 * 只汇总证据，不产生证据。规则：
 *   1. 设计附录 A 的 16 项必须逐项在场；缺项不算通过。
 *   2. 回放、合成或 testOnly 证据不能顶替真实用例。
 *   3. 证据必须锁定同一构建（ZIP sha256 一致）；别的包不能作证。
 *   4. 必需项的缺口阻塞发行；可选品牌功能按实际能力记录，不阻塞。
 */
import { createHash } from "node:crypto";
export const ACCEPTANCE_IDS = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
];
const normalizeHash = (value) => value.trim().toLowerCase();
const isLive = (evidence) => evidence.mode === "live" && evidence.testOnly !== true;
/**
 * 单项审计：一条证据只有在 live、非 testOnly、且构建哈希一致时才可用。
 * 任一项不满足就如实说明原因，绝不把回放或异构建当作通过。
 */
export function auditRow(row, build) {
    const expected = normalizeHash(build.zipSha256);
    const reasons = [];
    const usableEvidence = [];
    const rejectedEvidence = [];
    for (const evidence of row.evidence) {
        if (!isLive(evidence)) {
            rejectedEvidence.push({
                ref: evidence.ref,
                reason: evidence.testOnly === true
                    ? "testOnly/合成证据不能作为发行依据"
                    : `证据来源为 ${evidence.mode}，不是真实用例`,
            });
            continue;
        }
        if (normalizeHash(evidence.buildHash) !== expected) {
            rejectedEvidence.push({
                ref: evidence.ref,
                reason: `证据来自另一构建 ${normalizeHash(evidence.buildHash)}`,
            });
            continue;
        }
        usableEvidence.push(evidence.ref);
    }
    let effective = row.status;
    if (row.status === "pass") {
        if (usableEvidence.length === 0) {
            effective = "blocked";
            reasons.push(rejectedEvidence.length > 0
                ? "自报通过，但没有可用于本构建的真实证据"
                : "自报通过，但未附任何证据");
        }
    }
    else if (row.status === "blocked" && row.required) {
        reasons.push(row.note ?? "必需项尚未完成");
    }
    else if (row.status === "fail") {
        reasons.push(row.note ?? "该项失败");
    }
    return {
        id: row.id,
        title: row.title,
        required: row.required,
        status: row.status,
        effective,
        reasons,
        usableEvidence,
        rejectedEvidence,
    };
}
export function auditRelease(input) {
    const seen = new Map();
    const duplicateIds = [];
    for (const row of input.rows) {
        if (seen.has(row.id))
            duplicateIds.push(row.id);
        else
            seen.set(row.id, row);
    }
    const missingIds = ACCEPTANCE_IDS.filter((id) => !seen.has(id));
    const rows = ACCEPTANCE_IDS.map((id) => {
        const row = seen.get(id);
        if (!row) {
            return {
                id,
                title: "(missing)",
                required: true,
                status: "blocked",
                effective: "blocked",
                reasons: ["验收表缺少该项"],
                usableEvidence: [],
                rejectedEvidence: [],
            };
        }
        return auditRow(row, input.build);
    });
    const blockers = [];
    const declaredHashMismatch = Boolean(input.declaredBuildHash) &&
        normalizeHash(String(input.declaredBuildHash)) !== normalizeHash(input.build.zipSha256);
    if (declaredHashMismatch) {
        blockers.push(`验收表声明的构建哈希 ${normalizeHash(String(input.declaredBuildHash))} 与实际包 ${normalizeHash(input.build.zipSha256)} 不一致`);
    }
    for (const row of rows) {
        if (!row.required)
            continue;
        if (row.effective !== "pass") {
            blockers.push(`#${row.id} ${row.title}：${row.reasons[0] ?? row.effective}`);
        }
    }
    if (missingIds.length > 0) {
        blockers.push(`验收表缺少第 ${missingIds.join("、")} 项`);
    }
    if (duplicateIds.length > 0) {
        blockers.push(`验收表重复第 ${[...new Set(duplicateIds)].join("、")} 项`);
    }
    const allSixteenAccountedFor = missingIds.length === 0 && duplicateIds.length === 0;
    const liveEvidenceOk = !declaredHashMismatch &&
        rows.every((row) => !row.required || row.effective === "pass");
    return {
        buildHash: normalizeHash(input.build.zipSha256),
        version: input.build.version,
        signed: input.build.signed,
        generatedAt: new Date().toISOString(),
        environment: { ...(input.environment ?? {}) },
        rows,
        allSixteenAccountedFor,
        missingIds,
        duplicateIds: [...new Set(duplicateIds)],
        declaredHashMismatch,
        acceptReplayAsLive: false,
        acceptOtherZipHash: false,
        liveEvidenceOk,
        conclusion: allSixteenAccountedFor && liveEvidenceOk
            ? "ready"
            : missingIds.length > 0
                ? "pending"
                : "not-ready",
        blockers,
    };
}
/** ZIP 文件内容的 sha256，供发布入口核对实际分发的包。 */
export function buildHashOf(bytes) {
    return createHash("sha256").update(bytes).digest("hex");
}
//# sourceMappingURL=release-audit.js.map