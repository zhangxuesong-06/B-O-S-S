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

test("the_legacy_queue_serves_only_the_keyless_wait", async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, "decisions.json");
    const { appendSoloDecision } = await import("../dist/app/solo-run.js");
    const alpha = ref();

    // 旧调用方式（不指明请求）写的是队列。按键等待**不读**队列：队列决定
    // 没有"给谁"的信息，有键路径拿走它会让另一条请求的决定错位，也会掩盖
    // "这条请求的决定根本没写进来"（真实 OpenCode 单节点运行就是这么超时的）。
    await appendSoloDecision(file, "approve");
    await assert.rejects(
      () => waitForSoloDecision(file, 300, requestKey(alpha)),
      /timed out/,
    );
    const stillQueued = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(stillQueued.permitQueue ?? [], ["approve"]);

    // 无键的旧等待方式照旧能取到，且消费后不能复用。
    assert.equal(await waitForSoloDecision(file, 1_000), "approve");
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

test("one_queued_decision_is_handed_out_once_not_to_every_waiter", async () => {
  // 审阅发现的真实缺陷：两个成员同时轮询同一个决定文件，各自读到同一份
  // 内容、各自取走同一条决定——用户批准了一次，两个成员都被放行。
  // 读-改-写必须在锁内串行，队列里的一条决定只能被一个等待者消费。
  await withDir(async (dir) => {
    const file = path.join(dir, "decisions.json");
    const { appendSoloDecision } = await import("../dist/app/solo-run.js");

    // 旧调用方式：一条队列决定，两个无键等待者同时在等。
    await appendSoloDecision(file, "approve");

    const outcomes = await Promise.all([
      waitForSoloDecision(file, 700).then(
        (value) => `approve:${value}`,
        () => "timeout",
      ),
      waitForSoloDecision(file, 700).then(
        (value) => `approve:${value}`,
        () => "timeout",
      ),
    ]);

    // 恰好一个拿到批准，另一个超时。两个都拿到就是同一条决定被发放两次。
    assert.equal(outcomes.filter((item) => item.startsWith("approve")).length, 1, outcomes.join(", "));
    assert.equal(outcomes.filter((item) => item === "timeout").length, 1, outcomes.join(", "));
  });
});

test("concurrent_keyed_decisions_do_not_overwrite_each_other", async () => {
  // 同一条运行里两条请求同时被决定：两个写入不能互相覆盖。
  await withDir(async (dir) => {
    const file = path.join(dir, "decisions.json");
    const alpha = ref({ nodeId: "alpha", attemptId: "att_alpha_1", sessionId: "sess_alpha" });
    const beta = ref({ nodeId: "beta", attemptId: "att_beta_1", sessionId: "sess_beta" });

    await Promise.all([
      recordSoloPermit(file, requestKey(alpha), "approve"),
      recordSoloPermit(file, requestKey(beta), "deny"),
    ]);

    // 两条都在：读-改-写没有串行时，后写的会覆盖先写的。
    assert.equal(await takeSoloDecision(file, requestKey(alpha)), "approve");
    assert.equal(await takeSoloDecision(file, requestKey(beta)), "deny");
  });
});

test("cross_process_decision_writes_do_not_lose_updates", async () => {
  const { spawn } = await import("node:child_process");
  const { readFile, writeFile } = await import("node:fs/promises");
  const { pathToFileURL } = await import("node:url");
  await withDir(async (dir) => {
    const file = path.join(dir, "decisions.json");
    const moduleUrl = pathToFileURL(path.resolve("dist/app/solo-run.js")).href;
    const worker = path.join(dir, "decision-worker.mjs");
    await writeFile(
      worker,
      [
        `import { recordSoloPermit } from ${JSON.stringify(moduleUrl)};`,
        "const [file, prefix] = process.argv.slice(2);",
        "await Promise.all(Array.from({ length: 10 }, (_, index) => recordSoloPermit(file, `${prefix}-${index}`, index % 2 === 0 ? 'approve' : 'deny')));",
        "",
      ].join("\n"),
      "utf8",
    );
    const runWorker = (prefix) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [worker, file, prefix], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stderr = "";
        child.stderr.on("data", (chunk) => {
          stderr += String(chunk);
        });
        child.on("error", reject);
        child.on("exit", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`worker ${prefix} exited ${code}: ${stderr}`));
        });
      });
    await Promise.all([runWorker("workerA"), runWorker("workerB")]);
    const data = JSON.parse(await readFile(file, "utf8"));
    const permits = data.permits ?? {};
    for (const prefix of ["workerA", "workerB"]) {
      for (let index = 0; index < 10; index += 1) {
        assert.equal(
          permits[`${prefix}-${index}`],
          index % 2 === 0 ? "approve" : "deny",
          `lost or overwritten decision ${prefix}-${index}`,
        );
      }
    }
    assert.equal(Object.keys(permits).length, 20);
  });
});

