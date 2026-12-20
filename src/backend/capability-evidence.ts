/**
 * 能力证据的持久化与重评估（Task 5 遗留 / P0-2）。
 *
 * 真实运行里的能力（`permission.native`、`conversation.reply` …）此前只有
 * 测试夹具能声明 verified，生产代码从未产生或保存过——于是快照里的窗格永远
 * 拿不到 `approve`/`answer` 能力。这里把真实运行现场验证出的证据按启动配置
 * 落盘（`<dataDir>/capability-evidence.json`），读取时用 `assess(config,
 * evidence)` 重新核对 configId / version / profile / identityHash：
 *
 * - 身份匹配 → 证据可授予能力；
 * - 版本、profile 或入口指纹变了（换版本、同路径替换可执行文件）→ `assess`
 *   把对应能力降级为 unknown，绝不沿用旧证据；
 * - 文件缺失或损坏 → 当作没有证据，不授予任何需证据的能力。
 *
 * `snapshotSource` 在调用方没有注入 `configs` 时默认加载这份证据（三个 CLI
 * 入口都走 `createService`，因此行为一致）；测试仍可注入 `configs` 覆盖。
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import type { CapabilitySet, LaunchConfig } from "../core/contracts.js";
import type { ProjectState } from "../cli/settings.js";
import { configFor } from "../app/solo-run.js";
import type { ConfigAssessment, ProbeEvidence } from "../profiles/probe.js";
import { assess } from "../profiles/probe.js";

export interface StoredEvidenceRecord {
  configId: string;
  /** 记录时的配置身份；`assess` 用它判断证据是否还属于这个配置。 */
  version: string | null;
  profile: string | null;
  identityHash: string;
  executable: string;
  product: string;
  evidence: ProbeEvidence;
  recordedAt: string;
}

interface EvidenceFileShape {
  version: 1;
  records: Record<string, StoredEvidenceRecord>;
}

export const capabilityEvidencePath = (dataDir: string): string =>
  path.join(dataDir, "capability-evidence.json");

/** 读证据文件；缺失/损坏/版式不认时返回空表（没有证据，不授予能力）。 */
export async function loadEvidenceFile(
  dataDir: string,
): Promise<EvidenceFileShape> {
  try {
    const parsed = JSON.parse(
      await readFile(capabilityEvidencePath(dataDir), "utf8"),
    ) as Partial<EvidenceFileShape>;
    if (
      !parsed ||
      parsed.version !== 1 ||
      typeof parsed.records !== "object" ||
      parsed.records === null
    ) {
      return { version: 1, records: {} };
    }
    return { version: 1, records: { ...parsed.records } };
  } catch {
    return { version: 1, records: {} };
  }
}

/**
 * 按数据目录串行化证据写入。
 *
 * 两个成员/两个节点并发探测不同配置时，各自读-改-写同一个
 * capability-evidence.json 会丢更新（后写者用旧内容覆盖先写者）。写入
 * 必须排队，合并时还要按身份判断是否继承旧能力；否则换版本/指纹后旧证据
 * 会被新配置继承。
 */
const evidenceWriteQueues = new Map<string, Promise<unknown>>();

/**
 * 记录一次现场验证出的能力证据，并立即用 `assess` 得到可用的能力集。
 *
 * 同一 configId + 同一身份（version/profile/identityHash）的多次记录合并
 * 能力条目（一次往返证明 permission.native，另一次证明 conversation.reply，
 * 两者互不覆盖）；身份变了则丢弃旧条目重新开始。
 */
export async function recordCapabilityEvidence(
  dataDir: string,
  config: LaunchConfig,
  evidence: ProbeEvidence,
  product = "",
): Promise<ConfigAssessment> {
  const key = path.resolve(dataDir);
  const previous = evidenceWriteQueues.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(async () => {
    const file = await loadEvidenceFile(dataDir);
    const existing = file.records[config.id];
    const sameIdentity =
      existing !== undefined &&
      existing.version === config.version &&
      existing.profile === config.profile &&
      existing.identityHash === config.identityHash;
    const capabilities: ProbeEvidence["capabilities"] = sameIdentity
      ? { ...existing.evidence.capabilities }
      : {};
    for (const [name, claim] of Object.entries(evidence.capabilities)) {
      if (claim) capabilities[name as keyof typeof capabilities] = claim;
    }
    const mergedEvidence: ProbeEvidence = { ...evidence, capabilities };
    file.records[config.id] = {
      configId: config.id,
      version: config.version,
      profile: config.profile,
      identityHash: config.identityHash ?? "",
      executable: config.executable,
      product: product || existing?.product || "",
      evidence: mergedEvidence,
      recordedAt: new Date().toISOString(),
    };
    await mkdir(dataDir, { recursive: true });
    const target = capabilityEvidencePath(dataDir);
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
    await rename(temp, target);
    return assess(config, mergedEvidence);
  });
  const tracked = run.catch(() => undefined);
  evidenceWriteQueues.set(key, tracked);
  try {
    return await run;
  } finally {
    if (evidenceWriteQueues.get(key) === tracked) {
      evidenceWriteQueues.delete(key);
    }
  }
}

/**
 * 为当前项目选中的 Agent 加载并重评估证据。
 *
 * 只返回有证据记录的配置；`assess` 会因为版本/profile/入口指纹不匹配把
 * 对应条目降级成 unknown（带 gaps），读模型据此不授予能力。
 */
export async function loadCapabilityAssessments(
  state: ProjectState,
  dataDir: string = state.dataDir,
): Promise<CapabilitySet[]> {
  const file = await loadEvidenceFile(dataDir);
  const byConfigId = new Map<string, ConfigAssessment>();
  for (const agent of [state.agent ?? null, state.leadAgent ?? null]) {
    if (!agent) continue;
    const config = configFor(agent);
    if (byConfigId.has(config.id)) continue;
    const record = file.records[config.id];
    if (!record) continue;
    byConfigId.set(config.id, assess(config, record.evidence));
  }
  return [...byConfigId.values()];
}

/** 按配置身份直接查某条能力是否仍为 verified（不依赖 state 里选中的是哪个 Agent）。 */
export async function hasVerifiedCapabilityFor(
  config: LaunchConfig,
  capability: string,
  dataDir: string,
): Promise<boolean> {
  const file = await loadEvidenceFile(dataDir);
  const record = file.records[config.id];
  if (!record) return false;
  const assessment = assess(config, record.evidence);
  const stateValue =
    assessment.capabilities[capability as keyof CapabilitySet["capabilities"]]
      ?.state;
  return stateValue === "verified";
}

/** 查某个配置当前是否已有一条 verified 的能力（重评估之后）。 */
export async function hasVerifiedCapability(
  state: ProjectState,
  agentConfig: LaunchConfig,
  capability: string,
  dataDir: string = state.dataDir,
): Promise<boolean> {
  const assessments = await loadCapabilityAssessments(state, dataDir);
  const found = assessments.find((item) => item.configId === agentConfig.id);
  const stateValue = found?.capabilities[
    capability as keyof CapabilitySet["capabilities"]
  ]?.state;
  return stateValue === "verified";
}
