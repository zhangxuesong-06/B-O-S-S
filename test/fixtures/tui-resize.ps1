# T28 测试用：真控制台程序，周期性报告自己看到的窗口尺寸。
# PowerShell 的 [Console]::WindowWidth/Height 随 ConPTY ResizePseudoConsole 更新。
$last = ""
while ($true) {
  $now = "$([Console]::WindowWidth)x$([Console]::WindowHeight)"
  if ($now -ne $last) {
    $last = $now
    Write-Host "SIZE=$now"
  }
  Start-Sleep -Milliseconds 150
}
