/**
 * Git 客户端选择与受限调用（T18）。
 *
 * 只使用已核实的绝对路径，子进程拿到最小环境；包内 Git 优先于系统 Git。
 * 本卡只提供客户端与事实，不建仓、不写用户目录。
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
export class GitUnavailableError extends Error {
    candidates;
    constructor(candidates) {
        super("no verified Git client available");
        this.name = "GitUnavailableError";
        this.candidates = candidates;
    }
}
const lower = (value) => value.toLowerCase();
const versionOf = (gitPath) => {
    const result = spawnSync(gitPath, ["--version"], {
        encoding: "utf8",
        timeout: 10_000,
        windowsHide: true,
    });
    if (result.status !== 0)
        return null;
    return (result.stdout ?? "").trim() || null;
};
const addCandidate = (list, seen, gitPath, source) => {
    if (!gitPath)
        return;
    const normalized = path.normalize(gitPath);
    const key = lower(normalized);
    if (seen.has(key))
        return;
    seen.add(key);
    const exists = existsSync(normalized);
    const version = exists ? versionOf(normalized) : null;
    list.push({
        path: normalized,
        version,
        source,
        verified: Boolean(exists && version),
    });
};
/** 现场候选：包内 Git、手动指定、系统安装与 PATH。 */
export function detectGitCandidates(options = {}) {
    const candidates = [];
    const seen = new Set();
    const appRoot = options.appRoot ?? path.dirname(process.execPath);
    addCandidate(candidates, seen, process.env.BOSS_GIT, "manual");
    addCandidate(candidates, seen, path.join(appRoot, "resources", "git", "cmd", "git.exe"), "packaged");
    // 内部验证包的布局：`boss.cmd` 启动 `node\node.exe`，MinGit 在包根
    // 的 `mingit/`，因此从可执行文件目录向上一级找。
    addCandidate(candidates, seen, path.join(appRoot, "mingit", "cmd", "git.exe"), "packaged");
    addCandidate(candidates, seen, path.join(appRoot, "..", "mingit", "cmd", "git.exe"), "packaged");
    if (process.env.BOSS_HOME) {
        addCandidate(candidates, seen, path.join(process.env.BOSS_HOME, "mingit", "cmd", "git.exe"), "packaged");
    }
    const resourcesPath = process
        .resourcesPath;
    if (resourcesPath) {
        addCandidate(candidates, seen, path.join(resourcesPath, "git", "cmd", "git.exe"), "packaged");
    }
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const localAppData = process.env.LOCALAPPDATA;
    addCandidate(candidates, seen, path.join(programFiles, "Git", "cmd", "git.exe"), "system");
    addCandidate(candidates, seen, path.join(programFilesX86, "Git", "cmd", "git.exe"), "system");
    if (localAppData) {
        addCandidate(candidates, seen, path.join(localAppData, "Programs", "Git", "cmd", "git.exe"), "system");
    }
    const where = spawnSync(process.platform === "win32" ? "where" : "which", ["git"], { encoding: "utf8", timeout: 10_000, windowsHide: true });
    if (where.status === 0) {
        for (const line of (where.stdout ?? "").split(/\r?\n/)) {
            const trimmed = line.trim();
            if (trimmed)
                addCandidate(candidates, seen, trimmed, "system");
        }
    }
    return candidates;
}
const clientEnv = (gitPath) => {
    const env = {};
    for (const key of [
        "SystemRoot",
        "windir",
        "COMSPEC",
        "PATHEXT",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "HOME",
        "APPDATA",
        "LOCALAPPDATA",
    ]) {
        const value = process.env[key];
        if (value)
            env[key] = value;
    }
    env.PATH = path.dirname(gitPath);
    env.GIT_TERMINAL_PROMPT = "0";
    return env;
};
/** 选择第一个已核实的客户端；包内优先，其次系统，最后手动。 */
export function selectGit(_project, candidates = detectGitCandidates()) {
    const order = {
        packaged: 0,
        system: 1,
        manual: 2,
    };
    const chosen = [...candidates]
        .filter((candidate) => candidate.verified && existsSync(candidate.path))
        .sort((left, right) => order[left.source] - order[right.source] ||
        left.path.localeCompare(right.path))[0];
    if (!chosen)
        throw new GitUnavailableError(candidates);
    return {
        path: chosen.path,
        version: chosen.version,
        source: chosen.source,
        verified: true,
        env: clientEnv(chosen.path),
    };
}
export function runGit(client, args, cwd) {
    const result = spawnSync(client.path, args, {
        cwd,
        encoding: "utf8",
        timeout: 60_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        env: { ...client.env },
    });
    return {
        exitCode: result.status ?? (result.error ? 128 : 1),
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
        signal: result.signal ?? null,
        error: result.error ? result.error.message : null,
        ...(result.error && "code" in result.error
            ? { code: String(result.error.code) }
            : {}),
    };
}
//# sourceMappingURL=git-client.js.map