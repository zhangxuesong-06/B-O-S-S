/** 设置摘要（T14）。 */
export interface ProjectSettings {
    filePolicy: "auto" | "files" | "git";
    delegation: "auto" | "required" | "lead-only";
    memberInput: boolean;
    concurrency: number;
}
export declare function renderSettings(settings: ProjectSettings): string[];
