/** 项目设置与持久状态（T14）。 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import type { TaskGraph } from "../planning/graph.js";
import type { ProjectSettings } from "../ui/settings.js";
import type { RequestRef } from "../core/contracts.js";
import type { SelectedAgent } from "../app/solo-run.js";

/**
 * 运行启动时绑定的节点策略与实际配置（读模型据此投影窗格授权）。
 *
 * 真实运行在开始前就确定"这个节点用哪个 configId、什么权限档、哪些范围、
 * 能不能申请文件审批"。读模型不再按角色名猜（single-edit 的节点角色是
 * lead，但它的策略是 workspace-write）。
 */
export interface RunNodeBinding {
  nodeId: string;
  /** 该节点在这次运行里的窗格 id（单会话是 pane_lead，图运行是 pane_<nodeId>）。 */
  paneId: string;
  configId: string;
  attemptId: string;
  sessionId: string;
  permissionProfile: string;
  readOnly: boolean;
  allowMemberInput: boolean;
  allowAnswer: boolean;
  allowFileApproval: boolean;
  approvalOperations: string[];
  readScopes: string[];
  writeScopes: string[];
}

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
  /**
   * 本次运行真实登记的文件产物（从交付预览派生，不凭空编造）。
   * 只保存快照/预览需要的定位与哈希，不保存文件内容。
   */
  artifacts?: Array<{
    artifactId: string;
    nodeId: string;
    attemptId: string;
    path: string;
    sha256: string;
    verified: boolean;
  }>;
  /**
   * 每个节点的真实结局，按发生顺序。
   *
   * 与窗格状态分开记：`UiPane.status` 只有五档（`done` / `running` /
   * `waiting` / `awaiting_user` / `awaiting_permission`），表达不了"失败"与
   * "被挡住"。图运行收尾时把 `failed` 折成 `done`、`blocked` 折成
   * `awaiting_user`，失败的成员于是在界面上显示成"已完成"——那是肯定的错误
   * 结论。这里记原始结果，快照据此显示真实状态。
   */
  nodeResults?: Array<{
    nodeId: string;
    status: string;
    reason?: string;
  }>;
  /** 宿主组合后执行的验收命令与退出码（多节点运行）。 */
  verification?: {
    command: string | null;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    attempts: number;
    /** 宿主验收实际运行的测试文件（相对验证工作区，供 verification.run 重跑）。 */
    files?: string[];
    /** 验证副本目录；没有可重跑工作区时为 null 或缺省。 */
    workspace?: string | null;
    /** 最近一次执行时间（ISO）。 */
    executedAt?: string;
    /** 结果来源：run（运行自身）或 rerun（verification.run 重跑）。 */
    source?: string;
  };
  /**
   * 团队运行的证据摘要，快照据此给出 `run.team`。
   *
   * 只留三项：澄清请求是否真的收到了答案、决定来自哪里、实际执行了几次
   * 许可。完整证据（`TeamRunResult`）仍留在运行状态的 `team` 里，不冻进契约。
   */
  teamEvidence?: {
    askToolAnswer: string;
    userDecisionSource: string;
    executions: number;
  };
  /** 本轮基线来自哪一次运行（后续交付需先写回前置）。 */
  baseFrom?: string;
  /** 依赖的前置交付路径。 */
  prerequisites?: string[];
  /** 前置文件应有的哈希（用于交付前核对前置是否已写回，B8）。 */
  prerequisiteHashes?: Record<string, string>;
  /** 每个节点本次运行实际绑定的配置与策略；缺省时读模型按图节点回退。 */
  bindings?: Record<string, RunNodeBinding>;
  /**
   * 本运行分配过的全部尝试身份（B5）。
   *
   * 重试会替换 `bindings[nodeId]` 为当前身份，但旧尝试的身份要保留下来：
   * 快照和定位校验知道它曾经属于这次运行，迟到的停止/答复才能按"旧尝试"
   * 被明确拒绝，而不是误落到新尝试上。
   */
  attemptHistory?: Array<{
    nodeId: string;
    attemptId: string;
    sessionId: string;
    configId: string;
  }>;
  /**
   * 跑这次运行的进程（Task 9）。
   *
   * 重启对账靠它判断"运行中"是真是假：属主进程还活着就还在跑，不在了就
   * 是陈旧记录。合成运行（未选 Agent 时停在 awaiting_user）没有属主。
   */
  ownerPid?: number;
  /** 重启对账判为中断时留下的记录；正常结束的运行没有这项。 */
  recovery?: {
    at: string;
    previousStatus: "running" | "awaiting_user";
    ownerPid: number | null;
    /** 随运行一起失效的待决请求条数。 */
    expiredRequests: number;
  };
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

