/**
 * 已知产品与包内入口的相对布局（T02）。
 *
 * 发现器只登记入口与证据，不执行产品、不声明会话能力。相对布局来自
 * 设计稿第 6 节的本机实测记录；找不到时保留缺项，由 T03 探测。
 */
export const PRODUCT_RULES = [
    {
        id: "codex",
        product: "Codex",
        kind: "agent",
        matchNames: ["codex.exe", "codex.cmd", "codex"],
        matchPathFragments: ["openai.codex", "\\codex\\"],
        innerCandidates: ["resources/codex.exe", "codex.exe"],
        knownRoots: [],
        configDirHints: [".codex"],
    },
    {
        id: "opencode",
        product: "OpenCode",
        kind: "agent",
        matchNames: ["opencode.exe", "opencode-cli.exe", "opencode.cmd", "opencode"],
        matchPathFragments: ["\\opencode\\", "opencode"],
        innerCandidates: [
            "resources/opencode-cli.exe",
            "resources/opencode-cli",
            "opencode-cli.exe",
        ],
        knownRoots: [],
        configDirHints: [".config/opencode"],
    },
    {
        id: "dsh",
        product: "DeepSeek Harness",
        kind: "agent",
        matchNames: [
            "dsh.cmd",
            "dsh.exe",
            "deepseekharness.exe",
            "deepseek-harness.exe",
            "deepseek harness.exe",
            "deepseek harness",
        ],
        matchPathFragments: ["deepseek harness", "deepseek-harness", "\\dsh\\"],
        innerCandidates: [
            "resources/runtime/cli/bin/dsh.cmd",
            "resources/cli/bin/dsh.cmd",
            "resources/runtime/cli/bin/dsh.exe",
            "cli/bin/dsh.cmd",
        ],
        knownRoots: [],
        configDirHints: [".dsh", ".deepseek-harness"],
    },
    {
        id: "claude-code",
        product: "Claude Code",
        kind: "agent",
        matchNames: ["claude.exe", "claude.cmd", "claude"],
        matchPathFragments: ["@anthropic-ai\\claude-code", "claude-code"],
        innerCandidates: [],
        knownRoots: [],
        configDirHints: [".claude"],
    },
    {
        id: "zcode",
        product: "ZCode",
        kind: "agent",
        matchNames: ["zcode.exe", "zcode.cjs", "zcode.js", "zcode"],
        matchPathFragments: ["\\zcode\\", "\\glm\\zcode"],
        innerCandidates: ["resources/glm/zcode.cjs", "resources/glm/zcode.js", "zcode.cjs"],
        knownRoots: [],
        configDirHints: [".zcode"],
    },
    {
        id: "copilot-cli",
        product: "GitHub Copilot CLI",
        kind: "agent",
        matchNames: ["copilot.exe", "copilot.cmd"],
        // 只认 SDK 安装根；\\copilot\\ 会误吞 Microsoft Copilot 桌面与 ima.copilot。
        matchPathFragments: ["github-copilot-sdk", "copilot-shim"],
        innerCandidates: [],
        knownRoots: [
            { env: "LOCALAPPDATA", parts: ["github-copilot-sdk", "cli", "copilot.exe"] },
        ],
        configDirHints: [],
    },
    {
        id: "workbuddy-codebuddy",
        product: "WorkBuddy / CodeBuddy Code",
        kind: "agent",
        matchNames: [
            "workbuddy.exe",
            "workbuddy",
            "codebuddy.exe",
            "codebuddy.cmd",
            "codebuddy",
            "codebuddy-lite-wb.mjs",
        ],
        matchPathFragments: ["workbuddy", "codebuddy"],
        innerCandidates: [
            "resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs",
            "resources/cli/dist/codebuddy-lite-wb.mjs",
            "resources/cli/dist/codebuddy.mjs",
            "cli/dist/codebuddy-lite-wb.mjs",
        ],
        knownRoots: [],
        configDirHints: [],
    },
    {
        id: "trae-cn",
        product: "TRAE CN",
        kind: "cli",
        matchNames: ["trae-cn.cmd", "trae-cn.exe", "trae.exe"],
        matchPathFragments: ["trae cn", "trae-cn"],
        innerCandidates: [],
        knownRoots: [],
        configDirHints: [],
    },
    {
        id: "qoder-cn",
        product: "Qoder CN",
        kind: "desktop",
        matchNames: ["qoder.exe", "qoder.cmd"],
        matchPathFragments: ["qoder"],
        innerCandidates: [],
        knownRoots: [],
        configDirHints: [],
    },
    {
        id: "coopanion",
        product: "Coopanion",
        kind: "desktop",
        matchNames: ["coopanion.exe"],
        matchPathFragments: ["coopanion"],
        innerCandidates: [],
        knownRoots: [],
        configDirHints: [],
    },
    {
        id: "doubao-work",
        product: "豆包工作",
        kind: "desktop",
        matchNames: ["doubao.exe", "doubao-work.exe"],
        matchPathFragments: ["doubao"],
        innerCandidates: [],
        knownRoots: [],
        configDirHints: [],
    },
    {
        id: "gemini-cli",
        product: "Gemini CLI",
        kind: "unknown",
        matchNames: ["gemini.exe", "gemini.cmd", "gemini"],
        matchPathFragments: ["\\gemini\\"],
        innerCandidates: [],
        knownRoots: [],
        configDirHints: [".gemini"],
    },
];
/**
 * 已知产品之外的线索词。只把与 AI/agent 工具相关的未知入口列为候选，
 * 避免把每个已安装应用、PDF 快捷方式和 MSIX 组件都当成可派工岗位。
 */
