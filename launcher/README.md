# AgentHub Launcher（Web UI）

一个本地、无云端的 Windows 图形启动器：启动 Antigravity 前选择**官方账号**或**中转网关**，同时控制 **Codex 走官方额度还是中转**，并在同一个界面里查看和管理 **Agent Bridge MCP / 桥接状态**。

- 前端：`launcher/web/`（原生 HTML/CSS/JS，无外部依赖、无 CDN）
- 本地服务：`launcher/server.mjs`（仅监听 `127.0.0.1`）
- 启动脚本：`launcher/Start-AgentHubWeb.ps1`、`bin/AgentHubWeb.cmd`
- 图标：`launcher/icons/`（主推 A · 轨道；另有两套备选，预览见 `icons/preview.png`）

> Launcher 是 Windows 专用组件：使用 Windows PowerShell 5.1、Credential Manager、Edge/Chrome 应用窗口。核心 Node 代码只依赖 Node 内置模块。

## 快速开始

先按主 README 完成 `agent-bridge setup` / `doctor`，确保 Node 与 Antigravity 可用，然后：

```powershell
.\bin\AgentHubWeb.cmd
```

- 会在 `http://127.0.0.1:31888/` 启动本地服务并打开 Edge/Chrome 应用窗口；若 31888 被占用会自动尝试 31889–31908。
- 不需要命令行操作时，可给 `bin\AgentHubWeb.cmd` 或 `launcher\Start-AgentHubWeb.ps1` 建桌面快捷方式。
- 旧版 WinForms 界面仍保留：`.\bin\AgentHubGui.cmd`；控制台菜单：`.\bin\AgentHubLauncher.cmd`。
- 关闭窗口后后台服务不会因闲置自动退出（旧版 3 分钟闲置退出会在窗口隐藏/最小化时误杀后端，导致页面 `Failed to fetch`）；再次打开启动器会复用现有服务。需要停止时用界面里的「退出启动器」，它不会关闭 Antigravity。

## 界面

### 状态卡与总览

顶部四张卡：Antigravity 当前模式、Codex 路由、当前官方账号、共享对话库。

「总览」参考 Codex++ 总览页的三列拓扑：

```
Agent（Antigravity / Codex / DSH） → AgentHub 路由中心 → Provider（官方账号 / 中转 / Codex 官方额度 / Codex 中转）
```

下面是两张控制卡：

- **Antigravity**：`官方账号` / `中转网关` 分段切换 + 配置下拉 +「切换后启动 Antigravity」+「切换并启动」；
- **Codex**：`官方额度` / `中转` 分段切换，选择官方模型或中转供应商 + 模型，然后「应用 Codex 路由」。

### Antigravity：官方账号 / 中转网关

- 官方账号：把 Windows Credential Manager 里的 `gemini:antigravity` / `gemini:antigravity-unified`、fallback token、unified 标记与登录用户名保存为快照，切换时恢复。兼容 legacy 与 Unified Google Session。
- 中转：把 Base URL / 协议 / 精确 model ID / API key（可选 customHeaders）写入 `~/.gemini/config/config.json` 的 `gateway` + `models`；`gateway.url` 必须是完整地址（不能只填 `https://`）。
- 对应关系由启动器自动处理：官方配置走官方登录态，中转配置走 gateway。切换前会检查当前 keyring 官方登录态是否已保存，避免切走后丢失。
- **不会结束或重启正在运行的 Antigravity**：检测到 `Antigravity.exe` / `language_server.exe` 时拒绝切换。切换前请完全退出（含托盘）。
- **对话共享**：所有配置共用 `~/.gemini/antigravity` 的同一份本地对话库；启动器只切换登录态/gateway，不移动 `conversations` / `brain` / `conversation_summaries.db` / `annotations`。每次切换前自动备份对话索引；可选「全量镜像对话」到 `shared/conversation-mirror`。
- 「添加新官方账号」会清空当前官方登录态并启动，用于登录另一个 Google 账号；旧账号请先保存快照。登录完成后回到启动器点「保存当前官方账号」。

