/** 写回日志（T19）。 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
const journalFile = (dir, runId) => path.join(dir, `${runId}.json`);
export async function readJournal(dir, runId) {
    try {
        const text = await readFile(journalFile(dir, runId), "utf8");
        return JSON.parse(text);
    }
    catch {
        return [];
    }
}
export async function writeJournal(dir, runId, entries) {
    await mkdir(dir, { recursive: true });
    await writeFile(journalFile(dir, runId), `${JSON.stringify(entries, null, 2)}\n`, "utf8");
}
export async function upsertJournal(dir, entry) {
    const entries = await readJournal(dir, entry.runId);
    const index = entries.findIndex((candidate) => candidate.artifactId === entry.artifactId);
    if (index >= 0)
        entries[index] = entry;
    else
        entries.push(entry);
    await writeJournal(dir, entry.runId, entries);
}
//# sourceMappingURL=write-journal.js.map