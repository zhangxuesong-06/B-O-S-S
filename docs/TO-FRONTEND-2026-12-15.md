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

---

## 附二：写边界门槛接进真实运行路径（`aba855b`）

Task 5 最后一项。此前 `writeAuthorityFor` 只在调度器路径上被调用，而
`claimReady` 没有生产调用方——真实运行（`graph-team` → `runSoloAgent`）从不
经过它，所以"写角色必须有已验证 ScopeProof"**在真机上从未生效**。

现在 `graph-team` 的 `runNode` 在启动**有写范围**的节点前跑一次 `qualifyScope`：

| 探测结果 | 行为 |
| --- | --- |
| 跑了且通过 | 正常启动 |
| 跑了但边界不成立 | **节点不启动**，如实报 `blocked` + 原因 |
| 没跑成（无原生宿主） | 不拦——否则没有宿主支持的机器写不了任何文件 |

只对有写范围的节点探测。

**你重跑时会看到**：每个写节点多一次原生宿主探测（约 500ms）；全套后端 298 项
285 通过、约 55s。如果探测通过，动作 1/2/4 行为不变。如果探测**失败**：写节点会
是 `blocked`，`reason` 形如 `scope probe ran and did not verify the boundary: ...`
——那说明这台机器的 AppContainer 边界真有问题，界面上要能显示原因。

`GraphTeamOptions.scopeProbe` 可注入（缺省 `qualifyScope`）——测试注入失败证明
验证门槛（端口从未被请求启动）。

后端 **298 项 285 通过 / 0 失败 / 13 跳过**，`aba855b` 已推送。拣选后重跑四个
动作；探测若失败把 `reason` 贴来。

---

## 附三：事件持久化 / 重启续接（`2e5edd9`，Task 3 最后一项）

四个动作全绿收到。最后一项也做完了：`createService({ eventLogPath })`（可选，不破坏现有用法）。

之前事件流只在内存里：重启后序号从 0 重来、旧事件丢失，客户端带着旧 `afterSeq`
重连会读到另一条时间线。现在可以给一个日志文件：

```ts
const service = createService({ root, dataDir, eventLogPath: path.join(dataDir, "events.jsonl") });
```

- 与 `events` 二选一；给 `eventLogPath` 时新建挂在日志上的事件流。
- 启动从日志恢复——**`lastSeq` 续接**，旧事件可按 `afterSeq` 重放。
- 每条新事件**同步追加**（JSONL）。
- 半截尾行被跳过，前面事件仍有效。
- 恢复只保留尾部（默认 2000 条）；原日志多于容量时标 `overflowed`，`readAfter`
  返回 `complete: false` 让客户端重取快照。

**不传 `eventLogPath` 时行为与现在完全一致**，所以不用立即改；联调若测"重启后续接"再传。

后端 **301 项 288 通过 / 0 失败 / 13 跳过**，`2e5edd9` 已推送。
