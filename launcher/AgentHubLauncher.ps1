# AgentHub Launcher - choose an Antigravity official account or relay gateway.
# Safety: never kills/restarts a running Antigravity; switching requires it to be closed.
# Conversations always stay in the one shared ~/.gemini/antigravity store.
param(
    [switch]$List,
    [string]$Activate = '',
    [switch]$DryRun,
    [switch]$NoLaunch,
    [string]$CaptureOfficial = '',
    [string]$Email = '',
    [switch]$NewOfficial,
    [switch]$OfficialKeep,
    [switch]$BackupConversations,
    [switch]$ConversationStatus,
    [string]$ProfilesFile = '',
    [switch]$Force,
    [switch]$Gui,
    [switch]$Api,
    [switch]$Help
)

$ErrorActionPreference = 'Stop'
$script:LauncherDir = $PSScriptRoot
$script:HubRoot = Split-Path -Parent $PSScriptRoot
$script:AgentConfigPath = Join-Path $env:USERPROFILE '.gemini\config\config.json'
$script:AntigravityData = Join-Path $env:USERPROFILE '.gemini\antigravity'
$script:AppDataDir = Join-Path $env:APPDATA 'Antigravity'
$script:AppStoragePath = Join-Path $script:AppDataDir 'app_storage.json'
$script:FallbackTokenPath = Join-Path $env:USERPROFILE '.gemini\jetski-standalone-oauth-token'
$script:UnifiedMarkerPath = Join-Path $env:USERPROFILE '.gemini\antigravity-unified-session'
$script:ScopePath = Join-Path $script:AppDataDir 'credential-user-scope'
$script:AntigravityExe = Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\Antigravity.exe'
$script:BridgeCmd = Join-Path $script:HubRoot 'bin\agent-bridge.cmd'
$script:NodeExe = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path -LiteralPath $script:NodeExe)) {
    $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($nodeCmd) { $script:NodeExe = $nodeCmd.Source }
}
$script:BackupsRoot = Join-Path $script:HubRoot 'backups'
$script:MirrorRoot = Join-Path $script:HubRoot 'shared\conversation-mirror'
if ($ProfilesFile) { $script:ProfilesPath = $ProfilesFile }
elseif ($env:AGENT_HUB_PROFILES) { $script:ProfilesPath = $env:AGENT_HUB_PROFILES }
else { $script:ProfilesPath = Join-Path $script:HubRoot 'profiles.json' }

. (Join-Path $PSScriptRoot 'CredentialStore.ps1')

if ($Api) {
    # JSON API mode for the local web UI: suppress console output so stdout stays pure JSON.
    function Write-Host { param([Parameter(Position=0, ValueFromRemainingArguments=$true)]$Rest) }
}

function Write-Info([string]$Text) { Write-Host $Text }
function Write-Warn([string]$Text) { Write-Host $Text -ForegroundColor Yellow }
function Write-Err([string]$Text) { Write-Host $Text -ForegroundColor Red }
function Write-Ok([string]$Text) { Write-Host $Text -ForegroundColor Green }

function Get-Stamp { return (Get-Date).ToString('yyyyMMdd-HHmmss') }

function Read-JsonFile {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    $raw = $raw.TrimStart([char]0xFEFF)
    if (-not $raw.Trim()) { return $null }
    return ($raw | ConvertFrom-Json)
}

function Write-JsonFile {
    param([string]$Path, $Object)
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $json = $Object | ConvertTo-Json -Depth 40
    [System.IO.File]::WriteAllText($Path, $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Read-ProfilesDoc {
    $doc = $null
    try { $doc = Read-JsonFile -Path $script:ProfilesPath } catch { $doc = $null }
    if ($null -eq $doc) {
        $doc = [pscustomobject]@{ version = 1; lastProfile = $null; profiles = @() }
    }
    if (-not ($doc.PSObject.Properties.Name -contains 'profiles')) {
        $doc | Add-Member -NotePropertyName profiles -NotePropertyValue @() -Force
    }
    if (-not ($doc.PSObject.Properties.Name -contains 'version')) {
        $doc | Add-Member -NotePropertyName version -NotePropertyValue 1 -Force
    }
    if (-not ($doc.PSObject.Properties.Name -contains 'lastProfile')) {
        $doc | Add-Member -NotePropertyName lastProfile -NotePropertyValue $null -Force
    }
    $doc.profiles = @($doc.profiles)
    return $doc
}

function Save-ProfilesDoc {
    param($Doc)
    $Doc.profiles = @($Doc.profiles)
    try {
        if (Test-Path -LiteralPath $script:ProfilesPath) {
            $bk = Join-Path $script:BackupsRoot (Join-Path 'launcher' ("profiles-" + (Get-Stamp) + '.json'))
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $bk) | Out-Null
            Copy-Item -LiteralPath $script:ProfilesPath -Destination $bk -Force
        }
    } catch {}
    Write-JsonFile -Path $script:ProfilesPath -Object $Doc
}

function New-ProfileId {
    param([string]$Prefix, [string]$Seed)
    $slug = ''
    if ($Seed) { $slug = ($Seed -replace '[^A-Za-z0-9]+', '-').Trim('-').ToLower() }
    if (-not $slug) { $slug = 'acct' }
    if ($slug.Length -gt 24) { $slug = $slug.Substring(0, 24) }
    $rand = [guid]::NewGuid().ToString('N').Substring(0, 6)
    return "$Prefix-$slug-$rand"
}

function Get-ProfileById {
    param([string]$Id)
    $doc = Read-ProfilesDoc
    foreach ($p in @($doc.profiles)) { if ($p.id -eq $Id) { return $p } }
    return $null
}

function Get-RunningAntigravity {
    $list = @()
    try {
        $procs = Get-CimInstance Win32_Process -Filter "Name='Antigravity.exe' OR Name='language_server.exe'" -ErrorAction SilentlyContinue
        foreach ($p in @($procs)) {
            $ep = $p.ExecutablePath
            if ($ep -and ($ep -match '\\Antigravity\\')) {
                $list += [pscustomobject]@{ Pid = $p.ProcessId; Name = $p.Name; Path = $ep }
            }
        }
    } catch {}
    if ($list.Count -eq 0) {
        try {
            foreach ($p in @(Get-Process -Name 'Antigravity', 'language_server' -ErrorAction SilentlyContinue)) {
                $ep = $null
                try { $ep = $p.Path } catch {}
                if ($ep -and ($ep -match '\\Antigravity\\')) {
                    $list += [pscustomobject]@{ Pid = $p.Id; Name = $p.ProcessName; Path = $ep }
                }
            }
        } catch {}
    }
    return $list
}

function Get-GatewayState {
    $doc = $null
    try { $doc = Read-JsonFile -Path $script:AgentConfigPath } catch { $doc = $null }
    $enabled = $false; $url = ''; $wire = ''; $defaultModel = ''; $models = @(); $keyPresent = $false
    if ($doc -and ($doc.PSObject.Properties.Name -contains 'gateway') -and $doc.gateway) {
        $enabled = [bool]$doc.gateway.enabled
        $url = [string]$doc.gateway.url
        $wire = [string]$doc.gateway.wireProtocol
        $keyPresent = [bool]($doc.gateway.apiKey)
    }
    if ($doc -and ($doc.PSObject.Properties.Name -contains 'models') -and $doc.models) {
        $defaultModel = [string]$doc.models.defaultModelId
        if ($doc.models.list) { $models = @($doc.models.list | ForEach-Object { if ($_.modelId) { [string]$_.modelId } else { [string]$_ } }) }
    }
    return [pscustomobject]@{ Enabled = $enabled; Url = $url; WireProtocol = $wire; DefaultModelId = $defaultModel; Models = $models; ApiKeyPresent = $keyPresent }
}

function Read-AppStorage {
    # Windows PowerShell 5.1's ConvertFrom-Json can reject this file even when it
    # is valid JSON for Node/Electron. Parse via Node to stay robust.
    if (-not (Test-Path -LiteralPath $script:AppStoragePath)) { return $null }
    try {
        $nodeScript = "const fs=require('fs');process.stdout.write(fs.readFileSync(process.argv[1],'utf8'));"
        $lines = & $script:NodeExe -e $nodeScript $script:AppStoragePath 2>$null
        if ($LASTEXITCODE -eq 0 -and $lines) {
            $txt = ($lines -join '')
            if ($txt.Trim()) { return ($txt | ConvertFrom-Json) }
        }
    } catch {}
    return $null
}

function Get-OfficialLiveState {
    $legacy = Get-AgentHubCredential -Target 'gemini:antigravity'
    $unified = Get-AgentHubCredential -Target 'gemini:antigravity-unified'
    $app = Read-AppStorage
    $email = ''
    if ($app -and ($app.PSObject.Properties.Name -contains 'agy.onboarding.lastLoginUsername')) { $email = [string]$app.'agy.onboarding.lastLoginUsername' }
    return [pscustomobject]@{
        Legacy = $legacy
        Unified = $unified
        Exists = [bool]($legacy.Exists -or $unified.Exists)
        Email = $email
        FallbackTokenExists = (Test-Path -LiteralPath $script:FallbackTokenPath)
        UnifiedMarker = (Test-Path -LiteralPath $script:UnifiedMarkerPath)
    }
}

function Get-BytesHash {
    param([byte[]]$Bytes)
    if ($null -eq $Bytes) { return '' }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($Bytes)) -replace '-', '') }
    finally { $sha.Dispose() }
}

