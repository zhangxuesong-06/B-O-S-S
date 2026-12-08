/**
 * T17 受限成员启动（真实进程入口）。
 *
 * 每次尝试由 boss-host 创建独立 AppContainer，工作区只读、仅列出的
 * 写目录可写，临时目录私有；成员及其子进程都在同一受限身份下运行。
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
const nativeHostPath = () => {
    const candidates = [
        process.env.BOSS_NATIVE_HOST,
        path.resolve("native/win/host/build/boss-host.exe"),
        path.resolve("native/win/host/build/Release/boss-host.exe"),
    ].filter((candidate) => Boolean(candidate));
    return (candidates.find((candidate) => existsSync(candidate)) ?? candidates[0] ?? "");
};
export async function runScopedMember(spec) {
    const host = nativeHostPath();
    if (!existsSync(host)) {
        return {
            started: false,
            exitCode: null,
            stdout: "",
            stderr: "",
            command: "",
            error: `native host not found: ${host}`,
        };
    }
    await mkdir(spec.workspace, { recursive: true });
    await mkdir(spec.tempDir, { recursive: true });
    const readRoots = [
        path.dirname(spec.executable),
        ...(spec.readRoots ?? []),
    ];
    const argv = [
        "run",
        "--workspace",
        spec.workspace,
        "--temp",
        spec.tempDir,
        ...spec.writeRoots.flatMap((root) => ["--write", root]),
        ...readRoots.flatMap((root) => ["--read", root]),
        "--",
        spec.executable,
        ...spec.args,
    ];
    const result = spawnSync(host, argv, {
        encoding: "utf8",
        timeout: 120_000,
        windowsHide: true,
        env: { ...process.env, ...(spec.env ?? {}) },
    });
    const command = [host, ...argv].join(" ");
    if (result.error) {
        return {
            started: false,
            exitCode: null,
            stdout: result.stdout ?? "",
            stderr: result.stderr ?? "",
            command,
            error: String(result.error),
        };
    }
    const lastLine = (result.stdout ?? "").trim().split(/\r?\n/).filter(Boolean).pop() ?? "{}";
    let parsed = {};
    try {
        parsed = JSON.parse(lastLine);
    }
    catch {
        return {
            started: false,
            exitCode: null,
            stdout: result.stdout ?? "",
            stderr: result.stderr ?? "",
            command,
            error: `invalid member host report: ${lastLine}`,
        };
    }
    return {
        started: parsed.started === true,
        exitCode: typeof parsed.exitCode === "number" ? parsed.exitCode : result.status,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
        command,
        ...(parsed.error ? { error: parsed.error } : {}),
    };
}
//# sourceMappingURL=member-runner.js.map