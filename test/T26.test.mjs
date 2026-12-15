import assert from "node:assert/strict";
import test from "node:test";

import { readFile } from "node:fs/promises";

import { ACCEPTANCE_SCENARIOS } from "../dist/app/acceptance.js";
import {
  ACCEPTANCE_IDS,
  ARCHITECTURE_ACCEPTANCE_IDS,
  auditRelease,
  buildHashOf,
} from "../dist/app/release-audit.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const BUILD = "a".repeat(64);
const OTHER_BUILD = "b".repeat(64);

const liveRow = (id, overrides = {}) => ({
  id,
  title: ACCEPTANCE_SCENARIOS.find((scenario) => scenario.id === id).title,
  status: "pass",
  required: true,
  evidence: [
    {
      ref: `evidence/T26/${id}/report.json`,
      mode: "live",
      buildHash: BUILD,
    },
  ],
  ...overrides,
});

const fullRows = () => ACCEPTANCE_IDS.map((id) => liveRow(id));

test("audit_requires_live_and_hash", async () => {
  assert.equal(ACCEPTANCE_SCENARIOS.length, 16);
  assert.deepEqual(
    ACCEPTANCE_SCENARIOS.map((scenario) => scenario.id),
    [...ACCEPTANCE_IDS],
  );

  // 1. 全 live、同构建：可以发布。
  const ready = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: fullRows(),
  });
  assert.equal(ready.conclusion, "ready");
  assert.equal(ready.allSixteenAccountedFor, true);
  assert.deepEqual(ready.blockers, []);

  // 2. 把决定性真实用例换成回放：必须不通过。
  const replayRows = fullRows().map((row) =>
    row.id === 12
      ? {
          ...row,
          evidence: [
            { ref: "evidence/T26/12/replay.json", mode: "replay", buildHash: BUILD },
          ],
        }
      : row,
  );
  const replay = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: replayRows,
  });
  assert.equal(replay.conclusion, "not-ready");
  assert.equal(replay.acceptReplayAsLive, false);
  assert.equal(replay.rows.find((row) => row.id === 12).effective, "blocked");
  assert.match(
    replay.rows.find((row) => row.id === 12).rejectedEvidence[0].reason,
    /replay|真实/,
  );

  // 3. 证据来自另一个 ZIP 的哈希：必须不通过。
  const foreignRows = fullRows().map((row) =>
    row.id === 11
      ? {
          ...row,
          evidence: [
            { ref: "evidence/T26/11/report.json", mode: "live", buildHash: OTHER_BUILD },
          ],
        }
      : row,
  );
  const foreign = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: foreignRows,
  });
  assert.equal(foreign.conclusion, "not-ready");
  assert.equal(foreign.acceptOtherZipHash, false);
  assert.match(
    foreign.rows.find((row) => row.id === 11).rejectedEvidence[0].reason,
    /另一构建/,
  );

  // 4. 合成/testOnly 证据不算通过。
  const syntheticRows = fullRows().map((row) =>
    row.id === 4
      ? {
          ...row,
          evidence: [
            {
              ref: "evidence/T26/4/report.json",
              mode: "live",
              buildHash: BUILD,
              testOnly: true,
            },
          ],
        }
      : row,
  );
  const synthetic = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: syntheticRows,
  });
  assert.equal(synthetic.conclusion, "not-ready");
  assert.equal(synthetic.rows.find((row) => row.id === 4).effective, "blocked");

  // 5. 缺项：pending，不是 not-ready，也不能算通过。
  const missing = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: fullRows().filter((row) => row.id !== 9),
  });
  assert.equal(missing.conclusion, "pending");
  assert.deepEqual(missing.missingIds, [9]);
  assert.equal(missing.allSixteenAccountedFor, false);

  // 6. 重复项同样不算齐。
  const duplicated = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: [...fullRows(), liveRow(3)],
  });
  assert.deepEqual(duplicated.duplicateIds, [3]);
  assert.equal(duplicated.allSixteenAccountedFor, false);

  // 7. 自报 pass 但没有任何证据：不能顶替。
  const noEvidence = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: fullRows().map((row) =>
      row.id === 1 ? { ...row, evidence: [] } : row,
    ),
  });
  assert.equal(noEvidence.rows.find((row) => row.id === 1).effective, "blocked");
  assert.equal(noEvidence.conclusion, "not-ready");

  // 8. 可选品牌项失败不阻塞；必需项失败阻塞。
  const optionalRows = fullRows().map((row) =>
    row.id === 2 ? { ...row, required: false, status: "fail", evidence: [] } : row,
  );
  const optional = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: optionalRows,
  });
  assert.equal(optional.conclusion, "ready");

  const requiredFail = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: fullRows().map((row) => (row.id === 2 ? { ...row, status: "fail" } : row)),
  });
  assert.equal(requiredFail.conclusion, "not-ready");
  assert.ok(requiredFail.blockers.some((line) => line.startsWith("#2 ")));

  // 9. 构建哈希大小写不敏感，但不同值一律不认。
  const upper = auditRelease({
    build: { zipSha256: BUILD.toUpperCase(), version: "0.1.0", signed: false },
    rows: fullRows(),
  });
  assert.equal(upper.conclusion, "ready");
  assert.equal(upper.buildHash, BUILD);

  const actual = {
    allSixteenAccountedFor: ready.allSixteenAccountedFor,
    acceptReplayAsLive: replay.acceptReplayAsLive,
    acceptOtherZipHash: foreign.acceptOtherZipHash,
  };
  assert.deepEqual(actual, {
    allSixteenAccountedFor: true,
    acceptReplayAsLive: false,
    acceptOtherZipHash: false,
  });
  console.log(
    resultLine(
      "audit_requires_live_and_hash",
      {
        allSixteenAccountedFor: true,
        acceptReplayAsLive: false,
        acceptOtherZipHash: false,
      },
      actual,
      {
        ready: ready.conclusion,
        replay: replay.conclusion,
        foreignBuild: foreign.conclusion,
        synthetic: synthetic.conclusion,
        missing: missing.conclusion,
        optionalFailureStillReady: optional.conclusion,
      },
    ),
  );
});

