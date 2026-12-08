/**
 * 尝试工作区准备与受限成员启动（T10 → T17 → T23）。
 *
 * 每个 Assignment 得到独立工作区副本和临时目录；writeScopes 映射到
 * 该副本内部，成员由 boss-host 以 AppContainer 启动。工作区外、其他
 * 尝试的副本和用户原目录都不在授权范围内。
 */
import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { runScopedMember } from "./member-runner.js";
const attemptDir = (attemptRoot, assignment) => path.join(attemptRoot, "attempts", assignment.attemptId);
const scopePath = (workspace, scope) => path.resolve(workspace, scope.replace(/\\/g, "/"));
export async function prepareAttemptWorkspace(options) {
    const { baseRoot, attemptRoot, assignment } = options;
    const root = attemptDir(attemptRoot, assignment);
    const workspace = path.join(root, "workspace");
    const tempDir = path.join(root, "tmp");
    await mkdir(workspace, { recursive: true });
    await mkdir(tempDir, { recursive: true });
    if (options.copyBase !== false) {
        await cp(baseRoot, workspace, { recursive: true, force: true });
    }
    const writableRoots = assignment.writeScopes.map((scope) => scopePath(workspace, scope));
    for (const root of writableRoots) {
        await mkdir(root, { recursive: true });
    }
    return {
        assignment,
        workspace,
        tempDir,
        writableRoots,
        readableRoots: assignment.readScopes.map((scope) => scopePath(workspace, scope)),
    };
}
export async function runAssignmentMember(assignment, options) {
    const prepared = await prepareAttemptWorkspace({
        baseRoot: options.baseRoot,
        attemptRoot: options.attemptRoot,
        assignment,
        copyBase: options.copyBase,
    });
    const run = await runScopedMember({
        workspace: prepared.workspace,
        writeRoots: prepared.writableRoots,
        readRoots: prepared.readableRoots,
        tempDir: prepared.tempDir,
        executable: options.executable,
        args: options.args,
        env: options.env,
    });
    return { ...run, prepared };
}
//# sourceMappingURL=member-session.js.map