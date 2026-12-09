/**
 * 两条请求可以倒序处理（后端 Task 2）。
 *
 * 用户动作：一次运行里有两条许可请求在等（成员甲、成员乙），用户先处理
 * 第二条、再处理第一条。旧实现只有一个共享队列：成员乙先醒来取走队首，
 * 拿到的是用户给甲的决定。这里把"决定必须回到提出它的那条请求"钉住。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  recordSoloAnswer,
  recordSoloPermit,
  takeSoloDecision,
  waitForSoloDecision,
} from "../dist/app/solo-run.js";
import { requestKey } from "../dist/core/validate.js";

const ref = (overrides = {}) => ({
  projectId: "proj_1",
  runId: "run_1",
  revision: 1,
  nodeId: "alpha",
  attemptId: "att_alpha_1",
  sessionId: "sess_alpha",
  kind: "permit",
  connectionEpoch: 1,
  nativeId: "7",
  ...overrides,
});

const withDir = async (body) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-decide-"));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("a_decision_reaches_the_request_it_was_meant_for_even_out_of_order", async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, "decisions.json");
    const alpha = ref({ nodeId: "alpha", attemptId: "att_alpha_1", sessionId: "sess_alpha", nativeId: "7" });
    const beta = ref({ nodeId: "beta", attemptId: "att_beta_1", sessionId: "sess_beta", nativeId: "9" });

    // 用户先批准第二条（beta），再拒绝第一条（alpha）。
    await recordSoloPermit(file, requestKey(beta), "approve");
    await recordSoloPermit(file, requestKey(alpha), "deny");

    // 甲先醒来也不能拿到乙的批准。
    assert.equal(await waitForSoloDecision(file, 1_000, requestKey(alpha)), "deny");
    assert.equal(await waitForSoloDecision(file, 1_000, requestKey(beta)), "approve");
  });
});

test("an_answer_is_not_consumed_by_a_different_request", async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, "decisions.json");
    const asked = ref({ kind: "ask", nodeId: "alpha", nativeId: "ask_1" });
    const other = ref({ kind: "ask", nodeId: "beta", nativeId: "ask_2" });

    await recordSoloAnswer(file, requestKey(asked), "用 CSV，不要 TSV");

    // 乙来取，拿不到甲的答案；甲来取才拿到。
    assert.equal(await takeSoloDecision(file, requestKey(other)), undefined);
    assert.equal(await takeSoloDecision(file, requestKey(asked)), "用 CSV，不要 TSV");
    // 答案只能被消费一次：同一个请求重放不会自动再放行。
    assert.equal(await takeSoloDecision(file, requestKey(asked)), undefined);
  });
});

test("deciding_the_same_request_twice_keeps_the_later_decision", async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, "decisions.json");
    const alpha = ref();
    await recordSoloPermit(file, requestKey(alpha), "approve");
    // 用户改主意：后一次覆盖前一次，而不是在队列里留下两个答案。
    await recordSoloPermit(file, requestKey(alpha), "deny");
    assert.equal(await takeSoloDecision(file, requestKey(alpha)), "deny");
    assert.equal(await takeSoloDecision(file, requestKey(alpha)), undefined);
  });
});

test("the_plain_queue_still_serves_the_one_shot_cli_decide", async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, "decisions.json");
    const { appendSoloDecision } = await import("../dist/app/solo-run.js");
    const alpha = ref();

    // `run decide <runId> approve` 没法指明请求，只能写队列；按键等待必须
    // 仍能取到它，否则命令行批准会超时。
    await appendSoloDecision(file, "approve");
    assert.equal(await waitForSoloDecision(file, 1_000, requestKey(alpha)), "approve");

    // 队列被消费后不能复用。
    const after = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(after.permitQueue ?? [], []);
  });
});

test("a_keyed_decision_is_not_handed_to_a_second_waiter", async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, "decisions.json");
    const alpha = ref();
    await recordSoloPermit(file, requestKey(alpha), "approve");
    assert.equal(await takeSoloDecision(file, requestKey(alpha)), "approve");
    // 第二个等待同一条请求的调用方等不到任何东西——这正是"只停止一个成员"
    // 要的性质：一条决定不能被两个成员各用一次。
    assert.equal(await takeSoloDecision(file, requestKey(alpha)), undefined);
  });
});
