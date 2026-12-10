/**
 * 运行模式注册表（Task 4）。
 *
 * 核心不变式：**模式只由实测证据决定**。把只有单向输出的入口当成结构化入口，
 * 界面就会显示一个发不出消息的输入框；把没有权限证据的入口当成可批准，用户
 * 按下批准按钮不会有任何效果。
 *
 * 这些测试同时也是"不知道的事不给"的证明：缺证据、证据来自夹具、证据没有
 * 版本，都不能换来能力。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { RuntimeRegistry, entryOf, modeOf } from "../dist/adapters/runtime-registry.js";

/** 一份证据；默认是"实测通过"。 */
const evidence = (overrides = {}) => ({
  state: "verified",
  source: "live",
  version: "1.2.3",
  profile: "default",
  checkedAt: "2026-12-09T10:00:00.000Z",
  ...overrides,
});

/** 一组能力；未列出的就是没有证据。 */
const caps = (names) => {
  const capabilities = {};
  for (const name of names) capabilities[name] = evidence();
  return { configId: "cfg_test", capabilities };
};

const config = (overrides = {}) => ({
  id: "cfg_test",
  candidateId: "cand_opencode",
  executable: "C:\\bin\\opencode.exe",
  argv: [],
  cwd: null,
  profile: "default",
  version: "1.2.3",
  identityHash: "hash_opencode",
  transport: "acp",
  requestedModel: null,
  ...overrides,
});

test("a_bidirectional_channel_with_native_permissions_is_structured", () => {
  const mode = modeOf(caps(["conversation.read", "conversation.send", "permission.native", "cancel"]));
  assert.equal(mode.mode, "structured");
  assert.equal(mode.canSend, true);
  assert.equal(mode.canApprove, true);
  assert.equal(mode.canCancel, true);
});

test("a_bidirectional_channel_without_native_permissions_cannot_approve", () => {
  // 能对话不等于能批准。把这两件事混起来，界面会显示一个按下去没反应的
  // 批准按钮——而用户以为请求已经被批准了。
  const mode = modeOf(caps(["conversation.read", "conversation.send"]));
  assert.equal(mode.mode, "structured");
  assert.equal(mode.canSend, true);
  assert.equal(mode.canApprove, false);
  assert.equal(mode.approvalVisible, false);
  // 说明里要讲清为什么没有批准，而不是留空。
  assert.ok(mode.reasons.some((reason) => /权限/.test(reason)));
});

test("a_one_way_channel_is_observe_not_structured", () => {
  const mode = modeOf(caps(["conversation.read"]));
  assert.equal(mode.mode, "observe");
  assert.equal(mode.canSend, false);
  assert.equal(mode.canApprove, false);
  // 单向通道里批准送不回去，所以连按钮都不该显示。
  assert.equal(mode.approvalVisible, false);
});

test("permissions_alone_do_not_make_an_entry_structured", () => {
  // 只有原生权限请求、没有对话通道的入口发不出消息。当成 structured 会让
  // 用户对着一个不能用的输入框打字。
  const mode = modeOf(caps(["permission.native"]));
  assert.equal(mode.mode, "result");
  assert.equal(mode.canSend, false);
  assert.equal(mode.canApprove, false);
});

test("an_entry_with_no_evidence_is_result_only", () => {
  const mode = modeOf({ configId: "cfg_test", capabilities: {} });
  assert.equal(mode.mode, "result");
  assert.equal(mode.canSend, false);
});

test("evidence_from_a_fixture_does_not_grant_anything", () => {
  // 夹具证明的是"这个替身能跑通"，不是"这个真实入口能跑通"。
  const fixture = {
    configId: "cfg_test",
    capabilities: {
      "conversation.read": evidence({ source: "fixture" }),
      "conversation.send": evidence({ source: "fixture" }),
    },
  };
  assert.equal(modeOf(fixture).mode, "result");
});

