import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  parseHelperEvidence,
  resolveHelperCapability,
} from "../dist/profiles/catalog.js";
import { rebind, restorePreferences } from "../dist/profiles/preferences.js";
import { assess } from "../dist/profiles/probe.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const inventory = JSON.parse(
  await readFile(new URL("./fixtures/discovery-inventory.json", import.meta.url), "utf8"),
);

const exported = {
  projectId: "proj_1",
  preferences: {
    concurrency: 3,
    delegation: "auto",
    memberInput: false,
    filePolicy: "auto",
    disabledCandidates: ["cand_old_disabled"],
  },
  configs: [
    {
      id: "cfg_codex_old",
      product: "Codex",
      executable: "C:/Old/Codex/codex.exe",
      argv: [],
      profile: "default",
      version: "0.171.0",
      requestedModel: "gpt-5",
      identityHash: "hash-old-codex",
      grant: {
        scope: "C:/Old/work",
        fingerprint: "machine-old",
        grantedAt: "2026-11-01T00:00:00Z",
      },
    },
    {
      id: "cfg_opencode_old",
      product: "OpenCode",
      executable: "C:/Old/OpenCode/OpenCode.exe",
      argv: [],
      profile: "default",
      version: "2.3.0",
      requestedModel: null,
      identityHash: "hash-old-opencode",
      grant: {
        scope: "C:/Old/work",
        fingerprint: "machine-old",
        grantedAt: "2026-11-01T00:00:00Z",
      },
    },
    {
      id: "cfg_aider_old",
      product: "Aider",
      executable: "C:/New/node.exe",
      argv: ["C:/New/aider.js"],
      profile: "default",
      version: "0.80.0",
      requestedModel: null,
      identityHash: "hash-aider",
      grant: {
        scope: "C:/Old/work",
        fingerprint: "machine-old",
        grantedAt: "2026-11-01T00:00:00Z",
      },
    },
  ],
};

const configFor = (id, overrides = {}) => ({
  id,
  candidateId: `cand_${id}`,
  executable: "C:/New/Claude/claude.exe",
  argv: [],
  cwd: null,
  profile: "default",
  version: "2.1.325",
  identityHash: "hash-new-claude",
  transport: "stdio",
  requestedModel: null,
  ...overrides,
});

