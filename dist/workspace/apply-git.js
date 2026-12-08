/** Git 增量应用（T21）。 */
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { detectGitCandidates, runGit, selectGit } from "./git-client.js";
const now = () => new Date().toISOString();
export async function previewGit(target, selected) {
    const client = selectGit(target.root, detectGitCandidates());
    const branch = runGit(client, ["rev-parse", "--abbrev-ref", "HEAD"], target.root);
    const commit = runGit(client, ["rev-parse", "HEAD"], target.root);
    if (branch.exitCode !== 0 ||
        commit.exitCode !== 0 ||
        branch.stdout.trim() !== target.branch ||
        commit.stdout.trim() !== target.commit) {
        return {
            target,
            selected,
            patch: "",
            accepted: false,
            reason: "target branch or commit changed",
        };
    }
    const selectedIds = new Set(selected.map((artifact) => artifact.id));
    for (const artifact of selected) {
        for (const parent of artifact.parentArtifactIds) {
            if (!selectedIds.has(parent)) {
                return {
                    target,
                    selected,
                    patch: "",
                    accepted: false,
                    reason: `missing parent artifact ${parent}`,
                };
            }
        }
    }
    const patches = await Promise.all(selected.map((artifact) => readFile(artifact.storagePath, "utf8")));
    return {
        target,
        selected,
        patch: patches.join("\n"),
        accepted: true,
    };
}
export async function applyGit(preview, approval, options = {}) {
    if (!approval.apply) {
        return {
            targetPath: preview.target.root,
            authorization: { kind: "user", ref: "approval" },
            operations: [],
            appliedAt: now(),
            accepted: false,
            status: "blocked",
            detail: "user did not approve delivery",
        };
    }
    if (!options.testOnly && options.proof?.verified !== true) {
        return {
            targetPath: preview.target.root,
            authorization: { kind: "policy", ref: "scope-proof" },
            operations: [],
            appliedAt: now(),
            accepted: false,
            status: "blocked",
            detail: "write requires a verified ScopeProof (T17)",
        };
    }
    if (!preview.accepted) {
        return {
            targetPath: preview.target.root,
            authorization: { kind: "user", ref: "approval" },
            operations: [],
            appliedAt: now(),
            accepted: false,
            status: "conflict",
            detail: preview.reason ?? "preview is not acceptable",
        };
    }
    const client = selectGit(preview.target.root, detectGitCandidates());
    const currentCommit = runGit(client, ["rev-parse", "HEAD"], preview.target.root);
    const currentBranch = runGit(client, ["rev-parse", "--abbrev-ref", "HEAD"], preview.target.root);
    if (currentCommit.stdout.trim() !== preview.target.commit ||
        currentBranch.stdout.trim() !== preview.target.branch) {
        return {
            targetPath: preview.target.root,
            authorization: { kind: "user", ref: "approval" },
            operations: [],
            appliedAt: now(),
            accepted: false,
            status: "conflict",
            detail: "target changed after preview",
        };
    }
    const patchPath = path.join(os.tmpdir(), `boss-apply-${randomUUID()}.patch`);
    await writeFile(patchPath, preview.patch, "utf8");
    const check = runGit(client, ["apply", "--check", patchPath], preview.target.root);
    if (check.exitCode !== 0) {
        return {
            targetPath: preview.target.root,
            authorization: { kind: "user", ref: "approval" },
            operations: [],
            appliedAt: now(),
            accepted: false,
            status: "conflict",
            detail: "patch no longer applies to the current worktree",
        };
    }
    const applied = runGit(client, ["apply", patchPath], preview.target.root);
    if (applied.exitCode !== 0) {
        return {
            targetPath: preview.target.root,
            authorization: { kind: "user", ref: "approval" },
            operations: [],
            appliedAt: now(),
            accepted: false,
            status: "conflict",
            detail: applied.stderr,
        };
    }
    const paths = [...preview.patch.matchAll(/^diff --git a\/(.+?) b\//gm)].map((match) => match[1]);
    const operations = paths.map((file) => ({
        path: path.join(preview.target.root, file),
        beforeSha256: null,
        afterSha256: null,
        status: "applied",
    }));
    return {
        targetPath: preview.target.root,
        authorization: { kind: "user", ref: "approval" },
        operations,
        appliedAt: now(),
        accepted: true,
        status: "applied",
    };
}
//# sourceMappingURL=apply-git.js.map