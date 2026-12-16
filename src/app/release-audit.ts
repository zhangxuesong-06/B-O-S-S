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

/**
 * 前后端架构验收行（Task 9）。
 *
 * 这四项不属于 T26 附录 A 的 16 项 Windows 场景，单独成组，但证据规则
 * 完全相同：live、非 testOnly、且构建哈希与待发布 ZIP 一致。
 *
 * `structured-and-terminal-panes` 与 `manual-takeover` 依赖 Task 7 的终端
 * 宿主（ConPTY）。终端宿主已落地（v0.1 的包随包带 `boss-conpty.exe`，
 * manifest `terminalHost.available` 为 true），所以模板四项全部标为必需；
 * 旧验收表若显式把某行标成 `required: false`，审计仍按表里的声明处理。
 */
export const ARCHITECTURE_SCENARIOS = [
  { id: "snapshot-reload", title: "快照重载：慢客户端被事件缓冲溢出推去重取快照" },
  { id: "command-authorization", title: "后端命令授权：越权/过期命令由后端拒绝" },
  { id: "structured-and-terminal-panes", title: "结构化与终端窗格同屏" },
  { id: "manual-takeover", title: "无法解析的终端提示进入人工接管" },
] as const;

export type ArchitectureAcceptanceId =
  (typeof ARCHITECTURE_SCENARIOS)[number]["id"];

export const ARCHITECTURE_ACCEPTANCE_IDS: readonly ArchitectureAcceptanceId[] =
  ARCHITECTURE_SCENARIOS.map((scenario) => scenario.id);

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
  /**
   * 架构验收行（Task 9）。给出时与 16 项 T26 行一起审；不给出时报告的
   * `architecture` 为 null，结论与之前完全一致（旧验收表仍然可用）。
   */
  architectureRows?: ArchitectureRowInput[];
}

export interface AuditedRowOf<Id extends string | number> {
  id: Id;
  title: string;
  required: boolean;
  status: AcceptanceStatus;
  /** 扣掉不可用证据后的实际结论。 */
  effective: AcceptanceStatus;
  reasons: string[];
  usableEvidence: string[];
  rejectedEvidence: Array<{ ref: string; reason: string }>;
}

export type AuditedRow = AuditedRowOf<AcceptanceId>;
export type AuditedArchitectureRow = AuditedRowOf<ArchitectureAcceptanceId>;

/** 架构验收行输入：一行一项，证据规则与 T26 行相同。 */
export interface ArchitectureRowInput {
  id: ArchitectureAcceptanceId;
  status: AcceptanceStatus;
  evidence: AcceptanceEvidence[];
  /** 缺省为 true；false 表示记录但不阻塞发布（如依赖尚未实现的终端宿主）。 */
  required?: boolean;
  note?: string;
}

/** 架构验收行这一组的审计结果。 */
export interface ArchitectureAudit {
  rows: AuditedArchitectureRow[];
  missingIds: ArchitectureAcceptanceId[];
  duplicateIds: ArchitectureAcceptanceId[];
  /** 该组自己的阻塞项（也会并入报告顶层的 blockers）。 */
  blockers: string[];
  ok: boolean;
}

export interface ReleaseReport {
  buildHash: string;
  version: string;
  signed: boolean;
  generatedAt: string;
  environment: Record<string, unknown>;
  rows: AuditedRow[];
  /** 架构验收行（Task 9）；验收表没有带这一节时为 null。 */
  architecture: ArchitectureAudit | null;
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
interface EvidenceAudit {
  effective: AcceptanceStatus;
  reasons: string[];
  usableEvidence: string[];
  rejectedEvidence: Array<{ ref: string; reason: string }>;
}

/** 一组证据 + 自报状态 → 扣掉不可用证据后的结论。T26 行与架构行共用。 */
const auditEvidence = (
  row: { status: AcceptanceStatus; evidence: AcceptanceEvidence[]; note?: string },
  required: boolean,
  build: ReleaseBuild,
): EvidenceAudit => {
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
  } else if (row.status === "blocked" && required) {
    reasons.push(row.note ?? "必需项尚未完成");
  } else if (row.status === "fail") {
    reasons.push(row.note ?? "该项失败");
  }

