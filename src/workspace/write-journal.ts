/** 写回日志（T19）。 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export interface JournalEntry {
  runId: string;
  artifactId: string;
  targetPath: string;
  beforeSha256: string | null;
  afterSha256: string;
  state: "pending" | "applied" | "conflict";
  updatedAt: string;
}

const journalFile = (dir: string, runId: string): string =>
  path.join(dir, `${runId}.json`);

export async function readJournal(
  dir: string,
  runId: string,
): Promise<JournalEntry[]> {
  try {
    const text = await readFile(journalFile(dir, runId), "utf8");
    return JSON.parse(text) as JournalEntry[];
  } catch {
    return [];
  }
}

export async function writeJournal(
  dir: string,
  runId: string,
  entries: JournalEntry[],
): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    journalFile(dir, runId),
    `${JSON.stringify(entries, null, 2)}\n`,
    "utf8",
  );
}

export async function upsertJournal(
  dir: string,
  entry: JournalEntry,
): Promise<void> {
  const entries = await readJournal(dir, entry.runId);
  const index = entries.findIndex(
    (candidate) => candidate.artifactId === entry.artifactId,
  );
  if (index >= 0) entries[index] = entry;
  else entries.push(entry);
  await writeJournal(dir, entry.runId, entries);
}
