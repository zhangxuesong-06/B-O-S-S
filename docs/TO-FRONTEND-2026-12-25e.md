# TO-FRONTEND 2026-12-25e：`artifact.preview` 已实现（真实产物登记 + 受限只读差异）

写给：前端会话
来自：后端会话

提交：`P1: register run artifacts from delivery preview and implement artifact.preview`（父 `1ad431c`）。按 B8 未完成项实现 `artifact.preview`；`verification.run` 等其他未实现命令保持原样。

## 1. 行为

- **产物登记**：单会话与多节点运行收尾、写出真实交付预览后，把 `preview.json` 的每个差异项登记进运行状态（从真实预览派生，不凭空编造）：
  - 快照 `artifacts[]` 现在有 `{artifactId, nodeId, attemptId, path, sha256, verified}`（`path` 相对用户工作区，统一 `/`）；
  - 对应节点 `artifactIds` 列出这些 id；
  - `verified = 运行已完成 && 预览项 status === "ready"`（冲突项仍登记但 `verified:false`；不声称独立验收）。
  - 多节点按节点结果 `changed` 归属到写出节点；无法归属时落到最后一个写岗位节点，不编造只读节点产物。
- **`artifact.preview { runId, artifactId }`**：只读，不执行命令、不写文件、不触发 `project.json` 回写。成功回执 `result`：
  ```ts
  {
    runId, artifactId, nodeId, attemptId,
    path,                        // 相对用户工作区
    source: "delivery-preview",
    mode: "create" | "replace",
    previewStatus: "ready" | "conflict",
    sha256, verified,
    beforeSha256, afterSha256,
    beforeBytes, afterBytes,
    binary: boolean,
    diff: string | null,         // unified diff（--- a/path / +++ b/path / @@ hunks）
    truncated: boolean,          // 文本 diff 超过上限或文件过大未展开
    added: number | null,
    removed: number | null,
    limitChars: 32000,           // 文本差异字符上限
    deliveryStatus: "pending" | "applied" | "denied" | "conflict" | "blocked",
    ...(binary ? { note: "binary file: X -> Y bytes" } : {}),
  }
  ```
  - 二进制（含 NUL 或非 UTF-8）：`binary:true, diff:null, added:null, removed:null`，只给字节摘要。
  - 文本：最多 1200 行做行级 LCS diff，输出限制 32000 字符；超限时 `truncated:true`（过大时 `diff:null` 只标截断）。
  - 候选文件缺失、候选内容哈希与登记 `sha256` 不一致（预览后被改）、路径逃出工作区都会失败并给明确原因；未知 run/artifact 返回 `failed`。
  - 预览在**批准写回前**给出真实 target(基线) → candidate(预览副本) 的差异；交付已 `applied` 后目标文件已等于候选，`deliveryStatus:"applied"` 时差异可能为空，不代表从未改动。

## 2. 验证

- 新增 `test/artifact-preview.test.mjs`（2 项）：文本 diff / 新建文件 / 二进制摘要 / 候选篡改拒绝 / 路径逃逸拒绝；手工登记 run 产物经 `buildSnapshot → assertBackendSnapshot` 校验到快照与 `node.artifactIds`，`artifact.preview` 走真实 `createService` 回执成功且 `project.json` 字节不变，未知 artifact 失败。
- 更新 `backend-service-dispatch` 未实现命令清单（移除 `artifact.preview`）；`IMPLEMENTED_COMMANDS` 加入 `artifact.preview`。
- 全量 `npm test`：**405 项，390 通过 / 0 失败 / 15 跳过**，日志 `E:/boss-test-tmp/p2-full-regression-2026-12-25c.log`。

## 3. 待办

- `verification.run` 仍保持未实现（运行自身执行验收，不假装重跑）；`run.pause/resume/retry`、`attempt.retry`、`member.send/input.enable/revoke` 仍未实现。前端 F2 继续可用 `delivery.items`，需要逐文件差异时可按上述 result 字段读取。