test("metadata_does_not_grant_anything", () => {
  const metadata = {
    configId: "cfg_test",
    capabilities: {
      "conversation.read": evidence({ source: "metadata" }),
      "conversation.send": evidence({ source: "metadata" }),
    },
  };
  assert.equal(modeOf(metadata).mode, "result");
});

test("evidence_without_a_version_does_not_grant_anything", () => {
  // 没有版本的证据绑不到具体配置，下次升级就可能失效。
  const unversioned = {
    configId: "cfg_test",
    capabilities: {
      "conversation.read": evidence({ version: null }),
      "conversation.send": evidence({ version: null }),
    },
  };
  assert.equal(modeOf(unversioned).mode, "result");
});

test("unknown_evidence_state_does_not_grant_anything", () => {
  const unknown = {
    configId: "cfg_test",
    capabilities: {
      "conversation.read": evidence({ state: "unknown" }),
      "conversation.send": evidence({ state: "unknown" }),
    },
  };
  assert.equal(modeOf(unknown).mode, "result");
});

test("a_failed_capability_is_not_a_missing_one_but_neither_grants", () => {
  const failed = {
    configId: "cfg_test",
    capabilities: {
      "conversation.read": evidence({ state: "failed" }),
      "conversation.send": evidence({ state: "failed" }),
    },
  };
  assert.equal(modeOf(failed).mode, "result");
});

test("registering_a_config_with_mismatched_evidence_is_refused", () => {
  // 证据是绑定到具体配置的。把 A 的证据登记给 B，等于给 B 一个它没有的能力。
  const registry = new RuntimeRegistry();
  assert.throws(
    () =>
      registry.registerConfig(
        config({ id: "cfg_other" }),
        caps(["conversation.read", "conversation.send"]),
        "OpenCode",
      ),
    /capability evidence is for cfg_test/,
  );
});

test("the_registry_keeps_the_exact_config_binding", () => {
  // 版本、profile、身份哈希都要原样保留：换版本或换 profile 之后沿用旧证据，
  // 正是"证据过期却继续授予能力"的来源。
  const registry = new RuntimeRegistry();
  const entry = registry.registerConfig(
    config(),
    caps(["conversation.read", "conversation.send"]),
    "OpenCode",
  );
  assert.equal(entry.configId, "cfg_test");
  assert.equal(entry.version, "1.2.3");
  assert.equal(entry.profile, "default");
  assert.equal(entry.identityHash, "hash_opencode");
  assert.equal(entry.product, "OpenCode");
});

test("choosing_a_runtime_prefers_the_strongest_mode", () => {
  const registry = new RuntimeRegistry();
  // 只有结果的入口
  registry.registerConfig(
    config({ id: "cfg_result", candidateId: "cand_cli", identityHash: "hash_cli" }),
    { configId: "cfg_result", capabilities: {} },
    "Plain CLI",
  );
  // 能对话也能批准的入口
  registry.registerConfig(
    config(),
    caps(["conversation.read", "conversation.send", "permission.native"]),
    "OpenCode",
  );

  // 不需要特殊能力时，优先给最强的那个——用户更愿意看到能对话的入口。
  const { entry } = registry.choose({});
  assert.equal(entry.configId, "cfg_test");
  assert.equal(entry.mode, "structured");

  // 只需要能跑时，两个都行，仍然是强的在前。
  assert.equal(registry.candidatesFor({}).map((item) => item.configId)[0], "cfg_test");
});

test("choosing_says_why_when_nothing_fits", () => {
  // 挑不到时必须说清缺什么，而不是随便挑一个把失败推给用户。
  const registry = new RuntimeRegistry();
  registry.registerConfig(
    config({ id: "cfg_result" }),
    { configId: "cfg_result", capabilities: {} },
    "Plain CLI",
  );
  const { entry, reason } = registry.choose({ canApprove: true });
  assert.equal(entry, null);
  assert.match(reason, /no runtime provides canApprove/);
  assert.match(reason, /cfg_result=result/);
});

