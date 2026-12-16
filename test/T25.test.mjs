import assert from "node:assert/strict";
import test from "node:test";

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import { testTmpRoot } from "./tmp-root.mjs";

/**
 * 尽力删除，失败不抛。删测试自己的临时产物；删不掉说明有进程仍持有句柄。
 */
const cleanupQuietly = async (target) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(target, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 4) {
        console.warn(`cleanup skipped (${target}): ${String(error)}`);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
};

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

test("internal_package_manifest_matches", async () => {
  const host = [
    "native/win/host/build/boss-host.exe",
    "native/win/host/build/Release/boss-host.exe",
  ].find((candidate) => existsSync(candidate));
  if (!host) {
    console.log(
      resultLine(
        "internal_package_manifest_matches",
        { files: ">0", mismatched: 0 },
        { nativeHostMissing: true },
        { status: "blocked" },
      ),
    );
    return;
  }
  // 打包产物写到测试自己的临时目录：`dist-package/` 是仓库路径，每跑一次
  // 就往里留一个约 91MB 的 ZIP，会污染工作树（`T25-mingit` 也是这么改的）。
  const outDir = await mkdtemp(path.join(testTmpRoot(), "boss-t25-out-"));
  const out = path.join(outDir, `t25-${Date.now()}.zip`);
  const raw = execFileSync(
    process.execPath,
    ["tools/package-internal.mjs", "--out", out, "--node", process.execPath],
    { encoding: "utf8" },
  );
  const summary = JSON.parse(raw.slice(raw.indexOf("{")));
  assert.equal(summary.signed, false);
  assert.equal(summary.optional.node, "bundled");
  assert.ok(summary.files > 100);

  const root = await mkdtemp(path.join(testTmpRoot(), "boss-t25-"));
  const extract = path.join(root, "unpacked");
  await mkdir(extract, { recursive: true });
  execFileSync("powershell", [
    "-NoProfile",
    "-Command",
    `Expand-Archive -Path '${out}' -DestinationPath '${extract}' -Force`,
  ]);

  const manifest = JSON.parse(
    await readFile(path.join(extract, "manifest.json"), "utf8"),
  );
  const mismatched = [];
  for (const entry of manifest.files) {
    const data = await readFile(path.join(extract, entry.path));
    const digest = createHash("sha256").update(data).digest("hex");
    if (data.length !== entry.bytes || digest !== entry.sha256) {
      mismatched.push(entry.path);
    }
  }
  const launcher = await readFile(path.join(extract, "boss.cmd"), "utf8");
  const help = execFileSync("cmd", ["/c", "boss.cmd --help"], {
    cwd: extract,
    encoding: "utf8",
  });

  // 契约版本与终端宿主版本写进包证据（Task 9）：清单里的值取自包内代码，
  // 不是手写常量。终端宿主（Task 7）已落地：版本来自 dist/terminal/host.js，
  // 包根同时带 boss-conpty.exe。
  const { BACKEND_CONTRACT_VERSION } = await import("../dist/core/contracts.js");
  const { TERMINAL_HOST_VERSION } = await import("../dist/terminal/host.js");
  assert.equal(manifest.contract?.backendVersion, BACKEND_CONTRACT_VERSION);
  const hasFrontendContracts = existsSync(
    path.join(extract, "dist", "frontend", "contracts.js"),
  );
  assert.equal(
    manifest.contract?.frontendVersion,
    hasFrontendContracts ? BACKEND_CONTRACT_VERSION : null,
  );
  assert.deepEqual(manifest.terminalHost, {
    available: true,
    version: TERMINAL_HOST_VERSION,
  });
  assert.equal(
    manifest.files.some((entry) => entry.path === "boss-conpty.exe"),
    true,
  );
  assert.equal(existsSync(path.join(extract, "boss-conpty.exe")), true);

  const actual = {
    signed: manifest.signed,
    fileCount: manifest.files.length,
    mismatched: mismatched.length,
    nodeBundled: manifest.optional.node === "bundled",
    launcherUsesPrivateNode: launcher.includes("node\\node.exe"),
    cliRuns: help.includes("boss task"),
  };
  assert.deepEqual(actual, {
    signed: false,
    fileCount: manifest.files.length,
    mismatched: 0,
    nodeBundled: true,
    launcherUsesPrivateNode: true,
    cliRuns: true,
  });
  // 清理不能失败测试：断言已跑完，删不掉临时目录是环境问题（Windows 上
  // 子进程刚退出时句柄常常还没释放）。
  await cleanupQuietly(root);
  await cleanupQuietly(outDir);
  console.log(resultLine("internal_package_manifest_matches", actual, actual));
});
