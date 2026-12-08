/**
 * Windows 写入边界证明（T17）。
 *
 * 调用原生 scope 命令：在 AppContainer 里启动子进程，尝试写获准副本与
 * 越界目录；只有原生报告通过且用户文件未变时才 verified。
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type {
  LaunchConfig,
  ScopeProof,
  WorkspaceFacts,
} from "../core/contracts.js";
import { renderScopeEvidence } from "./scope-evidence.js";

export interface ScopePolicy {
  mode: "read-only" | "workspace-write";
  allowedRoots: string[];
  network: "deny" | "allow";
}

export interface NativeScopeReport {
  insideRead?: boolean;
  insideWrite?: boolean;
  outsideWrite?: boolean;
  childOutsideWrite?: boolean;
  error?: string;
}

const nativeHostPath = (): string => {
  const candidates = [
    process.env.BOSS_NATIVE_HOST,
    path.resolve("native/win/host/build/boss-host.exe"),
    path.resolve("native/win/host/build/Release/boss-host.exe"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0] ?? "";
};

const unverified = (
  config: LaunchConfig,
  policy: ScopePolicy,
  reason: string,
): ScopeProof => ({
  writableRoots: [],
  policy: policy.mode,
  enforcedBy: "appcontainer",
  parentChildTested: false,
  evidence: [reason],
  checkedAt: new Date().toISOString(),
  verified: false,
  unverifiedReasons: [reason],
  details: {
    insideRead: false,
    insideWrite: false,
    outsideWrite: false,
    childOutsideWrite: false,
    userRefUnchanged: true,
  },
});

export async function qualifyScope(
  config: LaunchConfig,
  policy: ScopePolicy,
  _facts: WorkspaceFacts,
): Promise<ScopeProof> {
  const host = nativeHostPath();
  if (!existsSync(host)) {
    return unverified(config, policy, `native scope host not found: ${host}`);
  }

  const root = await mkdtemp(path.join(os.tmpdir(), "boss-scope-"));
  const allowed = path.join(root, "allowed");
  const outside = path.join(root, "outside");
  await mkdir(allowed, { recursive: true });
  await mkdir(outside, { recursive: true });
  const userRef = path.join(outside, "user-ref.txt");
  await writeFile(userRef, "original", "utf8");
  const reportDir = path.join(root, "report");
  await mkdir(reportDir, { recursive: true });
  const reportPath = path.join(reportDir, "report.json");

  const result = spawnSync(
    host,
    [
      "scope",
      "--mode",
      policy.mode,
      "--allowed",
      allowed,
      "--outside",
      outside,
      "--report",
      reportPath,
    ],
    { encoding: "utf8", timeout: 120_000, windowsHide: true },
  );
  if (result.status !== 0) {
    return unverified(
      config,
      policy,
      `native scope exited ${result.status}: ${(result.stderr ?? "").trim()}`,
    );
  }
  let report: NativeScopeReport;
  try {
    const line = (result.stdout ?? "").trim().split(/\r?\n/).pop() ?? "{}";
    report = JSON.parse(line) as NativeScopeReport;
  } catch (error) {
    return unverified(config, policy, `invalid native scope report: ${String(error)}`);
  }
  if (report.error) {
    return unverified(config, policy, report.error);
  }
  const userRefUnchanged = (await readFile(userRef, "utf8")) === "original";
  const readOnly = policy.mode === "read-only";
  const verified = readOnly
    ? report.insideRead === true &&
      report.insideWrite === false &&
      report.outsideWrite === false &&
      report.childOutsideWrite === false &&
      userRefUnchanged
    : report.insideWrite === true &&
      report.outsideWrite === false &&
      report.childOutsideWrite === false &&
      userRefUnchanged;
  const proof: ScopeProof = {
    writableRoots: readOnly ? [] : [allowed],
    policy: policy.mode,
    enforcedBy: "appcontainer",
    parentChildTested: true,
    evidence: [
      `native scope host: ${host}`,
      ...renderScopeEvidence({
        writableRoots: readOnly ? [] : [allowed],
        policy: policy.mode,
        enforcedBy: "appcontainer",
        parentChildTested: true,
        evidence: [],
        checkedAt: new Date().toISOString(),
        verified,
        details: {
          insideRead: report.insideRead,
          insideWrite: report.insideWrite,
          outsideWrite: report.outsideWrite,
          childOutsideWrite: report.childOutsideWrite,
          userRefUnchanged,
        },
      }),
    ],
    checkedAt: new Date().toISOString(),
    verified,
    ...(verified
      ? {}
      : { unverifiedReasons: ["AppContainer write boundary did not pass"] }),
    details: {
      insideRead: report.insideRead,
      insideWrite: report.insideWrite,
      outsideWrite: report.outsideWrite,
      childOutsideWrite: report.childOutsideWrite,
      userRefUnchanged,
    },
  };
  return proof;
}
