param(
  [string]$Source = "",
  [switch]$Silent,
  [string]$InstallDir = "",
  [switch]$NoDesktop,
  [switch]$NoStartMenu,
  [switch]$NoLaunch,
  [switch]$SelfTest
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$log = Join-Path $env:TEMP "boss-install.log"
function Write-Log([string]$message) {
  $line = "[{0}] {1}" -f (Get-Date -Format "HH:mm:ss"), $message
  Add-Content -Path $log -Value $line -Encoding UTF8
}
Write-Log "installer start"

if (-not $Source) { $Source = Split-Path -Parent $PSScriptRoot }
$source = (Resolve-Path -LiteralPath $Source).Path
Write-Log "source=$source"

$defaultDir = Join-Path $env:LOCALAPPDATA "Programs\B-O-S-S"

function Copy-Package([string]$target) {
  if ((Resolve-Path -LiteralPath $target -ErrorAction SilentlyContinue).Path -eq $source) {
    Write-Log "already in install dir"
    return
  }
  New-Item -ItemType Directory -Force -Path $target | Out-Null
  Copy-Item -Path (Join-Path $source "*") -Destination $target -Recurse -Force
  Write-Log "copied to $target"
}

function New-Shortcut([string]$path) {
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($path)
  $shortcut.TargetPath = Join-Path $installDir "boss.cmd"
  $shortcut.WorkingDirectory = $installDir
  $shortcut.IconLocation = "$env:SystemRoot\System32\shell32.dll,13"
  $shortcut.Description = "B-O-S-S 单机 Agent 协作"
  $shortcut.Save()
  Write-Log "shortcut $path"
}

function Write-Uninstaller([string]$target) {
  $body = @"
@echo off
chcp 65001 >nul
echo 正在卸载 B-O-S-S…
del "%USERPROFILE%\Desktop\B-O-S-S.lnk" >nul 2>&1
rmdir /s /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\B-O-S-S" >nul 2>&1
rmdir /s /q "$target" >nul 2>&1
echo 已卸载。用户数据保留在 %LOCALAPPDATA%\B-O-S-S。
pause
"@
  [IO.File]::WriteAllText((Join-Path $target "Uninstall.cmd"), $body, (New-Object Text.UTF8Encoding($false)))
}

function Invoke-Install([string]$target, [bool]$desktop, [bool]$startMenu, [bool]$launch) {
  if (-not (Test-Path -LiteralPath (Join-Path $source "boss.cmd"))) {
    throw "没有找到 boss.cmd，请在解压后的完整目录里运行安装程序。"
  }
  Copy-Package $target
  Write-Uninstaller $target
  $script:installDir = $target
  if ($desktop) {
    New-Shortcut (Join-Path ([Environment]::GetFolderPath("Desktop")) "B-O-S-S.lnk")
  }
  if ($startMenu) {
    $startDir = Join-Path ([Environment]::GetFolderPath("Programs")) "B-O-S-S"
    New-Item -ItemType Directory -Force -Path $startDir | Out-Null
    New-Shortcut (Join-Path $startDir "B-O-S-S.lnk")
  }
  if ($launch) {
    Start-Process -FilePath (Join-Path $target "boss.cmd") -WorkingDirectory $target
  }
}

if ($Silent) {
  if (-not $InstallDir) { $InstallDir = $defaultDir }
  Invoke-Install $InstallDir (-not $NoDesktop) (-not $NoStartMenu) (-not $NoLaunch)
  Write-Log "silent install done"
  exit 0
}

# GUI
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$form = New-Object System.Windows.Forms.Form
$form.Text = "B-O-S-S 安装向导"
$form.Size = New-Object System.Drawing.Size(600, 430)
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 9)

$title = New-Object System.Windows.Forms.Label
$title.Text = "安装 B-O-S-S"
$title.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 16, [System.Drawing.FontStyle]::Bold)
$title.AutoSize = $true
$title.Location = New-Object System.Drawing.Point(24, 20)
$form.Controls.Add($title)

$desc = New-Object System.Windows.Forms.Label
$desc.Text = "选择安装位置和快捷方式，然后点击「安装」。`r`n安装包自带 Node、Git 与运行库，不需要额外依赖。"
$desc.AutoSize = $true
$desc.Location = New-Object System.Drawing.Point(26, 60)
$form.Controls.Add($desc)

$pathLabel = New-Object System.Windows.Forms.Label
$pathLabel.Text = "安装位置："
$pathLabel.AutoSize = $true
$pathLabel.Location = New-Object System.Drawing.Point(26, 120)
$form.Controls.Add($pathLabel)

