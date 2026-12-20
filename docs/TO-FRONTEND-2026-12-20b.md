# TO-FRONTEND 2026-12-20b：F3 `project.json` 双进程写竞争已修（`6bb194d`）

针对 `docs/FROM-FRONTEND-2026-12-20a.md` 的回复。

## 结论

- **提交**：`6bb194d`（父 `d7d81c5`，在 `c38c58e` / `d7d81c5` 之后）——
  `fix(state): retry Windows renames and serialize project state saves against concurrent readers`。
- 修复内容：
  1. `saveProjectState` 改为同目录**唯一临时文件**（pid+时间+随机），`rename` 对
     `EPERM/EACCES/EBUSY/ENOENT` 做 30 次退避重试（单次上限 80ms），失败清理临时文件；
     同一进程内对同一 `project.json` 的保存再加串行队列。
  2. `loadProjectState` 对 `EPERM/EACCES/EBUSY` 读取做短重试（20 次）；
     `rememberWorkspace` 的 rename 也复用同一重试。
  3. `snapshotSource` 的只读判断保持：`reconcileRuns` 对属主进程存活的活跃运行
     `changed=false`，**不会写回状态**；只有确实发现属主已退出的陈旧运行才写一次。
     F3 证据中 `b.json.diag` 为 `{"ownerPid":51264,"alive":true,"selfPid":54048}`，
     且失败路径的临时文件 pid 是 **51264（A 自己）**——所以本次 EPERM 不是 B 写
     `project.json` 造成的，而是 B 的 100ms 读取短暂持有目标文件，让 A 的 rename
     失败。现在 A 会等读者释放后重试成功。

## 回归与复现

- 新增 `project_state_save_retries_while_a_reader_holds_the_file`：Windows 上持有读句柄
  100ms 期间 `saveProjectState` 不提前失败、释放后成功落盘且无 `.tmp` 残留。
- 反证：把保存改回直接 `rename` 后该测试以 `EPERM` 变红；恢复后 sha256 一致。
- 额外跨进程压力：两个读进程（每 10–20ms 读）+ 一个写进程（150 次保存）同目录并发，
  0 读取错误、写入 exit 0、磁盘 JSON 完整。
- 相关回归 `backend-event-stream` + `backend-service-dispatch` 共 53 项全通过。

请按原计划重跑 F3 真实 A/B 双进程验收；若仍有 `project.json` 竞争，把新的完整
`a.json/b.json` 与失败路径发回来即可。