### Codex：官方额度 / 中转

Codex 路由控制假设 **Codex++ 运行在网关模式**（Codex 配置指向本地 Codex++ 网关）。此时网关按模型前缀选择上游：

- **官方额度**：`chatgpt/<模型>`，由 Codex++ 路由到官方 ChatGPT/Codex 账号额度；
- **中转**：`<中转供应商>/<模型>`，由网关路由到对应中转供应商。

「应用 Codex 路由」会：

1. 备份 `~/.codex/config.toml`、`<AgentHub>/config.json`、`state/codex-route.json` 到 `backups/codex-route/<时间>/`；
2. 只替换 `~/.codex/config.toml` 顶层 `model`，保留其余配置、注释与表结构；
3. 把 `<AgentHub>/config.json` 的 `codex.model` 固定为同一模型，让 AgentHub 的 Codex 委派跟随；
4. 记录 `state/codex-route.json`。

模型目录来源：

- 优先查询 Codex++ 网关的 `/gw/codex/v1/models`（token 从 `~/.codex/config.toml` 的 gateway provider 读取，不会返回给前端）；
- Codex++ 未运行（例如重启后）时，从 `~/.codex/model-catalogs/codex-plus-gateway.json` 读取模型目录作为离线兜底。

注意：

- 新启动的 Codex 会话 / Codex CLI / AgentHub 委派会读取新配置；**已打开的 Codex/ChatGPT 实例需要重启**；
- 若 Codex++ 之后重写 Codex 配置或切换了默认模型，重新点一次「应用 Codex 路由」；
- 想默认优先某个中转供应商，可在启动器进程环境里设置 `AGENTHUB_CODEX_RELAY_PROVIDER`（名称子串匹配，忽略大小写）；否则默认选中网关模型列表里的第一个中转供应商；
- 这不是切换 Codex++ 的「聚合 / 直连」连接方式；直连模式下的路由由 Codex++ 自己的配置决定。

### MCP / 桥接

底部「MCP · 桥接」区域：

- **MCP 连接**：读取 Antigravity 本地 daemon 的 `GetMcpServerStates` / `GetAllPlugins`，显示 `agent-bridge` 状态（READY / 连接异常 / 未加载 / 离线）、工具列表、插件版本、hooks/rules 与插件目录；
- **桥接状态**：最近观测到的大脑模型、`brain.model_pattern` 守卫、执行器链、配额耗尽策略、暂停记录与「恢复暂停」；
- **NEON High 注意**：实测 `gemini-4-neon-high` 会偶发 Google API EOF 并触发 `api_error` 暂停；`gemini-4-neon-medium` / `gemini-4-carbon-medium` 正常。反复暂停时请把 Antigravity 模型切到 Medium，并在启动器里点「恢复暂停」。
- **生图/视频失败不暂停**：`image failed to generate`、`gemini-nano-banana-3` 无容量（503）等属于 media 工具错误，不是大脑模型故障；hook 会忽略这类错误，不再暂停 AgentHub。
- **最近委派**：读取 `state/runs` 中最近 6 条 `bridge_delegate` 运行记录；
- 操作：`重新连接`（`RefreshMcpServers`，不重启 Antigravity）、`同步插件`（原地同步 `agent-bridge` 插件并重连；旧插件先备份）、`运行诊断`（`doctor --json`）、`恢复暂停`（`resume --backend all`，只清暂停不重跑）、`打开插件目录`。

**MCP 功能开关（一键关闭/开启）**：`MCP · 桥接` 区右上角的开关会停用/恢复整个 AgentHub 插件（MCP server + hooks + rules）：

