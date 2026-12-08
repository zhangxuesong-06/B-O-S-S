/**
 * T26 验收表装配（独立环境实跑后使用）。
 *
 * 从证据目录读取每项的 report.json，装成发布出口要的验收表。
 * 只认报告里写明的现场标记：`live: true` 才是真实用例；
 * 缺文件、缺标记或标了 `testOnly` 一律按非 live 处理，不能充当发行依据。
 */

import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import { ACCEPTANCE_SCENARIOS } from "../../dist/app/acceptance.js";

const readJson = async (file) => {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
};

/**
 * 证据目录约定：`<evidenceRoot>/T26/<验收号>/report.json`。
 * report.json 支持 `live: true`、`testOnly: true`、`buildHash` 三个字段。
 */
export async function collectAcceptanceRows(evidenceRoot, options = {}) {
  const root = path.resolve(evidenceRoot, "T26");
  const rows = [];
  for (const scenario of ACCEPTANCE_SCENARIOS) {
    const dir = path.join(root, String(scenario.id));
    const reportPath = path.join(dir, "report.json");
    const report = existsSync(reportPath) ? await readJson(reportPath) : null;
    const evidence = [];
    if (report) {
      const live = report.live === true && report.testOnly !== true;
      evidence.push({
        ref: path.relative(evidenceRoot, reportPath).replace(/\\/g, "/"),
        mode: live ? "live" : report.testOnly === true ? "synthetic" : "replay",
        buildHash: String(report.buildHash ?? options.buildHash ?? ""),
        ...(report.testOnly === true ? { testOnly: true } : {}),
        ...(report.recordedAt ? { recordedAt: report.recordedAt } : {}),
      });
    }
    rows.push({
      id: scenario.id,
      title: scenario.title,
      required: scenario.required,
      status: report ? (report.status ?? "blocked") : "blocked",
      evidence,
      ...(report ? {} : { note: "证据目录里没有该验收项" }),
    });
  }
  return rows;
}

/** 证据目录里实际存在多少项，供“覆盖了哪些、还缺哪些”的交接。 */
export async function evidenceCoverage(evidenceRoot) {
  const root = path.resolve(evidenceRoot, "T26");
  if (!existsSync(root)) return { present: [], missing: ACCEPTANCE_SCENARIOS.map((s) => s.id) };
  const entries = await readdir(root, { withFileTypes: true });
  const present = entries
    .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
    .map((entry) => Number(entry.name))
    .filter((id) => ACCEPTANCE_SCENARIOS.some((scenario) => scenario.id === id))
    .sort((a, b) => a - b);
  return {
    present,
    missing: ACCEPTANCE_SCENARIOS.map((scenario) => scenario.id).filter(
      (id) => !present.includes(id),
    ),
  };
}
