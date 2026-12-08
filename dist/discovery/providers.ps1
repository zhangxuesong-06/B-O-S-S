# B-O-S-S 发现来源提供器（T02）
#
# 只读枚举当前用户的安装来源，输出一份 UTF-8 JSON。发现器不执行产品，
# 不读取凭据。由 src/discovery/windows.ts 调用。
#
# 输出键：pathEntries, appPaths, uninstallRecords, msixPackages, shortcuts,
#         packageRoots, processPaths, configDirs

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $OutputEncoding = [Console]::OutputEncoding
} catch {
  # 保留默认编码；Node 侧仍按 UTF-8 读取，路径可能替换为问号。
}

$result = [ordered]@{
  pathEntries      = @()
  appPaths         = @()
  uninstallRecords = @()
  msixPackages     = @()
  shortcuts        = @()
  packageRoots     = @()
  processPaths     = @()
  configDirs       = @()
}

function Add-PathValue {
  param([string]$Value, [string]$Scope, [string]$Origin)
  if ([string]::IsNullOrWhiteSpace($Value)) { return }
  foreach ($item in ($Value -split ';')) {
    $trimmed = $item.Trim().Trim('"')
    if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
    $script:result.pathEntries += [ordered]@{
      dir    = $trimmed
      scope  = $Scope
      origin = $Origin
    }
  }
}

# 用户与系统 PATH 分开记录；进程注入的 PATH 由 Node 侧补充并标记。
Add-PathValue ([Environment]::GetEnvironmentVariable('Path', 'User')) 'user' 'registry:HKCU\Environment\Path'
Add-PathValue ([Environment]::GetEnvironmentVariable('Path', 'Machine')) 'system' 'registry:HKLM\Environment\Path'