function Get-CredentialHash {
    param($Cred)
    if ($null -eq $Cred -or -not $Cred.Exists -or $null -eq $Cred.Blob) { return '' }
    return (Get-BytesHash -Bytes $Cred.Blob)
}

function Test-LiveOfficialInProfiles {
    $live = Get-OfficialLiveState
    if (-not $live.Exists) { return [pscustomobject]@{ Matched = $true; Profile = $null; LiveExists = $false } }
    $doc = Read-ProfilesDoc
    foreach ($p in @($doc.profiles)) {
        if ($p.type -ne 'official') { continue }
        $prefix = "agent-hub:official:$($p.id)"
        if ($live.Legacy.Exists) {
            $saved = Get-AgentHubCredential -Target "${prefix}:legacy"
            if ($saved.Exists -and ((Get-CredentialHash $saved) -eq (Get-CredentialHash $live.Legacy))) {
                return [pscustomobject]@{ Matched = $true; Profile = $p; LiveExists = $true }
            }
        }
        if ($live.Unified.Exists) {
            $saved = Get-AgentHubCredential -Target "${prefix}:unified"
            if ($saved.Exists -and ((Get-CredentialHash $saved) -eq (Get-CredentialHash $live.Unified))) {
                return [pscustomobject]@{ Matched = $true; Profile = $p; LiveExists = $true }
            }
        }
    }
    return [pscustomobject]@{ Matched = $false; Profile = $null; LiveExists = $true }
}

function Test-OfficialSnapshots {
    param($Profile)
    $prefix = "agent-hub:official:$($Profile.id)"
    $legacy = Get-AgentHubCredential -Target "${prefix}:legacy"
    $unified = Get-AgentHubCredential -Target "${prefix}:unified"
    return [bool]($legacy.Exists -or $unified.Exists)
}

function Backup-LauncherConfig {
    param([string]$Stamp)
    $dest = Join-Path $script:BackupsRoot (Join-Path 'launcher' $Stamp)
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    foreach ($f in @($script:AgentConfigPath, $script:AppStoragePath, $script:ProfilesPath)) {
        if ($f -and (Test-Path -LiteralPath $f)) { Copy-Item -LiteralPath $f -Destination (Join-Path $dest (Split-Path -Leaf $f)) -Force }
    }
    return $dest
}

function Backup-ConversationIndex {
    param([string]$Stamp)
    $dest = Join-Path $script:BackupsRoot (Join-Path 'conversation-index' $Stamp)
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    foreach ($name in @('conversation_summaries.db', 'agyhub_summaries_proto.pb')) {
        $src = Join-Path $script:AntigravityData $name
        if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $dest $name) -Force }
    }
    foreach ($name in @('annotations', 'chapter_titles')) {
        $src = Join-Path $script:AntigravityData $name
        if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $dest $name) -Recurse -Force }
    }
    $convDir = Join-Path $script:AntigravityData 'conversations'
    $list = @()
    if (Test-Path -LiteralPath $convDir) { $list = @(Get-ChildItem -LiteralPath $convDir -Filter '*.db' -File -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) }
    [System.IO.File]::WriteAllLines((Join-Path $dest 'conversations.txt'), $list, (New-Object System.Text.UTF8Encoding($false)))
    return $dest
}

function Get-ConversationStats {
    $convDir = Join-Path $script:AntigravityData 'conversations'
    $dbs = @()
    if (Test-Path -LiteralPath $convDir) { $dbs = @(Get-ChildItem -LiteralPath $convDir -Filter '*.db' -File -ErrorAction SilentlyContinue) }
    $size = 0
    if ($dbs.Count -gt 0) { $size = ($dbs | Measure-Object -Property Length -Sum).Sum }
    $indexRoot = Join-Path $script:BackupsRoot 'conversation-index'
    $lastIndex = $null
    if (Test-Path -LiteralPath $indexRoot) { $lastIndex = @(Get-ChildItem -LiteralPath $indexRoot -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1) }
    $mirrorExists = Test-Path -LiteralPath (Join-Path $script:MirrorRoot 'conversations')
    return [pscustomobject]@{
        Conversations = $dbs.Count
        DbSizeMB = [Math]::Round(($size / 1MB), 1)
        LastIndexBackup = if ($lastIndex -and $lastIndex.Count -gt 0) { $lastIndex[0].FullName } else { '' }
        MirrorExists = $mirrorExists
    }
}

function Backup-ConversationsFull {
    $runningNow = @(Get-RunningAntigravity)
    if ($runningNow.Count -gt 0) { throw '全量对话镜像要求 Antigravity 已完全退出（避免 SQLite/日志热拷贝不一致）。' }
    $dest = $script:MirrorRoot
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    $pairs = @(
        @((Join-Path $script:AntigravityData 'conversations'), (Join-Path $dest 'conversations')),
        @((Join-Path $script:AntigravityData 'brain'), (Join-Path $dest 'brain')),
        @((Join-Path $script:AntigravityData 'annotations'), (Join-Path $dest 'annotations')),
        @((Join-Path $script:AntigravityData 'chapter_titles'), (Join-Path $dest 'chapter_titles'))
    )
    foreach ($pair in $pairs) {
        $src = $pair[0]; $dst = $pair[1]
        if (-not (Test-Path -LiteralPath $src)) { continue }
        & robocopy.exe $src $dst /E /XO /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "robocopy 失败（$src）：exit $LASTEXITCODE" }
    }
    foreach ($name in @('conversation_summaries.db', 'agyhub_summaries_proto.pb')) {
        $src = Join-Path $script:AntigravityData $name
        if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $dest $name) -Force }
    }
    return $dest
}

