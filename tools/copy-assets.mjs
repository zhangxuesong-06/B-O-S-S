/**
 * 把运行时资产复制进 `dist/`（T25/T26 打包修复）。
 *
 * `tsc` 只产出 `.js`/`.d.ts`，不会复制 `planning/templates/*.json` 与
 * `store/*.sql`。开发机靠 `src/` 回退能跑，解压后的包只有 `dist/`，
 * 于是 `task create` 报 `planning templates not found`。
 *
 * 用法：node tools/copy-assets.mjs [--check]
 *   --check  只校验 dist 里资产齐全，不复制（打包前使用）
 */

import { cp, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const checkOnly = process.argv.includes("--check");

/** 运行时必需的资产：源目录 → dist 目标目录。 */
export const ASSETS = [
  { from: "src/planning/templates", to: "dist/planning/templates", ext: ".json" },
  { from: "src/store", to: "dist/store", ext: ".sql" },
  // 入口发现调用 PowerShell 脚本；缺了它包内 `boss agent list` 直接报错。
  { from: "src/discovery", to: "dist/discovery", ext: ".ps1" },
];

const filesWithExt = async (dir, ext) => {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(ext))
    .map((entry) => entry.name)
    .sort();
};

let failed = false;
for (const asset of ASSETS) {
  if (!existsSync(asset.from)) {
    console.error(`missing source asset directory: ${asset.from}`);
    failed = true;
    continue;
  }
  const expected = await filesWithExt(asset.from, asset.ext);
  if (expected.length === 0) {
    console.error(`no ${asset.ext} files in ${asset.from}`);
    failed = true;
    continue;
  }

  if (checkOnly) {
    const missing = expected.filter(
      (name) => !existsSync(path.join(asset.to, name)),
    );
    if (missing.length > 0) {
      console.error(
        `missing runtime assets in ${asset.to}: ${missing.join(", ")}`,
      );
      failed = true;
    }
    continue;
  }

  await mkdir(asset.to, { recursive: true });
  for (const name of expected) {
    await cp(path.join(asset.from, name), path.join(asset.to, name));
  }
  console.log(`copied ${expected.length} file(s) ${asset.from} -> ${asset.to}`);
}

if (failed) {
  console.error(
    checkOnly
      ? "runtime assets incomplete; run `npm run build` before packaging"
      : "runtime assets could not be copied",
  );
  process.exit(1);
}
if (checkOnly) console.log("runtime assets present");