test("rebind_without_credentials", () => {
  const preferences = restorePreferences(exported);
  const preferencesRestored =
    preferences.concurrency === 3 &&
    preferences.delegation === "auto" &&
    preferences.memberInput === false &&
    preferences.filePolicy === "auto" &&
    preferences.sourceProjectId === "proj_1";

  const bindings = rebind(exported, inventory.candidates);
  const codexBinding = bindings.find(
    (binding) => binding.exportedConfigId === "cfg_codex_old",
  );
  const openCodeBinding = bindings.find(
    (binding) => binding.exportedConfigId === "cfg_opencode_old",
  );
  const aiderBinding = bindings.find(
    (binding) => binding.exportedConfigId === "cfg_aider_old",
  );

  // 旧机器的授权指纹不随偏好导入；任何绑定都不能直接沿用旧许可。
  const oldGrantAccepted = bindings.some(
    (binding) => binding.authorization === "accepted",
  );
  assert.equal(oldGrantAccepted, false);
  assert.equal(codexBinding.status, "needs-review");
  assert.ok(codexBinding.reasons.includes("version-changed"));
  assert.equal(codexBinding.authorization, "requires-new-grant");
  assert.equal(openCodeBinding.status, "bound");
  assert.equal(openCodeBinding.authorization, "requires-new-grant");
  assert.ok(openCodeBinding.reasons.includes("relocated"));

  // 解释器同名不能把 Aider 配置绑到 Node Runtime 上。
  assert.equal(aiderBinding.candidateId, "cand_aider");
  assert.equal(aiderBinding.product, "Aider");
  assert.equal(aiderBinding.status, "bound");

  const helpConfig = configFor("cfg_claude_help");
  const helpEvidence = {
    configId: "cfg_claude_help",
    source: "help",
    version: "2.1.325",
    profile: "default",
    checkedAt: "2026-12-03T00:00:00Z",
    capabilities: {
      "conversation.read": { state: "verified" },
      "conversation.reply": { state: "verified" },
    },
    reportedModel: null,
    identityHash: "hash-new-claude",
  };
  const assessment = assess(helpConfig, helpEvidence);
  const helpOnlyCanReply =
    assessment.capabilities["conversation.reply"]?.state === "verified";
  const reportedModel = assessment.reportedModel;

  assert.equal(helpOnlyCanReply, false);
  assert.equal(reportedModel, null);
  assert.equal(assessment.reportedModelLabel, "模型未报告");
  assert.equal(
    assessment.capabilities["workspace.write"]?.state,
    "unknown",
  );

  const helper = parseHelperEvidence(
    "codex app-server --help\n  --stdio  Run over stdin/stdout\n  --json  Machine-readable output\n",
  );
  assert.equal(resolveHelperCapability(helper, "conversation.reply"), "unknown");
  assert.equal(resolveHelperCapability(helper, "conversation.read"), "metadata");

  const actual = {
    preferencesRestored,
    oldGrantAccepted,
    helpOnlyCanReply,
    reportedModel,
  };
  assert.deepEqual(actual, {
    preferencesRestored: true,
    oldGrantAccepted: false,
    helpOnlyCanReply: false,
    reportedModel: null,
  });
  console.log(
    resultLine(
      "rebind_without_credentials",
      {
        preferencesRestored: true,
        oldGrantAccepted: false,
        helpOnlyCanReply: false,
        reportedModel: null,
      },
      actual,
      {
        bindings: bindings.map((binding) => ({
          config: binding.exportedConfigId,
          status: binding.status,
          reasons: binding.reasons,
          authorization: binding.authorization,
        })),
        discarded: preferences.discarded,
      },
    ),
  );
});

test("independent_machine_rebind", async (t) => {
  if (process.env.BOSS_TEST_MACHINE !== "1") {
    t.skip("machine flag not set; run with --machine");
    return;
  }
  if (process.env.BOSS_TEST_INDEPENDENT !== "1") {
    console.log(
      resultLine(
        "independent_machine_rebind",
        { independentMachine: true, oldGrantAccepted: false },
        { independentMachine: false, oldGrantAccepted: false },
        {
          status: "blocked",
          machine: true,
          reason:
            "T03 machine rules require an independent Windows comparison machine; T26 re-runs the shipped package",
        },
      ),
    );
    return;
  }

  let sources;
  let candidates;
  try {
    const discovery = await import("../dist/discovery/windows.js");
    sources = await discovery.createWindowsSources();
    candidates = await discovery.discover(sources);
  } catch (error) {
    console.log(
      resultLine(
        "independent_machine_rebind",
        { independentMachine: true, oldGrantAccepted: false },
        { independentMachine: true, error: String(error) },
        { status: "blocked", machine: true },
      ),
    );
    return;
  }

  const present = candidates.find((candidate) => candidate.entryState === "present");
  assert.ok(present, "independent machine has no present candidate");
  const machineExport = {
    projectId: "proj_independent",
    preferences: {
      concurrency: 2,
      delegation: "auto",
      memberInput: false,
      filePolicy: "auto",
      disabledCandidates: [],
    },
    configs: [
      {
        id: "cfg_independent",
        product: present.product,
        executable: present.entrypoint ?? present.launcher ?? "",
        profile: "default",
        version: present.version,
        requestedModel: null,
        grant: {
          scope: "C:/other/machine",
          fingerprint: "other-machine",
          grantedAt: "2026-11-01T00:00:00Z",
        },
      },
    ],
  };
  const bindings = rebind(machineExport, candidates);
  const binding = bindings[0];
  const oldGrantAccepted = binding.authorization === "accepted";
  assert.equal(oldGrantAccepted, false);
  assert.equal(binding.authorization, "requires-new-grant");
  assert.ok(
    binding.status === "bound" || binding.status === "needs-review",
    `unexpected binding status ${binding.status}`,
  );

  const actual = { independentMachine: true, oldGrantAccepted };
  console.log(
    resultLine(
      "independent_machine_rebind",
      { independentMachine: true, oldGrantAccepted: false },
      actual,
      {
        machine: true,
        machineName: sources.env.COMPUTERNAME ?? process.env.COMPUTERNAME ?? "unknown",
        candidates: candidates.length,
        binding: {
          product: binding.product,
          status: binding.status,
          authorization: binding.authorization,
        },
      },
    ),
  );
});

