/**
 * 入口解析（T02）。
 *
 * 把发现来源给出的线索收敛为 Candidate：桌面包内的真实 CLI、npm/脚本
 * 包装器背后的模块、快捷方式目标与已知用户目录。只读文件系统，不执行
 * 产品，不声明任何会话能力。
 */
import { basename, dirname, expandKnownRoot, joinWindows, matchRuleByEntryPath, matchRuleByHint, matchRuleByName, matchRuleByPath, normalizeProductLabel, } from "./products.js";
const INTERPRETER = /(^|[\\/])(node|nodejs|python|python3|pythonw|bun|deno|pwsh|powershell|cmd)\.exe$/i;
const firstScriptArgument = (value) => {
    if (!value)
        return null;
    const quoted = /"([^"]+)"/.exec(value);
    if (quoted?.[1])
        return quoted[1];
    const token = value.trim().split(/\s+/)[0];
    return token && token.length > 0 ? token : null;
};
const STATE_RANK = {
    present: 0,
    unreadable: 1,
    missing: 2,
    unresolved: 3,
};
const normalize = (path) => path.replace(/\//g, "\\").replace(/\\+/g, "\\").replace(/\\$/, "");
const canonical = (path) => path === null ? "" : normalize(path).toLowerCase();
const stripExtension = (name) => name.replace(/\.(exe|cmd|bat|com|mjs|cjs|js|lnk)$/i, "");
const productFromHint = (hint, path) => {
    const rule = matchRuleByHint(hint);
    if (rule)
        return rule.product;
    const trimmed = normalizeProductLabel(hint.trim());
    if (trimmed &&
        !/\.(exe|cmd|bat|com|mjs|cjs|js|ico|lnk)$/i.test(basename(trimmed))) {
        return trimmed;
    }
    if (path) {
        const base = stripExtension(basename(path));
        if (/^(github|app|main|launcher|start|start_all|code)$/i.test(base)) {
            const parent = basename(dirname(path));
            if (parent)
                return parent;
        }
        return base || hint;
    }
    return hint;
};
const unique = (values) => [
    ...new Set(values.filter((value) => Boolean(value))),
];
const inspect = async (fs, path) => {
    const stat = await fs.stat(path);
    if (!stat.exists)
        return "missing";
    if (!stat.readable)
        return "unreadable";
    return "present";
};
const executableRank = (name) => {
    const lower = name.toLowerCase();
    if (lower.endsWith(".exe"))
        return 0;
    if (lower.endsWith(".cmd") || lower.endsWith(".bat"))
        return 1;
    if (lower.endsWith(".mjs") || lower.endsWith(".cjs") || lower.endsWith(".js"))
        return 2;
    return 3;
};
/** 在安装目录里找启动器文件；优先 .exe。 */
const findLauncherInDir = async (rule, dir, fs) => {
    let entries;
    try {
        entries = await fs.readdir(dir);
    }
    catch {
        return null;
    }
    const matches = entries
        .filter((entry) => !entry.isDirectory)
        .filter((entry) => rule.matchNames.includes(entry.name.toLowerCase()))
        .map((entry) => joinWindows(dir, entry.name))
        .sort((left, right) => executableRank(basename(left)) - executableRank(basename(right)));
    return matches[0] ?? null;
};
const NON_LAUNCHER = /^(unins|uninst|uninstall|setup|update|updater|crashpad|helper|service|report|feedback|elevate|vc_redist|dpinst|installer)/i;
/** 未知产品的安装目录：取最像产品名的可执行文件，排除卸载器与更新器。 */
const findExecutableInDir = async (dir, fs, productHint) => {
    let entries;
    try {
        entries = await fs.readdir(dir);
    }
    catch {
        return null;
    }
    const executables = entries
        .filter((entry) => !entry.isDirectory &&
        /\.(exe|cmd|bat)$/i.test(entry.name) &&
        !NON_LAUNCHER.test(entry.name))
        .map((entry) => entry.name);
    if (executables.length === 0)
        return null;
    const keyOf = (value) => value
        .toLowerCase()
        .replace(/\.[a-z0-9]+$/, "")
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
    const hintKey = keyOf(productHint ?? "");
    const score = (name) => {
        const key = keyOf(name);
        if (hintKey && (key === hintKey || key.includes(hintKey) || hintKey.includes(key))) {
            return 0;
        }
        return /app$/i.test(key) ? 2 : 1;
    };
    executables.sort((left, right) => score(left) - score(right) || left.length - right.length);
    return joinWindows(dir, executables[0] ?? "");
};
/**
 * 从启动器或安装根找包内真实入口。若声明的内部入口一个都不存在，
 * 返回首个预期路径并标 missing，避免把“看得见的包装器”当成可用引擎。
 */
const findInner = async (rule, base, fs, launcher) => {
    let firstMissing = null;
    for (const relative of rule.innerCandidates) {
        const candidate = joinWindows(base, relative);
        const state = await inspect(fs, candidate);
        if (state === "present" || state === "unreadable") {
            return { path: candidate, state, launcher };
        }
        if (!firstMissing) {
            firstMissing = { path: candidate, state: "missing", launcher };
        }
    }
    return firstMissing;
};
const knownRootCandidates = (rule, env) => rule.knownRoots
    .map((root) => expandKnownRoot(root, env))
    .filter((path) => path.length > 0);
/** 解析 .cmd/.bat 里指向同目录模块或 EXE 的目标。 */
export const parseWrapperTargets = (text, wrapperPath) => {
    const base = dirname(wrapperPath);
    const candidates = [];
    const quoted = /"([^"\r\n]+)"/g;
    for (const match of text.matchAll(quoted)) {
        const raw = match[1] ?? "";
        if (/%[~]?dp0[%\\/]/i.test(raw)) {
            candidates.push(joinWindows(base, raw.replace(/^"?%[~]?dp0[%]?[\\/]?/i, "")));
        }
        else if (/^(?:[A-Za-z]:[\\/]|\\\\)/.test(raw)) {
            candidates.push(normalize(raw));
        }
    }
    const relative = /(node_modules[\\/][^"\r\n\s]+)/i.exec(text);
    if (relative?.[1]) {
        candidates.push(joinWindows(base, relative[1]));
    }
    return unique(candidates);
};
const inspectWrapper = async (fs, wrapperPath) => {
    let text;
    try {
        text = await fs.readText(wrapperPath);
    }
    catch {
        return null;
    }
    for (const candidate of parseWrapperTargets(text, wrapperPath)) {
        const state = await inspect(fs, candidate);
        if (state === "present" || state === "unreadable") {
            return { path: candidate, state };
        }
    }
    return null;
};
const pickLauncher = (current, incoming) => {
    if (!incoming)
        return current;
    if (!current)
        return incoming;
    const currentIsShortcut = current.toLowerCase().endsWith(".lnk");
    const incomingIsShortcut = incoming.toLowerCase().endsWith(".lnk");
    if (currentIsShortcut && !incomingIsShortcut)
        return incoming;
    return current;
};
export const resolveHint = async (hint, sources) => {
    const fs = sources.fs;
    const checkedAt = new Date().toISOString();
    const hintPath = hint.path ? normalize(hint.path) : null;
    const target = hint.target ? normalize(hint.target) : hintPath;
    const targetStat = target ? await fs.stat(target) : null;
    const hintRule = hint.productHint
        ? matchRuleByHint(hint.productHint)
        : null;
    // 只有文件名本身命中规则、目标目录是安装根、或产品名明确时，才套用
    // 该产品的包内布局；路径里恰好出现产品名不构成“这是它的启动器”。
    const nameRule = (target ? matchRuleByName(target) : null) ??
        (hintPath ? matchRuleByName(hintPath) : null);
    const directoryRule = targetStat?.isDirectory
        ? ((target ? matchRuleByPath(target) : null) ??
            (hintPath ? matchRuleByPath(hintPath) : null) ??
            hintRule)
        : null;
    const rule = nameRule ??
        directoryRule ??
        (target ? matchRuleByEntryPath(target) : null) ??
        hintRule;
    let product = rule?.product ?? productFromHint(hint.productHint ?? "", target ?? hintPath);
    if (!rule && target && INTERPRETER.test(basename(target))) {
        // node.exe / python.exe 是宿主，不是产品名；用快捷方式或首个脚本命名。
        const script = firstScriptArgument(hint.arguments);
        if (hintPath?.toLowerCase().endsWith(".lnk")) {
            product = stripExtension(basename(hintPath)) || product;
        }
        else if (script) {
            product = stripExtension(basename(script)) || product;
        }
    }
    const kind = rule?.kind ?? "unknown";
    let launcher = hintPath;
    let entrypoint = target;
    let entryState = "unresolved";
    const version = hint.version;
    if (!hintPath && !target) {
        entryState = "unresolved";
    }
    else if (hint.configOnly) {
        entryState = "unresolved";
        entrypoint = null;
        launcher = null;
    }
    else if (rule && rule.knownRoots.length > 0) {
        // 转发器背后的真实入口优先；转发器本身保留为 launcher/source。
        const known = knownRootCandidates(rule, sources.env);
        let resolved = null;
        for (const candidate of known) {
            const state = await inspect(fs, candidate);
            if (state !== "missing") {
                resolved = { path: candidate, state };
                break;
            }
        }
        if (!resolved && target) {
            const wrapper = await inspectWrapper(fs, target);
            if (wrapper)
                resolved = wrapper;
        }
        if (resolved) {
            entrypoint = resolved.path;
            entryState = resolved.state;
        }
        else {
            entrypoint = target;
            entryState = target ? await inspect(fs, target) : "unresolved";
        }
    }
    else if (rule && target) {
        const targetStat = await fs.stat(target);
        if (targetStat.isDirectory) {
            const launcherInDir = await findLauncherInDir(rule, target, fs);
            const inner = await findInner(rule, target, fs, launcherInDir);
            if (inner) {
                entrypoint = inner.path;
                entryState = inner.state;
                launcher = launcherInDir ?? target;
            }
            else if (launcherInDir) {
                entrypoint = launcherInDir;
                entryState = await inspect(fs, launcherInDir);
                launcher = launcherInDir;
            }
            else {
                entrypoint = null;
                entryState = "unresolved";
            }
        }
        else {
            const targetState = await inspect(fs, target);
            if (targetState !== "present") {
                entrypoint = target;
                entryState = targetState;
            }
            else {
                const inner = await findInner(rule, dirname(target), fs, target);
                if (inner && inner.state !== "missing") {
                    entrypoint = inner.path;
                    entryState = inner.state;
                    launcher = target;
                }
                else {
                    const wrapper = /\.(cmd|bat)$/i.test(target) ? await inspectWrapper(fs, target) : null;
                    if (wrapper) {
                        entrypoint = wrapper.path;
                        entryState = wrapper.state;
                        launcher = target;
                    }
                    else if (inner) {
                        // 声明的内部入口缺失：保留预期路径，交给 T03 报缺。
                        entrypoint = inner.path;
                        entryState = "missing";
                        launcher = target;
                    }
                    else {
                        entrypoint = target;
                        entryState = targetState;
                    }
                }
            }
        }
    }
    else {
        // 未知产品：只登记线索，不执行、不声称能力。
        const path = target ?? hintPath;
        if (!path) {
            entrypoint = null;
            entryState = "unresolved";
        }
        else {
            const pathStat = await fs.stat(path);
            if (pathStat.isDirectory) {
                const executable = await findExecutableInDir(path, fs, hint.productHint ?? null);
                if (executable) {
                    entrypoint = executable;
                    entryState = await inspect(fs, executable);
                    launcher = path;
                }
                else {
                    entrypoint = null;
                    entryState = "unresolved";
                    launcher = path;
                }
            }
            else {
                entrypoint = path;
                entryState = await inspect(fs, path);
            }
        }
    }
    if (hintPath?.toLowerCase().endsWith(".lnk")) {
        launcher = hintPath;
    }
    const sourcePaths = unique([
        hintPath,
        target,
        entrypoint,
        hint.source,
    ]);
    const evidence = [
        {
            source: hint.source,
            locator: hintPath ?? hint.productHint ?? "<none>",
            checkedAt,
            detail: `entryState=${entryState}`,
        },
    ];
    if (target && target !== hintPath) {
        evidence.push({
            source: `${hint.source}:target`,
            locator: target,
            checkedAt,
            detail: `entryState=${entryState}`,
        });
    }
    return {
        product,
        kind,
        launcher,
        entrypoint,
        arguments: hint.arguments ?? null,
        entryState,
        version,
        sources: sourcePaths,
        evidence,
    };
};
export const mergeEntries = (entries) => {
    const merged = new Map();
    for (const entry of entries) {
        // 相同实际入口就是同一安装；但 node.exe/python.exe 启动不同脚本是
        // 不同配置，参数必须进入键。普通应用忽略快捷方式参数，仍按入口归并。
        const entryPath = entry.entrypoint ?? entry.launcher ?? "";
        const interpreterKey = INTERPRETER.test(entryPath)
            ? (entry.arguments ?? "").trim().toLowerCase()
            : "";
        const key = `${canonical(entry.entrypoint ?? entry.launcher ?? entry.sources[0] ?? entry.product)}|${interpreterKey}`;
        const existing = merged.get(key);
        if (!existing) {
            merged.set(key, {
                ...entry,
                sources: unique(entry.sources),
                evidence: [...entry.evidence],
            });
            continue;
        }
        existing.sources = unique([...existing.sources, ...entry.sources]);
        existing.evidence.push(...entry.evidence);
        existing.launcher = pickLauncher(existing.launcher, entry.launcher);
        if (!existing.arguments && entry.arguments) {
            existing.arguments = entry.arguments;
        }
        if (STATE_RANK[entry.entryState] < STATE_RANK[existing.entryState]) {
            existing.entryState = entry.entryState;
            existing.entrypoint = entry.entrypoint;
        }
        else if (entry.entryState === existing.entryState &&
            !existing.entrypoint &&
            entry.entrypoint) {
            existing.entrypoint = entry.entrypoint;
        }
        if (entry.kind !== "unknown" &&
            (existing.kind === "unknown" || entry.product.length > existing.product.length)) {
            existing.product = entry.product;
            existing.kind = entry.kind;
        }
        else if (entry.product.length > existing.product.length) {
            existing.product = entry.product;
        }
        if (!existing.version && entry.version)
            existing.version = entry.version;
    }
    return [...merged.values()];
};
//# sourceMappingURL=resolve.js.map