/**
 * 无首提交仓库的首个提交（T22）。
 *
 * 用隔离临时索引准备选定版本，只把选定文件写入首棵树；正式索引不动，
 * 其他暂存项与磁盘现状保留。只授权 init 时不产生提交。
 */
import type { WorkspaceFacts } from "../core/contracts.js";
export interface SelectedVersion {
    path: string;
    version: "staged" | "worktree";
}
export interface FirstCommitPreview {
    root: string;
    branch: string;
    tree: string;
    selected: SelectedVersion[];
    clientPath: string;
}
export interface CommitReceipt {
    committed: boolean;
    commit: string | null;
    tree: string;
}
export declare function prepareFirstCommit(facts: WorkspaceFacts, selected: SelectedVersion[]): Promise<FirstCommitPreview>;
export declare function commitFirst(preview: FirstCommitPreview, approval: {
    commit: boolean;
    message?: string;
}): Promise<CommitReceipt>;
