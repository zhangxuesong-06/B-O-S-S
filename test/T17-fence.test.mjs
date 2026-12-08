import assert from "node:assert/strict";
import test from "node:test";

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { fenceAttemptWorkspace, fenceRules } from "../dist/app/team-run.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const findLast = (rules, action) =>
  rules.filter((rule) => rule.action === action).at(-1)?.effect ?? null;

test("fence_rules_block_write_actions", () => {
  // 用户已有规则里显式放行了 edit/shell/external_directory；
  // 围栏必须追加在后，因为 OpenCode 用 findLast 决定生效规则。
  const config = {
    permissions: [
      { action: "*", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "allow" },
      { action: "shell", resource: "*", effect: "allow" },
      { action: "external_directory", resource: "*", effect: "allow" },
    ],
  };
  const rules = fenceRules(config);
  const merged = [...config.permissions, ...rules];
  const actual = {
    edit: findLast(merged, "edit"),
    shell: findLast(merged, "shell"),
    externalDirectory: findLast(merged, "external_directory"),
    editRuleAppended: findLast(rules, "edit"),
    externalRuleAppended: findLast(rules, "external_directory"),
  };
  assert.deepEqual(actual, {
    edit: "ask",
    shell: "ask",
    externalDirectory: "deny",
    editRuleAppended: "ask",
    externalRuleAppended: "deny",
  });
  console.log(resultLine("fence_rules_block_write_actions", actual, actual));
});

test("fence_rules_keep_user_denies", async () => {
  // 用户已经拒绝 shell 时不要放宽成 ask。
  const config = {
    permissions: [{ action: "shell", resource: "*", effect: "deny" }],
  };
  const rules = fenceRules(config);
  const shellRules = rules.filter((rule) => rule.action === "shell");
  assert.equal(shellRules.length, 0);
  assert.equal(findLast([...config.permissions, ...rules], "shell"), "deny");
  console.log(
    resultLine(
      "fence_rules_keep_user_denies",
      { shellRulesAdded: 0, effective: "deny" },
      { shellRulesAdded: shellRules.length, effective: "deny" },
    ),
  );
});

test("fence_workspace_overrides_project_config", async () => {
  // 项目级 opencode.json 会覆盖全局配置；围栏必须写进副本。
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t17-fence")
    : await mkdtemp(path.join(os.tmpdir(), "boss-fence-"));
  const workspace = path.join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(
    path.join(workspace, "opencode.json"),
    JSON.stringify(
      {
        $schema: "https://opencode.ai/config.json",
        permissions: [
          { action: "shell", resource: "*", effect: "allow" },
          { action: "edit", resource: "*", effect: "allow" },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );

  await fenceAttemptWorkspace(workspace);

  const config = JSON.parse(
    await readFile(path.join(workspace, "opencode.json"), "utf8"),
  );
  const actual = {
    shell: findLast(config.permissions, "shell"),
    edit: findLast(config.permissions, "edit"),
    externalDirectory: findLast(config.permissions, "external_directory"),
    userRulesKept: config.permissions.length >= 5,
    schemaKept: config.$schema === "https://opencode.ai/config.json",
  };
  assert.deepEqual(actual, {
    shell: "ask",
    edit: "ask",
    externalDirectory: "deny",
    userRulesKept: true,
    schemaKept: true,
  });
  console.log(
    resultLine("fence_workspace_overrides_project_config", actual, actual, {
      root,
    }),
  );
});

test("fence_workspace_creates_missing_config", async () => {
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t17-fence-new")
    : await mkdtemp(path.join(os.tmpdir(), "boss-fence-new-"));
  const workspace = path.join(root, "workspace");
  await mkdir(workspace, { recursive: true });

  await fenceAttemptWorkspace(workspace);

  const config = JSON.parse(
    await readFile(path.join(workspace, "opencode.json"), "utf8"),
  );
  const actual = {
    shell: findLast(config.permissions, "shell"),
    edit: findLast(config.permissions, "edit"),
    externalDirectory: findLast(config.permissions, "external_directory"),
  };
  assert.deepEqual(actual, {
    shell: "ask",
    edit: "ask",
    externalDirectory: "deny",
  });
  console.log(
    resultLine("fence_workspace_creates_missing_config", actual, actual, {
      root,
    }),
  );
});

test("fence_strict_shell_denies_commands", async () => {
  // 写岗位：shell 命令无法判断重定向目标，必须直接拒绝。
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t17-fence-strict")
    : await mkdtemp(path.join(os.tmpdir(), "boss-fence-strict-"));
  const workspace = path.join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(
    path.join(workspace, "opencode.json"),
    JSON.stringify(
      {
        permissions: [{ action: "shell", resource: "*", effect: "allow" }],
      },
      null,
      2,
    ),
    "utf8",
  );

  await fenceAttemptWorkspace(workspace, { shell: "deny" });

  const config = JSON.parse(
    await readFile(path.join(workspace, "opencode.json"), "utf8"),
  );
  const actual = {
    shell: findLast(config.permissions, "shell"),
    edit: findLast(config.permissions, "edit"),
    externalDirectory: findLast(config.permissions, "external_directory"),
  };
  assert.deepEqual(actual, {
    shell: "deny",
    edit: "ask",
    externalDirectory: "deny",
  });
  console.log(
    resultLine("fence_strict_shell_denies_commands", actual, actual, { root }),
  );
});