- 关闭：把 `~/.gemini/config/plugins/agent-bridge` 移到 `state/plugin-disabled/agent-bridge`，再调用 `RefreshMcpServers` 让 Antigravity 卸载；有运行中的桥接任务时会拒绝关闭（避免中断 Codex）。
- 开启：移回 `~/.gemini/config/plugins/agent-bridge`，调用 `RefreshMcpServers` 并等待 MCP 重新就绪。
- 只影响插件/MCP 功能；登录态、对话、历史 `state/runs` 记录都不动。若 Antigravity 仍缓存旧连接，界面会提示重启 Antigravity 或点「重新连接」。
- 关闭后「重新连接 / 同步插件 / 运行诊断 / 打开插件目录」会禁用，打开开关后恢复。
- **有运行中的桥接任务时**，`重新连接` / `同步插件` / `关闭 MCP` 都会拒绝（重启 MCP 会中断正在运行的 Codex）。如果通过外部 `setup` 或 Antigravity 重载插件导致 MCP 重启，运行中的 in-process Codex 会被中断；MCP 启动和 Stop hook 现在会自动把孤立 run 标记为 `failed / interrupted`，Brain 会被唤醒并报告，之后可用 `bridge_delegate({resume:"<run_id>", ...})` 续跑。**不要在任务运行时手动运行 `agent-bridge setup` 或同步插件。**
- **Brain 暂停期间的完成通知**：如果后台 run 运行时 Brain 因模型错误暂停，Stop hook 会保留完成标记；暂停清除后的下一次 PreInvocation 会自动注入“run 已完成/失败”的系统消息，Stop 也会兜底通知，不会丢信号。

顶层还有一个 MCP 状态胶囊，点击可跳到该区域。MCP 重启或 Codex++ 开关后，状态会自动恢复。

### 省 Brain 额度：长任务用后台、不轮询

**为什么 Codex 在跑，反重力额度还在掉？** 因为反重力是 Brain：每次 `bridge_wait` / `bridge_status` 都是一次新的 Brain（Carbon/NEON）推理（整段上下文重发）。`bridge_wait` 单次最多等 120s，若 Brain 循环等待，一个 20–30 分钟的 Codex 任务会额外产生 10 多次 Brain 调用，额度持续下降；这不是 Codex 消耗了反重力的额度。

规则、技能与工具说明已约定：

- 预计超过约 2 分钟或时长不确定的任务：一开始就用 `bridge_delegate({background:true, ...})`；
- 收到 `[AGENT_BRIDGE_STARTED]` 后：记录 run_id、告知用户后台已启动、**结束本轮**；不要循环 `bridge_wait`/`bridge_status`；
- **自动唤醒（默认开启）**：Stop hook 会在本地等待本会话的后台 run（不调用模型、不耗 Carbon）；run 完成/暂停/失败后返回 `continue` 与结果摘要，Antigravity 只再调用一次 Brain 来验收/汇报。配置：`config.json` → `stop_wait.enabled` / `max_seconds`（默认 3600）/ `poll_ms`（默认 1000）；Stop hook 超时由 setup 自动设为 `max_seconds + 120` 秒。等待期间该轮会显示“运行中”，不要关闭/取消；禁用、超时或取消时 fail-open，之后手动查看。
- 用户之后要求“看结果/进度”时：再查询一次（`bridge_wait`/`bridge_status`），或直接在启动器「MCP · 桥接 → 最近委派」查看；
- 只有用户明确要求“等它完成”时才调用 `bridge_wait`；返回仍在运行就报告并结束本轮。

生效需要：新开 Antigravity 对话（或重载插件）读取新规则/技能；MCP 重连后刷新工具说明。**当前有 run 在跑时不要重启 MCP server / Antigravity**，会中断它；等 run 结束后再刷新。

## 安全与隐私

