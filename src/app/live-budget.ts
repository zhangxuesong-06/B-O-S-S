/**
 * 逐配置 live 预算（T04/T05/T23）。
 *
 * 每次模型回合发送前先预留；重试重新预留；预算耗尽时适配器不被调用，
 * 因此新增模型回合数为零。
 */

import { readFileSync } from "node:fs";

import type {
  DeliveryReceipt,
  LaunchConfig,
  MemberInput,
  RuntimePort,
} from "../core/contracts.js";

export interface LiveProfile {
  id: string;
  configId: string;
  product: string;
  executable: string;
  argv: string[];
  roles: string[];
  allowedRoots: string[];
  callLimit: number;
  timeoutMs: number;
  requestedModel: string | null;
  version: string | null;
  /** 已消耗的模型回合；预算从 callLimit 中扣除。 */
  consumed?: number;
  /** 工具内部 profile；缺省用配置 id。 */
  profile?: string;
  /** 启动环境变量；只放权限/行为开关，不放凭据。 */
  env?: Record<string, string>;
}

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

const asStringRecord = (value: unknown): Record<string, string> | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

export function loadLiveProfiles(file = process.env.BOSS_TEST_PROFILES): LiveProfile[] {
  if (!file) throw new Error("BOSS_TEST_PROFILES is not set");
  const parsed = JSON.parse(readFileSync(file, "utf8")) as {
    profiles?: unknown;
    configs?: unknown;
    items?: unknown;
  };
  const list = Array.isArray(parsed)
    ? parsed
    : parsed.profiles ?? parsed.configs ?? parsed.items;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error("BOSS_TEST_PROFILES has no profiles");
  }
  return list.map((raw, index) => {
    const profile = (raw ?? {}) as Record<string, unknown>;
    const id = String(profile.id ?? `profile-${index + 1}`);
    return {
      id,
      configId: String(profile.configId ?? id),
      product: String(profile.product ?? ""),
      executable: String(profile.executable ?? ""),
      argv: asStringArray(profile.argv),
      roles: asStringArray(profile.roles),
      allowedRoots: asStringArray(profile.allowedRoots),
      callLimit: Number(profile.callLimit ?? profile.calls ?? 1),
      timeoutMs: Number(profile.timeoutMs ?? 120_000),
      requestedModel:
        typeof profile.requestedModel === "string"
          ? profile.requestedModel
          : null,
      version: typeof profile.version === "string" ? profile.version : null,
      consumed: Number(profile.consumed ?? 0),
      profile:
        typeof profile.profile === "string" ? profile.profile : id,
      env: asStringRecord(profile.env),
    };
  });
}

export function profileToConfig(profile: LiveProfile): LaunchConfig {
  return {
    id: profile.configId,
    candidateId: profile.id,
    executable: profile.executable,
    argv: profile.argv,
    cwd: null,
    profile: profile.profile ?? profile.id,
    version: profile.version,
    identityHash: profile.id,
    transport:
      profile.argv.includes("acp")
        ? "acp"
        : profile.argv.includes("app-server")
          ? "app-server"
          : "command",
    requestedModel: profile.requestedModel,
    env: profile.env,
  };
}

export interface BudgetReservation {
  configId: string;
  reservedAt: string;
}

export class LiveBudget {
  readonly #limits = new Map<string, number>();
  readonly #used = new Map<string, number>();

  constructor(profiles: LiveProfile[]) {
    for (const profile of profiles) {
      this.#limits.set(
        profile.configId,
        Math.max(
          0,
          Math.floor(profile.callLimit) - Math.floor(profile.consumed ?? 0),
        ),
      );
    }
  }

  reserve(configId: string): BudgetReservation | null {
    const limit = this.#limits.get(configId) ?? 0;
    const used = this.#used.get(configId) ?? 0;
    if (used >= limit) return null;
    this.#used.set(configId, used + 1);
    return { configId, reservedAt: new Date().toISOString() };
  }

  remaining(configId: string): number {
    return Math.max(
      0,
      (this.#limits.get(configId) ?? 0) - (this.#used.get(configId) ?? 0),
    );
  }

  used(configId: string): number {
    return this.#used.get(configId) ?? 0;
  }
}

/** 包装 RuntimePort：只有普通消息（模型回合）消耗预算。 */
export function budgetedPort(
  port: RuntimePort,
  configId: string,
  budget: LiveBudget,
): RuntimePort {
  return {
    probe: (config) => port.probe(config),
    start: (context) => port.start(context),
    events: (session) => port.events(session),
    cancel: (session) => port.cancel(session),
    resume: (context, nativeRef) => port.resume(context, nativeRef),
    stop: (session) => port.stop(session),
    collect: (session) => port.collect(session),
    async send(session, input: MemberInput): Promise<DeliveryReceipt> {
      if (input.kind === "message" || input.kind === "answer") {
        const reservation = budget.reserve(configId);
        if (!reservation) {
          return {
            state: "unsupported",
            request: null,
            deliveryId: null,
            sentAt: new Date().toISOString(),
            detail: "live budget exhausted; model turn not sent",
          };
        }
      }
      return port.send(session, input);
    },
  };
}