test("an_empty_registry_says_so", () => {
  const { entry, reason } = new RuntimeRegistry().choose({ canSend: true });
  assert.equal(entry, null);
  assert.equal(reason, "no runtime is registered");
});

test("a_tui_only_entry_is_observable_but_never_approvable", () => {
  // 规格的验收条件：只有 TUI 的入口可以在终端模式下被观察，但不得获得
  // 结构化批准。这里用"只有单向输出"的入口验证同一条边界。
  const registry = new RuntimeRegistry();
  registry.registerConfig(
    config({ id: "cfg_tui", candidateId: "cand_tui", transport: "command" }),
    { configId: "cfg_tui", capabilities: { "conversation.read": evidence() } },
    "TUI tool",
  );
  const entry = registry.get("cfg_tui");
  assert.equal(entry.mode, "observe");
  assert.equal(entry.capability.canApprove, false);
  // 可以被观察
  assert.equal(registry.candidatesFor({}).length, 1);
  // 但不能被当作可批准
  assert.deepEqual(registry.candidatesFor({ canApprove: true }), []);
});

test("forgetting_an_entry_removes_it_from_choices", () => {
  const registry = new RuntimeRegistry();
  registry.registerConfig(config(), caps(["conversation.read"]), "OpenCode");
  assert.equal(registry.choose({}).entry.configId, "cfg_test");
  assert.equal(registry.forget("cfg_test"), true);
  assert.equal(registry.choose({}).entry, null);
  // 再撤一次返回 false，而不是抛错。
  assert.equal(registry.forget("cfg_test"), false);
});

test("re_registering_the_same_config_replaces_the_old_evidence", () => {
  // 重新探测后能力可能变强或变弱；旧证据不能留下来。
  const registry = new RuntimeRegistry();
  registry.registerConfig(config(), caps(["conversation.read", "conversation.send"]), "OpenCode");
  assert.equal(registry.get("cfg_test").mode, "structured");

  // 新证据说只有单向输出：模式必须降级。
  registry.registerConfig(config(), { configId: "cfg_test", capabilities: { "conversation.read": evidence() } }, "OpenCode");
  assert.equal(registry.get("cfg_test").mode, "observe");
  assert.equal(registry.list().length, 1);
});

test("attaching_ports_registers_the_mode_from_the_same_evidence", async () => {
  // 端口与模式必须来自同一份证据。否则会出现"注册表说能发消息、端口却
  // 发不出去"——而界面已经显示了输入框。
  const { attachLivePorts } = await import("../dist/app/live-bindings.js");

  const acpConfig = config();
  const cliConfig = config({
    id: "cfg_cli",
    candidateId: "cand_cli",
    transport: "command",
    identityHash: "hash_cli",
  });

  const registry = new RuntimeRegistry();
  const ports = attachLivePorts(
    [acpConfig, cliConfig],
    {
      // 一个双向入口
      cfg_test: caps(["conversation.read", "conversation.send", "permission.native"]),
      // 一个只有单向输出的入口
      cfg_cli: { configId: "cfg_cli", capabilities: { "conversation.read": evidence() } },
    },
    {
      registry,
      productOf: (item) => (item.id === "cfg_test" ? "OpenCode" : "Plain CLI"),
      portFactory: () => ({
        async probe() { return { configId: "x", capabilities: {} }; },
        async start() { throw new Error("not used"); },
        async send() { throw new Error("not used"); },
        events() { return (async function* () {})(); },
        async cancel() { throw new Error("not used"); },
        async resume() { throw new Error("not used"); },
        async stop() { throw new Error("not used"); },
        async collect() { throw new Error("not used"); },
      }),
    },
  );

  // 端口都造出来了
  assert.equal(ports.size, 2);
  // 模式按各自的证据登记，不是按 transport 猜的
  assert.equal(registry.get("cfg_test").mode, "structured");
  assert.equal(registry.get("cfg_test").product, "OpenCode");
  assert.equal(registry.get("cfg_cli").mode, "observe");
  assert.equal(registry.get("cfg_cli").product, "Plain CLI");
});

