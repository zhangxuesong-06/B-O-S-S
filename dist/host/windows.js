/**
 * Windows 受管进程宿主（T11 先行版）。
 *
 * 当前用 Node 子进程 + taskkill /T 提供停止证据；Job Object、受限令牌
 * 与命名管道 DACL 由后续原生宿主补齐。停止报告区分 stopped 与
 * unconfirmed，父进程退出不代表后代已停止。
 */
import { spawn, spawnSync } from "node:child_process";
const now = () => new Date().toISOString();
const isAlive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
};
export function spawnManaged(spec, scope) {
    const child = spawn(spec.executable, spec.argv, {
        cwd: spec.cwd || scope.cwd,
        env: { ...process.env, ...(spec.env ?? {}) },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
    });
    const exited = new Promise((resolve) => {
        child.on("close", (exitCode, signal) => resolve({ exitCode, signal }));
        child.on("error", () => resolve({ exitCode: null, signal: null }));
    });
    const handle = {
        pid: child.pid ?? -1,
        jobId: null,
        exited,
        async stop() {
            if (handle.pid <= 0) {
                return {
                    state: "unconfirmed",
                    exitCode: null,
                    signal: null,
                    descendantStops: [],
                    evidence: ["launcher has no pid"],
                    stoppedAt: now(),
                };
            }
            // /T 结束整个进程树；随后必须核实根进程是否真的消失。
            spawnSync("taskkill", ["/PID", String(handle.pid), "/T", "/F"], {
                windowsHide: true,
                timeout: 10_000,
            });
            await new Promise((resolve) => setTimeout(resolve, 150));
            const alive = isAlive(handle.pid);
            return {
                state: alive ? "unconfirmed" : "stopped",
                exitCode: null,
                signal: null,
                descendantStops: [],
                evidence: [
                    `taskkill /T /PID ${handle.pid}`,
                    alive ? "root process still alive" : "root process gone",
                ],
                stoppedAt: now(),
            };
        },
    };
    return handle;
}
export async function stopManaged(handle) {
    return handle.stop();
}
//# sourceMappingURL=windows.js.map