test("audit_ties_report_to_the_shipped_zip", async () => {
  // 用真实字节算哈希，确认发布入口核对的是实际分发的包，而不是自报值。
  const bytes = Buffer.from("pretend-zip-bytes", "utf8");
  const digest = buildHashOf(bytes);
  assert.equal(digest, buildHashOf(Buffer.from("pretend-zip-bytes", "utf8")));
  assert.notEqual(digest, buildHashOf(Buffer.from("other-zip-bytes", "utf8")));

  const rowsFor = (buildHash) =>
    fullRows().map((row) => ({
      ...row,
      evidence: row.evidence.map((evidence) => ({ ...evidence, buildHash })),
    }));

  const report = auditRelease({
    build: { zipSha256: digest, version: "0.1.0", signed: false },
    rows: rowsFor(digest),
    environment: { hasSystemGit: false, windowsVersion: "10.0.26100" },
  });
  assert.equal(report.buildHash, digest);
  assert.equal(report.conclusion, "ready");
  assert.equal(report.environment.hasSystemGit, false);
  assert.equal(report.signed, false);

  // 同一份证据挂到重新构建出的包上：不认。
  const mismatched = auditRelease({
    build: {
      zipSha256: buildHashOf(Buffer.from("rebuilt-zip", "utf8")),
      version: "0.1.0",
      signed: false,
    },
    rows: rowsFor(digest),
  });
  assert.equal(mismatched.conclusion, "not-ready");
  assert.equal(
    mismatched.rows.find((row) => row.id === 11).effective,
    "blocked",
  );

  const actual = {
    sameBytesSameHash: digest === buildHashOf(Buffer.from("pretend-zip-bytes", "utf8")),
    rebuiltZipRejected: mismatched.conclusion === "not-ready",
    readyOnMatch: report.conclusion === "ready",
  };
  assert.deepEqual(actual, {
    sameBytesSameHash: true,
    rebuiltZipRejected: true,
    readyOnMatch: true,
  });
  console.log(resultLine("audit_ties_report_to_the_shipped_zip", actual, actual));
});

