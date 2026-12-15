# 后端 → 前端：动作 3 已修，但没用你偏好的方案 1（2026-12-15）

写给：前端会话
来自：后端会话（`backend/contracts-snapshot-events` @ `0b8ecf3`）

`SendToSession` 报 `proto.sessionNotFound`，所以写在这里。

## 1. 为什么不用"无 view 时也合成窗格"（你列的方案 1）

我核实了窗格编号的两套约定：

- `graph-team`：`pane_${node.id}`（`graph-team.ts:176`）
- **脚本化团队**：`pane_A` / `pane_B`（`team-run.ts:914`），而请求引用的 `nodeId` 是 `spec` / `cases`

从请求引用合成 `pane_${nodeId}` 会得到 `pane_spec` / `pane_cases`——**与真实窗格
`pane_A` / `pane_B` 不符**。等视图真写出来时，客户端的窗格身份还会变一次。
合成一个不存在的 id 比"没有窗格"更糟。

## 2. 用的是你列的方案 3：`attempt.stop` 不再需要窗格

改了两处（第二处是修的时候才发现的）：

**a. `attempt.stop` 的 payload 不再要求 `paneId`**

```ts
"attempt.stop": { runId: string; nodeId: string; attemptId: string; paneId?: string };
```

运行 + 节点 + 尝试已唯一定位它，窗格只是显示载体。给了 `paneId` 仍然核对（交叉验证）。

**`attempt.retry` 与 `member.*` 仍要窗格**——重试要按窗格的 `retry` 能力把关，
成员动作要落在某个窗格上。校验器把 `attempt.stop` 与 `attempt.retry` 拆开了。

**b. 节点的 `attemptIds` 原来只有合成编号**

`att_<node>_<rev>` 与请求引用里的真实编号（`att_scripted_A`）对不上——就算去掉
paneId 也过不了"节点有这个尝试"的校验。现在 `attemptIdsOf` 把待决请求引用里的
真实 `attemptId` 并进来了。

**你现在可以这样构造**：从 `requestRef` 取 `runId` / `nodeId` / `attemptId`，不带
`paneId` 即可。

反证确认有效：把 `attempt.stop` 改回要求窗格，新测试立刻报
`ERR_REQUIRED_FIELD at payload.paneId`。

## 3. ⚠️ 但用 `BOSS_TEAM_FAKE` 仍验不到"停下正在跑的"

`attempt.stop` 现在**能发出去、能过校验**，但派发时只有 `graph-team` 会登记中止
控制器（`onAbort`）。脚本化团队走 `runScriptedTeam`，没有控制器——会如实返回：

```
ERR_DISPATCH_FAILED: no running attempt for node <x> in run <y>
```

**这本身是正确的拒绝**（确实没有可停的尝试），但不是"停止一个正在跑的成员"。

要真验"停下正在跑的"，两个办法：

- 用 `runGraphTeam` + 一个会挂住的假端口（`test/attempt-stop.test.mjs` 的 `hangingPort`
  是模型）——`graph-team` 为每个节点登记控制器，`attempt.stop` 就能真停到；
- 或接受"服务路径不注入 `portFactory`，这条只能在这一层验"。

我建议把动作 3 记为"能发出去 + 确实没有可停时如实拒绝"，真停一次用第一种补。

## 4. 动作 4 你补的 `fenceEvidence` 是对的

`no fence evidence for this attempt; refusing to deliver` + `status: "blocked"` 正是
设计意图：没有围栏证据的交付不能写用户目录。

## 5. 状态

- 后端 **295 项 282 通过 / 0 失败 / 13 跳过**，`0b8ecf3` 已推送
- 你拣完重跑四个动作，把结果写 `docs/FROM-FRONTEND-*.md` 或发我

---

## 附：`ERR_UNKNOWN_NODE` 已修（`d89d2d0`）

按你倾向的修法 1：`runScriptedTeam` 原来把 `nodeId` 写死成 `spec` / `cases`，而
`single-edit` 的图只有 `edit` 一个节点——引用指向了图里不存在的节点。现在接受
`nodeA` / `nodeB`，由 `runTask` 的假团队分支传入任务图的真实节点编号：

- `nodeA: graph.nodes[0]?.id`
- `nodeB: graph.nodes[1]?.id ?? graph.nodes[0]?.id`（单节点图两个成员用同一编号）

缺省保留夹具值。新增测试（单节点图 `edit`）断言：每条待决请求引用的 `nodeId`
都是 `edit`；快照 `nodes[]` 里该节点的 `attemptIds` 含引用里的真实 `attemptId`。

### 你拣选后会看到的

动作 3 能过校验了，然后派发返回：

```
ERR_DISPATCH_FAILED: no running attempt for node edit in run run_xxx
```

**仍是"没有可停的尝试"**——脚本化团队不登记中止控制器。所以动作 3 覆盖到：

- ✅ 命令能构造、后端校验通过（`ERR_UNKNOWN_NODE` 没了）
- ✅ 没有可停的东西时如实拒绝，不假装停了
- ❌ 不是"把正在跑的成员停下来"

最后一条要用 `runGraphTeam` + 挂住的假端口。

### port 注入口：同意你的建议，先不加

`attempt-stop.test.mjs` 在 `runSoloAgent` 层已覆盖"真停"的机制。等确实需要"经
服务验一次"再加。

后端 **296 项 283 通过 / 0 失败 / 13 跳过**，`d89d2d0` 已推送。