- 仓库**不包含** `profiles.json`、`state/`、`logs/`、`backups/`、`shared/inbox`、私有知识、第三方技能、`.web-profile/`、任何 token 或 API key；`.gitignore` 已覆盖。
- 官方账号快照 / 中转 API key / customHeaders 存在 **Windows Credential Manager**（`agent-hub:official:*`、`agent-hub:relay:*`），不写入 `profiles.json`。
- 激活中转时，Antigravity 需要将 API key 明文写入 `~/.gemini/config/config.json`；`backups/launcher/` 可能包含当时 `config.json` 的副本，请注意目录权限，不要分享。
- 中转 Base URL、模型 ID 等配置只在本地使用；前端不会拿到 key。
- 通过启动器启动 Antigravity 时会移除继承的 `ELECTRON_RUN_AS_NODE=1`（在 DSH/Electron 工具终端里很关键，否则 Antigravity 会按 Node 启动后立即退出）。

## 本地接口

服务只绑定 `127.0.0.1`；写操作要求同源 `Origin`。

```
GET  /api/ping
GET  /api/state
POST /api/action                 # captureOfficial / addRelay / activate / newOfficial / officialKeep / deleteProfile / backupIndex / backupFull / openHub
GET  /api/codex
POST /api/codex/apply            # mode=official|relay + model/provider/model
GET  /api/mcp
POST /api/mcp/refresh
POST /api/mcp/sync
POST /api/mcp/doctor
POST /api/mcp/resume
POST /api/mcp/open
POST /api/mcp/toggle           # {enabled: true|false}
POST /api/shutdown
```

## 排障

- **配了中转还要求登录**：`gateway.url` 必须是完整地址（例如 `https://relay.example/api`），不能只填 `https://`；模型 ID 要精确。可使用主 README 的 `gateway show` 检查。
- **切换后 Antigravity 闪退**：通常是从 DSH/Electron 终端继承了 `ELECTRON_RUN_AS_NODE=1`；启动器已自动移除。手动从终端启动时也要清掉该变量。
- **能进 Hub 但聊天超时/报错**：优先检查中转站本身是否支持 OpenAI 兼容的 `stream: true` 与 tools；不是登录或启动器问题。
- **Codex 路由显示离线**：Codex++ 没运行；启动器会用本地模型目录兜底，打开 Codex++ 后自动在线。
- **MCP 显示离线 / 连接异常**：Antigravity 未运行，或插件未加载；打开 Antigravity 后点「重新连接」，必要时「同步插件」。
- **MCP 显示已暂停**：`state/quota.json` 有暂停记录；点「恢复暂停」只清除暂停，不会自动重跑任务。
- **MCP 显示 `Failed to fetch` / 无法连接本地启动器**：旧版后台会在窗口隐藏/最小化 3 分钟后自动退出；现已改为后台常驻 + 心跳，页面请求失败会显示友好提示。重新双击桌面「AgentHub 启动器」即可恢复，Antigravity / 正在跑的 Codex 不受影响。
- **重启后显示旧状态**：Antigravity/Codex++ 重启会把旧 hub 文件留在磁盘；启动器会忽略本轮开机前的 hub，并以进程状态为准。

## 目录

```
launcher/
├─ AgentHubLauncher.ps1     # 核心切换逻辑（官方账号快照/中转/gateway；-Api JSON 模式）
├─ LauncherGui.ps1          # 旧版 WinForms 界面（回退）
├─ CredentialStore.ps1      # Windows Credential Manager P/Invoke
├─ Start-AgentHubWeb.ps1    # 隐藏启动本地服务并打开应用窗口
├─ server.mjs               # 本地 HTTP 服务 + 静态资源 + API
├─ mcp-bridge.mjs           # MCP / Bridge 状态、重连、同步、诊断、恢复
├─ codex-route.mjs          # Codex 官方额度 / 中转路由（读 Codex++ 模型目录、写 Codex/AgentHub 配置）
├─ web/                     # index.html / styles.css / app.js / icon.svg
└─ icons/                   # 图标源文件、ICO、预览
```

## 许可

MIT（见仓库根 `LICENSE`）。启动器只管理本地配置与进程，不附带模型账号、API Key 或第三方服务；使用 Antigravity、Codex、Codex++、DSH 与各中转站时请遵守各自条款。
