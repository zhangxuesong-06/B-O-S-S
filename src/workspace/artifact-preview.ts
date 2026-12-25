/**
 * 产物登记与只读预览（B8 `artifact.preview`）。
 *
 * 产物清单只从真实交付预览（`preview.json`）派生，不凭空生成；预览差异
 * 只在受限大小内输出文本，二进制只给摘要。候选文件哈希与登记时不一致
 * 就明确拒绝，不把已经变化的文件当旧预览展示。
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { TextDecoder } from "node:util";

import type { SoloPreview } from "./solo-delivery.js";

export interface RunArtifactRecord {
  artifactId: string;
  nodeId: string;
  attemptId: string;
  path: string;
  sha256: string;
  verified: boolean;
}

export interface ArtifactPreviewOptions {
  runId: string;
  preview: SoloPreview;
  artifact: RunArtifactRecord;
}

const MAX_DIFF_CHARS = 32_000;
const MAX_DIFF_LINES = 1200;
const MAX_LCS_CELLS = 1_500_000;
const DIFF_CONTEXT = 3;

const normalizeRelative = (value: string): string =>
  value.replace(/\\/g, "/").replace(/^\.\//, "");

const sha256Hex = (data: Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

export const artifactIdFor = (runId: string, relativePath: string): string =>
  `art_${createHash("sha256")
    .update(Buffer.from(`${runId}\0${normalizeRelative(relativePath)}`, "utf8"))
    .digest("hex")
    .slice(0, 16)}`;

/** 从真实交付预览派生 ArtifactSnapshot 记录（同一路径只登记一次）。 */
export const artifactsFromPreview = (
  runId: string,
  preview: SoloPreview,
  pick: (relativePath: string) => { nodeId: string; attemptId: string },
  verified: boolean,
): RunArtifactRecord[] => {
  const seen = new Set<string>();
  const out: RunArtifactRecord[] = [];
  for (const item of preview.items) {
    const relative = normalizeRelative(item.relativePath);
    if (!relative || seen.has(relative)) continue;
    seen.add(relative);
    const owner = pick(relative);
    out.push({
      artifactId: artifactIdFor(runId, relative),
      nodeId: owner.nodeId,
      attemptId: owner.attemptId,
      path: relative,
      sha256: item.afterSha256,
      verified: verified && item.status === "ready",
    });
  }
  return out;
};

const safeJoin = (root: string, relative: string, label: string): string => {
  const normalized = normalizeRelative(relative);
  if (!normalized || path.isAbsolute(normalized) || normalized.split("/").includes("..")) {
    throw new Error(`artifact ${label} escapes its workspace: ${relative}`);
  }
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, normalized);
  if (target !== resolvedRoot && !target.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`artifact ${label} escapes its workspace: ${relative}`);
  }
  return target;
};

const decodeText = (buf: Buffer | null): string | null => {
  if (!buf) return "";
  if (buf.includes(0)) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    if (text.includes("\u0000")) return null;
    return text;
  } catch {
    return null;
  }
};

interface DiffOutput {
  diff: string | null;
  truncated: boolean;
  added: number | null;
  removed: number | null;
}

const splitLines = (text: string): string[] => {
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
};