test("live_evidence_grants_capabilities", () => {
  const config = configFor("cfg_claude_live", {
    requestedModel: "claude-sonnet-4",
  });
  const liveEvidence = {
    configId: "cfg_claude_live",
    source: "live",
    version: "2.1.325",
    profile: "default",
    checkedAt: "2026-12-03T00:00:00Z",
    capabilities: {
      "conversation.read": { state: "verified" },
      "conversation.send": { state: "verified" },
      "conversation.reply": { state: "verified" },
      "permission.native": { state: "failed", detail: "not offered" },
      "workspace.read": { state: "verified" },
      "workspace.write": { state: "verified" },
    },
    reportedModel: "claude-sonnet-4-20260101",
    identityHash: "hash-new-claude",
    scope: {
      writableRoots: ["C:/New/work"],
      policy: "job-object",
      enforcedBy: "T17-test",
      parentChildTested: true,
      evidence: ["scope-test"],
      checkedAt: "2026-12-03T00:00:00Z",
    },
  };
  const assessment = assess(config, liveEvidence);
  assert.equal(assessment.capabilities["conversation.reply"]?.state, "verified");
  assert.equal(assessment.capabilities["permission.native"]?.state, "failed");
  assert.equal(assessment.capabilities["workspace.write"]?.state, "verified");
  assert.equal(assessment.reportedModel, "claude-sonnet-4-20260101");
  assert.equal(assessment.requestedModel, "claude-sonnet-4");

  // 版本、profile、身份指纹任一不一致（或缺失）都不能沿用已验证能力。
  for (const [label, override] of [
    ["version", { version: "9.9.9" }],
    ["profile", { profile: "other" }],
    ["identity", { identityHash: "other" }],
  ]) {
    const mismatched = assess(config, { ...liveEvidence, ...override });
    assert.notEqual(
      mismatched.capabilities["conversation.reply"]?.state,
      "verified",
      `capability should be downgraded on ${label} mismatch`,
    );
  }
  const missingIdentity = assess(config, {
    ...liveEvidence,
    identityHash: null,
  });
  assert.notEqual(
    missingIdentity.capabilities["conversation.reply"]?.state,
    "verified",
  );

  // 版本、profile、身份都为空：没有可归属的具体配置，不能授予 verified。
  const unpinnedConfig = configFor("cfg_unpinned", {
    version: null,
    profile: null,
    identityHash: "",
  });
  const unpinned = assess(unpinnedConfig, {
    ...liveEvidence,
    configId: "cfg_unpinned",
    version: null,
    profile: null,
    identityHash: null,
    capabilities: { "conversation.read": { state: "verified" } },
  });
  assert.notEqual(
    unpinned.capabilities["conversation.read"]?.state,
    "verified",
  );
  assert.ok(
    unpinned.remainingGaps.some((gap) => gap.includes("version is not pinned")),
  );

  // 没有父子进程实测的作用域证明时，写入能力不能算已验证。
  const noScope = assess(config, {
    configId: "cfg_claude_live",
    source: "live",
    version: "2.1.325",
    profile: "default",
    checkedAt: "2026-12-03T00:00:00Z",
    capabilities: { "workspace.write": { state: "verified" } },
  });
  assert.notEqual(noScope.capabilities["workspace.write"]?.state, "verified");
});