test("acceptance_template_is_not_evidence", async () => {
  // 随仓库提供的模板本身不含任何真实证据，只能得出 pending。
  const template = JSON.parse(
    await readFile("test/fixtures/windows-acceptance.json", "utf8"),
  );
  assert.equal(template.rows.length, 16);
  assert.deepEqual(
    template.rows.map((row) => row.id),
    [...ACCEPTANCE_IDS],
  );
  assert.ok(template.rows.every((row) => row.evidence.length === 0));

  // 架构验收行（Task 9）：4 行；结构化两项必需，终端两项依赖 Task 7 不阻塞。
  assert.equal(template.architectureRows.length, 4);
  assert.deepEqual(
    template.architectureRows.map((row) => row.id),
    [...ARCHITECTURE_ACCEPTANCE_IDS],
  );
  assert.ok(template.architectureRows.every((row) => row.evidence.length === 0));
  assert.deepEqual(
    template.architectureRows
      .filter((row) => row.required !== false)
      .map((row) => row.id),
    ["snapshot-reload", "command-authorization"],
  );

  const report = auditRelease({
    build: template.build,
    rows: template.rows,
    architectureRows: template.architectureRows,
    environment: template.environment,
  });
  // 表齐了但没有任何真实证据：结论是“不能发布”，不是“待补表”。
  // 16 项 T26 + 2 项必需架构行 = 18 条阻塞项。
  assert.equal(report.conclusion, "not-ready");
  assert.equal(report.allSixteenAccountedFor, true);
  assert.equal(report.blockers.length, 18);
  assert.equal(report.architecture.rows.length, 4);
  assert.equal(report.architecture.ok, false);
  assert.equal(report.architecture.blockers.length, 2);
  assert.equal(report.liveEvidenceOk, false);
  assert.equal(report.buildHash, "");

  // 把模板里某一项改成 pass 也不能蒙混过关：没有 live 证据仍是 blocked。
  const tampered = auditRelease({
    build: template.build,
    rows: template.rows.map((row) =>
      row.id === 1 ? { ...row, status: "pass" } : row,
    ),
  });
  assert.equal(tampered.rows.find((row) => row.id === 1).effective, "blocked");
  assert.equal(tampered.conclusion, "not-ready");

  const actual = {
    templateRows: template.rows.length,
    templateConclusion: report.conclusion,
    selfReportedPassStillBlocked:
      tampered.rows.find((row) => row.id === 1).effective === "blocked",
  };
  assert.deepEqual(actual, {
    templateRows: 16,
    templateConclusion: "not-ready",
    selfReportedPassStillBlocked: true,
  });
  console.log(resultLine("acceptance_template_is_not_evidence", actual, actual));
});

