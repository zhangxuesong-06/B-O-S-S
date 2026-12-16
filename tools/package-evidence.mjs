/**
 * 包证据里的契约版本与终端宿主版本（Task 9）。
 *
 * 发行证据必须锁定它是用哪一版前后端契约打的包：契约变了（命令、快照、
 * 事件形状）而版本号没变，验收证据就指向不存在的协议。终端宿主版本同理
 * ——账号里"带不带 ConPTY 终端宿主"是两种包。
 *
 * 版本号**从将要打进包里的代码读**（`dist/`），不从 `package.json` 或
 * 手写常量猜：打包的是 `dist/`，证据就该是 `dist/` 里的值。
 *
 * 终端宿主（PlatformTerminalHost，Task 7）落地后从 `dist/terminal/host.js`
 * 的 `TERMINAL_HOST_VERSION` 读取；包内没有这个模块时如实写
 * `{ available: false, version: null }`，不编版本号。
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const importIfPresent = async (file) => {
  if (!existsSync(file)) return null;
  try {
    return await import(pathToFileURL(file).href);
  } catch {
    return null;
  }
};

/**
 * 读出一份包要写进 manifest 的契约与终端宿主证据。
 *
 * @param {string} distDir 将要打包的 `dist/` 目录
 */
export const contractEvidence = async (distDir) => {
  const backend = await importIfPresent(path.join(distDir, "core", "contracts.js"));
  const frontend = await importIfPresent(path.join(distDir, "frontend", "contracts.js"));

  const backendVersion =
    typeof backend?.BACKEND_CONTRACT_VERSION === "number"
      ? backend.BACKEND_CONTRACT_VERSION
      : null;
  // 前端契约（Task 1 切换后）与后端共用同一个常量；前端构建不在本树时
  // 如实写 null——"这个包里没有前端契约"，不拿后端的值顶替。
  const frontendVersion =
    typeof frontend?.FRONTEND_CONTRACT_VERSION === "number"
      ? frontend.FRONTEND_CONTRACT_VERSION
      : null;

  let terminalHost = { available: false, version: null };
  const host = await importIfPresent(path.join(distDir, "terminal", "host.js"));
  if (typeof host?.TERMINAL_HOST_VERSION === "string") {
    terminalHost = { available: true, version: host.TERMINAL_HOST_VERSION };
  }

  return {
    contract: { backendVersion, frontendVersion },
    terminalHost,
  };
};
