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
] as const;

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
  rejectedEvidence: Array<{ ref: string; reason: string }>;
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

const normalizeHash = (value: string): string => value.trim().toLowerCase();

const isLive = (evidence: AcceptanceEvidence): boolean =>
  evidence.mode === "live" && evidence.testOnly !== true;

/**
 * 单项审计：一条证据只有在 live、非 testOnly、且构建哈希一致时才可用。
 * 任一项不满足就如实说明原因，绝不把回放或异构建当作通过。
 */
export function auditRow(row: AcceptanceRow, build: ReleaseBuild): AuditedRow {
  const expected = normalizeHash(build.zipSha256);
  const reasons: string[] = [];
  const usableEvidence: string[] = [];
  const rejectedEvidence: Array<{ ref: string; reason: string }> = [];

  for (const evidence of row.evidence) {
    if (!isLive(evidence)) {
      rejectedEvidence.push({
        ref: evidence.ref,
        reason:
          evidence.testOnly === true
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

  let effective: AcceptanceStatus = row.status;
  if (row.status === "pass") {
    if (usableEvidence.length === 0) {
      effective = "blocked";
      reasons.push(
        rejectedEvidence.length > 0
          ? "自报通过，但没有可用于本构建的真实证据"
          : "自报通过，但未附任何证据",
      );
    }
  } else if (row.status === "blocked" && row.required) {
    reasons.push(row.note ?? "必需项尚未完成");
  } else if (row.status === "fail") {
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

export function auditRelease(input: ReleaseAuditInput): ReleaseReport {
  const seen = new Map<number, AcceptanceRow>();
  const duplicateIds: number[] = [];
  for (const row of input.rows) {
    if (seen.has(row.id)) duplicateIds.push(row.id);
    else seen.set(row.id, row);
  }
  const missingIds = ACCEPTANCE_IDS.filter((id) => !seen.has(id));

  const rows = ACCEPTANCE_IDS.map((id) => {
    const row = seen.get(id);
    if (!row) {
      return {
        id,
        title: "(missing)",
        required: true,
        status: "blocked" as const,
        effective: "blocked" as const,
        reasons: ["验收表缺少该项"],
        usableEvidence: [],
        rejectedEvidence: [],
      };
    }
    return auditRow(row, input.build);
  });

  const blockers: string[] = [];
  const declaredHashMismatch =
    Boolean(input.declaredBuildHash) &&
    normalizeHash(String(input.declaredBuildHash)) !== normalizeHash(input.build.zipSha256);
  if (declaredHashMismatch) {
    blockers.push(
      `验收表声明的构建哈希 ${normalizeHash(String(input.declaredBuildHash))} 与实际包 ${normalizeHash(input.build.zipSha256)} 不一致`,
    );
  }
  for (const row of rows) {
    if (!row.required) continue;
    if (row.effective !== "pass") {
      blockers.push(
        `#${row.id} ${row.title}：${row.reasons[0] ?? row.effective}`,
      );
    }
  }
  if (missingIds.length > 0) {
    blockers.push(`验收表缺少第 ${missingIds.join("、")} 项`);
  }
  if (duplicateIds.length > 0) {
    blockers.push(`验收表重复第 ${[...new Set(duplicateIds)].join("、")} 项`);
  }

  const allSixteenAccountedFor =
    missingIds.length === 0 && duplicateIds.length === 0;
  const liveEvidenceOk =
    !declaredHashMismatch &&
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
    conclusion:
      allSixteenAccountedFor && liveEvidenceOk
        ? "ready"
        : missingIds.length > 0
          ? "pending"
          : "not-ready",
    blockers,
  };
}

/** ZIP 文件内容的 sha256，供发布入口核对实际分发的包。 */
export function buildHashOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
