/**
 * 逐配置 live 预算（T04/T05/T23）。
 *
 * 每次模型回合发送前先预留；重试重新预留；预算耗尽时适配器不被调用，
 * 因此新增模型回合数为零。
 */
import { readFileSync } from "node:fs";
const asStringArray = (value) => Array.isArray(value)
    ? value.filter((item) => typeof item === "string")
    : [];
const asStringRecord = (value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return undefined;
    }
    const entries = Object.entries(value).filter((entry) => typeof entry[1] === "string");
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};
export function loadLiveProfiles(file = process.env.BOSS_TEST_PROFILES) {
    if (!file)
        throw new Error("BOSS_TEST_PROFILES is not set");
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const list = Array.isArray(parsed)
        ? parsed
        : parsed.profiles ?? parsed.configs ?? parsed.items;
    if (!Array.isArray(list) || list.length === 0) {
        throw new Error("BOSS_TEST_PROFILES has no profiles");
    }
    return list.map((raw, index) => {
        const profile = (raw ?? {});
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
            requestedModel: typeof profile.requestedModel === "string"
                ? profile.requestedModel
                : null,
            version: typeof profile.version === "string" ? profile.version : null,
            consumed: Number(profile.consumed ?? 0),
            profile: typeof profile.profile === "string" ? profile.profile : id,
            env: asStringRecord(profile.env),
        };
    });
}
export function profileToConfig(profile) {
    return {
        id: profile.configId,
        candidateId: profile.id,
        executable: profile.executable,
        argv: profile.argv,
        cwd: null,
        profile: profile.profile ?? profile.id,
        version: profile.version,
        identityHash: profile.id,
        transport: profile.argv.includes("acp")
            ? "acp"
            : profile.argv.includes("app-server")
                ? "app-server"
                : "command",
        requestedModel: profile.requestedModel,
        env: profile.env,
    };
}
export class LiveBudget {
    #limits = new Map();
    #used = new Map();
    constructor(profiles) {
        for (const profile of profiles) {
            this.#limits.set(profile.configId, Math.max(0, Math.floor(profile.callLimit) - Math.floor(profile.consumed ?? 0)));
        }
    }
    reserve(configId) {
        const limit = this.#limits.get(configId) ?? 0;
        const used = this.#used.get(configId) ?? 0;
        if (used >= limit)
            return null;
        this.#used.set(configId, used + 1);
        return { configId, reservedAt: new Date().toISOString() };
    }
    remaining(configId) {
        return Math.max(0, (this.#limits.get(configId) ?? 0) - (this.#used.get(configId) ?? 0));
    }
    used(configId) {
        return this.#used.get(configId) ?? 0;
    }
}
/** 包装 RuntimePort：只有普通消息（模型回合）消耗预算。 */
export function budgetedPort(port, configId, budget) {
    return {
        probe: (config) => port.probe(config),
        start: (context) => port.start(context),
        events: (session) => port.events(session),
        cancel: (session) => port.cancel(session),
        resume: (context, nativeRef) => port.resume(context, nativeRef),
        stop: (session) => port.stop(session),
        collect: (session) => port.collect(session),
        async send(session, input) {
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
//# sourceMappingURL=live-budget.js.map