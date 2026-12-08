/** 项目设置与持久状态（T14）。 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
const DEFAULT_SETTINGS = {
    filePolicy: "auto",
    delegation: "auto",
    memberInput: false,
    concurrency: 2,
};
export function dataDirFor(root) {
    if (process.env.BOSS_DATA_DIR)
        return path.resolve(process.env.BOSS_DATA_DIR);
    // 应用数据不进用户项目：项目目录里出现 .boss 会被用户的 git 看见，
    // 也可能被 `git add -A` 带进提交。默认放到本机应用数据目录。
    const base = process.env.LOCALAPPDATA ??
        process.env.APPDATA ??
        path.join(path.resolve(root), "..");
    return path.join(base, "B-O-S-S", "projects", projectIdFor(root));
}
export function projectIdFor(root) {
    return `proj_${createHash("sha256").update(path.resolve(root)).digest("hex").slice(0, 12)}`;
}
/** 最近使用的用户工作区（桌面快捷方式从安装目录启动，不能靠 cwd 找项目）。 */
const lastWorkspaceFile = () => {
    const base = process.env.LOCALAPPDATA ?? process.env.APPDATA ?? process.cwd();
    return path.join(base, "B-O-S-S", "last-workspace.json");
};
export async function rememberWorkspace(root) {
    const file = lastWorkspaceFile();
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify({ root: path.resolve(root), updatedAt: new Date().toISOString() }, null, 2)}
`, "utf8");
}
export async function lastWorkspace() {
    try {
        const parsed = JSON.parse(await readFile(lastWorkspaceFile(), "utf8"));
        if (typeof parsed.root === "string" && parsed.root) {
            return path.resolve(parsed.root);
        }
    }
    catch {
        // 没有快捷方式记录：尝试从已有项目状态恢复。
    }
    const base = process.env.LOCALAPPDATA ?? process.env.APPDATA ?? process.cwd();
    const projects = path.join(base, "B-O-S-S", "projects");
    try {
        const entries = await readdir(projects, { withFileTypes: true });
        const candidates = [];
        for (const entry of entries) {
            if (!entry.isDirectory())
                continue;
            const file = path.join(projects, entry.name, "project.json");
            try {
                const [text, info] = await Promise.all([
                    readFile(file, "utf8"),
                    stat(file),
                ]);
                const parsed = JSON.parse(text);
                if (typeof parsed.root === "string" && parsed.root) {
                    candidates.push({ root: path.resolve(parsed.root), at: info.mtimeMs });
                }
            }
            catch {
                // 忽略读不出或不完整的项目。
            }
        }
        candidates.sort((left, right) => right.at - left.at);
        return candidates[0]?.root ?? null;
    }
    catch {
        return null;
    }
}
const stateFile = (dataDir) => path.join(dataDir, "project.json");
export async function loadProjectState(root, dataDir = dataDirFor(root)) {
    const resolvedRoot = path.resolve(root);
    await mkdir(dataDir, { recursive: true });
    try {
        const text = await readFile(stateFile(dataDir), "utf8");
        return JSON.parse(text);
    }
    catch {
        const state = {
            version: 1,
            projectId: projectIdFor(resolvedRoot),
            root: resolvedRoot,
            dataDir,
            settings: { ...DEFAULT_SETTINGS },
            daemon: { instanceId: randomUUID(), createdAt: new Date().toISOString() },
            graphs: {},
            runs: {},
        };
        await saveProjectState(state);
        return state;
    }
}
export async function saveProjectState(state) {
    await mkdir(state.dataDir, { recursive: true });
    await writeFile(stateFile(state.dataDir), `${JSON.stringify(state, null, 2)}\n`, "utf8");
}
export async function ensureDaemon(state) {
    if (state.daemon?.instanceId) {
        return { instanceId: state.daemon.instanceId, created: false, count: 1 };
    }
    state.daemon = {
        instanceId: randomUUID(),
        createdAt: new Date().toISOString(),
    };
    await saveProjectState(state);
    return { instanceId: state.daemon.instanceId, created: true, count: 1 };
}
//# sourceMappingURL=settings.js.map