# App Paths：64 位与 32 位视图。
$appPathRoots = @(
  @{ Path = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths'; Hive = 'HKLM'; View = '64' },
  @{ Path = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths'; Hive = 'HKLM'; View = '32' },
  @{ Path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths'; Hive = 'HKCU'; View = '64' },
  @{ Path = 'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths'; Hive = 'HKCU'; View = '32' }
)
foreach ($root in $appPathRoots) {
  if (-not (Test-Path -LiteralPath $root.Path)) { continue }
  foreach ($child in (Get-ChildItem -LiteralPath $root.Path -ErrorAction SilentlyContinue)) {
    $key = Get-Item -LiteralPath $child.PSPath -ErrorAction SilentlyContinue
    if (-not $key) { continue }
    $default = [string]$key.GetValue('')
    if ([string]::IsNullOrWhiteSpace($default)) { continue }
    $script:result.appPaths += [ordered]@{
      name  = [string]$child.PSChildName
      path  = $default.Trim().Trim('"')
      hive  = $root.Hive
      view  = $root.View
    }
  }
}

# 卸载记录：32/64 位与当前用户/本机。
$uninstallRoots = @(
  @{ Path = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall'; Hive = 'HKLM'; View = '64' },
  @{ Path = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'; Hive = 'HKLM'; View = '32' },
  @{ Path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'; Hive = 'HKCU'; View = '64' },
  @{ Path = 'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'; Hive = 'HKCU'; View = '32' }
)
foreach ($root in $uninstallRoots) {
  if (-not (Test-Path -LiteralPath $root.Path)) { continue }
  foreach ($child in (Get-ChildItem -LiteralPath $root.Path -ErrorAction SilentlyContinue)) {
    $item = Get-ItemProperty -LiteralPath $child.PSPath -ErrorAction SilentlyContinue
    if (-not $item -or [string]::IsNullOrWhiteSpace([string]$item.DisplayName)) { continue }
    $script:result.uninstallRecords += [ordered]@{
      displayName     = [string]$item.DisplayName
      installLocation = if ($item.InstallLocation) { [string]$item.InstallLocation } else { $null }
      displayIcon     = if ($item.DisplayIcon) { [string]$item.DisplayIcon } else { $null }
      version         = if ($item.DisplayVersion) { [string]$item.DisplayVersion } else { $null }
      hive            = $root.Hive
      view            = $root.View
    }
  }
}

# MSIX / Store 安装。
foreach ($package in (Get-AppxPackage -ErrorAction SilentlyContinue)) {
  if ([string]::IsNullOrWhiteSpace([string]$package.InstallLocation)) { continue }
  $script:result.msixPackages += [ordered]@{
    name            = [string]$package.Name
    installLocation = [string]$package.InstallLocation
    version         = if ($package.Version) { [string]$package.Version } else { $null }
  }
}

# 开始菜单与桌面快捷方式。快捷方式目标由 WScript.Shell 解析；失效目标保留原样。
$shortcutDirs = @(
  [Environment]::GetFolderPath('Desktop'),
  [Environment]::GetFolderPath('CommonDesktopDirectory'),
  [Environment]::GetFolderPath('Programs'),
  [Environment]::GetFolderPath('CommonPrograms'),
  (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
  (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs')
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique

$shell = New-Object -ComObject WScript.Shell
foreach ($dir in $shortcutDirs) {
  foreach ($link in (Get-ChildItem -LiteralPath $dir -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue)) {
    $shortcut = $shell.CreateShortcut($link.FullName)
    if ([string]::IsNullOrWhiteSpace([string]$shortcut.TargetPath)) { continue }
    $source = if ($link.FullName -match 'Desktop|桌面') { 'desktop' } else { 'start-menu' }
    $script:result.shortcuts += [ordered]@{
      path             = $link.FullName
      target           = [string]$shortcut.TargetPath
      arguments        = if ($shortcut.Arguments) { [string]$shortcut.Arguments } else { $null }
      workingDirectory = if ($shortcut.WorkingDirectory) { [string]$shortcut.WorkingDirectory } else { $null }
      source           = $source
    }
  }
}

# 包管理器安装根。
$packageRootCandidates = @(
  @{ kind = 'npm-global'; path = (Join-Path $env:APPDATA 'npm') },
  @{ kind = 'npm-global'; path = (Join-Path $env:LOCALAPPDATA 'npm') },
  @{ kind = 'node'; path = (Join-Path $env:ProgramFiles 'nodejs') },
  @{ kind = 'scoop'; path = (Join-Path $env:USERPROFILE 'scoop\shims') },
  @{ kind = 'volta'; path = (Join-Path $env:USERPROFILE '.volta\bin') },
  @{ kind = 'bun'; path = (Join-Path $env:USERPROFILE '.bun\bin') }
)
foreach ($candidate in $packageRootCandidates) {
  if ($candidate.path -and (Test-Path -LiteralPath $candidate.path)) {
    $script:result.packageRoots += [ordered]@{
      kind = $candidate.kind
      path = $candidate.path
    }
  }
}

# 可读的进程映像路径；受保护进程的 Path 为空，自动跳过。
$seenProcessPaths = @{}
foreach ($process in (Get-Process -ErrorAction SilentlyContinue)) {
  $imagePath = [string]$process.Path
  if ([string]::IsNullOrWhiteSpace($imagePath)) { continue }
  $key = $imagePath.ToLowerInvariant()
  if ($seenProcessPaths.ContainsKey($key)) { continue }
  $seenProcessPaths[$key] = $true
  $script:result.processPaths += [ordered]@{
    pid  = $process.Id
    path = $imagePath
  }
}

# 只有配置目录的产品线索。
$configCandidates = @(
  @{ path = (Join-Path $env:USERPROFILE '.gemini'); hint = 'gemini' },
  @{ path = (Join-Path $env:USERPROFILE '.claude'); hint = 'claude-code' },
  @{ path = (Join-Path $env:USERPROFILE '.codex'); hint = 'codex' },
  @{ path = (Join-Path $env:USERPROFILE '.config\opencode'); hint = 'opencode' },
  @{ path = (Join-Path $env:USERPROFILE '.zcode'); hint = 'zcode' },
  @{ path = (Join-Path $env:USERPROFILE '.dsh'); hint = 'dsh' }
)
foreach ($candidate in $configCandidates) {
  if ($candidate.path -and (Test-Path -LiteralPath $candidate.path)) {
    $script:result.configDirs += [ordered]@{
      path        = $candidate.path
      productHint = $candidate.hint
    }
  }
}

$result | ConvertTo-Json -Depth 8 -Compress
