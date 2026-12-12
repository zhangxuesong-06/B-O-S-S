import assert from "node:assert/strict";
import test from "node:test";

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import { testTmpRoot } from "./tmp-root.mjs";

/**
 * 尽力删除，失败不抛。
 *
 * 用来删测试自己的临时产物：删不掉说明有进程仍持有句柄（Windows 常见），
 * 重试几次后放弃并说明。**不让清理失败掩盖真正的断言结果**——清理是收尾，
 * 不是测试目的。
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

test("package_bundles_mingit", async () => {
  const host = [
    "native/win/host/build/boss-host.exe",
    "native/win/host/build/Release/boss-host.exe",
  ].find((candidate) => existsSync(candidate));
  if (!host) {
    console.log(
      resultLine(
        "package_bundles_mingit",
        { mingit: "bundled" },
        { nativeHostMissing: true },
        { status: "blocked" },
      ),
    );
    return;
  }
  const minGit = path.join("vendor", "mingit", "cmd", "git.exe");
  if (!existsSync(minGit)) {
    console.log(
      resultLine(
        "package_bundles_mingit",
        { mingit: "bundled" },
        { minGitMissing: true, hint: "node tools/fetch-mingit.mjs" },
        { status: "blocked", machine: true },
      ),
    );
    return;
  }

  // 打包产物写到测试自己的临时目录：`dist-package/` 是被跟踪的仓库路径，
  // 每跑一次就往里留一个约 91MB 的 ZIP，会污染工作树。
  const root = await mkdtemp(path.join(testTmpRoot(), "boss-t25-git-"));
  const out = path.join(root, `t25-git-${Date.now()}.zip`);
  const raw = execFileSync(process.execPath, ["tools/package-internal.mjs", "--out", out], {
    encoding: "utf8",
  });
  const summary = JSON.parse(raw.slice(raw.indexOf("{")));
  assert.equal(summary.optional.mingit, "bundled");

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
  const gitEntry = manifest.files.find(
    (entry) => entry.path === "mingit/cmd/git.exe",
  );
  const gitVersion = execFileSync(path.join(extract, "mingit", "cmd", "git.exe"), [
    "--version",
  ]).toString().trim();

  // 用包内 Node 探测 Git 选择，确认包内 Git 优先于系统 Git。
  const probe = path.join(extract, "probe.mjs");
  await writeFile(
    probe,
    [
      'import { detectGitCandidates, selectGit } from "./dist/workspace/git-client.js";',
      "const client = selectGit(detectGitCandidates());",
      'console.log(JSON.stringify({ source: client.source, version: client.version }));',
    ].join("\n"),
    "utf8",
  );
  const selected = JSON.parse(
    execFileSync(path.join(extract, "node", "node.exe"), [probe], {
      cwd: extract,
      encoding: "utf8",
      env: { ...process.env, BOSS_HOME: extract },
    })
      .trim()
      .split(/\r?\n/)
      .pop(),
  );

  const actual = {
    manifestMingit: manifest.optional.mingit,
    manifestVersion: manifest.optional.mingitVersion,
    gitEntryPresent: Boolean(gitEntry),
    gitRunsStandalone: gitVersion.startsWith("git version 2.56"),
    selectedSource: selected.source,
    selectedVersion: selected.version,
    warnings: manifest.warnings.length,
  };
  assert.deepEqual(actual, {
    manifestMingit: "bundled",
    manifestVersion: "git version 2.56.1.windows.2",
    gitEntryPresent: true,
    gitRunsStandalone: true,
    selectedSource: "packaged",
    selectedVersion: "git version 2.56.1.windows.2",
    warnings: 0,
  });
  // 清理不能失败测试。这个测试自己刚跑过包里的 `node.exe` 与 `git.exe`，
  // Windows 上子进程退出后句柄常常还没释放；`node --test` 默认并行跑文件，
  // `T25` 也在解包同样的一批可执行文件，两人抢同一类文件时 EBUSY 更常见。
  // 断言已经全部跑完——删不掉临时目录是环境问题，不是打包结果的问题。
  await cleanupQuietly(root);
  await cleanupQuietly(out);
  console.log(resultLine("package_bundles_mingit", actual, actual));
});
