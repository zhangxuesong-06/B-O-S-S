import { detectGitCandidates, selectGit } from "./dist/workspace/git-client.js";
const candidates = detectGitCandidates();
const packaged = candidates.filter((c) => c.source === "packaged");
console.log(JSON.stringify({ candidates: candidates.map((c) => ({ path: c.path, source: c.source, verified: c.verified, version: c.version })) }, null, 2));
try {
  const client = selectGit(candidates);
  console.log("SELECTED", client.source, client.path, client.version);
} catch (error) {
  console.log("NO_GIT", String(error.message));
}