function Read-SecretText {
    param([string]$Prompt)
    $sec = Read-Host -AsSecureString $Prompt
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

function Invoke-GatewayClear {
    $out = & $script:BridgeCmd gateway clear 2>&1
    if ($LASTEXITCODE -ne 0) { throw "gateway clear 失败：$($out -join ' ')" }
    return $out
}

function Invoke-GatewaySet {
    param($Profile, [string]$Key)
    $headers = Get-AgentHubCredentialText -Target "agent-hub:relay:$($Profile.id):headers"
    $env:AGY_LLM_GATEWAY_API_KEY = $Key
    if ($headers) { $env:AGY_GATEWAY_HEADERS_JSON = $headers } else { [Environment]::SetEnvironmentVariable('AGY_GATEWAY_HEADERS_JSON', $null, 'Process') }
    try {
        $out = & $script:BridgeCmd gateway set --url $Profile.url --model $Profile.modelId --wire-protocol $Profile.wireProtocol --api-key-env AGY_LLM_GATEWAY_API_KEY --display-name $Profile.displayName 2>&1
        if ($LASTEXITCODE -ne 0) { throw "gateway set 失败：$($out -join ' ')" }
        return $out
    } finally {
        [Environment]::SetEnvironmentVariable('AGY_LLM_GATEWAY_API_KEY', $null, 'Process')
        [Environment]::SetEnvironmentVariable('AGY_GATEWAY_HEADERS_JSON', $null, 'Process')
    }
}

function Update-AppStorageIdentity {
    param([string]$EmailValue, $LastLoginIsGcpTos)
    if (-not (Test-Path -LiteralPath $script:AppStoragePath)) { return }
    $emailArg = ''
    if ($EmailValue) { $emailArg = [string]$EmailValue }
    $tosArg = ''
    if ($null -ne $LastLoginIsGcpTos) { if ($LastLoginIsGcpTos) { $tosArg = 'true' } else { $tosArg = 'false' } }
    $nodeScript = @'
const fs = require('fs');
const p = process.argv[1];
const d = JSON.parse(fs.readFileSync(p, 'utf8'));
const e = process.argv[2] || '';
const t = process.argv[3] || '';
if (e) d['agy.onboarding.lastLoginUsername'] = e;
if (t === 'true' || t === 'false') d['agy.onboarding.lastLoginIsGcpTos'] = (t === 'true');
fs.writeFileSync(p, JSON.stringify(d, null, 2), 'utf8');
'@
    & $script:NodeExe -e $nodeScript $script:AppStoragePath $emailArg $tosArg 2>$null | Out-Null
}

function Clear-LiveOfficialAuth {
    foreach ($t in @('gemini:antigravity', 'gemini:antigravity-unified')) {
        try { Remove-AgentHubCredential -Target $t | Out-Null } catch {}
    }
    foreach ($f in @($script:FallbackTokenPath, $script:UnifiedMarkerPath, $script:ScopePath)) {
        if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
    }
}

function Restore-OfficialAuth {
    param($Profile)
    $prefix = "agent-hub:official:$($Profile.id)"
    # Remove both live credentials first so a legacy/unified mismatch cannot leak the old account.
    foreach ($t in @('gemini:antigravity', 'gemini:antigravity-unified')) {
        try { Remove-AgentHubCredential -Target $t | Out-Null } catch {}
    }
    $legacy = Get-AgentHubCredential -Target "${prefix}:legacy"
    if ($legacy.Exists) {
        Set-AgentHubCredential -Target 'gemini:antigravity' -Blob $legacy.Blob -UserName $legacy.UserName -Comment $legacy.Comment
    }
    $unified = Get-AgentHubCredential -Target "${prefix}:unified"
    if ($unified.Exists) {
        Set-AgentHubCredential -Target 'gemini:antigravity-unified' -Blob $unified.Blob -UserName $unified.UserName -Comment $unified.Comment
    }
    # Fallback token file (plain file used by some agy versions).
    $fb = Get-AgentHubCredentialText -Target "${prefix}:fallback-token"
    if ($null -ne $fb) {
        $dir = Split-Path -Parent $script:FallbackTokenPath
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
        [System.IO.File]::WriteAllText($script:FallbackTokenPath, $fb, (New-Object System.Text.UTF8Encoding($false)))
        try { & icacls.exe $script:FallbackTokenPath /inheritance:r /grant:r "$($env:USERNAME):(F)" | Out-Null } catch {}
    } else {
        if (Test-Path -LiteralPath $script:FallbackTokenPath) { Remove-Item -LiteralPath $script:FallbackTokenPath -Force -ErrorAction SilentlyContinue }
    }
    # Unified session marker.
    if ($Profile.unifiedMarker) {
        [System.IO.File]::WriteAllText($script:UnifiedMarkerPath, '', (New-Object System.Text.UTF8Encoding($false)))
    } else {
        if (Test-Path -LiteralPath $script:UnifiedMarkerPath) { Remove-Item -LiteralPath $script:UnifiedMarkerPath -Force -ErrorAction SilentlyContinue }
    }
    # Cached credential user scope: clear so the app re-resolves the account from the keyring.
    if (Test-Path -LiteralPath $script:ScopePath) { Remove-Item -LiteralPath $script:ScopePath -Force -ErrorAction SilentlyContinue }
    Update-AppStorageIdentity -EmailValue $Profile.email -LastLoginIsGcpTos $Profile.lastLoginIsGcpTos
}

function Start-Antigravity {
    # DSH/Node tool shells often export ELECTRON_RUN_AS_NODE=1. If left in the
    # child environment, Antigravity.exe runs as plain Node and exits silently.
    if ($env:ELECTRON_RUN_AS_NODE) {
        Write-Warn '检测到 ELECTRON_RUN_AS_NODE=1（来自当前终端/工具环境）；启动 Antigravity 时将移除，避免它按 Node 方式启动后立即退出。'
        [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $null, 'Process')
    }
    $envNames = @(Get-ChildItem Env: | Where-Object { $_.Name -like 'AGY_LLM_GATEWAY_*' } | ForEach-Object { $_.Name })
    if ($envNames.Count -gt 0) {
        Write-Warn "检测到 AGY_LLM_GATEWAY_* 环境变量：$($envNames -join ', ')。将以 config.json 为准，并在启动子进程中忽略它们。"
        foreach ($n in $envNames) { [Environment]::SetEnvironmentVariable($n, $null, 'Process') }
    }
    if (-not (Test-Path -LiteralPath $script:AntigravityExe)) { throw "找不到 Antigravity：$script:AntigravityExe" }
    Start-Process -FilePath $script:AntigravityExe -WorkingDirectory $env:USERPROFILE | Out-Null
    Start-Sleep -Milliseconds 1500
    Write-Ok '已启动 Antigravity。'
}

function Show-ProfileList {
    $doc = Read-ProfilesDoc
    $profiles = @($doc.profiles)
    if ($profiles.Count -eq 0) {
        Write-Warn '  （还没有保存任何配置：先选 S 保存当前官方账号，或选 R 添加中转）'
        return
    }
    $i = 0
    foreach ($p in $profiles) {
        $i++
        $mark = ''
        if ($doc.lastProfile -and $doc.lastProfile -eq $p.id) { $mark = ' *最近使用' }
        if ($p.type -eq 'official') {
            $saved = Test-OfficialSnapshots -Profile $p
            $emailText = if ($p.email) { $p.email } else { '(无邮箱)' }
            $savedText = if ($saved) { '快照已保存' } else { '快照未保存' }
            Write-Host ("  {0}. [官方] {1} — {2} — {3}{4}" -f $i, $p.label, $emailText, $savedText, $mark)
        } elseif ($p.type -eq 'relay') {
            Write-Host ("  {0}. [中转] {1} — {2} @ {3} ({4}){5}" -f $i, $p.label, $p.modelId, $p.url, $p.wireProtocol, $mark)
        } else {
            Write-Host ("  {0}. [{1}] {2}{3}" -f $i, $p.type, $p.label, $mark)
        }
    }
}

function Show-Status {
    $running = @(Get-RunningAntigravity)
    $gw = Get-GatewayState
    $live = Get-OfficialLiveState
    $stats = Get-ConversationStats
    Write-Host ''
    Write-Host '================ AgentHub 启动器 ================' -ForegroundColor Cyan
    if ($running.Count -gt 0) { Write-Warn ("Antigravity: 正在运行 (PID {0}) — 切换/新建登录前请先完全退出（含托盘）" -f (($running | ForEach-Object { $_.Pid }) -join ',')) }
    else { Write-Ok 'Antigravity: 未运行（可以切换配置）' }
    if ($gw.Enabled) { Write-Host ("当前模式: 中转网关 — {0} / {1} ({2})" -f $gw.Url, $gw.DefaultModelId, $gw.WireProtocol) }
    else { Write-Host '当前模式: 官方 Google 账号登录（gateway 关闭）' }
    if ($live.Exists) {
        $who = if ($live.Email) { $live.Email } else { '(未知邮箱)' }
        Write-Host ("当前官方登录态: {0}  [legacy={1}, unified={2}]" -f $who, $live.Legacy.Exists, $live.Unified.Exists)
    } else { Write-Host '当前官方登录态: 未检测到' }
    Write-Host ("对话存储(共享): {0} 个会话, {1} MB；索引备份: {2}" -f $stats.Conversations, $stats.DbSizeMB, $(if ($stats.LastIndexBackup) { $stats.LastIndexBackup } else { '无' }))
    Write-Host ''
    Write-Host '已保存的配置:'
    Show-ProfileList
    Write-Host ''
}

function Capture-OfficialAccount {
    param([string]$Label = '', [string]$EmailHint = '')
    $live = Get-OfficialLiveState
    if (-not $live.Exists) { throw '未检测到官方登录态（Credential Manager 中没有 gemini:antigravity / gemini:antigravity-unified）。请先在 Antigravity 登录 Google 账号。' }
    $gw = Get-GatewayState
    if ($gw.Enabled) {
        Write-Warn '当前是 gateway 中转模式；keyring 里的官方登录态可能是上一次官方账号的旧快照。仍将保存当前 keyring 快照。'
    }
    $emailValue = $EmailHint
    if (-not $emailValue) { $emailValue = $live.Email }
    $doc = Read-ProfilesDoc
    $existing = $null
    if ($emailValue) {
        foreach ($p in @($doc.profiles)) { if ($p.type -eq 'official' -and $p.email -eq $emailValue) { $existing = $p; break } }
    }
    if (-not $existing) {
        foreach ($p in @($doc.profiles)) {
            if ($p.type -ne 'official') { continue }
            $prefix = "agent-hub:official:$($p.id)"
            if ($live.Legacy.Exists) {
                $s = Get-AgentHubCredential -Target "${prefix}:legacy"
                if ($s.Exists -and ((Get-CredentialHash $s) -eq (Get-CredentialHash $live.Legacy))) { $existing = $p; break }
            }
            if ($live.Unified.Exists) {
                $s = Get-AgentHubCredential -Target "${prefix}:unified"
                if ($s.Exists -and ((Get-CredentialHash $s) -eq (Get-CredentialHash $live.Unified))) { $existing = $p; break }
            }
        }
    }
    if ($existing) {
        $id = $existing.id
        if ($Label) { $existing.label = $Label }
        if (-not $existing.label) { $existing.label = if ($emailValue) { "官方 $emailValue" } else { '官方账号' } }
        $existing.email = $emailValue
    } else {
        if (-not $Label) { $Label = if ($emailValue) { "官方 $emailValue" } else { '官方账号' } }
        $id = New-ProfileId -Prefix 'official' -Seed $emailValue
        $existing = [pscustomobject]@{
            id = $id; type = 'official'; label = $Label; email = $emailValue
            createdAt = (Get-Date).ToString('o'); capturedAt = $null
            unifiedMarker = $false; lastLoginIsGcpTos = $null
        }
    }
    $prefix = "agent-hub:official:$id"
    if ($live.Legacy.Exists) { Set-AgentHubCredential -Target "${prefix}:legacy" -Blob $live.Legacy.Blob -UserName $live.Legacy.UserName -Comment 'AgentHub official legacy snapshot' }
    else { try { Remove-AgentHubCredential -Target "${prefix}:legacy" | Out-Null } catch {} }
    if ($live.Unified.Exists) { Set-AgentHubCredential -Target "${prefix}:unified" -Blob $live.Unified.Blob -UserName $live.Unified.UserName -Comment 'AgentHub official unified snapshot' }
    else { try { Remove-AgentHubCredential -Target "${prefix}:unified" | Out-Null } catch {} }
    if ($live.FallbackTokenExists) {
        $fb = [System.IO.File]::ReadAllText($script:FallbackTokenPath, [System.Text.Encoding]::UTF8)
        Set-AgentHubCredentialText -Target "${prefix}:fallback-token" -Secret $fb -UserName 'antigravity' -Comment 'AgentHub official fallback token'
    } else { try { Remove-AgentHubCredential -Target "${prefix}:fallback-token" | Out-Null } catch {} }
    $app = Read-AppStorage
    $tos = $null
    if ($app -and ($app.PSObject.Properties.Name -contains 'agy.onboarding.lastLoginIsGcpTos')) { $tos = [bool]$app.'agy.onboarding.lastLoginIsGcpTos' }
    if ($existing.PSObject.Properties.Name -contains 'unifiedMarker') { $existing.unifiedMarker = $live.UnifiedMarker } else { $existing | Add-Member -NotePropertyName unifiedMarker -NotePropertyValue $live.UnifiedMarker -Force }
    if ($existing.PSObject.Properties.Name -contains 'lastLoginIsGcpTos') { $existing.lastLoginIsGcpTos = $tos } else { $existing | Add-Member -NotePropertyName lastLoginIsGcpTos -NotePropertyValue $tos -Force }
    if ($existing.PSObject.Properties.Name -contains 'capturedAt') { $existing.capturedAt = (Get-Date).ToString('o') } else { $existing | Add-Member -NotePropertyName capturedAt -NotePropertyValue ((Get-Date).ToString('o')) -Force }
    $found = $false
    for ($i = 0; $i -lt $doc.profiles.Count; $i++) {
        if ($doc.profiles[$i].id -eq $id) { $doc.profiles[$i] = $existing; $found = $true; break }
    }
    if (-not $found) { $doc.profiles = @($doc.profiles) + $existing }
    Save-ProfilesDoc -Doc $doc
    Write-Ok ("已保存官方账号快照：{0} ({1})" -f $existing.label, $(if ($existing.email) { $existing.email } else { '未知邮箱' }))
    Write-Host '快照存放在 Windows Credential Manager（agent-hub:official:*）；profiles.json 不含密钥。'
    return $existing
}

function Activate-OfficialProfile {
    param($Profile, [switch]$Launch, [switch]$SkipCurrentCheck)
    $running = @(Get-RunningAntigravity)
    if ($running.Count -gt 0) { throw 'Antigravity 正在运行。请先完全退出 Antigravity（含托盘），再切换账号；启动器不会强制结束它。' }
    if (-not (Test-OfficialSnapshots -Profile $Profile)) { throw "配置 $($Profile.label) 没有可用的凭据快照；请先在登录该账号时执行「保存当前官方账号」。" }
    $live = Get-OfficialLiveState
    if ($live.Exists -and -not $SkipCurrentCheck) {
        $match = Test-LiveOfficialInProfiles
        if (-not $match.Matched) {
            throw '当前 keyring 里的官方登录态尚未保存到任何配置。请先选择「保存当前官方账号」（避免切换后丢失），或使用 -Force 强制切换。'
        }
    }
    $ts = Get-Stamp
    $bk = Backup-LauncherConfig -Stamp $ts
    $idx = Backup-ConversationIndex -Stamp $ts
    Write-Host "已备份配置: $bk"
    Write-Host "已备份对话索引: $idx"
    Invoke-GatewayClear | Out-Null
    Restore-OfficialAuth -Profile $Profile
    $doc = Read-ProfilesDoc
    $doc.lastProfile = $Profile.id
    Save-ProfilesDoc -Doc $doc
    Write-Ok ("已切换到官方账号：{0} ({1})" -f $Profile.label, $(if ($Profile.email) { $Profile.email } else { '未知邮箱' }))
    Write-Host '已清除 credential-user-scope 缓存；对话数据未移动。'
    if ($Launch) { Start-Antigravity }
}

function Activate-RelayProfile {
    param($Profile, [switch]$Launch)
    $running = @(Get-RunningAntigravity)
    if ($running.Count -gt 0) { throw 'Antigravity 正在运行。请先完全退出 Antigravity（含托盘），再切换中转；启动器不会强制结束它。' }
    $key = Get-AgentHubCredentialText -Target "agent-hub:relay:$($Profile.id)"
    if (-not $key) { throw "配置 $($Profile.label) 缺少中转 API key（Credential Manager 中未找到）。请删除并重新添加该中转配置。" }
    $ts = Get-Stamp
    $bk = Backup-LauncherConfig -Stamp $ts
    $idx = Backup-ConversationIndex -Stamp $ts
    Write-Host "已备份配置: $bk"
    Write-Host "已备份对话索引: $idx"
    Invoke-GatewayClear | Out-Null
    Invoke-GatewaySet -Profile $Profile -Key $key | Out-Null
    $doc = Read-ProfilesDoc
    $doc.lastProfile = $Profile.id
    Save-ProfilesDoc -Doc $doc
    Write-Ok ("已切换到中转：{0} — {1} @ {2} ({3})" -f $Profile.label, $Profile.modelId, $Profile.url, $Profile.wireProtocol)
    Write-Host '官方登录态未改动；对话数据未移动。'
Write-Host '提醒：若中转的 modelId 不含 carbon/neon，请把 AgentHub\config.json 的 brain.model_pattern 改成能匹配它的正则，否则桥接模型守卫会拒绝委派。'
    if ($Launch) { Start-Antigravity }
}

function Switch-OfficialKeep {
    $running = @(Get-RunningAntigravity)
    if ($running.Count -gt 0) { throw 'Antigravity 正在运行。请先完全退出 Antigravity（含托盘）。' }
    $live = Get-OfficialLiveState
    if (-not $live.Exists) { throw '当前没有官方登录态（keyring 为空）；请使用「添加新官方账号」。' }
    $ts = Get-Stamp
    $bk = Backup-LauncherConfig -Stamp $ts
    $idx = Backup-ConversationIndex -Stamp $ts
    Invoke-GatewayClear | Out-Null
    Write-Ok '已关闭 gateway，回到当前官方登录态（未更换凭据）。'
    Write-Host "已备份配置: $bk；对话索引: $idx"
    if (-not $NoLaunch) { Start-Antigravity }
}

function Start-NewOfficialLogin {
    $running = @(Get-RunningAntigravity)
    if ($running.Count -gt 0) { throw 'Antigravity 正在运行。请先完全退出 Antigravity（含托盘），再添加新账号。' }
    $live = Get-OfficialLiveState
    if ($live.Exists -and -not $Force) {
        $match = Test-LiveOfficialInProfiles
        if (-not $match.Matched) {
            throw '当前官方登录态尚未保存。请先选择「保存当前官方账号」，再添加新账号（避免旧账号丢失）。'
        }
    }
    $ts = Get-Stamp
    $bk = Backup-LauncherConfig -Stamp $ts
    $idx = Backup-ConversationIndex -Stamp $ts
    Invoke-GatewayClear | Out-Null
    Clear-LiveOfficialAuth
    $doc = Read-ProfilesDoc
    $doc.lastProfile = $null
    Save-ProfilesDoc -Doc $doc
    Write-Ok '已清空当前官方登录态并关闭 gateway；对话数据保留。'
    Write-Host '启动后请在 Antigravity 中登录新的 Google 账号；登录完成后回到启动器，选择「保存当前官方账号」。'
    Write-Host "已备份配置: $bk；对话索引: $idx"
    if (-not $NoLaunch) { Start-Antigravity }
}

function Add-RelayProfile {
    param([string]$Label, [string]$Url, [string]$WireProtocol = 'openai', [string]$ModelId, [string]$DisplayName = '', [string]$ApiKey, [string]$HeadersJson = '')
    $label = $Label
    if (-not $label) { throw '名称不能为空' }
    $url = $Url
    if (-not $url) { throw 'URL 不能为空' }
    if ($url -notmatch '^https?://[^\s/]+') { throw 'Base URL 必须是完整地址，例如 https://relay.example/api（不能只填 https://）' }
    $wire = $WireProtocol
    if (-not $wire) { $wire = 'openai' }
    $wire = $wire.Trim().ToLower()
    if ($wire -ne 'openai' -and $wire -ne 'genai') { throw '协议只能是 openai 或 genai' }
    $model = $ModelId
    if (-not $model) { throw '模型 ID 不能为空' }
    $display = $DisplayName
    if (-not $display) { $display = $model }
    $key = $ApiKey
    if (-not $key) { throw 'API Key 不能为空' }
    $headers = $HeadersJson
    $headers = $headers.Trim()
    if ($headers) {
        try {
            $parsedHeaders = $headers | ConvertFrom-Json
            if ($null -eq $parsedHeaders -or $parsedHeaders -is [array] -or $parsedHeaders -is [string]) { throw 'must be a JSON object' }
        } catch { throw "自定义请求头不是合法 JSON 对象：$($_.Exception.Message)" }
    }
    $id = New-ProfileId -Prefix 'relay' -Seed $label
    Set-AgentHubCredentialText -Target "agent-hub:relay:$id" -Secret $key -UserName $label -Comment 'AgentHub relay API key'
    if ($headers) { Set-AgentHubCredentialText -Target "agent-hub:relay:${id}:headers" -Secret $headers -UserName $label -Comment 'AgentHub relay custom headers' }
    else { try { Remove-AgentHubCredential -Target "agent-hub:relay:${id}:headers" | Out-Null } catch {} }
    $doc = Read-ProfilesDoc
    $profile = [pscustomobject]@{
        id = $id; type = 'relay'; label = $label; url = $url; wireProtocol = $wire
        modelId = $model; displayName = $display; createdAt = (Get-Date).ToString('o')
    }
    $doc.profiles = @($doc.profiles) + $profile
    Save-ProfilesDoc -Doc $doc
    Write-Ok "已添加中转：$label ($model)。API key 存在 Credential Manager（agent-hub:relay:$id）。"
    return $profile
}

function Add-RelayInteractive {
    Write-Host ''
    Write-Host '--- 添加中转配置 ---'
    $label = Read-Host '名称（例如：中转-A / OpenRouter-Gemini）'
    $url = Read-Host '网关 Base URL（例如 https://relay.example/api）'
    $wire = Read-Host '协议 openai / genai（直接回车 = openai）'
    $model = Read-Host '精确模型 ID（例如 tfy-ai-vertex/google-gemini-4-carbon）'
    $display = Read-Host '模型选择器显示名（直接回车 = 同模型 ID）'
    $key = Read-SecretText '中转 API Key（输入不回显）'
    $headers = Read-Host '自定义请求头 JSON（可留空；例 {"x-goog-api-key":"..."}；含密钥时会存 Credential Manager）'
    Add-RelayProfile -Label $label -Url $url -WireProtocol $wire -ModelId $model -DisplayName $display -ApiKey $key -HeadersJson $headers | Out-Null
}

function Remove-ProfileById {
    param([string]$Id)
    $doc = Read-ProfilesDoc
    $p = $null
    foreach ($x in @($doc.profiles)) { if ($x.id -eq $Id) { $p = $x; break } }
    if ($null -eq $p) { throw "找不到配置：$Id" }
    if ($p.type -eq 'official') {
        $prefix = "agent-hub:official:$($p.id)"
        foreach ($suffix in @('legacy', 'unified', 'fallback-token')) { try { Remove-AgentHubCredential -Target "${prefix}:${suffix}" | Out-Null } catch {} }
    } elseif ($p.type -eq 'relay') {
        try { Remove-AgentHubCredential -Target "agent-hub:relay:$($p.id)" | Out-Null } catch {}
        try { Remove-AgentHubCredential -Target "agent-hub:relay:$($p.id):headers" | Out-Null } catch {}
    }
    $doc.profiles = @($doc.profiles | Where-Object { $_.id -ne $p.id })
    if ($doc.lastProfile -eq $p.id) { $doc.lastProfile = $null }
    Save-ProfilesDoc -Doc $doc
    return $p
}

function Remove-ProfileInteractive {
    $doc = Read-ProfilesDoc
    if ($doc.profiles.Count -eq 0) { Write-Warn '没有可删除的配置。'; return }
    Show-ProfileList
    $pick = Read-Host '输入要删除的编号（回车取消）'
    if (-not $pick) { return }
    $idx = [int]$pick - 1
    if ($idx -lt 0 -or $idx -ge $doc.profiles.Count) { Write-Warn '编号无效。'; return }
    $p = $doc.profiles[$idx]
    $ans = Read-Host ("确认删除 {0} [{1}]？只删除配置/快照，不删除对话。输入 YES 确认" -f $p.label, $p.type)
    if ($ans -ne 'YES') { return }
    Remove-ProfileById -Id $p.id | Out-Null
    Write-Ok "已删除配置：$($p.label)。对话数据未删除。"
}

function Invoke-SwitchById {
    param([string]$Id, [switch]$Launch, [switch]$Dry, [switch]$SkipCurrentCheck)
    $p = Get-ProfileById -Id $Id
    if ($null -eq $p) { throw "找不到配置：$Id" }
    if ($Dry) {
        $runningNow = @(Get-RunningAntigravity)
        Write-Host "DRY RUN: 将切换到 $($p.label) [$($p.type)]"
        if ($runningNow.Count -gt 0) { Write-Warn '注意：Antigravity 正在运行；实际切换前必须完全退出（含托盘）。' }
        if ($p.type -eq 'relay') {
            $hasKey = [bool](Get-AgentHubCredentialText -Target "agent-hub:relay:$($p.id)")
            Write-Host "  - gateway: $($p.url) / $($p.modelId) / $($p.wireProtocol)"
            Write-Host "  - API key 已保存: $hasKey"
            Write-Host '  - 将执行: gateway clear -> gateway set；不改官方登录态；不移动对话。'
        } elseif ($p.type -eq 'official') {
            $snap = Test-OfficialSnapshots -Profile $p
            Write-Host "  - 官方账号: $($p.email)；快照已保存: $snap"
            $match = Test-LiveOfficialInProfiles
            Write-Host "  - 当前 keyring 登录态是否已保存: $($match.Matched)"
            Write-Host '  - 将执行: gateway clear -> 恢复 keyring/fallback/标记 -> 清除 scope -> 更新 app_storage 身份；不移动对话。'
        }
        Write-Host '  - 未修改任何文件或凭据。'
        return
    }
    $running = @(Get-RunningAntigravity)
    if ($running.Count -gt 0) { throw 'Antigravity 正在运行。请先完全退出 Antigravity（含托盘）；启动器不会强制结束它。' }
    if ($p.type -eq 'relay') { Activate-RelayProfile -Profile $p -Launch:$Launch }
    elseif ($p.type -eq 'official') { Activate-OfficialProfile -Profile $p -Launch:$Launch -SkipCurrentCheck:$SkipCurrentCheck }
    else { throw "未知配置类型：$($p.type)" }
}

function Open-HubFolder {
    Start-Process -FilePath 'explorer.exe' -ArgumentList $script:HubRoot | Out-Null
}

function Get-ApiValue {
    param($Request, [string]$Name, $Default = $null)
    $prop = $Request.PSObject.Properties[$Name]
    if ($null -ne $prop) { return $prop.Value }
    return $Default
}

function Convert-ProfileForApi {
    param($Profile, [bool]$IsLast = $false)
    $email = ''; $url = ''; $wire = ''; $model = ''; $display = ''; $capturedAt = ''
    if ($Profile.PSObject.Properties.Name -contains 'email' -and $Profile.email) { $email = [string]$Profile.email }
    if ($Profile.PSObject.Properties.Name -contains 'url' -and $Profile.url) { $url = [string]$Profile.url }
    if ($Profile.PSObject.Properties.Name -contains 'wireProtocol' -and $Profile.wireProtocol) { $wire = [string]$Profile.wireProtocol }
    if ($Profile.PSObject.Properties.Name -contains 'modelId' -and $Profile.modelId) { $model = [string]$Profile.modelId }
    if ($Profile.PSObject.Properties.Name -contains 'displayName' -and $Profile.displayName) { $display = [string]$Profile.displayName }
    if ($Profile.PSObject.Properties.Name -contains 'capturedAt' -and $Profile.capturedAt) { $capturedAt = [string]$Profile.capturedAt }
    $hasSnapshot = $false
    $hasKey = $false
    if ($Profile.type -eq 'official') { $hasSnapshot = Test-OfficialSnapshots -Profile $Profile }
    elseif ($Profile.type -eq 'relay') { $hasKey = [bool](Test-AgentHubCredential -Target "agent-hub:relay:$($Profile.id)") }
    return [pscustomobject]@{
        id = [string]$Profile.id
        type = [string]$Profile.type
        label = [string]$Profile.label
        email = $email
        url = $url
        wireProtocol = $wire
        modelId = $model
        displayName = $display
        capturedAt = $capturedAt
        hasSnapshot = $hasSnapshot
        hasKey = $hasKey
        isLast = $IsLast
    }
}

function Get-ApiState {
    $running = @(Get-RunningAntigravity)
    $gw = Get-GatewayState
    $live = Get-OfficialLiveState
    $stats = Get-ConversationStats
    $doc = Read-ProfilesDoc
    $match = Test-LiveOfficialInProfiles
    $brainPattern = 'carbon|neon'
    $enforceModel = $false
    try {
        $cfg = Read-JsonFile -Path (Join-Path $script:HubRoot 'config.json')
        if ($cfg -and $cfg.brain) {
            if ($cfg.brain.model_pattern) { $brainPattern = [string]$cfg.brain.model_pattern }
            $enforceModel = [bool]$cfg.brain.enforce_model
        }
    } catch {}
    $profiles = @()
    foreach ($p in @($doc.profiles)) {
        $profiles += (Convert-ProfileForApi -Profile $p -IsLast ([bool]($doc.lastProfile -eq $p.id)))
    }
    $savedId = $null
    $savedLabel = $null
    if ($match -and $match.Profile) {
        $savedId = [string]$match.Profile.id
        $savedLabel = [string]$match.Profile.label
    }
    $lastId = $null
    if ($doc.lastProfile) { $lastId = [string]$doc.lastProfile }
    return [pscustomobject]@{
        ok = $true
        runningCount = [int]$running.Count
        running = @($running | ForEach-Object { [pscustomobject]@{ pid = [int]$_.Pid; name = [string]$_.Name } })
        gateway = [pscustomobject]@{
            enabled = [bool]$gw.Enabled
            url = [string]$gw.Url
            wireProtocol = [string]$gw.WireProtocol
            defaultModelId = [string]$gw.DefaultModelId
            models = @($gw.Models)
            apiKeyPresent = [bool]$gw.ApiKeyPresent
        }
        official = [pscustomobject]@{
            exists = [bool]$live.Exists
            email = [string]$live.Email
            saved = [bool]$match.Matched
            savedProfileId = $savedId
            savedLabel = $savedLabel
            legacy = [bool]$live.Legacy.Exists
            unified = [bool]$live.Unified.Exists
            fallbackToken = [bool]$live.FallbackTokenExists
            unifiedMarker = [bool]$live.UnifiedMarker
        }
        conversations = [pscustomobject]@{
            count = [int]$stats.Conversations
            sizeMB = [double]$stats.DbSizeMB
            lastIndexBackup = [string]$stats.LastIndexBackup
            mirrorExists = [bool]$stats.MirrorExists
            dir = [string]$script:AntigravityData
        }
        brain = [pscustomobject]@{ modelPattern = $brainPattern; enforceModel = $enforceModel }
        lastProfile = $lastId
        profiles = @($profiles)
        hubRoot = [string]$script:HubRoot
    }
}

function Invoke-ApiAction {
    param($Request)
    if ($null -eq $Request) { throw '请求为空' }
    $action = [string](Get-ApiValue -Request $Request -Name 'action' -Default '')
    if (-not $action) { throw '缺少 action' }
    switch ($action) {
        'state' { return (Get-ApiState) }
        'captureOfficial' {
            $label = [string](Get-ApiValue -Request $Request -Name 'label' -Default '')
            $email = [string](Get-ApiValue -Request $Request -Name 'email' -Default '')
            $p = Capture-OfficialAccount -Label $label -EmailHint $email
            $doc = Read-ProfilesDoc
            return [pscustomobject]@{ ok = $true; profile = (Convert-ProfileForApi -Profile $p -IsLast ([bool]($doc.lastProfile -eq $p.id))) }
        }
        'addRelay' {
            $p = Add-RelayProfile -Label ([string](Get-ApiValue -Request $Request -Name 'label' -Default '')) `
                -Url ([string](Get-ApiValue -Request $Request -Name 'url' -Default '')) `
                -WireProtocol ([string](Get-ApiValue -Request $Request -Name 'wireProtocol' -Default 'openai')) `
                -ModelId ([string](Get-ApiValue -Request $Request -Name 'modelId' -Default '')) `
                -DisplayName ([string](Get-ApiValue -Request $Request -Name 'displayName' -Default '')) `
                -ApiKey ([string](Get-ApiValue -Request $Request -Name 'apiKey' -Default '')) `
                -HeadersJson ([string](Get-ApiValue -Request $Request -Name 'headersJson' -Default ''))
            return [pscustomobject]@{ ok = $true; profile = (Convert-ProfileForApi -Profile $p -IsLast $false) }
        }
        'activate' {
            $id = [string](Get-ApiValue -Request $Request -Name 'id' -Default '')
            $launch = $true
            $lv = Get-ApiValue -Request $Request -Name 'launch'
            if ($null -ne $lv) { $launch = [bool]$lv }
            Invoke-SwitchById -Id $id -Launch:$launch
            return [pscustomobject]@{ ok = $true; id = $id; launch = $launch }
        }
        'newOfficial' {
            Start-NewOfficialLogin
            return [pscustomobject]@{ ok = $true }
        }
        'officialKeep' {
            Switch-OfficialKeep
            return [pscustomobject]@{ ok = $true }
        }
        'deleteProfile' {
            $id = [string](Get-ApiValue -Request $Request -Name 'id' -Default '')
            $p = Remove-ProfileById -Id $id
            return [pscustomobject]@{ ok = $true; label = [string]$p.label }
        }
        'backupIndex' {
            $d = Backup-ConversationIndex -Stamp (Get-Stamp)
            return [pscustomobject]@{ ok = $true; path = [string]$d }
        }
        'backupFull' {
            $d = Backup-ConversationsFull
            return [pscustomobject]@{ ok = $true; path = [string]$d }
        }
        'openHub' {
            Open-HubFolder
            return [pscustomobject]@{ ok = $true }
        }
        default { throw "未知操作：$action" }
    }
}

function Show-Help {
    Write-Host 'AgentHub Launcher'
    Write-Host '  （无参数）                  打开交互菜单'
    Write-Host '  -List                       只读查看当前状态与已保存配置'
    Write-Host '  -Activate <id> [-NoLaunch]  切换并启动（需先退出 Antigravity；-NoLaunch 仅切换）'
    Write-Host '  -DryRun -Activate <id>      只打印切换计划，不写入任何内容'
    Write-Host '  -CaptureOfficial <label>    保存当前官方登录态为配置（可在 Antigravity 运行时执行）'
    Write-Host '  -NewOfficial                清空当前官方登录态并启动，用于登录新 Google 账号'
    Write-Host '  -OfficialKeep               关闭 gateway，保留当前官方登录态并启动'
    Write-Host '  -BackupConversations        增量镜像对话数据到 shared\conversation-mirror（首次约数 GB）'
    Write-Host '  -ConversationStatus         只读查看对话存储/备份状态'
    Write-Host '  -ProfilesFile <path>        使用指定的 profiles.json（测试用）'
    Write-Host '  -Force                      跳过「当前官方账号尚未保存」的安全检查'
    Write-Host '  -Gui                        打开图形界面（桌面快捷方式使用）'
    Write-Host ''
    Write-Host '切换安全：启动器不会结束/重启正在运行的 Antigravity；切换前请完全退出（含托盘）。'
    Write-Host '对话同步：所有配置共用 ~/.gemini/antigravity 的同一份本地对话数据，切换只动登录态/gateway，不动对话。'
}

function Invoke-Menu {
    while ($true) {
        Show-Status
        Write-Host '操作:'
        Write-Host '  [编号] 切换并启动该配置    S 保存当前官方账号    R 添加中转'
        Write-Host '  N 添加新官方账号(清空登录态)  K 回官方(保留登录)  D 删除配置'
        Write-Host '  B 备份对话(增量镜像)       I 备份对话索引       V 对话状态'
        Write-Host '  O 打开 Hub 目录            H 帮助               Q 退出'
        $choice = Read-Host '请选择'
        if ($null -eq $choice) { $choice = '' }
        $choice = $choice.Trim()
        if (-not $choice) { continue }
        $upper = $choice.ToUpperInvariant()
        try {
            if ($upper -eq 'Q') { return }
            elseif ($upper -eq 'H') { Show-Help; Read-Host '按 Enter 继续' | Out-Null }
            elseif ($upper -eq 'S') {
                $detected = (Get-OfficialLiveState).Email
                $def = if ($detected) { "官方 $detected" } else { '官方账号' }
                $label = Read-Host "账号名称（直接回车 = $def）"
                if (-not $label) { $label = $def }
                Capture-OfficialAccount -Label $label | Out-Null
                Read-Host '按 Enter 继续' | Out-Null
            }
            elseif ($upper -eq 'R') { Add-RelayInteractive; Read-Host '按 Enter 继续' | Out-Null }
            elseif ($upper -eq 'D') { Remove-ProfileInteractive; Read-Host '按 Enter 继续' | Out-Null }
            elseif ($upper -eq 'N') {
                $confirm = Read-Host '这会清空当前 keyring 官方登录态（对话保留）。输入 YES 继续'
                if ($confirm -eq 'YES') { Start-NewOfficialLogin; Read-Host '按 Enter 返回启动器' | Out-Null }
            }
            elseif ($upper -eq 'K') { Switch-OfficialKeep; Read-Host '按 Enter 继续' | Out-Null }
            elseif ($upper -eq 'B') {
                Write-Warn '全量增量镜像对话（conversations + brain）首次可能约 3–4 GB，耗时较长；请确认 Antigravity 已退出。'
                $confirm = Read-Host '输入 YES 继续'
                if ($confirm -eq 'YES') { $d = Backup-ConversationsFull; Write-Ok "已镜像到：$d" }
                Read-Host '按 Enter 继续' | Out-Null
            }
            elseif ($upper -eq 'I') { $d = Backup-ConversationIndex -Stamp (Get-Stamp); Write-Ok "已备份对话索引：$d"; Read-Host '按 Enter 继续' | Out-Null }
            elseif ($upper -eq 'V') {
                $s = Get-ConversationStats
                Write-Host ("会话数: {0}; DB 大小: {1} MB; 最近索引备份: {2}; 全量镜像: {3}" -f $s.Conversations, $s.DbSizeMB, $(if ($s.LastIndexBackup) { $s.LastIndexBackup } else { '无' }), $s.MirrorExists)
                Read-Host '按 Enter 继续' | Out-Null
            }
            elseif ($upper -eq 'O') { Open-HubFolder }
            elseif ($choice -match '^\d+$') {
                $doc = Read-ProfilesDoc
                $idx = [int]$choice - 1
                if ($idx -lt 0 -or $idx -ge $doc.profiles.Count) { Write-Warn '编号无效。'; Start-Sleep -Milliseconds 600; continue }
                $p = $doc.profiles[$idx]
                Write-Host ''
                Write-Host ("准备切换到: {0} [{1}]" -f $p.label, $p.type)
                if ($p.type -eq 'official') {
                    $live = Get-OfficialLiveState
                    if ($live.Exists) {
                        $match = Test-LiveOfficialInProfiles
                        if (-not $match.Matched) {
                            Write-Warn '当前 keyring 里的官方登录态尚未保存到任何配置。'
                            $ans = Read-Host '是否先把当前官方账号保存为配置？(Y/n)'
                            if ($ans -ne 'n' -and $ans -ne 'N') {
                                $detected = $live.Email
                                $label = Read-Host ("当前账号名称（直接回车 = {0}）" -f $(if ($detected) { "官方 $detected" } else { '官方账号' }))
                                if (-not $label) { $label = if ($detected) { "官方 $detected" } else { '官方账号' } }
                                Capture-OfficialAccount -Label $label | Out-Null
                            } else { Write-Warn '已取消切换。'; Read-Host '按 Enter 继续' | Out-Null; continue }
                        }
                    }
                }
                Invoke-SwitchById -Id $p.id -Launch
                Read-Host '按 Enter 继续' | Out-Null
            }
            else { Write-Warn '无效选择。'; Start-Sleep -Milliseconds 600 }
        } catch {
            Write-Err ("操作失败：{0}" -f $_.Exception.Message)
            Read-Host '按 Enter 继续' | Out-Null
        }
    }
}

# ---------------------------------------------------------------------------
# Entry
# ---------------------------------------------------------------------------
if ($Api) {
    try {
        [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
        [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
        $raw = [Console]::In.ReadToEnd()
        $resp = $null
        try {
            $req = $raw | ConvertFrom-Json
            $resp = Invoke-ApiAction -Request $req
        } catch {
            $resp = [pscustomobject]@{ ok = $false; error = $_.Exception.Message }
        }
        $json = $resp | ConvertTo-Json -Depth 20 -Compress
        [Console]::Out.Write($json)
    } catch {
        $msg = [pscustomobject]@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
        try { [Console]::Out.Write($msg) } catch {}
    }
    exit 0
}

try {
    if ($Help) { Show-Help; exit 0 }
    if ($Gui) {
        . (Join-Path $PSScriptRoot 'LauncherGui.ps1')
        Start-AgentHubGui
        exit 0
    }
    if ($List) { Show-Status; exit 0 }
    if ($ConversationStatus) {
        $s = Get-ConversationStats
        Write-Host ("对话存储: {0}" -f (Join-Path $script:AntigravityData 'conversations'))
        Write-Host ("会话数: {0}; DB 大小: {1} MB" -f $s.Conversations, $s.DbSizeMB)
        Write-Host ("最近索引备份: {0}" -f $(if ($s.LastIndexBackup) { $s.LastIndexBackup } else { '无' }))
        Write-Host ("全量镜像: {0}" -f $s.MirrorExists)
        exit 0
    }
    if ($BackupConversations) { $d = Backup-ConversationsFull; Write-Ok "已镜像到：$d"; exit 0 }
    if ($CaptureOfficial) {
        $label = $CaptureOfficial
        if ($label -eq 'true') { $label = '' }
        $p = Capture-OfficialAccount -Label $label -EmailHint $Email
        exit 0
    }
    if ($NewOfficial) { Start-NewOfficialLogin; exit 0 }
    if ($OfficialKeep) { Switch-OfficialKeep; exit 0 }
    if ($Activate) {
        $p = Get-ProfileById -Id $Activate
        if ($null -eq $p) { Write-Err "找不到配置：$Activate"; exit 1 }
        if ($DryRun) { Invoke-SwitchById -Id $Activate -Dry -SkipCurrentCheck; exit 0 }
        Invoke-SwitchById -Id $Activate -Launch:(-not $NoLaunch) -SkipCurrentCheck:$Force
        exit 0
    }
    Invoke-Menu
    exit 0
} catch {
    Write-Err ("错误：{0}" -f $_.Exception.Message)
    if (-not $List -and -not $ConversationStatus -and -not $Help) { Write-Host '提示：切换前请完全退出 Antigravity（含托盘）。' }
    exit 1
}