const lineDiff = (beforeText: string, afterText: string, relativePath: string): DiffOutput => {
  const beforeLines = splitLines(beforeText);
  const afterLines = splitLines(afterText);
  if (beforeLines.length > MAX_DIFF_LINES || afterLines.length > MAX_DIFF_LINES) {
    return { diff: null, truncated: true, added: null, removed: null };
  }
  const n = beforeLines.length;
  const m = afterLines.length;
  if ((n + 1) * (m + 1) > MAX_LCS_CELLS) {
    return { diff: null, truncated: true, added: null, removed: null };
  }
  // 行内容映射到整数后做 LCS，避免按长字符串重复比较。
  const ids = new Map<string, number>();
  const idOf = (line: string): number => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    return id;
  };
  const a = beforeLines.map(idOf);
  const b = afterLines.map(idOf);
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const index = i * width + j;
      if (a[i] === b[j]) dp[index] = (dp[(i + 1) * width + (j + 1)] ?? 0) + 1;
      else dp[index] = Math.max(dp[(i + 1) * width + j] ?? 0, dp[i * width + (j + 1)] ?? 0);
    }
  }
  const ops: Array<{ type: " " | "-" | "+"; line: string }> = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      ops.push({ type: " ", line: beforeLines[i]! });
      i += 1;
      j += 1;
    } else if (i < n && (j === m || (dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + (j + 1)] ?? 0))) {
      ops.push({ type: "-", line: beforeLines[i]! });
      i += 1;
    } else {
      ops.push({ type: "+", line: afterLines[j]! });
      j += 1;
    }
  }
  let added = 0;
  let removed = 0;
  const oldNo: number[] = [];
  const newNo: number[] = [];
  let oldCursor = 0;
  let newCursor = 0;
  const changeIndexes: number[] = [];
  ops.forEach((op, index) => {
    oldNo.push(oldCursor);
    newNo.push(newCursor);
    if (op.type !== " ") changeIndexes.push(index);
    if (op.type === "+") {
      added += 1;
      newCursor += 1;
    } else if (op.type === "-") {
      removed += 1;
      oldCursor += 1;
    } else {
      oldCursor += 1;
      newCursor += 1;
    }
  });
  if (changeIndexes.length === 0) {
    return { diff: "", truncated: false, added: 0, removed: 0 };
  }
  let output = `--- a/${relativePath}\n+++ b/${relativePath}\n`;
  let truncated = false;
  let cursor = 0;
  while (cursor < changeIndexes.length) {
    const first = changeIndexes[cursor]!;
    let last = first;
    while (
      cursor + 1 < changeIndexes.length &&
      changeIndexes[cursor + 1]! - last <= DIFF_CONTEXT * 2
    ) {
      cursor += 1;
      last = changeIndexes[cursor]!;
    }
    const start = Math.max(0, first - DIFF_CONTEXT);
    const end = Math.min(ops.length, last + DIFF_CONTEXT + 1);
    const slice = ops.slice(start, end);
    const oldCount = slice.filter((op) => op.type !== "+").length;
    const newCount = slice.filter((op) => op.type !== "-").length;
    const oldStart = oldCount === 0 ? (oldNo[start] ?? 0) : (oldNo[start] ?? 0) + 1;
    const newStart = newCount === 0 ? (newNo[start] ?? 0) : (newNo[start] ?? 0) + 1;
    let hunk = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n`;
    for (const op of slice) hunk += `${op.type}${op.line}\n`;
    if (output.length + hunk.length > MAX_DIFF_CHARS) {
      output += hunk.slice(0, Math.max(0, MAX_DIFF_CHARS - output.length));
      truncated = true;
      break;
    }
    output += hunk;
    cursor += 1;
  }
  return { diff: output, truncated, added, removed };
};

export async function previewArtifact(
  options: ArtifactPreviewOptions,
): Promise<Record<string, unknown>> {
  const { runId, preview, artifact } = options;
  const item = preview.items.find(
    (entry) => normalizeRelative(entry.relativePath) === artifact.path,
  );
  if (!item) {
    throw new Error(
      `artifact ${artifact.artifactId} is no longer present in the delivery preview for run ${runId}`,
    );
  }
  const candidatePath = safeJoin(preview.workspace, item.relativePath, "candidate");
  let candidate: Buffer;
  try {
    candidate = await readFile(candidatePath);
  } catch {
    throw new Error(
      `artifact ${artifact.artifactId} candidate file is missing from preview workspace: ${artifact.path}`,
    );
  }
  const actualSha = sha256Hex(candidate);
  if (actualSha !== artifact.sha256) {
    throw new Error(
      `artifact ${artifact.artifactId} content changed after preview registration (expected ${artifact.sha256}, got ${actualSha})`,
    );
  }
  const targetPath = safeJoin(preview.root, item.relativePath, "target");
  let baseline: Buffer | null = null;
  try {
    baseline = await readFile(targetPath);
  } catch (error) {
    const code =
      error !== null && typeof error === "object"
        ? (error as { code?: unknown }).code
        : undefined;
    if (code !== "ENOENT") {
      throw new Error(
        `artifact ${artifact.artifactId} baseline cannot be read: ${artifact.path}`,
      );
    }
  }
  const beforeText = decodeText(baseline);
  const afterText = decodeText(candidate);
  const binary = beforeText === null || afterText === null;
  const base = {
    runId,
    artifactId: artifact.artifactId,
    nodeId: artifact.nodeId,
    attemptId: artifact.attemptId,
    path: artifact.path,
    source: "delivery-preview",
    mode: item.mode,
    previewStatus: item.status,
    sha256: artifact.sha256,
    verified: artifact.verified,
    beforeSha256: item.beforeSha256,
    afterSha256: item.afterSha256,
    beforeBytes: baseline?.length ?? 0,
    afterBytes: candidate.length,
  };
  if (binary) {
    return {
      ...base,
      binary: true,
      diff: null,
      truncated: false,
      added: null,
      removed: null,
      note: `binary file: ${baseline?.length ?? 0} -> ${candidate.length} bytes`,
    };
  }
  const diff = lineDiff(beforeText!, afterText!, artifact.path);
  return {
    ...base,
    binary: false,
    diff: diff.diff,
    truncated: diff.truncated,
    added: diff.added,
    removed: diff.removed,
    limitChars: MAX_DIFF_CHARS,
  };
}