test("release_audit_uses_the_actual_zip_bytes", async () => {
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { auditReleasePackage } = await import("../dist/cli/release.js");

  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t26-cli")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t26-cli-"));
  await (await import("node:fs/promises")).mkdir(root, { recursive: true });

  const zipPath = path.join(root, "package.zip");
  await writeFile(zipPath, Buffer.from("real-shipped-bytes", "utf8"));
  const actualHash = buildHashOf(Buffer.from("real-shipped-bytes", "utf8"));

  const acceptancePath = path.join(root, "acceptance.json");
  const build = { zipSha256: actualHash, version: "0.1.0", signed: false };
  await writeFile(
    acceptancePath,
    JSON.stringify({ build, rows: fullRows().map((row) => ({ ...row, evidence: row.evidence.map((e) => ({ ...e, buildHash: actualHash })) })) }),
    "utf8",
  );

  const ok = await auditReleasePackage({ acceptance: acceptancePath, zip: zipPath });
  assert.equal(ok.hashVerified, true);
  assert.equal(ok.hashMismatch, false);
  assert.equal(ok.report.buildHash, actualHash);
  assert.equal(ok.report.conclusion, "ready");

  // 验收表自报另一个哈希：以实际 ZIP 为准，并标出不一致。
  const mismatchedAcceptance = path.join(root, "acceptance-mismatch.json");
  await writeFile(
    mismatchedAcceptance,
    JSON.stringify({
      build: { zipSha256: OTHER_BUILD, version: "0.1.0", signed: false },
      rows: fullRows().map((row) => ({
        ...row,
        evidence: row.evidence.map((e) => ({ ...e, buildHash: actualHash })),
      })),
    }),
    "utf8",
  );
  const mismatched = await auditReleasePackage({
    acceptance: mismatchedAcceptance,
    zip: zipPath,
  });
  assert.equal(mismatched.hashMismatch, true);
  // 证据按实际包哈希判定，但声明不一致本身必须阻塞发布。
  assert.equal(mismatched.report.buildHash, actualHash);
  assert.equal(mismatched.report.declaredHashMismatch, true);
  assert.equal(mismatched.report.conclusion, "not-ready");
  assert.ok(
    mismatched.report.blockers.some((line) => line.includes("不一致")),
  );

  // 没有 ZIP 也没有声明哈希：拒绝运行。
  await assert.rejects(
    auditReleasePackage({
      acceptance: path.join(root, "acceptance-no-hash.json"),
    }),
    /cannot|ENOENT/i,
  );

  // 带 architectureRows 的验收表（Task 9）：CLI 原样透传，必需架构行阻塞。
  const architectureAcceptance = path.join(root, "acceptance-architecture.json");
  await writeFile(
    architectureAcceptance,
    JSON.stringify({
      build: { zipSha256: actualHash, version: "0.1.0", signed: false },
      rows: fullRows().map((row) => ({
        ...row,
        evidence: row.evidence.map((e) => ({ ...e, buildHash: actualHash })),
      })),
      architectureRows: [
        {
          id: "snapshot-reload",
          status: "blocked",
          required: true,
          evidence: [],
          note: "待实跑",
        },
      ],
    }),
    "utf8",
  );
  const withArchitecture = await auditReleasePackage({
    acceptance: architectureAcceptance,
    zip: zipPath,
  });
  assert.notEqual(withArchitecture.report.architecture, null);
  assert.equal(withArchitecture.report.architecture.ok, false);
  assert.equal(withArchitecture.report.conclusion, "not-ready");

  const actual = {
    usesActualZipBytes: ok.report.buildHash === actualHash,
    reportsMismatch: mismatched.hashMismatch === true,
    mismatchBlocksRelease: mismatched.report.conclusion === "not-ready",
    architectureRowsPassedThrough: withArchitecture.report.architecture !== null,
  };
  assert.deepEqual(actual, {
    usesActualZipBytes: true,
    reportsMismatch: true,
    mismatchBlocksRelease: true,
    architectureRowsPassedThrough: true,
  });
  console.log(resultLine("release_audit_uses_the_actual_zip_bytes", actual, actual));
});

test("evidence_directory_drives_the_report", async () => {
  const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { collectAcceptanceRows, evidenceCoverage } = await import(
    "./scenarios/release-audit.mjs"
  );

  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t26-evidence")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t26-evidence-"));

  // 只放 3 项证据：1 live、2 testOnly、3 没有 live 标记的回放。
  const writeReport = async (id, body) => {
    const dir = path.join(root, "T26", String(id));
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "report.json"), JSON.stringify(body), "utf8");
  };
  await writeReport(1, { live: true, status: "pass", buildHash: BUILD });
  await writeReport(2, { live: true, testOnly: true, status: "pass", buildHash: BUILD });
  await writeReport(3, { live: false, status: "pass", buildHash: BUILD });

  const coverage = await evidenceCoverage(root);
  assert.deepEqual(coverage.present, [1, 2, 3]);
  assert.equal(coverage.missing.length, 13);

  const rows = await collectAcceptanceRows(root);
  const report = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows,
  });
  const byId = (id) => report.rows.find((row) => row.id === id);
  assert.equal(byId(1).effective, "pass");
  assert.equal(byId(2).effective, "blocked");
  assert.equal(byId(3).effective, "blocked");
  assert.match(byId(2).rejectedEvidence[0].reason, /testOnly|合成/);
  assert.equal(report.conclusion, "not-ready");

  const actual = {
    present: coverage.present,
    missingCount: coverage.missing.length,
    livePasses: byId(1).effective,
    testOnlyRejected: byId(2).effective === "blocked",
    replayRejected: byId(3).effective === "blocked",
  };
  assert.deepEqual(actual, {
    present: [1, 2, 3],
    missingCount: 13,
    livePasses: "pass",
    testOnlyRejected: true,
    replayRejected: true,
  });
  console.log(resultLine("evidence_directory_drives_the_report", actual, actual));
});
test("evidence_tool_records_live_and_replay_truthfully", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtemp, mkdir, readFile, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const crypto = await import("node:crypto");

  const root = process.env.BOSS_TEST_ROOT
    ? path.join(path.resolve(process.env.BOSS_TEST_ROOT), "t26-evidence-tool")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t26-evidence-tool-"));
  await mkdir(root, { recursive: true });
  const zip = path.join(root, "pkg.zip");
  await writeFile(zip, Buffer.from("fake-zip", "utf8"));
  const hash = crypto.createHash("sha256").update(Buffer.from("fake-zip", "utf8")).digest("hex");

  execFileSync(
    process.execPath,
    ["tools/t26-evidence.mjs", "--id", "7", "--status", "pass", "--zip", zip, "--root", root, "--note", "live case"],
    { encoding: "utf8" },
  );
  execFileSync(
    process.execPath,
    ["tools/t26-evidence.mjs", "--id", "8", "--status", "pass", "--zip", zip, "--root", root, "--replay"],
    { encoding: "utf8" },
  );
  const live = JSON.parse(await readFile(path.join(root, "T26", "7", "report.json"), "utf8"));
  const replay = JSON.parse(await readFile(path.join(root, "T26", "8", "report.json"), "utf8"));

  const actual = {
    liveFlag: live.live,
    liveHash: live.buildHash === hash,
    replayFlag: replay.live,
    replayMode: replay.mode,
  };
  assert.deepEqual(actual, {
    liveFlag: true,
    liveHash: true,
    replayFlag: false,
    replayMode: "replay",
  });
  console.log(resultLine("evidence_tool_records_live_and_replay_truthfully", actual, actual));
});

