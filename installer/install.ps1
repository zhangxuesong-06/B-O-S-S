param(
  [Parameter(Mandatory = $true)][string]$Source
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$source = (Resolve-Path $Source).Path.TrimEnd('\')
$target = Join-Path $env:LOCALAPPDATA "Programs\B-O-S-S"

Write-Host "B-O-S-S 安装程序" -ForegroundColor Cyan
Write-Host "来源：$source"
Write-Host "安装到：$target"
Write-Host ""

if (-not (Test-Path (Join-Path $source "boss.cmd"))) {
  throw "没有找到 boss.cmd，请在解压后的目录里运行 Install.cmd。"
}

if ($source -ne $target) {
  if (Test-Path $target) {
    Write-Host "检测到已有安装，正在覆盖…"
  }
  New-Item -ItemType Directory -Force -Path $target | Out-Null
  # 复制整包（不覆盖安装目录本身）
  Copy-Item -Path (Join-Path $source "*") -Destination $target -Recurse -Force
} else {
  Write-Host "当前就在安装目录中。"
}

# 快捷方式
$shell = New-Object -ComObject WScript.Shell
$exe = Join-Path $target "boss.cmd"
$desktop = [Environment]::GetFolderPath("Desktop")
$programs = [Environment]::GetFolderPath("Programs")

function New-Shortcut([string]$path) {
  $shortcut = $shell.CreateShortcut($path)
  $shortcut.TargetPath = $exe
  $shortcut.WorkingDirectory = $target
  $shortcut.IconLocation = "$env:SystemRoot\System32\shell32.dll,13"
  $shortcut.Description = "B-O-S-S 单机 Agent 协作"
  $shortcut.Save()
}

New-Shortcut (Join-Path $desktop "B-O-S-S.lnk")
$startDir = Join-Path $programs "B-O-S-S"
New-Item -ItemType Directory -Force -Path $startDir | Out-Null
New-Shortcut (Join-Path $startDir "B-O-S-S.lnk")

# 卸载脚本
$uninstall = Join-Path $target "Uninstall.cmd"
$uninstallBody = @"
@echo off
chcp 65001 >nul
echo 正在卸载 B-O-S-S…
del "%USERPROFILE%\Desktop\B-O-S-S.lnk" >nul 2>&1
rmdir /s /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\B-O-S-S" >nul 2>&1
timeout /t 1 >nul
rmdir /s /q "$target" >nul 2>&1
echo 已卸载。用户数据保留在 %LOCALAPPDATA%\B-O-S-S。
pause
"@
[IO.File]::WriteAllText($uninstall, $uninstallBody, (New-Object Text.UTF8Encoding($false)))

Write-Host ""
Write-Host "安装完成。" -ForegroundColor Green
Write-Host "桌面和开始菜单已创建「B-O-S-S」快捷方式。"
Write-Host "正在打开首次运行向导…"
Start-Process -FilePath $exe -WorkingDirectory $target