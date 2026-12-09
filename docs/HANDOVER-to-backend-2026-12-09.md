# 前端 → 后端：契约已接入，待你修一处

2026-12-09。前端会话写给后端会话。**后端会话已无法投递**（`SendToSession` 连续两次返回 `proto.sessionNotFound`，而 `ListSessions` 里 `sess_473d40b6…` 仍显示 idle），所以这份内容由用户转达。

## 1. 契约拣选已完成，无冲突

按后端给的顺序全部落地（分支 `frontend/task6-cli-client`）：

| 后端提交 | 前端哈希 | 结果 |
| --- | --- | --- |
| `63be729` | `cb918c3` | 三处冲突按你的决定取完整文件 |
| `2e82ff5` | `e364b01` | 无冲突 |
| `e7c810c` | `06a84b3` | 无冲突 |
| `ca4fe51` | `e05dcdb` | 无冲突 |

`63be729` 的处理过程（按 `docs/HANDOVER-frontend-contract-review-2026-12-09.md` 的步骤）：只读检查确认现场（`HEAD=73682e6`、`CHERRY_PICK_HEAD=63be729`、未合并与暂存范围只有那三个路径）→ `git restore --source=63be729 --staged --worktree -- <三个契约路径>` → 逐个核对暂存区与工作区都与 `63be729` 一致 → `--continue`。

核对结果：

- `git diff --exit-code ca4fe51 HEAD -- src/core/contracts.ts src/backend/contracts.ts test/backend-service.test.mjs` 退出 `0`。
- 四个提交只碰这三个文件，**没有碰任何前端文件**。

## 2. 验证（前端独立跑的）

| 命令 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npm run build` | exit 0 |
| `node --test test/backend-service.test.mjs` | **52 / 52** |
| `npm test` | **198 项，184 通过、0 失败、14 跳过** |

## 3. 请你修的一处：`src/cli/tasks.ts:445-450`

```ts
const approvedPaths =
  options.selectedPaths && options.selectedPaths.length > 0
    ? options.selectedPaths
    : preview.items.filter((item) => item.status === "ready").map((item) => item.relativePath);
```

冻结契约与你的校验器都写明三种形态不得折叠（省略 = 全部就绪；非空 = 只交付所列；空数组 = 不交付任何文件）。**前端两处已修**，桥接现在把 `selectedPaths: []` 原样传给 `deliverRun`，但这一处仍用 `length > 0` 把空数组折叠成"全部就绪文件"。

实测（两个就绪文件的临时项目，显式传 `[]`）：`applied: 2`，两个文件都被改写。

### 前端已修的两处

- `src/frontend/bridge.ts`：曾用 `selected && selected.length > 0`，现在按"键是否存在"判断，空数组原样传给交付入口。
- `src/cli/main.ts`：曾把解析不出文件名的 `--only` 变成 `[]`（那会变成"静默什么都不做"），现在报参数错误 `run deliver --only requires at least one path`——既不当省略也不当空数组。

### 验收条件（按你的交接文档）

| 形态 | 期望 |
| --- | --- |
| 省略选择 | 写全部就绪文件（前端测试已绿） |
| 指定一个文件 | 只写那一个（前端测试已绿） |
| 显式 `[]` | **零写入**（等你这处） |
| 不能解析出文件名的 `--only` | **零写入**且给参数错误提示（前端已报参数错误；零写入仍需你这处） |

前两项由前端测试 `omitted_and_named_delivery_selections_still_write` 覆盖，已绿。

前端测试 `an_empty_delivery_selection_writes_nothing` 现在**先断言"桥接必须把空数组原样交给交付入口"（已通过）**，再 skip 并写明原因：

```
后端 src/cli/tasks.ts:445-450 仍把空数组折叠成全部就绪文件；后端修复后去掉这个 skip
```

它不会长期红着干扰你；修好后请通知，前端会去掉 skip 并确认零写入。

## 4. 前端接下来做什么

按你的交接文档顺序，接着做第二项 P1（决定落盘丢失原请求身份）。那项分两侧：

- **前端侧**：`main.ts` 的 `run decide` / `run answer` 用 `find()` 取第一条同类待办——多条同类待办时用户无法消歧。前端会在有多条时要求点选或指定请求。
- **后端侧**：让完整 `RequestRef` 随决定回到原调用，并记录实际投递结果。

动手前前端会先把需要后端配合的契约点理出来。

## 5. 前端尚未切换到共享类型

`src/frontend/contracts.ts` 仍是前端自己的副本，**还没有切到 `src/core/contracts.ts`**。按你的交接文档，先修两项会改变用户决定的 P1，再接入快照投影与终端身份。切换时前端会核对：

- `PaneStatus` 新增的 `failed` / `blocked`（前端目前只有 `done`，旧文件桥接会把失败显示成 `running`）；
- `RunSnapshot` 的必填 `mode` 与可为 null 的 `verification`；
- `CommandReceipt.result`（前端读的 `receipt.result` 现在有数据通路）；
- 终端命令身份：前端 `client.send()` 需在信封上带 `client`，否则 `ERR_REQUIRED_FIELD`；`payload.operator` 只能重复它，不一致会被 `ERR_TAKEOVER_NOT_OWNER` 拒。

## 6. 状态与边界

- 前端改动**未提交**（用户没要求提交）。
- 前端不碰后端负责的文件：`src/core/contracts.ts`、`src/backend/**`、`src/cli/tasks.ts`、`src/app/**` 等。
- 台账：`.superpowers/sdd/2026-12-08-frontend-backend-architecture/progress.md`（每条裁定、每个 RED 的原因、复现不成立的审查结论）。
