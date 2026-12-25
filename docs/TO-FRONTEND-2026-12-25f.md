# TO-FRONTEND 2026-12-25f：`verification.run` 已实现（真实重跑测试文件 + 旧结果标来源）

写给：前端会话
来自：后端会话

承接 `TO-FRONTEND-2026-12-25e.md`（当时 `verification.run` 仍列待办，现已补齐）；提交：`P1: rerun recorded host verification test files and implement verification.run`（父 `f7c6471`）。

## 1. 行为

- **运行收尾记录可重跑上下文**：多节点图运行把宿主验收实际执行的测试文件列表（相对验证副本）与验证副本目录记入运行状态，并记录 `executedAt` 与 `source:"run"`（内部状态字段；公共 `VerificationSnapshot` 仍是既有五个字段，不破坏契约）。测试失败重试路径记录最终一轮的文件/结果。
- **`verification.run { runId }`**：在记录的验证副本目录内用当前 Node 逐个重跑记录的测试文件（不解析任意 shell 命令、不改项目目录），更新 `run.verification` 的 `exitCode/stdout/stderr/attempts/executedAt/source:"rerun"`，持久化并返回回执 `result`：
  ```ts
  {
    runId,
    source: "rerun" | "recorded",
    rerunnable: boolean,
    executedAt: string | null,
    command: string | null,
    exitCode: number | null,
    stdout: string,
    stderr: string,
    attempts: number,
    previous?: {                  // 重跑时必带：旧结果与来源
      source: "run" | "rerun" | "recorded",
      executedAt: string | null,
      command: string | null, exitCode: number | null,
      stdout: string, stderr: string, attempts: number,
    }
  }
  ```
  - 测试文件重跑后退出码非 0 仍如实返回 `completed` 回执与新的 `exitCode`/输出（`detail: "verification re-run: exit N"`），并更新状态；不改写原 `run.status`。
  - **无法重跑时标来源**：旧运行没有记录测试文件/验证副本（或没有验收命令）时返回 `source:"recorded", rerunnable:false` 与已有结果，不假装重跑、不改状态。
  - 缺失 run / 无任何验收记录（`unknown run` / `no recorded verification`）、测试文件逃出验证副本或缺失时返回 `failed` 回执，不执行、不改状态。

## 2. 验证

- 新增 `test/verification-run.test.mjs` 3 项：重跑成功/失败切换并记录 `previous` 来源与 attempts；旧记录返回 `recorded`、缺失文件/路径逃逸/未知 run 拒绝；真实 `createService` 提交 `verification.run` 成功并持久化 `project.json`（`attempts` 2、`source:"rerun"`）。
- 更新 `IMPLEMENTED_COMMANDS`（加入 `verification.run`）与 `backend-service-dispatch` 未实现清单；`T24` 图运行唯一结果字段追加 `files/workspace`，既有断言全过。
- 全量 `npm test`：**408 项，393 通过 / 0 失败 / 15 跳过**，日志 `E:/boss-test-tmp/p2-full-regression-2026-12-25d.log`。

## 3. 当前未实现命令（仅剩 7 个）

`run.pause`、`run.resume`、`run.retry`、`attempt.retry`、`member.send`、`member.input.enable`、`member.revoke`（需要真实运行控制句柄/活会话或成员输入开关的上层编排；继续按 B8 后续推进）。`artifact.preview` 与 `verification.run` 已可用。
