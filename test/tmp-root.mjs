/**
 * 测试临时目录的位置。
 *
 * `os.tmpdir()` 在 Windows 上是 `%TEMP%`，默认位于系统盘（C:）。打包测试
 * 每次要写一个约 91MB 的 ZIP，两个这样的测试就在系统盘上留下近 200MB——
 * 系统盘通常是空间最紧张的那个。
 *
 * 规则：
 * 1. `BOSS_TEST_TMP` 显式指定时用它（换机器或想让它在别处时）；
 * 2. 否则用**项目所在盘**的 `boss-test-tmp/`——项目在 E 盘，临时文件也在
 *    E 盘，不往系统盘写；
 * 3. 项目就在系统盘时退回 `os.tmpdir()`（没有更好的选择）。
 */

import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

/**
 * 测试临时文件的根目录；调用方用它作为 `mkdtemp` 的父目录。
 *
 * 保证目录已存在：`mkdtemp` 要求父目录存在，否则 ENOENT。这里同步创建，
 * 省得每个测试各写一遍。
 */
export const testTmpRoot = () => {
  const explicit = process.env.BOSS_TEST_TMP;
  const target = (() => {
    if (explicit) return path.resolve(explicit);
    const driveRoot = path.parse(projectRoot).root;
    // 项目已经在系统盘上，就没有"换个盘"这回事。
    if (driveRoot.toLowerCase().startsWith("c:")) return os.tmpdir();
    return path.join(driveRoot, "boss-test-tmp");
  })();
  mkdirSync(target, { recursive: true });
  return target;
};
