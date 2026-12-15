/**
 * 重启对账（Task 9）。
 *
 * 运行记录写在 project.json 里，跑它的进程却只在内存中：进程被杀死（断电、
 * Ctrl+C、任务管理器结束）之后，"运行中"这个状态会永远留在盘上——快照
 * 对用户说"还在跑"，实际上没有任何东西在跑它。更糟的是它带着的待决请求
 * 看起来还能批准，可批准写下去也没有人会来取。
 *
 * 对账靠属主进程：登记运行时记下 `ownerPid`。装载状态时核对每个未收尾的
 * 运行——属主还活着，就是别的进程（或本进程的后台运行）在跑它，不能碰；
 * 属主不在了，才标为中断，并清掉那些再也没有人会来取的待决请求。
 *
 * 已知限制：PID 被系统复用给无关进程时会被当作"还活着"，该陈旧运行会
 * 保持"运行中"。这是保守的一侧——错的是"没及时收尾"，而不是把一个活着
 * 的运行标死。
 */

import type { ProjectState, ProjectRunState } from "../cli/settings.js";

/** 一条被对账判为中断的运行。 */
export interface InterruptedRun {
  runId: string;
  previousStatus: ProjectRunState["status"];
  ownerPid: number | null;
  /** 随运行一起失效的待决请求条数。 */
  expiredRequests: number;
}

export interface ReconcileResult {
  changed: boolean;
  interrupted: InterruptedRun[];
  /** 对账使用的时间戳。 */
  at: string;
}

export interface ReconcileOptions {
  /** 对账时间；写进中断原因与运行状态。 */
  now: string;
  /** 当前进程；缺省为 `process.pid`。测试用来模拟"另一个进程"。 */
  selfPid?: number;
  /** 进程存活判断；缺省查系统进程表。测试可注入。 */
  isAlive?: (pid: number) => boolean;
}

/** 进程是否还活着。EPERM 说明进程存在但无权发信号——仍算活着。 */
export const processAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * 把属主已经不在了的未收尾运行标为中断。
 *
 * 只动 `running` / `awaiting_user` 两种状态，且跳过合成运行：未选 Agent 时
 * 的合成运行也停在 `awaiting_user`，但那是它的终态（提示用户先选 Agent），
 * 从来没有进程在跑它。
 *
 * 中断的运行的 `pendingRequests` 被清空：属主已死，请求的等待方不存在了。
 * 留在快照里的话它看起来仍然可以批准，而批准写进决定文件后不会有任何人
 * 读取——用户会以为批准了一件再也不会发生的事。条数记在 `recovery` 里。
 */
export const reconcileRuns = (
  state: ProjectState,
  options: ReconcileOptions,
): ReconcileResult => {
  const selfPid = options.selfPid ?? process.pid;
  const isAlive = options.isAlive ?? processAlive;
  const interrupted: InterruptedRun[] = [];

  for (const run of Object.values(state.runs)) {
    if (run.status !== "running" && run.status !== "awaiting_user") continue;
    // 合成运行没有属主：`awaiting_user` 是终态，不是"等活着的会话回复"。
    if (run.mode === "synthetic") continue;

    const owner = run.ownerPid ?? null;
    // 属主还活着就不动：同一进程里的后台运行、另一个客户端进程里跑着的
    // 运行（`run watch` 是另一个进程）都靠这一条保住。
    if (owner !== null && (owner === selfPid || isAlive(owner))) continue;

    const previousStatus = run.status;
    const expiredRequests = run.pendingRequests.length;
    run.status = "failed";
    run.reason =
      owner !== null
        ? `interrupted: the backend process (pid ${owner}) that owned this run exited before it finished; reconciled at ${options.now}`
        : `interrupted: no live backend process owns this run; reconciled at ${options.now}`;
    run.pendingRequests = [];
    run.recovery = { at: options.now, previousStatus, ownerPid: owner, expiredRequests };
    interrupted.push({ runId: run.runId, previousStatus, ownerPid: owner, expiredRequests });
  }

  return { changed: interrupted.length > 0, interrupted, at: options.now };
};
