/** 组合验证（T21）。 */
import { spawnSync } from "node:child_process";
import { openAttempt, releaseAttempt } from "./worktrees.js";
export async function verifyCombination(base, artifacts, checks, proof) {
    const area = await openAttempt(base, artifacts, proof);
    const results = checks.map((command) => {
        const result = spawnSync(command, {
            cwd: area.path,
            shell: true,
            encoding: "utf8",
            timeout: 120_000,
            windowsHide: true,
        });
        return {
            command,
            exitCode: result.status ?? (result.error ? 127 : 1),
            stdout: result.stdout ?? "",
            stderr: result.stderr ?? "",
        };
    });
    await releaseAttempt(area);
    return {
        ok: results.every((check) => check.exitCode === 0),
        applied: artifacts.map((artifact) => artifact.id),
        checks: results,
        worktree: area.path,
    };
}
//# sourceMappingURL=combine.js.map