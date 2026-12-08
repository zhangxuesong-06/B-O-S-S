/**
 * 平台宿主契约（T01）。
 *
 * 界面与调度器只经此取得当前用户身份、受限 IPC、受管进程、作用域证明、
 * 文件操作与平台目录。界面不直接持有子进程标准输入；具体 Windows
 * 实现由 T11 建立。
 */
import type { ScopeProof, StopReport } from "./contracts.js";
export interface UserIdentity {
    userId: string;
    accountName: string;
}
export interface IpcEndpoint {
    /** 命名管道或经认证的本机端点。 */
    path: string;
    /** 端点使用的访问控制说明或指纹，不保存明文口令。 */
    acl: string;
}
export interface ManagedProcessSpec {
    executable: string;
    argv: string[];
    cwd: string;
    env?: Record<string, string>;
    /** 是否放入 Job Object 以约束后代进程。 */
    jobObject?: boolean;
}
export interface ManagedProcess {
    pid: number;
    jobId: string | null;
    exited: Promise<{
        exitCode: number | null;
        signal: string | null;
    }>;
    stop(graceMs?: number): Promise<StopReport>;
}
export interface FileStat {
    path: string;
    exists: boolean;
    isFile: boolean;
    size: number;
    sha256: string | null;
}
export interface FileOperations {
    stat(path: string): Promise<FileStat>;
    readFile(path: string): Promise<Uint8Array>;
    writeAtomic(path: string, data: Uint8Array): Promise<{
        path: string;
        sha256: string;
    }>;
    list(dir: string): Promise<string[]>;
}
export interface PlatformDirs {
    appData: string;
    userData: string;
    temp: string;
}
export interface PlatformHost {
    currentUser(): Promise<UserIdentity>;
    openIpc(name: string): Promise<IpcEndpoint>;
    spawnManaged(spec: ManagedProcessSpec): Promise<ManagedProcess>;
    proveScope(request: {
        roots: string[];
        policy: string;
    }): Promise<ScopeProof>;
    files: FileOperations;
    dirs(): PlatformDirs;
}
