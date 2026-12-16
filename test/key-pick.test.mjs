/**
 * 向导里的按键选择（用户请求：给模型选择加个按键）。
 *
 * 单键立即选中、方向键高亮 + 回车确认，两种都要能退回原来的"输入数字再回车"。
 * 关键约束：
 * - 只有真实 TTY 且没开 `--yes` 时才启用；自动化与测试必须仍走原路径。
 * - 非 TTY（管道、测试注入的 prompt）一律退回，否则会打穿 `--yes` 与现有测试。
 * - 回调必须清理干净：readline 的 pause 不阻止 keypress，残留监听会吃掉
 *   后续的输入。
 *
 * 这些用例用假输入流驱动，**没有验证真机 raw mode 的稳定性**——本环境造不出
 * TTY（winpty 在 Git Bash 里报 stdin is not a tty）。
 */

import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";

import {
  chooseFromList,
  createKeyReader,
  keyPickAvailable,
} from "../dist/cli/key-pick.js";

/** 假 TTY 输入流：write 进去的字节会触发 keypress。 */
const fakeTty = () => {
  const input = new PassThrough();
  input.isTTY = true;
  return input;
};

const catalog = [
  { name: "magpie", id: "magpie" },
  { name: "openai", id: "openai" },
  { name: "anthropic", id: "anthropic" },
];

/** 列表项：显示文本 + 原始值（不传 values 时 value 是 undefined）。 */
// 测试里不能往 process.stdout 写：node --test 的子进程 stdout 是 IPC 通道，
// 原始文本会破坏序列化帧（"Unable to deserialize cloned data"）。
const sink = new PassThrough();
const list = {
  title: "选择供应商",
  items: catalog.map((entry) => `${entry.name} (${entry.id})`),
  values: catalog,
};

test("a_single_digit_selects_immediately_without_enter", async () => {
  const input = fakeTty();
  const reader = createKeyReader(input);
  const pending = chooseFromList(reader, { ...list, output: sink, hint: "单键选择" });
  // 只按 "2"，不回车。
  input.write("2");
  const picked = await pending;

  assert.equal(picked.index, 1);
  assert.equal(picked.value.id, "openai");
  assert.equal(picked.how, "digit");
  reader.close();
});

test("arrow_keys_move_the_highlight_and_enter_confirms", async () => {
  const input = fakeTty();
  const reader = createKeyReader(input);
  const pending = chooseFromList(reader, { ...list, output: sink, hint: "方向键 + 回车" });
  input.write("\u001b[B"); // 下
  input.write("\u001b[B"); // 再下
  input.write("\r"); // 确认
  const picked = await pending;

  assert.equal(picked.index, 2);
  assert.equal(picked.value.id, "anthropic");
  assert.equal(picked.how, "enter");
  reader.close();
});

test("the_highlight_stays_inside_the_list", async () => {
  const input = fakeTty();
  const reader = createKeyReader(input);
  const pending = chooseFromList(reader, { ...list, output: sink, hint: "" });
  // 从头按上：不能绕到末尾。
  input.write("\u001b[A");
  input.write("\u001b[A");
  input.write("\r");
  const picked = await pending;

  assert.equal(picked.index, 0);
  reader.close();
});

test("a_digit_outside_the_list_is_ignored", async () => {
  const input = fakeTty();
  const reader = createKeyReader(input);
  const pending = chooseFromList(reader, { ...list, output: sink, hint: "" });
  // 列表只有 3 项：9 不存在，Ctrl+C 取消。
  input.write("9");
  input.write("\u0003");
  const picked = await pending;

  assert.equal(picked.index, -1);
  assert.equal(picked.how, "cancel");
  reader.close();
});

test("ctrl_c_cancels_immediately_and_the_reader_stops_listening", async () => {
  const input = fakeTty();
  const reader = createKeyReader(input);
  const started = Date.now();
  const pending = chooseFromList(reader, { ...list, output: sink, hint: "" });
  input.write("\u0003");
  const picked = await pending;
  const elapsed = Date.now() - started;
  // close() 之后不能再留监听：残留监听会吃掉后续输入。
  reader.close();
  const listenersAfter = input.listenerCount("keypress");

  assert.equal(picked.how, "cancel");
  assert.equal(listenersAfter, 0);
  // Ctrl+C 是单字节，不等后续字节：不能有按键解析器那种半秒延迟。
  assert.ok(elapsed < 200, `取消应当立即生效，实测 ${elapsed}ms`);
});