test("decide_run_registers_conflicts_and_returns_the_original_same_answer", async () => {
  const { decideRun, answerRun } = await import("../dist/cli/tasks.js");
  const { openStore } = await import("../dist/store/sqlite.js");
  const { existsSync } = await import("node:fs");
  await withDir(async (dir) => {
    const state = {
      dataDir: dir,
      root: dir,
      runs: {
        run_1: {
          runId: "run_1",
          graphId: "tg_1",
          revision: 1,
          status: "awaiting_user",
          pendingRequests: [],
          createdAt: new Date().toISOString(),
        },
      },
    };
    const permit = ref({ nodeId: "alpha", attemptId: "att_alpha_1", sessionId: "sess_alpha", nativeId: "0" });
    const first = await decideRun(state, "run_1", "approve", permit);
    assert.equal(first.ok, true);
    assert.equal(first.decision, "approve");
    assert.equal(existsSync(first.file), true);
    const same = await decideRun(state, "run_1", "approve", permit);
    assert.equal(same.ok, true);
    assert.equal(same.decision, "approve");
    assert.equal(same.file, first.file);
    await assert.rejects(
      () => decideRun(state, "run_1", "deny", permit),
      /conflicting decision/,
    );
    // 存储里仍然只有一条决定，且已经走完 sent → confirmed。
    const store = openStore(path.join(path.dirname(first.file), "requests.db"));
    try {
      assert.equal(store.countDecisions(permit), 1);
      assert.equal(store.countOutbox(), 1);
      assert.equal(store.getRequestState(permit), "delivered");
    } finally {
      store.close();
    }

    const ask = ref({ kind: "ask", nodeId: "beta", attemptId: "att_beta_1", sessionId: "sess_beta", nativeId: "0" });
    const answered = await answerRun(state, "run_1", "用 CSV", ask);
    assert.equal(answered.ok, true);
    const repeat = await answerRun(state, "run_1", "用 CSV", ask);
    assert.equal(repeat.ok, true);
    await assert.rejects(
      () => answerRun(state, "run_1", "用 TSV", ask),
      /conflicting decision/,
    );
  });
});

test("clearing_b_keeps_a_pending", async () => {
  const { AttemptPendingTracker } = await import("../dist/app/pending-attempts.js");
  const routeA = {
    projectId: "proj_1",
    runId: "run_1",
    revision: 1,
    nodeId: "alpha",
    attemptId: "att_alpha_1",
    sessionId: "sess_alpha",
  };
  const routeB = {
    projectId: "proj_1",
    runId: "run_1",
    revision: 1,
    nodeId: "beta",
    attemptId: "att_beta_1",
    sessionId: "sess_beta",
  };
  // 两个成员的原生编号都是 0：只能靠完整路由（尝试/会话）区分。
  const A = { ...routeA, kind: "permit", connectionEpoch: 1, nativeId: "0" };
  const B = { ...routeB, kind: "permit", connectionEpoch: 1, nativeId: "0" };
  assert.notEqual(requestKey(A), requestKey(B));
  const tracker = new AttemptPendingTracker();
  tracker.set(routeA, [{ request: A, text: "A 的许可", command: null }]);
  tracker.set(routeB, [{ request: B, text: "B 的许可", command: null }]);
  assert.equal(tracker.aggregate().length, 2);
  // 先决定 B：只清 B 那一份，A 的待决必须保留。
  tracker.set(routeB, []);
  const afterB = tracker.aggregate();
  assert.deepEqual(afterB.map((item) => requestKey(item.request)), [requestKey(A)]);
  assert.equal(tracker.pending, true);
  assert.deepEqual(tracker.forAttempt("att_beta_1"), []);
  // 再决定 A：全部为零。
  tracker.set(routeA, []);
  assert.deepEqual(tracker.aggregate(), []);
  assert.equal(tracker.pending, false);
});
