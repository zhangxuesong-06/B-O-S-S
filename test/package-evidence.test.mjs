/**
 * 包证据里的契约版本与终端宿主版本（Task 9）。
 *
 * 版本号必须从将要打进包的 `dist/` 里读，不是手写常量：证据要指向包里
 * 真正带的协议版本。终端宿主（Task 7）落地后从 `dist/terminal/host.js`
 * 读 `TERMINAL_HOST_VERSION`；模块不在时如实记 unavailable / null。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { testTmpRoot } from "./tmp-root.mjs";
import { contractEvidence } from "../tools/package-evidence.mjs";

const distDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "dist",
);

test("package_evidence_records_the_versions_from_the_built_code", async () => {
  const { BACKEND_CONTRACT_VERSION } = await import("../dist/core/contracts.js");
  const { TERMINAL_HOST_VERSION } = await import("../dist/terminal/host.js");
  const evidence = await contractEvidence(distDir);
  assert.equal(evidence.contract.backendVersion, BACKEND_CONTRACT_VERSION);
  // 本树没有前端构建（src/frontend 在前端分支）：如实是 null，不拿后端的值顶替。
  let frontendVersion = null;
  try {
    const frontend = await import("../dist/frontend/contracts.js");
    frontendVersion = frontend.FRONTEND_CONTRACT_VERSION;
  } catch {
    frontendVersion = null;
  }
  assert.equal(evidence.contract.frontendVersion, frontendVersion);
  // 终端宿主（Task 7）已落地：版本取自 dist/terminal/host.js。
  assert.deepEqual(evidence.terminalHost, {
    available: true,
    version: TERMINAL_HOST_VERSION,
  });
});

test("package_evidence_follows_whatever_the_dist_actually_contains", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-evidence-"));
  try {
    await mkdir(path.join(dir, "core"), { recursive: true });
    await mkdir(path.join(dir, "frontend"), { recursive: true });
    await mkdir(path.join(dir, "terminal"), { recursive: true });
    await writeFile(
      path.join(dir, "core", "contracts.js"),
      "export const BACKEND_CONTRACT_VERSION = 7;\n",
      "utf8",
    );
    await writeFile(
      path.join(dir, "frontend", "contracts.js"),
      "export const FRONTEND_CONTRACT_VERSION = 7;\n",
      "utf8",
    );
    await writeFile(
      path.join(dir, "terminal", "host.js"),
      'export const TERMINAL_HOST_VERSION = "0.2.0-test";\n',
      "utf8",
    );

    const evidence = await contractEvidence(dir);
    assert.deepEqual(evidence.contract, { backendVersion: 7, frontendVersion: 7 });
    assert.deepEqual(evidence.terminalHost, { available: true, version: "0.2.0-test" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("package_evidence_reports_nulls_when_the_modules_are_absent", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-evidence2-"));
  try {
    const evidence = await contractEvidence(dir);
    assert.deepEqual(evidence.contract, { backendVersion: null, frontendVersion: null });
    assert.deepEqual(evidence.terminalHost, { available: false, version: null });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
