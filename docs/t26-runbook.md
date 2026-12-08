# T26 独立环境验收运行手册

在干净 Windows 上验收 T25 产出的同一 ZIP。目标：16 项附录 A 场景逐项留下可核对的真实证据，最后用 `boss release audit` 得出 `ready` / `not-ready`。

## 0. 准备

- 两个快照：**A 有系统 Git**、**B 无系统 Git**（卸载 Git 后重启）。
- 标准用户、全新档案；不要复用开发机的 `%LOCALAPPDATA%\B-O-S-S`。
- 记录 ZIP 的 sha256：

```bat
certutil -hashfile boss-0.1.0-internal.zip SHA256
```

- 解压到**带空格的路径**，例如 `C:\Users\Public\boss test\`。
- 所有命令都从该目录的 `boss.cmd` 启动；应用数据默认写入 `%LOCALAPPDATA%\B-O-S-S\projects\<projectId>`，不会污染被测项目。

## 1. 快照 A（有系统 Git）

1. `boss --help`、`boss agent list`：确认帮助与发现可用，记录可启动 Agent。
2. 选 Agent：`boss agent select <candidate-id> --model <model>`；只读 Lead 用 `--role lead`。
3. 空目录里 `boss task create --template single-edit --goal "..."` → 确认模板随包。
4. `task confirm` → `task run`：在 `run watch` 中确认会话窗格有真实成员输出。
5. 逐项跑附录 A 的 1–16；每项把证据写到 `<测试根>\T26\<验收号>\report.json`：

```json
{
  "live": true,
  "status": "pass",
  "buildHash": "<ZIP sha256>",
  "testOnly": false,
  "recordedAt": "2026-12-04T00:00:00Z",
  "note": "本项实际操作与结果"
}
```

`live` 必须为 `true` 且 `buildHash` 必须等于 ZIP 哈希；`testOnly: true` 或回放证据不会被计入。

重点项：

- **11 随包 Git**：在快照 B 跑，确认 `git` 来自包内 `mingit`；普通目录不会自动建仓。
- **14 两套 Git**：快照 A 记录包内 Git 与系统 Git 的路径与版本。
- **15 普通文件夹**：确认源目录与应用数据目录都没有 `.boss`。
- **12 管理指定成员**：越界写入 0 次、由此产生的用户审批 0 条、Lead 收到 1 项阻塞；A 继续工作。

## 2. 快照 B（无系统 Git）

1. `boss --help`、`boss task create`、`boss agent list` 仍可用。
2. `boss task run` 能建工作副本并完成一次回合；`run watch` 正常。
3. 用 `mingit\cmd\git.exe --version` 确认包内 Git 可独立运行。

## 3. 出结论

```bat
boss release audit --acceptance acceptance.json --zip boss-0.1.0-internal.zip --out release-report.json
```

- `conclusion: ready` 才能发布；`not-ready` 看 `blockers` 定位缺项。
- 验收表用 `test\fixtures\windows-acceptance.json` 作模板，把每项 `status` 与 `evidence` 填成实测值。
- 修复任何问题后，必须**重打同一构建**并重跑关联用例与关键路径；不同构建的证据只能作佐证。

## 4. 自检（可选）

包内附带 `t26-selfcheck.mjs`：

```bat
node t26-selfcheck.mjs --zip boss-0.1.0-internal.zip --project C:\Users\Public\probe
```

它只检查机械项（清单哈希、包内 Node/MinGit、模板、Agent 发现、数据目录位置），输出 `selfcheck-report.json`；这些结果**不能**替代附录 A 的真实场景证据。
