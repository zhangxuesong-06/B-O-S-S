/**
 * Git 客户端选择与受限调用（T18）。
 *
 * 只使用已核实的绝对路径，子进程拿到最小环境；包内 Git 优先于系统 Git。
 * 本卡只提供客户端与事实，不建仓、不写用户目录。
 */
export type GitSource = "packaged" | "system" | "manual";
export interface GitCandidate {
    path: string;
    version: string | null;
    source: GitSource;
    verified: boolean;
}
export interface GitClient {
    path: string;
    version: string | null;
    source: GitSource;
    verified: true;
    /** 仅传给对应子进程的环境。 */
    env: Record<string, string>;
}
export interface GitRunResult {
    exitCode: number;
    stdout: string;
    stderr: string;
    signal: string | null;
    error: string | null;
    code?: string;
}
export declare class GitUnavailableError extends Error {
    readonly candidates: GitCandidate[];
    constructor(candidates: GitCandidate[]);
}
export interface DetectGitOptions {
    /** 应用安装根；缺省为可执行文件所在目录，绝不使用用户项目目录。 */
    appRoot?: string;
}
/** 现场候选：包内 Git、手动指定、系统安装与 PATH。 */
export declare function detectGitCandidates(options?: DetectGitOptions): GitCandidate[];
/** 选择第一个已核实的客户端；包内优先，其次系统，最后手动。 */
export declare function selectGit(_project: string, candidates?: GitCandidate[]): GitClient;
export declare function runGit(client: GitClient, args: string[], cwd: string): GitRunResult;
