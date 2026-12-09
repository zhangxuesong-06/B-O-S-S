import assert from "node:assert/strict";
import test from "node:test";

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import { testTmpRoot } from "./tmp-root.mjs";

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
  await rm(root, { recursive: true, force: true });
  await rm(out, { force: true });
  console.log(resultLine("package_bundles_mingit", actual, actual));
});