$pathBox = New-Object System.Windows.Forms.TextBox
$pathBox.Text = $defaultDir
$pathBox.Location = New-Object System.Drawing.Point(110, 117)
$pathBox.Size = New-Object System.Drawing.Size(360, 24)
$form.Controls.Add($pathBox)

$browse = New-Object System.Windows.Forms.Button
$browse.Text = "浏览…"
$browse.Location = New-Object System.Drawing.Point(480, 115)
$browse.Size = New-Object System.Drawing.Size(80, 28)
$browse.Add_Click({
  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
  $dialog.Description = "选择 B-O-S-S 的安装目录"
  $dialog.SelectedPath = $pathBox.Text
  if ($dialog.ShowDialog() -eq "OK") { $pathBox.Text = $dialog.SelectedPath }
})
$form.Controls.Add($browse)

$desktopBox = New-Object System.Windows.Forms.CheckBox
$desktopBox.Text = "创建桌面快捷方式"
$desktopBox.Checked = $true
$desktopBox.AutoSize = $true
$desktopBox.Location = New-Object System.Drawing.Point(110, 160)
$form.Controls.Add($desktopBox)

$startBox = New-Object System.Windows.Forms.CheckBox
$startBox.Text = "创建开始菜单快捷方式"
$startBox.Checked = $true
$startBox.AutoSize = $true
$startBox.Location = New-Object System.Drawing.Point(110, 190)
$form.Controls.Add($startBox)

$launchBox = New-Object System.Windows.Forms.CheckBox
$launchBox.Text = "安装完成后打开首次运行向导"
$launchBox.Checked = $true
$launchBox.AutoSize = $true
$launchBox.Location = New-Object System.Drawing.Point(110, 220)
$form.Controls.Add($launchBox)

$status = New-Object System.Windows.Forms.Label
$status.Text = ""
$status.AutoSize = $true
$status.ForeColor = [System.Drawing.Color]::DimGray
$status.Location = New-Object System.Drawing.Point(26, 260)
$form.Controls.Add($status)

$install = New-Object System.Windows.Forms.Button
$install.Text = "安装"
$install.Location = New-Object System.Drawing.Point(360, 330)
$install.Size = New-Object System.Drawing.Size(96, 34)
$form.Controls.Add($install)

$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = "取消"
$cancel.Location = New-Object System.Drawing.Point(468, 330)
$cancel.Size = New-Object System.Drawing.Size(96, 34)
$cancel.Add_Click({ $form.Close() })
$form.Controls.Add($cancel)

$install.Add_Click({
  $target = $pathBox.Text.Trim()
  if (-not $target) {
    [System.Windows.Forms.MessageBox]::Show("请选择安装位置。", "B-O-S-S") | Out-Null
    return
  }
  $sourceResolved = (Resolve-Path -LiteralPath $source).Path.TrimEnd('\')
  $targetFull = [IO.Path]::GetFullPath($target).TrimEnd('\')
  if ($targetFull.StartsWith($sourceResolved + "\", [StringComparison]::OrdinalIgnoreCase)) {
    [System.Windows.Forms.MessageBox]::Show("安装位置不能位于解压目录内部，请选择一个独立目录。", "B-O-S-S") | Out-Null
    return
  }
  $install.Enabled = $false
  $cancel.Enabled = $false
  $status.Text = "正在安装，请稍候…"
  $form.Refresh()
  try {
    Invoke-Install $targetFull $desktopBox.Checked $startBox.Checked $false
    Write-Log "gui install done"
    $status.Text = "安装完成。"
    $result = [System.Windows.Forms.MessageBox]::Show(
      "安装完成。`r`n`r`n以后可以从桌面或开始菜单打开 B-O-S-S。`r`n卸载请运行安装目录里的 Uninstall.cmd。",
      "B-O-S-S",
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Information
    )
    if ($launchBox.Checked) {
      Start-Process -FilePath (Join-Path $targetFull "boss.cmd") -WorkingDirectory $targetFull
    }
    $form.Close()
  } catch {
    Write-Log ("ERROR: " + $_.Exception.Message)
    $status.Text = "安装失败。"
    [System.Windows.Forms.MessageBox]::Show(
      "安装失败：`r`n" + $_.Exception.Message + "`r`n`r`n日志：" + $log,
      "B-O-S-S",
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
    $install.Enabled = $true
    $cancel.Enabled = $true
  }
})
$form.Controls.Add($install)

if ($SelfTest) {
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 1200
  $timer.Add_Tick({ $timer.Stop(); $form.Close() })
  $timer.Start()
  Write-Log "gui selftest start"
}
[void]$form.ShowDialog()
if ($SelfTest) {
  Write-Log "gui selftest ok"
  Write-Output "GUI-OK"
}