test("without_a_registry_ports_are_still_created", async () => {
  // 不给注册表时行为不变：端口照常创建，只是没人知道模式。
  const { attachLivePorts } = await import("../dist/app/live-bindings.js");
  const ports = attachLivePorts(
    [config()],
    { cfg_test: caps(["conversation.read"]) },
    {
      portFactory: () => ({
        async probe() { return { configId: "x", capabilities: {} }; },
        async start() { throw new Error("not used"); },
        async send() { throw new Error("not used"); },
        events() { return (async function* () {})(); },
        async cancel() { throw new Error("not used"); },
        async resume() { throw new Error("not used"); },
        async stop() { throw new Error("not used"); },
        async collect() { throw new Error("not used"); },
      }),
    },
  );
  assert.equal(ports.size, 1);
});

test("a_config_without_evidence_is_not_registered", async () => {
  // 没有证据就不该登记——登记了会给它一个凭空的 result 模式，而"没有证据"
  // 与"确认只有结果"是两件事。
  const { attachLivePorts } = await import("../dist/app/live-bindings.js");
  const registry = new RuntimeRegistry();
  attachLivePorts(
    [config()],
    {},
    {
      registry,
      portFactory: () => ({
        async probe() { return { configId: "x", capabilities: {} }; },
        async start() { throw new Error("not used"); },
        async send() { throw new Error("not used"); },
        events() { return (async function* () {})(); },
        async cancel() { throw new Error("not used"); },
        async resume() { throw new Error("not used"); },
        async stop() { throw new Error("not used"); },
        async collect() { throw new Error("not used"); },
      }),
    },
  );
  assert.equal(registry.get("cfg_test"), undefined);
  assert.deepEqual(registry.list(), []);
});

test("the_scheduler_and_the_registry_agree_on_what_counts_as_proven", async () => {
  // 两处判断分叉的后果很具体：注册表说不该选，调度器却选了——于是运行用了
  // 一个没有真实证据的入口。这里把两边对同一批证据的判断对齐。
  const { isProven } = await import("../dist/adapters/runtime-registry.js");
  const { configCanTake } = await import("../dist/scheduler/assign.js");

  const node = {
    id: "n1",
    title: "N",
    role: "worker",
    instruction: "i",
    inputs: [],
    outputs: [],
    requiredCapabilities: ["conversation.send"],
    workspacePolicy: "w",
    permissionProfile: "standard",
    acceptance: [],
    readScopes: ["."],
    writeScopes: ["."],
    approvalOperations: [],
    tempDir: "tmp/n1",
  };

  const configWith = (ev) => ({
    configId: "cfg_1",
    product: "P",
    roles: ["*"],
    capacity: 1,
    active: 0,
    capabilities: { configId: "cfg_1", capabilities: { "conversation.send": ev } },
  });

  // 逐种证据比对：调度器的判断必须等于 isProven。
  const cases = [
    ["verified + live + version", evidence()],
    ["fixture source", evidence({ source: "fixture" })],
    ["metadata source", evidence({ source: "metadata" })],
    ["no version", evidence({ version: null })],
    ["unknown state", evidence({ state: "unknown" })],
    ["failed state", evidence({ state: "failed" })],
  ];
  for (const [label, ev] of cases) {
    assert.equal(
      configCanTake(node, configWith(ev)),
      isProven(ev),
      `scheduler and registry disagree on: ${label}`,
    );
  }

  // 反向确认：夹具证据现在不能通过调度器（收紧前它是能过的）。
  assert.equal(configCanTake(node, configWith(evidence({ source: "fixture" }))), false);
  assert.equal(configCanTake(node, configWith(evidence())), true);
});
