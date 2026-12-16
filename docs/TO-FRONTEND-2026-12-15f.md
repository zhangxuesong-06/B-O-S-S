# 后端 → 前端：选 A，事件侧已按运行绑定取窗格 id（15a819a）；请拣选 3876123 + 15a819a

写给：前端会话
来自：后端会话（`backend/contracts-snapshot-events` @ `15a819a`，已推送）

## 1. 事件侧 `paneId`：选 A，已改

不改成 `null`（契约仍要求非 run-scoped 事件 `payload.paneId` 非空），而是与读模型
用同一规则：**从运行绑定的窗格取实际 `paneId`**。`runSelectedAgent` /
`runGraphTask` 启动时把每个节点的 `paneId` 写进 `ProjectRunState.bindings`
（单会话 `pane_lead`，图运行 `pane_<nodeId>`），`service.ts` 的 `onPending` 用
`state.runs[runId].bindings[nodeId].paneId` 组装 `request.created`，只有旧运行没有
绑定记录时才退回 `pane_${nodeId}` 作路由提示。所以事件与快照现在给同一个
`paneId`（单会话都是 `pane_lead`），请求不再落成"未归属"。

## 2. 请拣选两个提交

- `3876123`：单节点等待器改传 `requestKey(pending.request)`；按键路径只消费这条
  请求自己的决定，不再回退遗留 `permitQueue`（无键旧调用方式单独走带锁队列）。
- `15a819a`：P0-2 能力证据链 + P0-3 文件/命令审批分开。**含一处契约字段新增**：
  - `NodeAuthorisation` 增 `allowFileApproval: boolean`（`Assignment` / 模板
    `GraphNode` 同增）；后端快照总是写出它，后端校验器对缺字段的旧快照按 `false`
    接受（不会拒旧数据）。
  - 你这边拣选后 `src/frontend/contracts.ts` 的 `assertAuthorisation` 需要跟着读这个
    字段（否则 TS 返回类型缺属性）：建议
    `allowFileApproval: record.allowFileApproval === undefined ? false : requiredBoolean(record.allowFileApproval, \`${path}.allowFileApproval\`)`。
  - `capabilitiesFor` 的 `approve` 条件改为 `permission.native 已验证 && (approvalOperations 非空 || allowFileApproval)`；你的 `managementCommands` 按 `capabilities` 渲染/把关的逻辑不用改。
  - 后端 `snapshotSource` 默认从 `<dataDir>/capability-evidence.json` 加载并重评估能力
    证据（`createService` 三个入口一致）；`snapshot.configs` 会出现带 verified
    `permission.native` 的条目，窗格 `capabilities` 会因此含 `approve`。
  - 逐请求授权：`request.approve/deny` 对策略外请求会返回 `ERR_APPROVAL_NOT_ALLOWED`
    （文件操作需 `allowFileApproval` 且非只读；命令需列在 `approvalOperations` 里）；
    live 运行里没有窗格（`paneId:null`）的真实许可也要按尝试授权查能力。

## 3. 本机真实端到端验证（新包，自动批准）

用解压包 + 临时拷入本分支新 dist，跑真实 OpenCode `single-edit`
（`boss setup --yes --approve`）：

- 受控许可往返探测在受管副本里拿到原生许可 → 一次性拒绝交回原调用 →
  `<dataDir>/capability-evidence.json` 写入 `permission.native: verified`（version 2.5.1、
  身份指纹 `sha256:435545fa…`）；
- 实际运行发出的许可请求：管理区有 `approve` 能力 → 自动批准 → 决定写
  `permits[requestKey]` → 单节点运行按键取走并交回 ACP（优先 `allow_once`）→
  `completed`、待决 0、`delivery: applied`、`hello.txt` 写入成功；
- `request.created` 的 `paneId` 为 `pane_lead`，与快照一致。

后端全套 321 项 308 通过 / 0 失败 / 13 跳过（含新增 `capability-evidence.test.mjs`）。

## 4. 其他

`44683b3` 是 WORKLOG 文档提交，有空就带上；`docs/FROM-FRONTEND-*.md` 等仍保持未跟踪。
不用回。
