/**
 * Windows 受管进程宿主（T11 先行版）。
 *
 * 当前用 Node 子进程 + taskkill /T 提供停止证据；Job Object、受限令牌
 * 与命名管道 DACL 由后续原生宿主补齐。停止报告区分 stopped 与
 * unconfirmed，父进程退出不代表后代已停止。
 */
import type { ManagedProcessSpec } from "../core/platform-host.js";
import type { StopReport } from "../core/contracts.js";
export interface ProcessHandle {
    pid: number;
    jobId: string | null;
    exited: Promise<{
        exitCode: number | null;
        signal: string | null;
    }>;
    stop(): Promise<StopReport>;
    descendantsAlive?(): Promise<number>;
}
export declare function spawnManaged(spec: ManagedProcessSpec, scope: {
    cwd: string;
}): ProcessHandle;
export declare function stopManaged(handle: ProcessHandle): Promise<StopReport>;
