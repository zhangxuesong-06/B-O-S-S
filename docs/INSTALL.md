# B-O-S-S 内部验证包 · 安装与虚拟机准备

本包是**未签名内部验证包**，只用于内部验收，不对外分发。

## 1. 虚拟机需要在解压前准备什么

| 项目 | 要求 |
| --- | --- |
| 系统 | Windows 11 x64；标准用户；全新档案 |
| 磁盘 | 至少 250 MB 可用（解压后约 210 MB） |
| PowerShell | 系统自带 Windows PowerShell 5.1 即可 |
| Node.js / npm | **不需要**，包内自带 Node 24 |
| Git | **不需要**，包内自带 MinGit 2.56.1；快照 B 请卸载系统 Git |
| VC++ 运行库 | **不需要**，包内已带 `vcruntime140.dll` / `vcruntime140_1.dll` / `msvcp140.dll` |
| Agent | 至少一个已安装并**已登录**的 Agent（OpenCode 或 DeepSeek Harness）；多成员 CSV 需要 OpenCode + DSH 各一个 |

凭据：Agent 使用自己的登录，BOSS 不保存任何凭据，也不读 `BOSS_TEST_PROFILES`。

## 2. 安装（双击即可）

1. **先解压** ZIP 到任意可写目录（不要在压缩包预览窗口里直接运行）。
2. **双击 `Install.cmd`**：应弹出「B-O-S-S 安装向导」，可自选安装位置、是否创建桌面/开始菜单快捷方式；默认装到 `%LOCALAPPDATA%\Programs\B-O-S-S`，安装完成后可直接打开首次运行向导。
3. 以后双击桌面「B-O-S-S」会打开主界面（显示上次工作区、成员和最近运行）；首次配置仍可用 `boss.cmd setup`。卸载运行安装目录里的 `Uninstall.cmd`。

> 安装包未签名。若 Windows 弹出「已保护你的电脑」，点「更多信息」→「仍要运行」。
> 双击后如果只闪一下、没有出现向导：确认解压完整（`Install.cmd` 与 `tools\install-gui.ps1` 必须在同一层目录），并查看日志 `%TEMP%\boss-install.log`。

命令行方式（可选）：

```bat
boss.cmd --help
```

应列出 `agent list/select/add`、`task create/.../run`、`run watch/decide/deliver`、`release audit`。
3. 自检（可选）：

```bat
node t26-selfcheck.mjs --zip ..\boss-0.1.0-internal.zip --project C:\Users\Public\probe
```

## 3. 两个快照

- **快照 A（有系统 Git）**：保留系统 Git（`git --version` 可用），用于验收 11/14。
- **快照 B（无系统 Git）**：卸载 Git 并重启，确认 `where git` 无结果；BOSS 仍能建仓/工作树（包内 MinGit）。

## 4. 第一轮使用

```bat
boss.cmd agent list
boss.cmd agent select <candidate-id> --model <model>
boss.cmd agent select <dsh-id> --role lead
boss.cmd workspace init --branch main --include readme.md --yes    # 用包内 Git 建仓并做首提交
boss.cmd task create --template change-and-verify --goal "给导出增加 CSV：中文表头、逗号/引号/换行转义、空字段保留"
boss.cmd task confirm <graph-id>
boss.cmd task run <graph-id>
boss.cmd run watch <run-id>
boss.cmd run deliver <run-id> approve
```

多成员 CSV 请先同时选定成员与只读 Lead；节点写范围来自确认图，越界写入会被宿主拒绝。

## 5. 证据与结论

- 每项验收用 `node t26-evidence.mjs --id <1-16> --status pass --zip <zip> --note "..."` 记录。
- 最后：

```bat
boss.cmd release audit --acceptance acceptance-template.json --zip <zip> --out release-report.json
```

`ready` 才允许发布；`not-ready` 看 `blockers`。

详细步骤见 `T26-RUNBOOK.md`。