  return { effective, reasons, usableEvidence, rejectedEvidence };
};

export function auditRow(row: AcceptanceRow, build: ReleaseBuild): AuditedRow {
  const audited = auditEvidence(row, row.required, build);
  return {
    id: row.id,
    title: row.title,
    required: row.required,
    status: row.status,
    ...audited,
  };
}

/** 单项架构验收行的审计；规则与 T26 行相同。 */
export function auditArchitectureRow(
  row: ArchitectureRowInput,
  build: ReleaseBuild,
): AuditedArchitectureRow {
  const scenario = ARCHITECTURE_SCENARIOS.find((item) => item.id === row.id);
  const required = row.required ?? true;
  const audited = auditEvidence(row, required, build);
  return {
    id: row.id,
    title: scenario?.title ?? row.id,
    required,
    status: row.status,
    ...audited,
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

  // 架构验收行（Task 9）：给了才审。缺项、重复、必需项不是 pass 都阻塞。
  let architecture: ArchitectureAudit | null = null;
  if (input.architectureRows) {
    const seenArchitecture = new Map<ArchitectureAcceptanceId, ArchitectureRowInput>();
    const duplicateArchitecture: ArchitectureAcceptanceId[] = [];
    for (const row of input.architectureRows) {
      if (seenArchitecture.has(row.id)) duplicateArchitecture.push(row.id);
      else seenArchitecture.set(row.id, row);
    }
    const missingArchitecture = ARCHITECTURE_SCENARIOS.map(
      (scenario) => scenario.id,
    ).filter((id) => !seenArchitecture.has(id));
    const architectureRows: AuditedArchitectureRow[] = ARCHITECTURE_SCENARIOS.map(
      (scenario) => {
        const row = seenArchitecture.get(scenario.id);
        if (!row) {
          return {
            id: scenario.id,
            title: scenario.title,
            required: true,
            status: "blocked" as const,
            effective: "blocked" as const,
            reasons: ["验收表缺少该项"],
            usableEvidence: [],
            rejectedEvidence: [],
          };
        }
        return auditArchitectureRow(row, input.build);
      },
    );
    const architectureBlockers: string[] = [];
    for (const row of architectureRows) {
      if (!row.required) continue;
      if (row.effective !== "pass") {
        architectureBlockers.push(
          `架构验收 ${row.id} ${row.title}：${row.reasons[0] ?? row.effective}`,
        );
      }
    }
    if (missingArchitecture.length > 0) {
      architectureBlockers.push(`架构验收表缺少 ${missingArchitecture.join("、")}`);
    }
    if (duplicateArchitecture.length > 0) {
      architectureBlockers.push(
        `架构验收表重复 ${[...new Set(duplicateArchitecture)].join("、")}`,
      );
    }
    architecture = {
      rows: architectureRows,
      missingIds: missingArchitecture,
      duplicateIds: [...new Set(duplicateArchitecture)],
      blockers: architectureBlockers,
      ok: architectureBlockers.length === 0,
    };
  }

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
  if (architecture) blockers.push(...architecture.blockers);

  const allSixteenAccountedFor =
    missingIds.length === 0 && duplicateIds.length === 0;
  const liveEvidenceOk =
    !declaredHashMismatch &&
    rows.every((row) => !row.required || row.effective === "pass") &&
    (architecture === null || architecture.ok);

  return {
    buildHash: normalizeHash(input.build.zipSha256),
    version: input.build.version,
    signed: input.build.signed,
    generatedAt: new Date().toISOString(),
    environment: { ...(input.environment ?? {}) },
    rows,
    architecture,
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
