/** 工作区命令（T18/T26 验收 11）：用包内 Git 在原目录建仓并做首提交。 */
export interface InitWorkspaceResult {
    root: string;
    branch: string;
    commit: string;
    included: string[];
    git: {
        path: string;
        version: string | null;
        source: string;
    };
}
export declare function initWorkspace(options: {
    root: string;
    branch: string;
    include: string[];
    approve: boolean;
}): Promise<InitWorkspaceResult>;