test("architecture_acceptance_rows_use_the_same_evidence_rules", async () => {
  const { mkdtemp, writeFile, readFile: read, rm } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const crypto = await import("node:crypto");
  const { collectArchitectureRows } = await import("./scenarios/release-audit.mjs");

  const architecture = (id, overrides = {}) => ({
    id,
    status: "pass",
    required: true,
    evidence: [{ ref: `ARCH/${id}/report.json`, mode: "live", buildHash: BUILD }],
    ...overrides,
  });
  const FULL_ARCH = ARCHITECTURE_ACCEPTANCE_IDS.map((id) => architecture(id));

  // 1. 16 项 T26 全 live + 4 项架构行 live：ready。
  const ready = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: fullRows(),
    architectureRows: FULL_ARCH,
  });
  assert.equal(ready.conclusion, "ready");
  assert.equal(ready.architecture.ok, true);
  assert.deepEqual(ready.architecture.missingIds, []);
  assert.equal(ready.architecture.rows.length, 4);
  assert.equal(ready.architecture.rows[0].title.includes("快照重载"), true);

  // 2. 验收表没带架构行时报告没有这一节，结论不受影响（旧 T26 表照常可用）。
  const legacy = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: fullRows(),
  });
  assert.equal(legacy.architecture, null);
  assert.equal(legacy.conclusion, "ready");

  // 3. 必需的架构行自报 pass 却没有可用证据：阻塞，且说明原因。
  for (const bad of [
    { evidence: [] },
    { evidence: [{ ref: "ARCH/snapshot-reload/replay.json", mode: "replay", buildHash: BUILD }] },
    { evidence: [{ ref: "ARCH/snapshot-reload/report.json", mode: "live", buildHash: OTHER_BUILD }] },
    { evidence: [{ ref: "ARCH/snapshot-reload/report.json", mode: "live", buildHash: BUILD, testOnly: true }] },
  ]) {
    const report = auditRelease({
      build: { zipSha256: BUILD, version: "0.1.0", signed: false },
      rows: fullRows(),
      architectureRows: FULL_ARCH.map((row) =>
        row.id === "snapshot-reload" ? { ...row, ...bad } : row,
      ),
    });
    assert.equal(report.conclusion, "not-ready");
    assert.equal(report.architecture.ok, false);
    assert.equal(
      report.architecture.rows.find((row) => row.id === "snapshot-reload").effective,
      "blocked",
    );
    assert.ok(report.blockers.some((line) => line.startsWith("架构验收 snapshot-reload")));
  }

  // 4. 可选架构行（依赖 Task 7 的终端两项）blocked 不阻塞；缺行仍阻塞。
  const optionalBlocked = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: fullRows(),
    architectureRows: FULL_ARCH.map((row) =>
      row.id === "manual-takeover"
        ? { ...row, required: false, status: "blocked", evidence: [] }
        : row,
    ),
  });
  assert.equal(optionalBlocked.conclusion, "ready");
  assert.equal(optionalBlocked.architecture.ok, true);
  assert.equal(optionalBlocked.architecture.rows.find((row) => row.id === "manual-takeover").required, false);

  const missing = auditRelease({
    build: { zipSha256: BUILD, version: "0.1.0", signed: false },
    rows: fullRows(),
    architectureRows: FULL_ARCH.filter((row) => row.id !== "manual-takeover"),
  });
  assert.equal(missing.conclusion, "not-ready");
  assert.deepEqual(missing.architecture.missingIds, ["manual-takeover"]);
  assert.ok(missing.architecture.blockers.some((line) => line.includes("manual-takeover")));

  // 5. 证据工具认架构 id，写到 ARCH/<id>/report.json；装配函数读回同一份格式。
  const root = await mkdtemp(path.join(os.tmpdir(), "boss-arch-evidence-"));
  try {
    const zip = path.join(root, "pkg.zip");
    await writeFile(zip, Buffer.from("fake-zip", "utf8"));
    const hash = crypto.createHash("sha256").update(Buffer.from("fake-zip", "utf8")).digest("hex");
    execFileSync(
      process.execPath,
      ["tools/t26-evidence.mjs", "--id", "snapshot-reload", "--status", "pass", "--zip", zip, "--root", root],
      { encoding: "utf8" },
    );
    const report = JSON.parse(await read(path.join(root, "ARCH", "snapshot-reload", "report.json"), "utf8"));
    assert.equal(report.live, true);
    assert.equal(report.buildHash, hash);

    const collected = await collectArchitectureRows(root);
    const snapshotRow = collected.find((row) => row.id === "snapshot-reload");
    assert.equal(snapshotRow.status, "pass");
    assert.equal(snapshotRow.evidence[0].mode, "live");
    assert.equal(snapshotRow.evidence[0].ref, "ARCH/snapshot-reload/report.json");
    const assembled = auditRelease({
      build: { zipSha256: hash, version: "0.1.0", signed: false },
      rows: fullRows().map((row) => ({
        ...row,
        evidence: row.evidence.map((e) => ({ ...e, buildHash: hash })),
      })),
      architectureRows: collected.map((row) =>
        row.id === "snapshot-reload" ? row : { ...row, required: false },
      ),
    });
    assert.equal(assembled.conclusion, "ready");
    assert.equal(
      assembled.architecture.rows.find((row) => row.id === "snapshot-reload").effective,
      "pass",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  console.log(
    resultLine("architecture_acceptance_rows_use_the_same_evidence_rules", { ok: true }, { ok: true }),
  );
});
test("release_audit_command_runs_without_a_bound_project", async () => {
  // `boss release audit` 只读验收表与 ZIP，不初始化项目状态：它不能要求先绑定项目。
  const { spawnSync } = await import("node:child_process");
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const cli = path.resolve("dist/cli/main.js");
  const root = await mkdtemp(path.join(os.tmpdir(), "boss-t26-cli-audit-"));
  const acceptance = path.join(root, "acceptance.json");
  await writeFile(
    acceptance,
    JSON.stringify({
      build: { zipSha256: BUILD, version: "0.1.0", signed: false },
      rows: ACCEPTANCE_IDS.map((id) => ({
        id,
        title: ACCEPTANCE_SCENARIOS.find((scenario) => scenario.id === id).title,
        status: "blocked",
        required: true,
        evidence: [],
      })),
    }),
    "utf8",
  );

  const result = spawnSync(
    process.execPath,
    [cli, "release", "audit", "--acceptance", acceptance, "--json"],
    { cwd: root, encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  const body = JSON.parse(result.stdout.trim());

  assert.deepEqual(
    {
      hasError: typeof body.error === "string",
      conclusion: body.report?.conclusion ?? null,
      blockers: body.report?.blockers?.length ?? null,
      exit: result.status,
    },
    { hasError: false, conclusion: "not-ready", blockers: 16, exit: 1 },
  );
});
