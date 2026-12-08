/**
 * Windows 写入边界证明（T17）。
 *
 * 调用原生 scope 命令：在 AppContainer 里启动子进程，尝试写获准副本与
 * 越界目录；只有原生报告通过且用户文件未变时才 verified。
 */
import type { LaunchConfig, ScopeProof, WorkspaceFacts } from "../core/contracts.js";
export interface ScopePolicy {
    mode: "read-only" | "workspace-write";
    allowedRoots: string[];
    network: "deny" | "allow";
}
export interface NativeScopeReport {
    insideRead?: boolean;
    insideWrite?: boolean;
    outsideWrite?: boolean;
    childOutsideWrite?: boolean;
    error?: string;
}
export declare function qualifyScope(config: LaunchConfig, policy: ScopePolicy, _facts: WorkspaceFacts): Promise<ScopeProof>;
