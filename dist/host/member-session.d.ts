/**
 * 尝试工作区准备与受限成员启动（T10 → T17 → T23）。
 *
 * 每个 Assignment 得到独立工作区副本和临时目录；writeScopes 映射到
 * 该副本内部，成员由 boss-host 以 AppContainer 启动。工作区外、其他
 * 尝试的副本和用户原目录都不在授权范围内。
 */
import type { Assignment } from "../core/contracts.js";
import { type ScopedMemberRun } from "./member-runner.js";
export interface PreparedAttempt {
    assignment: Assignment;
    workspace: string;
    tempDir: string;
    writableRoots: string[];
    readableRoots: string[];
}
export declare function prepareAttemptWorkspace(options: {
    baseRoot: string;
    attemptRoot: string;
    assignment: Assignment;
    copyBase?: boolean;
}): Promise<PreparedAttempt>;
export declare function runAssignmentMember(assignment: Assignment, options: {
    baseRoot: string;
    attemptRoot: string;
    executable: string;
    args: string[];
    env?: Record<string, string>;
    copyBase?: boolean;
}): Promise<ScopedMemberRun & {
    prepared: PreparedAttempt;
}>;
