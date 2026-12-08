/** 项目设置与持久状态（T14）。 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import type { TaskGraph } from "../planning/graph.js";
import type { ProjectSettings } from "../ui/settings.js";
import type { RequestRef } from "../core/contracts.js";
import type { SelectedAgent } from "../app/solo-run.js";

export interface ProjectRunState {
  runId: string;
  graphId: string;
  revision: number;
  status: "running" | "awaiting_user" | "completed" | "failed" | "blocked";
  /** 失败或阻塞原因，供 run watch 重开后显示。 */
  reason?: string;
  pendingRequests: Array<{
    request: RequestRef;
    text: string;
    command?: string | null;
  }>;
  createdAt: string;
  /** 同屏视图快照的路径；`run watch` 据此重开。 */
  viewPath?: string;
  /** 真实会话的来源，用于区分合成与现场。 */
  mode?: "live" | "synthetic";
  /** 本次运行的交付状态；没有产物时为空。 */
  delivery?: {
    previewPath: string;
    pending: number;
    deletions: number;
    status: "pending" | "applied" | "denied" | "conflict" | "blocked";
    applied?: number;
    detail?: string;
  };
  /** 本次尝试实际生效的围栏证据，交付回执据此标注来源。 */
  fenceEvidence?: string[];
  /** 宿主组合后执行的验收命令与退出码（多节点运行）。 */
  verification?: {
    command: string | null;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    attempts: number;
  };
  /** 本轮基线来自哪一次运行（后续交付需先写回前置）。 */
  baseFrom?: string;
  /** 依赖的前置交付路径。 */
  prerequisites?: string[];
}

export interface ProjectState {
  version: 1;
  projectId: string;
  root: string;
  dataDir: string;
  settings: ProjectSettings;
  /** 用户为本项目选定的成员 Agent；未选时为 null。 */
  agent?: SelectedAgent | null;
  /** 只读 Lead（DSH）；多节点运行时使用。 */
  leadAgent?: SelectedAgent | null;
  daemon: { instanceId: string; createdAt: string };
  graphs: Record<string, TaskGraph>;
  runs: Record<string, ProjectRunState>;
}

const DEFAULT_SETTINGS: ProjectSettings = {
  filePolicy: "auto",
  delegation: "auto",
  memberInput: false,
  concurrency: 2,
};

export function dataDirFor(root: string): string {
  if (process.env.BOSS_DATA_DIR) return path.resolve(process.env.BOSS_DATA_DIR);
  // 应用数据不进用户项目：项目目录里出现 .boss 会被用户的 git 看见，
  // 也可能被 `git add -A` 带进提交。默认放到本机应用数据目录。
  const base =
    process.env.LOCALAPPDATA ??
    process.env.APPDATA ??
    path.join(path.resolve(root), "..");
  return path.join(base, "B-O-S-S", "projects", projectIdFor(root));
}

export function projectIdFor(root: string): string {
  return `proj_${createHash("sha256").update(path.resolve(root)).digest("hex").slice(0, 12)}`;
}

/** 最近使用的用户工作区（桌面快捷方式从安装目录启动，不能靠 cwd 找项目）。 */
const lastWorkspaceFile = (): string => {
  const base = process.env.LOCALAPPDATA ?? process.env.APPDATA ?? process.cwd();
  return path.join(base, "B-O-S-S", "last-workspace.json");
};

export async function rememberWorkspace(root: string): Promise<void> {
  const file = lastWorkspaceFile();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    `${JSON.stringify({ root: path.resolve(root), updatedAt: new Date().toISOString() }, null, 2)}
`,
    "utf8",
  );
}

export async function lastWorkspace(): Promise<string | null> {
  try {
    const parsed = JSON.parse(await readFile(lastWorkspaceFile(), "utf8")) as {
      root?: unknown;
    };
    if (typeof parsed.root === "string" && parsed.root) {
      return path.resolve(parsed.root);
    }
  } catch {
    // 没有快捷方式记录：尝试从已有项目状态恢复。
  }
  const base = process.env.LOCALAPPDATA ?? process.env.APPDATA ?? process.cwd();
  const projects = path.join(base, "B-O-S-S", "projects");
  try {
    const entries = await readdir(projects, { withFileTypes: true });
    const candidates: Array<{ root: string; at: number }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = path.join(projects, entry.name, "project.json");
      try {
        const [text, info] = await Promise.all([
          readFile(file, "utf8"),
          stat(file),
        ]);
        const parsed = JSON.parse(text) as { root?: unknown };
        if (typeof parsed.root === "string" && parsed.root) {
          candidates.push({ root: path.resolve(parsed.root), at: info.mtimeMs });
        }
      } catch {
        // 忽略读不出或不完整的项目。
      }
    }
    candidates.sort((left, right) => right.at - left.at);
    return candidates[0]?.root ?? null;
  } catch {
    return null;
  }
}

const stateFile = (dataDir: string): string =>
  path.join(dataDir, "project.json");

export async function loadProjectState(
  root: string,
  dataDir = dataDirFor(root),
): Promise<ProjectState> {
  const resolvedRoot = path.resolve(root);
  await mkdir(dataDir, { recursive: true });
  try {
    const text = await readFile(stateFile(dataDir), "utf8");
    return JSON.parse(text) as ProjectState;
  } catch {
    const state: ProjectState = {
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

export async function saveProjectState(state: ProjectState): Promise<void> {
  await mkdir(state.dataDir, { recursive: true });
  await writeFile(
    stateFile(state.dataDir),
    `${JSON.stringify(state, null, 2)}\n`,
    "utf8",
  );
}

export async function ensureDaemon(state: ProjectState): Promise<{
  instanceId: string;
  created: boolean;
  count: 1;
}> {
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
