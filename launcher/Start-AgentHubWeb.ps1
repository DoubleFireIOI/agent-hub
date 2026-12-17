# Starts the AgentHub web UI (hidden Node server) and opens it as an app window.
# The desktop shortcut points here; no console window is shown.
$ErrorActionPreference = 'Stop'
try {
    $node = 'C:\Program Files\nodejs\node.exe'
    if (-not (Test-Path -LiteralPath $node)) {
        $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
        if ($cmd) { $node = $cmd.Source }
    }
    if (-not (Test-Path -LiteralPath $node)) { throw '找不到 Node.js（node.exe）。' }
    $server = Join-Path $PSScriptRoot 'server.mjs'
    if (-not (Test-Path -LiteralPath $server)) { throw "找不到服务脚本：$server" }
    Start-Process -FilePath $node -ArgumentList @($server) -WorkingDirectory $PSScriptRoot -WindowStyle Hidden | Out-Null
} catch {
    try {
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.MessageBox]::Show(("AgentHub 启动器启动失败：`n`n" + $_.Exception.Message), 'AgentHub 启动器', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
    } catch {}
    exit 1
}