const HINT_PATTERNS = [
    /antigravity/,
    /minimax/,
    /teleagent/,
    /gemini/,
    /claude/,
    /codex/,
    /copilot/,
    /cursor/,
    /windsurf/,
    /aider/,
    /\bcline\b/,
    /\bcontinue\b/,
    /qwen/,
    /\bkimi\b/,
    /doubao/,
    /coopanion/,
    /\btrae\b/,
    /qoder/,
    /workbuddy/,
    /codebuddy/,
    /\bdsh\b/,
    /deepseek/,
    /opencode/,
    /zcode/,
    /chatgpt/,
    /ollama/,
    /lm ?studio/,
    /comate/,
    /marcs/,
    /tongyi/,
    /豆包/,
    /通义/,
    /文心/,
    /灵码/,
    /智谱/,
];
export const isInterestingHint = (value) => {
    const text = value.replace(/\\/g, "/").toLowerCase();
    return HINT_PATTERNS.some((pattern) => pattern.test(text));
};
const lower = (value) => value.replace(/\\/g, "/").toLowerCase();
export const basename = (path) => {
    const normalized = path.replace(/\\/g, "/");
    const index = normalized.lastIndexOf("/");
    return index >= 0 ? normalized.slice(index + 1) : normalized;
};
export const dirname = (path) => {
    const normalized = path.replace(/\\/g, "/");
    const index = normalized.lastIndexOf("/");
    return index > 0 ? normalized.slice(0, index) : "";
};
export const joinWindows = (...parts) => {
    const [head, ...rest] = parts;
    let joined = head ?? "";
    for (const part of rest) {
        if (!part)
            continue;
        joined = `${joined.replace(/[\\/]+$/, "")}/${part.replace(/^[\\/]+/, "")}`;
    }
    return joined.replace(/\//g, "\\");
};
export const matchRuleByName = (name) => {
    const nameLower = basename(name).toLowerCase();
    return (PRODUCT_RULES.find((rule) => rule.matchNames.includes(nameLower)) ?? null);
};
export const matchRuleByPath = (path) => {
    const byName = matchRuleByName(path);
    if (byName)
        return byName;
    const pathLower = lower(path);
    const byFragment = PRODUCT_RULES.find((rule) => rule.matchPathFragments.some((fragment) => pathLower.includes(fragment)));
    return byFragment ?? null;
};
const VERSION_SUFFIX = /\s+(?:version\s*)?v?\d+(?:\.\d+){1,4}(?:[-+][0-9a-z.]+)?\s*$/i;
/** 去掉卸载记录里常见的尾部版本号，如 “Ollama version 0.40.19”。 */
export const normalizeProductLabel = (value) => value.replace(VERSION_SUFFIX, "").replace(/\s+/g, " ").trim();
/**
 * 无扩展名的转发器（VS Code 的 copilot-shim\copilot）需要看路径片段；
 * 单独的 “Copilot” 卸载记录不能被当成 GitHub Copilot CLI。
 */
export const matchRuleByEntryPath = (path) => {
    const pathLower = lower(path);
    const base = basename(path).toLowerCase();
    if (base !== "copilot")
        return null;
    if (pathLower.includes("copilot-shim") ||
        pathLower.includes("github-copilot-sdk")) {
        return PRODUCT_RULES.find((rule) => rule.id === "copilot-cli") ?? null;
    }
    return null;
};
export const matchRuleByHint = (hint) => {
    const hintLower = hint.replace(/\\/g, "/").toLowerCase();
    const normalized = normalizeProductLabel(hintLower);
    const firstToken = normalized.split(/[\s/\\()[\]]+/)[0] ?? normalized;
    return (PRODUCT_RULES.find((rule) => rule.configDirHints.some((dir) => hintLower.endsWith(dir.toLowerCase())) ||
        // 产品名提示只认完整文件名/完整产品名；不能用 endsWith("copilot")
        // 把 Microsoft Copilot 桌面当成 GitHub Copilot CLI。
        rule.matchNames.some((name) => hintLower === name) ||
        rule.id === hintLower ||
        rule.id === normalized ||
        rule.id === firstToken ||
        rule.product.toLowerCase() === normalized) ?? null);
};
/** 展开 `${ENV}/...` 形式的已知根。 */
export const expandKnownRoot = (root, env) => {
    const base = env[root.env];
    if (!base)
        return "";
    return joinWindows(base, ...root.parts);
};
//# sourceMappingURL=products.js.map