/**
 * Windows 上 rename 覆盖目标文件时，若读者（独立观察进程的 100ms 轮询/
 * 杀毒/索引器）短暂持有目标文件，会偶发 EPERM/EACCES/EBUSY。项目状态与
 * 最近目录都走这里做短重试，避免一次瞬时占用把正在运行的进程误判为失败。
 */
const renameWithRetry = async (temp: string, target: string): Promise<void> => {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await rename(temp, target);
      return;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (
        code !== "EPERM" &&
        code !== "EACCES" &&
        code !== "EBUSY" &&
        code !== "ENOENT"
      ) {
        throw error;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(80, 5 * (attempt + 1))),
      );
    }
  }
  throw lastError;
};

/** 读状态时的瞬时占用重试（与写侧的 rename 重试配套）。 */
const readFileWithRetry = async (file: string): Promise<string> => {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      return await readFile(file, "utf8");
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") {
        throw error;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(50, 3 * (attempt + 1))),
      );
    }
  }
  throw lastError;
};

/** 同一进程内对同一 project.json 的保存串行化（跨进程靠 rename 重试）。 */
const saveQueues = new Map<string, Promise<void>>();

/** 最近使用的用户工作区（桌面快捷方式从安装目录启动，不能靠 cwd 找项目）。 */
const lastWorkspaceFile = (): string => {
  const base = process.env.LOCALAPPDATA ?? process.env.APPDATA ?? process.cwd();
  return path.join(base, "B-O-S-S", "last-workspace.json");
};

export async function rememberWorkspace(root: string): Promise<void> {
  const file = lastWorkspaceFile();
  await mkdir(path.dirname(file), { recursive: true });
  // 同目录临时文件 + 原子替换：写失败时旧记录保持完整，不会被半截 JSON
  // 覆盖成“没有最近工作区”。
  const temp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await writeFile(
    temp,
    `${JSON.stringify({ root: path.resolve(root), updatedAt: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );
  try {
    await renameWithRetry(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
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
  const file = stateFile(dataDir);
  let text: string | null = null;
  try {
    text = await readFileWithRetry(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // 只有“文件确实不存在”才初始化新状态；权限被拒/磁盘错误必须保留原
    // 文件并给出诊断，不能用一个空状态把旧项目覆盖掉。
    if (code !== "ENOENT") {
      throw new Error(
        `cannot read project state at ${file}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  if (text === null) {
    await mkdir(dataDir, { recursive: true });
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `project state at ${file} is corrupted JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const record = parsed as Partial<ProjectState> | null;
  if (
    record === null ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    typeof record.projectId !== "string" ||
    typeof record.root !== "string" ||
    typeof record.dataDir !== "string" ||
    typeof record.graphs !== "object" ||
    record.graphs === null ||
    typeof record.runs !== "object" ||
    record.runs === null
  ) {
    throw new Error(`project state at ${file} has an invalid shape`);
  }
  // 数据根错配：这份状态不属于调用方指定的根/数据目录，直接报诊断而不是
  // 静默读写别处项目。
  if (path.resolve(record.root) !== resolvedRoot) {
    throw new Error(
      `project state at ${file} belongs to root ${record.root}, not ${resolvedRoot}`,
    );
  }
  if (path.resolve(record.dataDir) !== path.resolve(dataDir)) {
    throw new Error(
      `project state at ${file} belongs to dataDir ${record.dataDir}, not ${dataDir}`,
    );
  }
  return record as ProjectState;
}

/**
 * 写项目状态。
 *
 * 先写临时文件再改名：改名在同一分区上是原子的，读者要么看到旧文件、要么
 * 看到新文件，不会读到半截 JSON。后台运行与命令会并发写这个文件，非原子
 * 写会让 `loadProjectState` 偶尔解析失败——而它的 catch 分支会退回空状态，
 * 也就是**整个项目的图和运行凭空消失**。
 */
export async function saveProjectState(state: ProjectState): Promise<void> {
  const target = stateFile(state.dataDir);
  const previous = saveQueues.get(target);
  const run = (previous ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      await mkdir(state.dataDir, { recursive: true });
      // 唯一临时文件：同一毫秒内多个保存不能共用同一个名字互相覆盖。
      const temp = `${target}.${process.pid}.${Date.now()}.${Math.random()
        .toString(36)
        .slice(2, 10)}.tmp`;
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
      try {
        await renameWithRetry(temp, target);
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined);
        throw error;
      }
    });
  saveQueues.set(target, run);
  try {
    await run;
  } finally {
    if (saveQueues.get(target) === run) saveQueues.delete(target);
  }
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