test("a_lone_escape_is_recognised_only_after_the_parser_gives_up", async () => {
  // Node 的 keypress 解析器收到单个 ESC 要等后续字节（判断是不是方向键），
  // 实测约 500ms 才会作为 escape 报出来。这是按键选择的固有延迟，不是缺陷，
  // 但它意味着"按 Esc 取消"会卡半秒——所以取消主要靠 Ctrl+C。
  const input = fakeTty();
  const reader = createKeyReader(input);
  const started = Date.now();
  const pending = chooseFromList(reader, { ...list, output: sink, hint: "" });
  input.write("\u001b");
  const picked = await pending;
  const elapsed = Date.now() - started;
  reader.close();

  assert.equal(picked.how, "cancel");
  assert.ok(
    elapsed > 300,
    `单独 ESC 应当被解析器延迟；实测 ${elapsed}ms（若很短说明环境不排队）`,
  );
});

test("key_picking_is_refused_without_a_tty_or_under_yes", () => {
  const piped = new PassThrough();
  piped.isTTY = false;

  assert.equal(keyPickAvailable({ input: fakeTty(), yes: false }), true);
  // `--yes` 是无人值守：必须走默认值，不能等一个永远不会来的按键。
  assert.equal(keyPickAvailable({ input: fakeTty(), yes: true }), false);
  assert.equal(keyPickAvailable({ input: piped, yes: false }), false);
  assert.equal(keyPickAvailable({ input: undefined, yes: false }), false);
});

test("the_reader_takes_over_raw_mode_and_gives_it_back", async () => {
  const input = fakeTty();
  const calls = [];
  input.isRaw = false;
  input.setRawMode = (value) => {
    calls.push(value);
    input.isRaw = value;
    return input;
  };
  const reader = createKeyReader(input);
  const pending = chooseFromList(reader, { ...list, output: sink, hint: "" });
  input.write("1");
  await pending;
  reader.close();

  assert.deepEqual(calls, [true, false]);
});

test("an_existing_raw_mode_is_restored_not_cleared", async () => {
  const input = fakeTty();
  const calls = [];
  // 调用方已经在 raw mode 里（例如下层 TUI）：关闭时不能把它关掉。
  input.isRaw = true;
  input.setRawMode = (value) => {
    calls.push(value);
    input.isRaw = value;
    return input;
  };
  const reader = createKeyReader(input);
  reader.close();

  assert.deepEqual(calls, [true, true]);
});

test("paused_readline_keeps_bytes_in_the_buffer", async () => {
  // 这条是按键模式必须开 raw mode 的原因：readline 的 pause() 不阻止字节进
  // 缓冲区，按键选择期间不接管输入的话，按下的数字会混进下一条 question。
  const { createInterface } = await import("node:readline/promises");
  const input = new PassThrough();
  input.isTTY = true;
  const rl = createInterface({ input, output: new PassThrough() });
  const seen = [];
  input.on("keypress", (_chunk, key) => seen.push(key?.name ?? _chunk));
  rl.pause();
  input.write("2");
  await new Promise((resolve) => setTimeout(resolve, 30));
  const duringPause = [...seen];
  rl.resume();
  const asked = rl.question("Q: ");
  input.write("abc\r");
  const answer = await asked;
  rl.close();

  assert.deepEqual(duringPause, []);
  // 那个 "2" 没丢，混进了下一条回答。
  assert.equal(answer, "2abc");
});

// ---- chooseFromCatalog：数字路径的语义必须与原来一致 ----

const { chooseFromCatalog } = await import("../dist/cli/setup.js");

const CATALOG = [
  {
    id: "magpie",
    name: "magpie",
    models: [
      { id: "magpie/group/m4", name: "M4", variants: [], reasoning: ["low", "high"] },
      { id: "magpie/group/flash", name: "Flash", variants: [], reasoning: [] },
    ],
  },
  { id: "openai", name: "openai", models: [{ id: "gpt", name: "GPT", variants: [], reasoning: [] }] },
];

/** 按顺序回答的假 prompt。 */
const scripted = (answers) => {
  const asked = [];
  const prompt = async (question, fallback) => {
    asked.push(question);
    const next = answers.shift();
    return next === undefined ? fallback : next;
  };
  return { prompt, asked };
};

