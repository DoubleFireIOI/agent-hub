# AgentHub Launcher GUI (WinForms). Dot-sourced by AgentHubLauncher.ps1 -Gui.
# Uses the functions/scripts from AgentHubLauncher.ps1; no extra dependencies.

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

function Show-GuiInfo {
    param([string]$Text, [string]$Title = 'AgentHub 启动器')
    [System.Windows.Forms.MessageBox]::Show($Text, $Title, [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Information) | Out-Null
}
function Show-GuiWarn {
    param([string]$Text, [string]$Title = 'AgentHub 启动器')
    [System.Windows.Forms.MessageBox]::Show($Text, $Title, [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning) | Out-Null
}
function Show-GuiError {
    param([string]$Text, [string]$Title = 'AgentHub 启动器')
    [System.Windows.Forms.MessageBox]::Show($Text, $Title, [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
}
function Show-GuiConfirm {
    param([string]$Text, [string]$Title = 'AgentHub 启动器')
    $r = [System.Windows.Forms.MessageBox]::Show($Text, $Title, [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Question)
    return ($r -eq [System.Windows.Forms.DialogResult]::Yes)
}

function Get-GuiSelectedProfile {
    if ($null -eq $script:GuiList) { return $null }
    if ($script:GuiList.SelectedItems.Count -eq 0) { return $null }
    $id = $script:GuiList.SelectedItems[0].Tag
    return (Get-ProfileById -Id $id)
}

function Test-GuiBrainPattern {
    param([string]$ModelId)
    $pat = 'carbon|neon'
    try {
        $cfg = Read-JsonFile -Path (Join-Path $script:HubRoot 'config.json')
        if ($cfg -and $cfg.brain -and $cfg.brain.model_pattern) { $pat = [string]$cfg.brain.model_pattern }
    } catch {}
    try { return [regex]::IsMatch([string]$ModelId, $pat, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase) }
    catch { return $true }
}

function Update-Gui {
    try {
        $running = @(Get-RunningAntigravity)
        $gw = Get-GatewayState
        $live = Get-OfficialLiveState
        $stats = Get-ConversationStats
        $doc = Read-ProfilesDoc
        $prevId = $null
        if ($script:GuiList.SelectedItems.Count -gt 0) { $prevId = $script:GuiList.SelectedItems[0].Tag }

        if ($running.Count -gt 0) {
            $script:GuiLblRun.Text = ("● Antigravity 正在运行（{0} 个进程）— 切换前请完全退出（含托盘）" -f $running.Count)
            $script:GuiLblRun.ForeColor = [System.Drawing.Color]::FromArgb(200, 110, 0)
        } else {
            $script:GuiLblRun.Text = '● Antigravity 未运行 — 可以切换配置并启动'
            $script:GuiLblRun.ForeColor = [System.Drawing.Color]::FromArgb(0, 130, 60)
        }
        if ($gw.Enabled) {
            $script:GuiLblMode.Text = ("当前模式：中转网关 — {0} @ {1}" -f $gw.DefaultModelId, $gw.Url)
        } else {
            $script:GuiLblMode.Text = '当前模式：官方 Google 账号登录（gateway 关闭）'
        }
        if ($live.Exists) {
            $match = Test-LiveOfficialInProfiles
            $savedText = '未保存'
            if ($match.Matched -and $match.Profile) { $savedText = "已保存为「{0}」" -f $match.Profile.label }
            $who = $live.Email
            if (-not $who) { $who = '未知邮箱' }
            $script:GuiLblLogin.Text = ("当前官方登录态：{0}（{1}）" -f $who, $savedText)
        } else {
            $script:GuiLblLogin.Text = '当前官方登录态：未检测到'
        }
        $backupText = '无'
        if ($stats.LastIndexBackup) { $backupText = $stats.LastIndexBackup }
        $script:GuiLblConv.Text = ("对话存储(共享)：{0} 个会话 · {1} MB · 最近索引备份：{2}" -f $stats.Conversations, $stats.DbSizeMB, $backupText)

        $script:GuiList.BeginUpdate()
        $script:GuiList.Items.Clear()
        $selectItem = $null
        foreach ($p in @($doc.profiles)) {
            $typeLabel = '官方'
            if ($p.type -eq 'relay') { $typeLabel = '中转' }
            $detail = ''
            $state = ''
            if ($p.type -eq 'official') {
                $detail = if ($p.email) { $p.email } else { '（未知邮箱）' }
                if (Test-OfficialSnapshots -Profile $p) { $state = '快照已保存' } else { $state = '快照未保存' }
            } elseif ($p.type -eq 'relay') {
                $detail = ("{0} @ {1}" -f $p.modelId, $p.url)
                $state = '协议 ' + $p.wireProtocol
            }
            if ($doc.lastProfile -and $doc.lastProfile -eq $p.id) { if ($state) { $state += ' · ' } ; $state += '最近使用' }
            $item = New-Object System.Windows.Forms.ListViewItem(("{0} · {1}" -f $typeLabel, $p.label))
            $item.SubItems.Add($detail) | Out-Null
            $item.SubItems.Add($state) | Out-Null
            $item.Tag = $p.id
            $script:GuiList.Items.Add($item) | Out-Null
            if ($prevId -and $p.id -eq $prevId) { $selectItem = $item }
        }
        $script:GuiList.EndUpdate()
        if (-not $selectItem -and $script:GuiList.Items.Count -gt 0) { $selectItem = $script:GuiList.Items[0] }
        if ($selectItem) { $selectItem.Selected = $true; $selectItem.EnsureVisible() }
        $hasSel = ($script:GuiList.SelectedItems.Count -gt 0)
        $script:GuiBtnSwitch.Enabled = $hasSel
        $script:GuiBtnDelete.Enabled = $hasSel
    } catch {
        Show-GuiError ("刷新状态失败：{0}" -f $_.Exception.Message)
    }
}

function Show-TextInputDialog {
    param([string]$Title, [string]$Prompt, [string]$Default = '')
    $form = New-Object System.Windows.Forms.Form
    $form.Text = $Title
    $form.ClientSize = New-Object System.Drawing.Size(480, 190)
    $form.StartPosition = 'CenterParent'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.5)
    $form.BackColor = [System.Drawing.Color]::FromArgb(247, 248, 250)
    $lbl = New-Object System.Windows.Forms.Label
    $lbl.Text = $Prompt
    $lbl.Location = New-Object System.Drawing.Point(20, 18)
    $lbl.Size = New-Object System.Drawing.Size(440, 44)
    $lbl.ForeColor = [System.Drawing.Color]::FromArgb(31, 35, 41)
    $form.Controls.Add($lbl)
    $txt = New-Object System.Windows.Forms.TextBox
    $txt.Location = New-Object System.Drawing.Point(20, 66)
    $txt.Size = New-Object System.Drawing.Size(438, 28)
    $txt.Text = $Default
    $form.Controls.Add($txt)
    $btnOk = New-Object System.Windows.Forms.Button
    $btnOk.Text = '确定'
    $btnOk.Location = New-Object System.Drawing.Point(270, 130)
    $btnOk.Size = New-Object System.Drawing.Size(86, 34)
    $btnOk.BackColor = [System.Drawing.Color]::FromArgb(22, 119, 255)
    $btnOk.ForeColor = [System.Drawing.Color]::White
    $btnOk.FlatStyle = 'Flat'
    $btnOk.FlatAppearance.BorderSize = 0
    $form.Controls.Add($btnOk)
    $btnCancel = New-Object System.Windows.Forms.Button
    $btnCancel.Text = '取消'
    $btnCancel.Location = New-Object System.Drawing.Point(366, 130)
    $btnCancel.Size = New-Object System.Drawing.Size(86, 34)
    $btnCancel.FlatStyle = 'Flat'
    $form.Controls.Add($btnCancel)
    $script:DlgInputForm = $form
    $script:DlgInputTxt = $txt
    $script:GuiInputResult = $null
    $btnOk.Add_Click({
        $v = $script:DlgInputTxt.Text.Trim()
        if (-not $v) { Show-GuiWarn '名称不能为空。'; return }
        $script:GuiInputResult = $v
        $script:DlgInputForm.Close()
    })
    $btnCancel.Add_Click({ $script:DlgInputForm.Close() })
    $form.AcceptButton = $btnOk
    $form.CancelButton = $btnCancel
    $form.Add_Shown({ $script:DlgInputTxt.Focus() | Out-Null; $script:DlgInputTxt.SelectAll() })
    $form.ShowDialog() | Out-Null
    $form.Dispose()
    return $script:GuiInputResult
}

function Show-RelayDialog {
    $form = New-Object System.Windows.Forms.Form
    $form.Text = '添加中转 / 网关'
    $form.ClientSize = New-Object System.Drawing.Size(620, 510)
    $form.StartPosition = 'CenterParent'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.5)
    $form.BackColor = [System.Drawing.Color]::FromArgb(247, 248, 250)
    function Add-Field {
        param([string]$Label, [int]$Y, [string]$Default = '', [switch]$Password)
        $l = New-Object System.Windows.Forms.Label
        $l.Text = $Label
        $l.Location = New-Object System.Drawing.Point(22, ($Y + 5))
        $l.Size = New-Object System.Drawing.Size(150, 24)
        $l.ForeColor = [System.Drawing.Color]::FromArgb(31, 35, 41)
        $form.Controls.Add($l)
        $t = New-Object System.Windows.Forms.TextBox
        $t.Location = New-Object System.Drawing.Point(180, $Y)
        $t.Size = New-Object System.Drawing.Size(410, 28)
        $t.Text = $Default
        if ($Password) { $t.PasswordChar = '*' }
        $form.Controls.Add($t)
        return $t
    }
    $txtLabel = Add-Field '名称*' 20
    $txtUrl = Add-Field 'Base URL*（完整）' 58 ''
    $lblWire = New-Object System.Windows.Forms.Label
    $lblWire.Text = '协议*'
    $lblWire.Location = New-Object System.Drawing.Point(22, 101)
    $lblWire.Size = New-Object System.Drawing.Size(150, 24)
    $form.Controls.Add($lblWire)
    $cboWire = New-Object System.Windows.Forms.ComboBox
    $cboWire.Location = New-Object System.Drawing.Point(180, 96)
    $cboWire.Size = New-Object System.Drawing.Size(160, 28)
    $cboWire.DropDownStyle = 'DropDownList'
    $cboWire.Items.Add('openai') | Out-Null
    $cboWire.Items.Add('genai') | Out-Null
    $cboWire.SelectedIndex = 0
    $form.Controls.Add($cboWire)
    $lblWireHint = New-Object System.Windows.Forms.Label
    $lblWireHint.Text = 'openai = /v1/chat/completions；genai = Gemini 原生协议'
    $lblWireHint.Location = New-Object System.Drawing.Point(350, 100)
    $lblWireHint.Size = New-Object System.Drawing.Size(250, 22)
    $lblWireHint.ForeColor = [System.Drawing.Color]::FromArgb(110, 117, 128)
    $form.Controls.Add($lblWireHint)
    $txtModel = Add-Field '精确模型 ID*' 136
    $txtDisplay = Add-Field '选择器显示名' 174
    $txtKey = Add-Field 'API Key*' 212 -Password
    $lblHeaders = New-Object System.Windows.Forms.Label
    $lblHeaders.Text = '自定义请求头 JSON（可留空；例 {"x-goog-api-key":"..."}；含密钥时存 Credential Manager）'
    $lblHeaders.Location = New-Object System.Drawing.Point(22, 255)
    $lblHeaders.Size = New-Object System.Drawing.Size(570, 22)
    $lblHeaders.ForeColor = [System.Drawing.Color]::FromArgb(90, 97, 108)
    $form.Controls.Add($lblHeaders)
    $txtHeaders = New-Object System.Windows.Forms.TextBox
    $txtHeaders.Location = New-Object System.Drawing.Point(22, 280)
    $txtHeaders.Size = New-Object System.Drawing.Size(570, 70)
    $txtHeaders.Multiline = $true
    $txtHeaders.ScrollBars = 'Vertical'
    $form.Controls.Add($txtHeaders)
    $lblHint = New-Object System.Windows.Forms.Label
    $lblHint.Text = 'Base URL 要填完整地址（如 https://relay.example/api，不能只填 https://）；openai 协议下 Antigravity 会拼接 /v1/chat/completions。保存后不会立刻切换，回主窗口选中再点「切换并启动」。Key 只存 Credential Manager。'
    $lblHint.Location = New-Object System.Drawing.Point(22, 362)
    $lblHint.Size = New-Object System.Drawing.Size(570, 40)
    $lblHint.ForeColor = [System.Drawing.Color]::FromArgb(90, 97, 108)
    $form.Controls.Add($lblHint)
    $btnSave = New-Object System.Windows.Forms.Button
    $btnSave.Text = '保存中转'
    $btnSave.Location = New-Object System.Drawing.Point(400, 430)
    $btnSave.Size = New-Object System.Drawing.Size(96, 36)
    $btnSave.BackColor = [System.Drawing.Color]::FromArgb(22, 119, 255)
    $btnSave.ForeColor = [System.Drawing.Color]::White
    $btnSave.FlatStyle = 'Flat'
    $btnSave.FlatAppearance.BorderSize = 0
    $form.Controls.Add($btnSave)
    $btnCancel = New-Object System.Windows.Forms.Button
    $btnCancel.Text = '取消'
    $btnCancel.Location = New-Object System.Drawing.Point(504, 430)
    $btnCancel.Size = New-Object System.Drawing.Size(86, 36)
    $btnCancel.FlatStyle = 'Flat'
    $form.Controls.Add($btnCancel)
    $script:DlgRelayForm = $form
    $script:DlgRelayLabel = $txtLabel
    $script:DlgRelayUrl = $txtUrl
    $script:DlgRelayWire = $cboWire
    $script:DlgRelayModel = $txtModel
    $script:DlgRelayDisplay = $txtDisplay
    $script:DlgRelayKey = $txtKey
    $script:DlgRelayHeaders = $txtHeaders
    $btnCancel.Add_Click({ $script:DlgRelayForm.Close() })
    $btnSave.Add_Click({
        try {
            $label = $script:DlgRelayLabel.Text.Trim()
            $url = $script:DlgRelayUrl.Text.Trim()
            $wire = [string]$script:DlgRelayWire.SelectedItem
            $model = $script:DlgRelayModel.Text.Trim()
            $display = $script:DlgRelayDisplay.Text.Trim()
            $key = $script:DlgRelayKey.Text
            $headers = $script:DlgRelayHeaders.Text.Trim()
            if (-not $label) { throw '名称不能为空。' }
            if (-not $url) { throw 'URL 不能为空。' }
            if (-not $model) { throw '模型 ID 不能为空。' }
            if (-not $key) { throw 'API Key 不能为空。' }
            $created = Add-RelayProfile -Label $label -Url $url -WireProtocol $wire -ModelId $model -DisplayName $display -ApiKey $key -HeadersJson $headers
            $script:DlgRelayForm.Close()
            if ($created -and -not (Test-GuiBrainPattern -ModelId $created.modelId)) {
                Show-GuiWarn ("中转已保存，但模型 ID「{0}」不匹配当前 brain.model_pattern（{1}）。`n`n如果用它做规划大脑，请把 AgentHub\config.json 的 brain.model_pattern 改成能匹配它的正则；否则 bridge 的模型守卫会拒绝 bridge_delegate 等调用。" -f $created.modelId, ((Read-JsonFile -Path (Join-Path $script:HubRoot 'config.json')).brain.model_pattern))
            }
        } catch {
            Show-GuiError ("添加中转失败：{0}" -f $_.Exception.Message)
        }
    })
    $form.ShowDialog() | Out-Null
    $form.Dispose()
}

function Invoke-GuiSwitch {
    try {
        $p = Get-GuiSelectedProfile
        if ($null -eq $p) { Show-GuiWarn '请先在列表中选中一个配置。'; return }
        $running = @(Get-RunningAntigravity)
        if ($running.Count -gt 0) {
            Show-GuiWarn 'Antigravity 正在运行。请先完全退出 Antigravity（含托盘），再切换配置。启动器不会强制结束它。'
            return
        }
        if ($p.type -eq 'official') {
            $live = Get-OfficialLiveState
            if ($live.Exists) {
                $match = Test-LiveOfficialInProfiles
                if (-not $match.Matched) {
                    $ans = Show-GuiConfirm '当前 keyring 里的官方登录态尚未保存到任何配置。是否先把它保存为配置，再切换？'
                    if (-not $ans) { return }
                    if (-not (Invoke-GuiSaveOfficial)) { return }
                }
            }
        }
        $launch = [bool]$script:GuiChkLaunch.Checked
        Invoke-SwitchById -Id $p.id -Launch:$launch
        Update-Gui
        if ($launch) { Show-GuiInfo ("已切换到「{0}」，并已启动 Antigravity。" -f $p.label) }
        else { Show-GuiInfo ("已切换到「{0}」（未启动 Antigravity）。" -f $p.label) }
        if ($p.type -eq 'relay' -and -not (Test-GuiBrainPattern -ModelId $p.modelId)) {
            $patNow = ''
            try { $patNow = [string](Read-JsonFile -Path (Join-Path $script:HubRoot 'config.json')).brain.model_pattern } catch {}
            Show-GuiWarn ("提醒：中转模型 ID「{0}」不匹配当前 brain.model_pattern（{1}）。`n`n如果用它做规划大脑，请把 AgentHub\config.json 的 brain.model_pattern 改成能匹配它的正则；否则 bridge 的模型守卫会拒绝 bridge_delegate 等调用。" -f $p.modelId, $patNow)
        }
    } catch {
        Update-Gui
        Show-GuiError ("切换失败：{0}" -f $_.Exception.Message)
    }
}

function Invoke-GuiSaveOfficial {
    try {
        $live = Get-OfficialLiveState
        if (-not $live.Exists) { Show-GuiWarn '未检测到官方登录态。请先在 Antigravity 登录 Google 账号。'; return $false }
        $gw = Get-GatewayState
        if ($gw.Enabled) {
            $ans = Show-GuiConfirm '当前是中转（gateway）模式，keyring 里的官方登录态可能是上次官方账号的旧快照。仍要保存当前 keyring 快照吗？'
            if (-not $ans) { return $false }
        }
        $default = '官方账号'
        if ($live.Email) { $default = "官方 $($live.Email)" }
        $label = Show-TextInputDialog -Title '保存当前官方账号' -Prompt '给这个账号起个名字（之后在列表里显示）：' -Default $default
        if (-not $label) { return $false }
        Capture-OfficialAccount -Label $label | Out-Null
        Update-Gui
        Show-GuiInfo ("已保存官方账号快照：{0}" -f $label)
        return $true
    } catch {
        Show-GuiError ("保存官方账号失败：{0}" -f $_.Exception.Message)
        return $false
    }
}

function Invoke-GuiAddNewOfficial {
    try {
        $running = @(Get-RunningAntigravity)
        if ($running.Count -gt 0) { Show-GuiWarn 'Antigravity 正在运行。请先完全退出 Antigravity（含托盘），再添加新官方账号。'; return }
        $live = Get-OfficialLiveState
        if ($live.Exists) {
            $match = Test-LiveOfficialInProfiles
            if (-not $match.Matched) {
                $ans = Show-GuiConfirm '当前 keyring 里的官方登录态尚未保存。是否先保存它，再清空登录态添加新账号？'
                if (-not $ans) { return }
                if (-not (Invoke-GuiSaveOfficial)) { return }
            }
        }
        $confirm = Show-GuiConfirm '这会清空当前官方登录态并启动 Antigravity，让你登录新的 Google 账号。对话数据会保留。继续吗？'
        if (-not $confirm) { return }
        Start-NewOfficialLogin
        Update-Gui
        Show-GuiInfo '已启动 Antigravity 并清空旧登录态。请在 Antigravity 中登录新的 Google 账号；登录完成后回到本窗口，点「保存当前官方账号」。'
    } catch {
        Update-Gui
        Show-GuiError ("添加新官方账号失败：{0}" -f $_.Exception.Message)
    }
}

function Invoke-GuiOfficialKeep {
    try {
        $running = @(Get-RunningAntigravity)
        if ($running.Count -gt 0) { Show-GuiWarn 'Antigravity 正在运行。请先完全退出 Antigravity（含托盘），再回官方模式。'; return }
        $live = Get-OfficialLiveState
        if (-not $live.Exists) { Show-GuiWarn '当前没有官方登录态。请使用「添加新官方账号」。'; return }
        $confirm = Show-GuiConfirm '关闭 gateway 并保留当前 keyring 官方登录态，然后启动 Antigravity。继续吗？'
        if (-not $confirm) { return }
        Switch-OfficialKeep
        Update-Gui
        Show-GuiInfo '已关闭 gateway，按当前官方登录态启动。'
    } catch {
        Update-Gui
        Show-GuiError ("回官方模式失败：{0}" -f $_.Exception.Message)
    }
}

function Invoke-GuiDelete {
    try {
        $p = Get-GuiSelectedProfile
        if ($null -eq $p) { Show-GuiWarn '请先在列表中选中一个配置。'; return }
        $confirm = Show-GuiConfirm ("删除配置「{0}」？只删除配置和凭据快照，不删除任何对话。{1}" -f $p.label, $(if ($p.type -eq 'official') { '如果这是当前登录账号，live 登录态会保留到下次切换。' } else { '' }))
        if (-not $confirm) { return }
        Remove-ProfileById -Id $p.id | Out-Null
        Update-Gui
        Show-GuiInfo ("已删除配置：{0}。对话数据未删除。" -f $p.label)
    } catch {
        Show-GuiError ("删除失败：{0}" -f $_.Exception.Message)
    }
}

function Invoke-GuiIndexBackup {
    try {
        $d = Backup-ConversationIndex -Stamp (Get-Stamp)
        Update-Gui
        Show-GuiInfo ("已备份对话索引：{0}" -f $d)
    } catch { Show-GuiError ("备份对话索引失败：{0}" -f $_.Exception.Message) }
}

function Invoke-GuiFullBackup {
    try {
        $running = @(Get-RunningAntigravity)
        if ($running.Count -gt 0) { Show-GuiWarn '全量镜像要求 Antigravity 已完全退出（避免热拷贝不一致）。'; return }
        $confirm = Show-GuiConfirm '全量增量镜像 conversations + brain 到 shared\conversation-mirror。首次可能约 3–4 GB、耗时较长。继续吗？'
        if (-not $confirm) { return }
        $old = [System.Windows.Forms.Cursor]::Current
        [System.Windows.Forms.Cursor]::Current = [System.Windows.Forms.Cursors]::WaitCursor
        try { $d = Backup-ConversationsFull } finally { [System.Windows.Forms.Cursor]::Current = $old }
        Update-Gui
        Show-GuiInfo ("已镜像到：{0}" -f $d)
    } catch { Show-GuiError ("全量镜像失败：{0}" -f $_.Exception.Message) }
}

function Invoke-GuiHelp {
    $text = @'
使用步骤：
1. 列表里选中一个配置（官方账号或中转）。
2. 先完全退出 Antigravity（含托盘），再点「切换并启动」。
3. 保存当前官方账号：登录某 Google 账号后点「保存当前官方账号」（可在运行中保存）。
4. 添加新官方账号：完全退出后点「添加新官方账号」，在打开的 Antigravity 登录新账号，再回来点「保存当前官方账号」。
5. 添加中转：点「添加中转」，填 URL、协议、精确 model ID、API Key；保存后在列表选中它再切换。
6. 回官方：点「回官方（保留登录）」，只关闭 gateway，不换 keyring。

说明：
- 启动器不会结束/重启正在运行的 Antigravity；切换前请手动完全退出。
- 对话共用 ~/.gemini/antigravity 同一份本地库；切换只换登录态/gateway，不移动对话。
- 官方账号快照/中转 key 存在 Windows Credential Manager；profiles.json 不含密钥。
- 详细文档：AgentHub\launcher\README.md
'@
    Show-GuiInfo $text '帮助'
}

function Start-AgentHubGui {
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $script:GuiForm = New-Object System.Windows.Forms.Form
    $script:GuiForm.Text = 'AgentHub 启动器 — Antigravity 官方账号 / 中转切换'
    $script:GuiForm.ClientSize = New-Object System.Drawing.Size(900, 552)
    $script:GuiForm.StartPosition = 'CenterScreen'
    $script:GuiForm.FormBorderStyle = 'FixedSingle'
    $script:GuiForm.MaximizeBox = $false
    $script:GuiForm.MinimizeBox = $true
    $script:GuiForm.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.5)
    $script:GuiForm.BackColor = [System.Drawing.Color]::FromArgb(245, 247, 250)
    $script:GuiForm.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::Dpi

    $title = New-Object System.Windows.Forms.Label
    $title.Text = 'AgentHub 启动器'
    $title.Location = New-Object System.Drawing.Point(20, 10)
    $title.Size = New-Object System.Drawing.Size(380, 32)
    $title.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 16, [System.Drawing.FontStyle]::Bold)
    $title.ForeColor = [System.Drawing.Color]::FromArgb(24, 28, 36)
    $script:GuiForm.Controls.Add($title)
    $subtitle = New-Object System.Windows.Forms.Label
    $subtitle.Text = 'Antigravity · 官方账号 / 中转切换 · 对话共享'
    $subtitle.Location = New-Object System.Drawing.Point(22, 42)
    $subtitle.Size = New-Object System.Drawing.Size(600, 20)
    $subtitle.ForeColor = [System.Drawing.Color]::FromArgb(100, 107, 118)
    $script:GuiForm.Controls.Add($subtitle)

    $panel = New-Object System.Windows.Forms.Panel
    $panel.Location = New-Object System.Drawing.Point(20, 68)
    $panel.Size = New-Object System.Drawing.Size(860, 100)
    $panel.BackColor = [System.Drawing.Color]::White
    $panel.BorderStyle = 'FixedSingle'
    $script:GuiForm.Controls.Add($panel)
    $script:GuiLblRun = New-Object System.Windows.Forms.Label
    $script:GuiLblRun.Location = New-Object System.Drawing.Point(14, 8)
    $script:GuiLblRun.Size = New-Object System.Drawing.Size(830, 22)
    $script:GuiLblRun.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10, [System.Drawing.FontStyle]::Bold)
    $panel.Controls.Add($script:GuiLblRun)
    $script:GuiLblMode = New-Object System.Windows.Forms.Label
    $script:GuiLblMode.Location = New-Object System.Drawing.Point(14, 31)
    $script:GuiLblMode.Size = New-Object System.Drawing.Size(830, 20)
    $script:GuiLblMode.ForeColor = [System.Drawing.Color]::FromArgb(31, 35, 41)
    $panel.Controls.Add($script:GuiLblMode)
    $script:GuiLblLogin = New-Object System.Windows.Forms.Label
    $script:GuiLblLogin.Location = New-Object System.Drawing.Point(14, 53)
    $script:GuiLblLogin.Size = New-Object System.Drawing.Size(830, 20)
    $script:GuiLblLogin.ForeColor = [System.Drawing.Color]::FromArgb(31, 35, 41)
    $panel.Controls.Add($script:GuiLblLogin)
    $script:GuiLblConv = New-Object System.Windows.Forms.Label
    $script:GuiLblConv.Location = New-Object System.Drawing.Point(14, 75)
    $script:GuiLblConv.Size = New-Object System.Drawing.Size(830, 20)
    $script:GuiLblConv.ForeColor = [System.Drawing.Color]::FromArgb(90, 97, 108)
    $panel.Controls.Add($script:GuiLblConv)

    $script:GuiList = New-Object System.Windows.Forms.ListView
    $script:GuiList.Location = New-Object System.Drawing.Point(20, 178)
    $script:GuiList.Size = New-Object System.Drawing.Size(860, 178)
    $script:GuiList.View = 'Details'
    $script:GuiList.FullRowSelect = $true
    $script:GuiList.MultiSelect = $false
    $script:GuiList.HideSelection = $false
    $script:GuiList.GridLines = $false
    $script:GuiList.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.5)
    $script:GuiList.Columns.Add('配置', 200) | Out-Null
    $script:GuiList.Columns.Add('账号 / 模型', 400) | Out-Null
    $script:GuiList.Columns.Add('状态', 230) | Out-Null
    $script:GuiForm.Controls.Add($script:GuiList)

    $script:GuiBtnSwitch = New-Object System.Windows.Forms.Button
    $script:GuiBtnSwitch.Text = '切换并启动'
    $script:GuiBtnSwitch.Location = New-Object System.Drawing.Point(20, 366)
    $script:GuiBtnSwitch.Size = New-Object System.Drawing.Size(150, 38)
    $script:GuiBtnSwitch.BackColor = [System.Drawing.Color]::FromArgb(22, 119, 255)
    $script:GuiBtnSwitch.ForeColor = [System.Drawing.Color]::White
    $script:GuiBtnSwitch.FlatStyle = 'Flat'
    $script:GuiBtnSwitch.FlatAppearance.BorderSize = 0
    $script:GuiBtnSwitch.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10, [System.Drawing.FontStyle]::Bold)
    $script:GuiForm.Controls.Add($script:GuiBtnSwitch)
    $script:GuiChkLaunch = New-Object System.Windows.Forms.CheckBox
    $script:GuiChkLaunch.Text = '切换后自动启动 Antigravity'
    $script:GuiChkLaunch.Location = New-Object System.Drawing.Point(180, 374)
    $script:GuiChkLaunch.Size = New-Object System.Drawing.Size(260, 24)
    $script:GuiChkLaunch.Checked = $true
    $script:GuiForm.Controls.Add($script:GuiChkLaunch)

    function New-GuiButton {
        param([string]$Text, [int]$X, [int]$Y, [int]$W)
        $b = New-Object System.Windows.Forms.Button
        $b.Text = $Text
        $b.Location = New-Object System.Drawing.Point($X, $Y)
        $b.Size = New-Object System.Drawing.Size($W, 34)
        $b.FlatStyle = 'Flat'
        $b.BackColor = [System.Drawing.Color]::White
        $b.ForeColor = [System.Drawing.Color]::FromArgb(31, 35, 41)
        $b.FlatAppearance.BorderColor = [System.Drawing.Color]::FromArgb(210, 214, 220)
        $script:GuiForm.Controls.Add($b)
        return $b
    }
    $btnSave = New-GuiButton '保存当前官方账号' 20 412 150
    $btnRelay = New-GuiButton '添加中转' 178 412 100
    $btnNewOfficial = New-GuiButton '添加新官方账号' 286 412 130
    $btnKeep = New-GuiButton '回官方（保留登录）' 424 412 150
    $script:GuiBtnDelete = New-GuiButton '删除选中' 582 412 90
    $btnRefresh = New-GuiButton '刷新' 20 452 70
    $btnIndex = New-GuiButton '备份对话索引' 98 452 120
    $btnFull = New-GuiButton '全量镜像对话' 226 452 120
    $btnHub = New-GuiButton '打开 Hub 目录' 354 452 120
    $btnHelp = New-GuiButton '帮助' 482 452 70

    $footer = New-Object System.Windows.Forms.Label
    $footer.Text = "提示：切换前请完全退出 Antigravity（含托盘）；启动器不会强制结束它。`n对话共用同一份本地库；切换只换登录态 / gateway，不移动对话。"
    $footer.Location = New-Object System.Drawing.Point(20, 494)
    $footer.Size = New-Object System.Drawing.Size(860, 44)
    $footer.ForeColor = [System.Drawing.Color]::FromArgb(100, 107, 118)
    $script:GuiForm.Controls.Add($footer)

    $script:GuiBtnSwitch.Add_Click({ Invoke-GuiSwitch })
    $script:GuiChkLaunch.Add_CheckedChanged({
        if ($script:GuiChkLaunch.Checked) { $script:GuiBtnSwitch.Text = '切换并启动' }
        else { $script:GuiBtnSwitch.Text = '仅切换（不启动）' }
    })
    $btnSave.Add_Click({ Invoke-GuiSaveOfficial | Out-Null })
    $btnRelay.Add_Click({ Show-RelayDialog; Update-Gui })
    $btnNewOfficial.Add_Click({ Invoke-GuiAddNewOfficial })
    $btnKeep.Add_Click({ Invoke-GuiOfficialKeep })
    $script:GuiBtnDelete.Add_Click({ Invoke-GuiDelete })
    $btnRefresh.Add_Click({ Update-Gui })
    $btnIndex.Add_Click({ Invoke-GuiIndexBackup })
    $btnFull.Add_Click({ Invoke-GuiFullBackup })
    $btnHub.Add_Click({ Open-HubFolder })
    $btnHelp.Add_Click({ Invoke-GuiHelp })
    $script:GuiList.Add_SelectedIndexChanged({
        $has = ($script:GuiList.SelectedItems.Count -gt 0)
        $script:GuiBtnSwitch.Enabled = $has
        $script:GuiBtnDelete.Enabled = $has
    })
    $script:GuiForm.Add_Shown({ Update-Gui })
    $script:GuiForm.Add_FormClosed({ })
    if ($env:AGENT_HUB_GUI_SELFTEST -eq '1') {
        Update-Gui
        $script:GuiForm.Dispose()
        return
    }
    [System.Windows.Forms.Application]::Run($script:GuiForm)
}
