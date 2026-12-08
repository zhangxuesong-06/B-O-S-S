/**
 * T17 受限成员启动（真实进程入口）。
 *
 * 每次尝试由 boss-host 创建独立 AppContainer，工作区只读、仅列出的
 * 写目录可写，临时目录私有；成员及其子进程都在同一受限身份下运行。
 */
export interface ScopedMemberSpec {
    workspace: string;
    writeRoots: string[];
    readRoots?: string[];
    tempDir: string;
    executable: string;
    args: string[];
    env?: Record<string, string>;
}
export interface ScopedMemberRun {
    started: boolean;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    command: string;
    error?: string;
}
export declare function runScopedMember(spec: ScopedMemberSpec): Promise<ScopedMemberRun>;
