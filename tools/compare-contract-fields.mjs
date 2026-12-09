/**
 * 逐字段比对后端契约与前端的同名（或对应）类型。
 *
 * 用途：前端切到共享类型时，最怕的是"某个字段后端没给"。这种缺陷在运行时
 * 表现为界面某处空白，很难归因。这个脚本在切换前就把差异列出来。
 *
 * 用法：
 *   node tools/compare-contract-fields.mjs [前端 contracts.ts 路径]
 * 默认路径是同级目录的共享树（`../B-O-S-S/src/frontend/contracts.ts`）。
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const backend = readFileSync(path.join(here, "..", "src", "core", "contracts.ts"), "utf8");
const frontendPath =
  process.argv[2] ?? path.join(here, "..", "..", "B-O-S-S", "src", "frontend", "contracts.ts");
const frontend = readFileSync(frontendPath, "utf8");

const fieldsOf = (src, name) => {
  const start = src.indexOf(`export interface ${name} {`);
  if (start < 0) return null;
  let depth = 0, i = src.indexOf("{", start), end = -1;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) { end = i; break; } }
  }
  const body = src.slice(start, end);
  return [...body.matchAll(/^\s{2}(\w+)(\??):/gm)].map(x => x[1] + (x[2] ?? ""));
};

for (const [b, f] of [["RunSnapshot","RunHeader"],["TaskGraphSnapshot","GraphSnapshot"],["PaneSnapshot","PaneSnapshot"],["RequestSnapshot","RequestSnapshot"],["NodeSnapshot","NodeSnapshot"],["DeliverySnapshot","DeliverySnapshot"],["AgentRef","AgentRef"]]) {
  const bf = fieldsOf(backend, b), ff = fieldsOf(frontend, f);
  console.log(`\n=== ${b} vs ${f} ===`);
  if (!bf) { console.log("  后端无"); continue; }
  if (!ff) { console.log("  前端无"); continue; }
  const strip = (x) => x.replace("?", "");
  const ob = bf.filter(x => !ff.map(strip).includes(strip(x)));
  const of = ff.filter(x => !bf.map(strip).includes(strip(x)));
  const opt = bf.filter(x => x.endsWith("?") && ff.includes(strip(x)));
  if (ob.length) console.log("  仅后端:", ob.join(", "));
  if (of.length) console.log("  仅前端:", of.join(", "));
  if (opt.length) console.log("  后端可选/前端必填:", opt.join(", "));
  if (!ob.length && !of.length && !opt.length) console.log("  一致");
}
