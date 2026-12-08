/** 写回日志（T19）。 */
export interface JournalEntry {
    runId: string;
    artifactId: string;
    targetPath: string;
    beforeSha256: string | null;
    afterSha256: string;
    state: "pending" | "applied" | "conflict";
    updatedAt: string;
}
export declare function readJournal(dir: string, runId: string): Promise<JournalEntry[]>;
export declare function writeJournal(dir: string, runId: string, entries: JournalEntry[]): Promise<void>;
export declare function upsertJournal(dir: string, entry: JournalEntry): Promise<void>;
