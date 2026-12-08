/**
 * 工作区事实识别（T18）。
 *
 * 识别所选目录是否在 Git 仓库内、真实仓库根、共用 Git 目录、当前工作树、
 * 分支或分离 HEAD、提交号与无首提交状态。写入授权只覆盖所选目录。
 */
import type { GitCompatibility, WorkspaceFacts } from "../core/contracts.js";
import { type GitCandidate, type GitClient, type GitRunResult } from "./git-client.js";
export interface InspectFsStat {
    exists: boolean;
    isFile: boolean;
    isDirectory: boolean;
    readable: boolean;
}
export interface InspectFs {
    stat(target: string): Promise<InspectFsStat>;
    /** 可选：读取目录项，用于识别钩子脚本；缺省视为空目录。 */
    readdir?(target: string): Promise<string[]>;
    /** 可选：读文本（如 .gitattributes）；缺省视为空内容。 */
    readText?(target: string): Promise<string>;
}
export interface InspectOptions {
    fs?: InspectFs;
    gitCandidates?: GitCandidate[];
    gitRunner?: (client: GitClient, args: string[], cwd: string) => GitRunResult;
    /** 探测配置里引用的外部程序是否存在；缺省查本机文件系统。 */
    programExists?: (program: string) => Promise<boolean>;
}
/**
 * 识别仓库自带的过滤器、签名、钩子与仓库扩展，并判断所选客户端能否处理。
 *
 * 本机 MinGit 不含 git-lfs 之类的外部驱动，带过滤器的仓库必须由用户
 * 指定经核实的客户端；这里只给出提案，不改仓库、不执行钩子。
 */
export declare function inspectGitCompatibility(client: GitClient, root: string, commonDir: string, options?: {
    gitRunner?: (client: GitClient, args: string[], cwd: string) => GitRunResult;
    fs?: InspectFs;
    programExists?: (program: string) => Promise<boolean>;
}): Promise<GitCompatibility>;
export declare function inspectWorkspace(selected: string, options?: InspectOptions): Promise<WorkspaceFacts>;