test("the_digit_path_keeps_its_original_meaning", async () => {
  // 供应商 2 → 模型 1（GPT 没有强度级）：直接返回模型 id。
  const { prompt } = scripted(["2", "1"]);
  assert.equal(await chooseFromCatalog("OpenCode", CATALOG, prompt), "gpt");

  // 供应商 1 → 模型 1（M4 有强度）→ 强度 1。
  const direct = scripted(["1", "1", "1"]);
  assert.equal(await chooseFromCatalog("OpenCode", CATALOG, direct.prompt), "magpie/group/m4#low");

  // 模型 2（Flash 没有强度级）不进入强度选择。
  const noStrength = scripted(["1", "2"]);
  assert.equal(await chooseFromCatalog("OpenCode", CATALOG, noStrength.prompt), "magpie/group/flash");
});

test("typing_m_still_asks_for_a_full_model_id", async () => {
  // 这是数字路径里原有的入口：m → 手输完整 ID。
  const { prompt, asked } = scripted(["m", "my/model#high"]);
  const picked = await chooseFromCatalog("OpenCode", CATALOG, prompt);

  assert.equal(picked, "my/model#high");
  assert.ok(asked.some((q) => q.includes("完整模型 ID")));
});

test("zero_at_the_provider_level_means_tool_default", async () => {
  const { prompt } = scripted(["0"]);
  assert.equal(await chooseFromCatalog("OpenCode", CATALOG, prompt), null);
});

test("zero_at_the_model_level_goes_back_to_the_provider_list", async () => {
  // 第一次选供应商 1、模型级输 0 返回；第二次选供应商 2、模型 1。
  const { prompt, asked } = scripted(["1", "0", "2", "1"]);
  const picked = await chooseFromCatalog("OpenCode", CATALOG, prompt);

  assert.equal(picked, "gpt");
  // 供应商列表被问了两次（返回后重新列）。
  assert.equal(asked.filter((q) => q.includes("选择供应商")).length, 2);
});

test("typing_a_variant_name_at_the_strength_level_is_accepted", async () => {
  // 原来允许直接输入变体名（variants.includes），不能退化成"必须输序号"。
  const { prompt } = scripted(["1", "1", "high"]);
  const picked = await chooseFromCatalog("OpenCode", CATALOG, prompt);
  assert.equal(picked, "magpie/group/m4#high");
});

test("an_out_of_range_strength_digit_is_clamped_not_rejected", async () => {
  const { prompt } = scripted(["1", "1", "9"]);
  const picked = await chooseFromCatalog("OpenCode", CATALOG, prompt);
  assert.equal(picked, "magpie/group/m4#high");
});

test("an_empty_catalog_falls_back_to_typing_the_id", async () => {
  const { prompt, asked } = scripted(["typed/model"]);
  const picked = await chooseFromCatalog("OpenCode", [], prompt);

  assert.equal(picked, "typed/model");
  // 提示语走 console.log，问的是完整模型 ID。
  assert.ok(asked.some((q) => q.includes("完整模型 ID")));
});

test("a_name_that_is_not_a_variant_falls_back_to_the_first_entry", async () => {
  // 不认识的输入按序号解析（Number("xyz") || 1 → 1），与原来的行为一致。
  const { prompt } = scripted(["1", "1", "xyz"]);
  assert.equal(await chooseFromCatalog("OpenCode", CATALOG, prompt), "magpie/group/m4#low");
});

test("keys_are_not_created_when_the_catalog_is_empty", async () => {
  // 目录为空要走 prompt 读一行文本——raw mode 下那会坏，所以不能先建读取器。
  let created = 0;
  const { prompt } = scripted(["typed/model"]);
  await chooseFromCatalog("OpenCode", [], prompt, () => {
    created += 1;
    return createKeyReader(fakeTty());
  });

  assert.equal(created, 0);
});

test("the_key_reader_is_closed_even_when_selection_throws", async () => {
  const input = fakeTty();
  const calls = [];
  input.isRaw = false;
  input.setRawMode = (value) => {
    calls.push(value);
    input.isRaw = value;
    return input;
  };
  const reader = createKeyReader(input);
  // 按键路径不经过 prompt，所以让读取器自己抛错（流被销毁即返回 null，
  // 这里直接让 read 抛）来验证 finally 归还 raw mode。
  reader.read = async () => {
    throw new Error("boom");
  };

  await assert.rejects(
    () => chooseFromCatalog("OpenCode", CATALOG, scripted([]).prompt, () => reader),
    /boom/,
  );
  // raw mode 必须归还，否则后面的 prompt 读不到输入。
  assert.deepEqual(calls, [true, false]);
});
