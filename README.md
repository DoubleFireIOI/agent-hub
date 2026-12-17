# AgentHub

**让 Antigravity（Gemini 4 Carbon 或 NEON）做规划大脑，让 Codex（GPT-6.3-Astra 等）或 DeepSeek Harness（DSH）负责落地执行。**

AgentHub 是一个本地、无云端的 MCP 桥接层：

- **Brain（规划/决策）**：Antigravity 中的 Gemini 4 Carbon 或 NEON（或你配置的模型）——理解需求、查知识、定方向、拆分任务、写验收、核对结果。
- **Executor（执行/产出）**：默认 **Codex**；兼容 **DeepSeek Harness（DSH）** 作为可选执行器。
- **共享**：技能（skills）、知识库（knowledge）、用户文件（workspace / `files[]` / inbox）、运行记录、暂停状态。
- **不循环报错**：模型额度/限流/认证/模型不可用/凭据缺失时，立即暂停并返回 `[AGENT_BRIDGE_PAUSED]`；不自动重试、不静默切换模型。
- **抗模型更新**：Codex 可自动发现最新 CLI / 网关模型；DSH 可自动选择最新 flash 模型；大脑模型由 Antigravity 选择并按模式校验。
- **图形启动器（可选）**：Windows 上的本地 Web 界面，图形化切换 Antigravity 官方账号 / 中转、控制 Codex 官方额度 / 中转，并查看/管理 Agent Bridge MCP 与桥接状态。

> 本项目不附带任何模型账号、API Key、第三方技能或私有知识内容。你需要自己安装并登录 Antigravity / Codex /（可选）DSH，并配置模型访问。

---

## 1. 架构

```
Antigravity (Brain: Gemini 4 Carbon / NEON)
   │  MCP tools: bridge_delegate / bridge_status / bridge_wait / kb_search / kb_add
   ▼
AgentHub bridge (local Node.js, stdio MCP server)
   ├─ config / shared knowledge / files
   ├─ state/runs/<run_id>/task.md, manifest.json, result.md
   ├─ state/quota.json (pause gate)
   ├─ codex backend → Codex CLI (workspace-write / resume / JSONL)
   └─ dsh backend   → DeepSeek Harness headless (profile / credentials / JSONL)
   ▼
Executor works in workspace → bridge collects result → returns
[AGENT_BRIDGE_RESULT] / [AGENT_BRIDGE_PAUSED] / [AGENT_BRIDGE_FAILED] to Brain
```

Antigravity 侧由 `agent-bridge` 插件提供 MCP 配置、生命周期 hooks 与始终生效的规则；Codex 侧通过 `~/.codex/AGENTS.md` 与共享技能接入；DSH 侧通过 `agent-executor` profile 与共享技能接入。

---

## 2. 前置条件

| 组件 | 是否必需 | 说明 |
|---|---|---|
| **Node.js ≥ 20**（推荐 22/24+） | 必需 | 无 npm 依赖；ESM；MCP/CLI/setup 都用 Node |
| **Antigravity**（App 或 CLI/IDE 扩展） | 使用 Brain 时必需 | 支持插件、hooks、MCP、Gemini 4 Carbon / NEON；本仓库的插件集成面向 Antigravity |
| **Codex CLI** | 使用 Codex 执行器时必需 | 能非交互运行 `codex exec`；支持 `--json`、`-m`、`-s` 等 |
| **DeepSeek Harness（DSH）** | 可选 | 只在启用 `executor:"dsh"` 时需要；需安装 DSH 并配置凭据 |
| **Codex++ 本地网关** | 可选 | 用于把 `gpt-*` 模型（如 GPT-6.3-Astra）暴露为本地 OpenAI 兼容服务；仅在你使用它时需要，不是通用要求 |
| **Edge 或 Chrome** | 启动器可选 | 用于以应用窗口显示本地 Web 启动器；不安装也可用 CLI/旧 WinForms 界面 |
| **模型账号/API Key** | 必需 | 由你通过官方账号、Codex++、Bailian 或中转站提供；不随仓库分发 |

> 本项目主要面向 **Windows**（插件 hooks、`bin/agent-bridge.cmd`、DSH `.cmd` 等已按 Windows 调优）；核心 Node 代码和 CLI 已尽量用 `path`/`process.execPath`/POSIX 分支，macOS/Linux 可运行但需要按你的环境验证（见 §12）。

---

## 3. 快速开始

```powershell
# 1. 克隆到任意目录（示例：当前用户目录）
git clone <your-repo-url> AgentHub
cd AgentHub

# 2. 安装/更新集成（会自动生成 config.json、插件配置、技能链接、DSH profile、Codex AGENTS 块）
node src\cli.mjs setup

# 3. 健康检查
node src\cli.mjs doctor

# 4. （可选）打开图形启动器
.\bin\AgentHubWeb.cmd
```

Windows 也可以直接用 `bin\agent-bridge.cmd`；POSIX 用 `./bin/agent-bridge`（首次可 `chmod +x`）。

```powershell
.\bin\agent-bridge.cmd doctor
.\bin\agent-bridge.cmd status
```

### 首次使用

1. 打开 **Antigravity**，在模型选择器中选择 **Gemini 4 Carbon** 或 **NEON**。若当前窗口没有出现 `agent-bridge` 工具，重启一次 Antigravity（正常情况新插件会被实时发现）。
2. 打开项目工作区（或让 Brain 使用你指定的绝对路径），新建对话。
3. 说：

   > 用 agent-bridge 把这个需求落地：<你的需求>。工作区是 `<项目绝对路径>`。

   Brain 会读取共享知识库/技能，调用 `bridge_delegate`，执行器在工作区实际改文件/跑实验并返回结果。

4. 要 DSH 执行时明确说：

   > 这个任务用 DSH 执行（executor: dsh），工作区 `<项目绝对路径>`。

   （需先在 `config.json` 中启用 `dsh.enabled` 并安装/配置 DSH，见 §5。）

### 安装脚本做了什么

`agent-bridge setup` 会：

- 若 `config.json` 不存在，从 `config.example.json` 复制一份（不覆盖已有配置）；
- 将 `shared/skills` 链接到 `~/.agents/skills`、`~/.codex/skills`、`~/.gemini/config/skills`、`~/.gemini/antigravity/skills`（已存在的技能会先合并/备份，源路径保留 junction/symlink）；
- 在 `~/.gemini/config/plugins/agent-bridge` 安装**真实目录**插件（Antigravity 扫描器会跳过 junction）；`mcp_config.json` / `hooks.json` 由当前机器的 Node 路径与 Hub 路径生成；
- 在 `~/.gemini/config/skills.json` 登记外部技能目录（如果 `shared/skills` 中存在指向外部真实 catalog 的 junction，例如 MATLAB 技能）；
- 安装 DSH `agent-executor` profile（模板在 `integrations/dsh/profile`）；
- 在 `~/.codex/AGENTS.md` 追加受管执行器说明块；
- 保留原配置/文件备份在 `backups/`。

---

## 4. 配置 Codex 执行器

`config.json` 的 `codex` 段：

```json
"codex": {
  "enabled": true,
  "cli": "auto",
  "cli_search_roots": [],
  "model": "auto",
  "model_pattern": "^gpt-(\\d+(?:\\.\\d+)?)-astra$",
  "model_fallbacks": ["gpt-6.3-astra", "chatgpt/gpt-6.3-astra", "gpt-6.2-astra"],
  "gateway_models_url": "",
  "codex_config": "~/.codex/config.toml",
  "gateway_token_config_key": "experimental_bearer_token"
}
```

- **CLI 发现**：`cli:"auto"` 会搜索 `codex.cli_search_roots`、Windows 的 `%LOCALAPPDATA%\OpenAI\Codex\bin` 与 `PATH`，选择版本最新的 `codex`。可用 `"cli": "/path/to/codex"` 锁定。
- **模型**：`model:"auto"` 时：
  - 如果配置了 `gateway_models_url` 且能在 `~/.codex/config.toml` 找到 token，则查询网关模型列表，选最新匹配 `model_pattern` 的 `gpt-*-astra`；
  - 否则使用 `model_fallbacks` 中的第一个可用项。
  - 也可以直接设 `"model": "gpt-6.3-astra"` 锁定。
- **Codex++（可选）**：如果你使用本地 Codex++ 服务，把它暴露的模型列表 URL 填进 `gateway_models_url`（例如 `http://127.0.0.1:57321/gw/codex/v1/models`），并确保 `~/.codex/config.toml` 有对应 token（`experimental_bearer_token`）。不需要 Codex++ 时留空即可。
- **标准 Codex 账号**：不配置网关；在 `~/.codex/config.toml` 配好 provider/model，或把 `codex.model` 设为你账号可用的模型。AgentHub 只负责调用 `codex exec`，不管理 OpenAI 登录。
- **权限**：默认 `workspace-write`（工作区 + `--add-dir` 共享/输入目录）；`danger-full-access` 需显式在 `bridge_delegate` 或配置中指定。

> 不同 Codex CLI 版本的模型目录/模型名可能不同。若 `doctor` 显示解析失败，请先确认 `codex --version`、`codex exec --help` 与 `codex.model`；更新后重跑 `doctor`。

---

## 5. 配置 DSH 执行器（可选）

默认 `dsh.enabled: false`。启用步骤：

1. 安装 DeepSeek Harness，确保 `dsh`（Windows 上可能是 `dsh.cmd`）可在 `PATH` 或通过 `dsh.cli` / `DSH_CLI` 找到；也可在 `config.json` 的 `dsh.cli` 或 `dsh.cli_candidates` 指定路径。
2. 在 DSH 中配置凭据，写入 `~/.dsh/.credentials.yaml` 的 `refs:`（例如 `BAILIAN_API_KEY`）；AgentHub 运行时读取并注入子进程，不写入日志。
3. 把 `dsh.enabled` 设为 `true`。默认 profile 为 `agent-executor`（由 setup 安装），主 provider 为 `bailian`，模型为 `deepseek-v4.1-flash-1214`；可改 `dsh.provider` / `dsh.model`，`auto_upgrade:true` 时会从模型列表选最新匹配。
4. `agent-bridge doctor` 检查；然后 `executor:"dsh"`。

> DSH 的 `agent-executor` profile 还包含 `codexplus` 回退 provider（`deepseek-v4-flash` / `gpt-6-astra`）；仅当你的 Codex++ 为 DSH 开启本地服务时可用。它不是必需项。DSH 未安装时不用启用。

---

## 6. Antigravity 插件与模型守卫

- 插件安装位置：`~/.gemini/config/plugins/agent-bridge`，**真实目录**；由 setup 生成 `mcp_config.json`、`hooks.json`，并复制 `plugin.json`、`rules/AGENTS.md`。
- Hooks：
  - `SessionStart`：注入 AgentHub 角色/路径/暂停状态；
  - `PreInvocation`：大脑暂停时终止；检测到桥接 PAUSED 结果时终止；可选模型校验；
  - `PreToolUse`：模型守卫（调用桥接工具时检查模型）；
  - `Stop`：识别大脑额度/服务错误并暂停，避免循环。
- **模型守卫**：默认 `brain.enforce_model=true`、`brain.enforce_scope="bridge"`；只有调用 `bridge_*`/`kb_*` 工具时检查当前模型名是否匹配 `brain.model_pattern`（默认 `carbon|neon`，Carbon 与 NEON 都允许）。普通对话可用其他模型。若你的模型 ID 两者都不含（例如中转站自定义 ID），改 `config.brain.model_pattern` 为对应正则；被拒时切换模型即可。
- **NEON High 提示**：`gemini-4-neon-high` 偶发 Google API EOF，会触发 `api_error` 暂停；实测 `gemini-4-neon-medium` 与 `gemini-4-carbon-medium` 正常。反复暂停时请切到 Medium，再清暂停/继续。
- 暂停显示：`state/quota.json`；`agent-bridge status` 查看。
- 恢复：在 Antigravity 输入 `/bridge-resume`（默认清全部，可加 `codex|dsh|brain`），或 `agent-bridge resume --backend ...`；然后用 `bridge_delegate({resume:"<run_id>", ...})` 续作。恢复不会自动重跑。

> 修改插件模板 `integrations/antigravity/plugin.json` 或 `rules/AGENTS.md` 后，重新运行 `agent-bridge setup` 让已安装插件同步；不要手工把模板目录直接复制到插件目录。

---

## 7. 中转站/网关接入 Brain（可选）

如果你不是用 Google 官方账号，而是中转站/网关提供 Gemini 模型，Antigravity 支持 Enterprise Gateway 模式。用命令配置（会先备份 `~/.gemini/config/config.json`）：

```powershell
$env:AGY_LLM_GATEWAY_API_KEY = "your-relay-key"   # 只放当前 shell，避免进历史

node src\cli.mjs gateway set `
  --url "https://relay.example/api" `
  --model "your-relay/gemini-4-carbon" `
  --wire-protocol openai `
  --api-key-env AGY_LLM_GATEWAY_API_KEY

node src\cli.mjs gateway show
```

- `wireProtocol: "openai"` → 走 `/v1/chat/completions`；`"genai"` → 走 Gemini 原生协议（部分网关需 `gateway.customHeaders`，可手改 `~/.gemini/config/config.json`）。
- `gateway set` 会把 `models.list` 收窄为只含该模型，`defaultModelId` 与 `flash/flashLite/pro` 三个 tier 全部钉到它，避免后台/子代理切到别的模型。
- 改完**完全退出并重启 Antigravity**（或新开 `agy` 会话）。`AGY_LLM_GATEWAY_*` 环境变量与管理员策略会覆盖配置；`gateway show` 会列出环境变量名。
- 验证：`state/brain.json` 记录平台上报模型；中转站的请求日志/账单/响应 `model` 字段才证明上游真实模型。Antigravity 只能保证它请求了配置的 model ID，无法防止中转站偷换；强保证请用官方账号或可审计网关。
- 回到官方账号模式：`node src\cli.mjs gateway clear`（备份后清除 `gateway`/`models`），重启 Antigravity。

> 官方机制参考：[TrueFoundry Antigravity Gateway 指南](https://www.truefoundry.io/docs/ai-gateway/antigravity)、[Google Cloud Antigravity Enterprise Gateway](https://docs.cloud.google.com/gemini/enterprise/docs/ai-developer-tools/deploy-enterprise-gateway)。本仓库的 gateway 命令在隔离配置上测试过；真实中转站兼容性需按你的网关验证。

---

## 8. 暂停、恢复与长任务

- **不循环报错**：执行器额度/限流/认证/模型不可用/凭据缺失 → 写入 `state/quota.json` 并暂停该 `backend:model`，返回 `[AGENT_BRIDGE_PAUSED]`；随后调用不会再请求模型。大脑自身报错由 `Stop` hook 暂停，下一轮 `PreInvocation` 直接终止。
- **Antigravity MCP 超时**：Antigravity 的 MCP 客户端约 **180s** 会强制超时。因此：
  - `bridge_delegate` 同步最多等约 **120s**，未完成返回 `[AGENT_BRIDGE_STARTED]`（任务继续；不要重新派发，也不要本轮循环等待）；
  - `bridge_wait` 单次 `timeout_seconds` 默认 **90**、上限 **120**；
  - running 的 `bridge_status`/`bridge_wait` 带 `progress`（最近命令/消息/事件文件时间）；Codex 会实时写 `codex.stdout.jsonl`。
  - 如果看到 `MCP tool call ... timed out after 3m0s`，说明客户端等待超时，不是执行器失败；把 run_id/状态告诉用户并结束本轮，之后按需再查一次，不要重复启动。
- **后台运行**：`background:true` 时执行器是 MCP server 的隐藏子进程，没有独立终端窗口；看 `state/runs/<run_id>/`、工作区文件、`bridge_status` 的 `progress`。
- **省 Brain 额度（重要）**：Codex 执行时，Brain 每次 `bridge_wait`/`bridge_status` 都是一次新的 Brain（Carbon/NEON）推理（重发整段上下文），反复轮询会让 Antigravity 额度持续下降。预计 >2 分钟或时长不确定的任务请用 `background:true`；收到 `[AGENT_BRIDGE_STARTED]` 后记录 run_id、告知用户并**结束本轮**，不要循环轮询。用户之后要求看结果/进度时再查一次，或从启动器「最近委派」查看。只有用户明确要求“等它完成”时才用 `bridge_wait`；返回仍在运行就报告并结束本轮。纯 Codex 执行任务可以直接用 Codex++/CLI，不必开 Antigravity。
- **Stop hook 自动唤醒（默认开启）**：结束本轮后，`Stop` hook 在本地等待本会话启动的后台 run（不调用模型、不耗额度）；run 完成/暂停/失败后返回 `{"decision":"continue","reason":"..."}`，Antigravity 只再调用一次 Brain 验收/汇报。配置：`stop_wait.enabled`、`stop_wait.max_seconds`（默认 3600）、`stop_wait.poll_ms`（默认 1000）；setup 自动把 Stop hook 超时设为 `max_seconds + 120` 秒。等待期间该轮显示“运行中”；禁用/超时/取消时 fail-open。按“会话 + 启动时间窗口”匹配 run，多会话并发时建议同一时间只跑一个长任务。
- **恢复**：`/bridge-resume`（Antigravity）或 `agent-bridge resume --backend ...` 只清暂停；之后 `bridge_delegate({resume:"<run_id>", ...})` 续作。`agent-bridge resume` 不重跑。
- **超时**：`executor.timeout_seconds` 是执行器超时（默认 3600s）；超时不会自动重试，也不会暂停（报告失败，由用户决定）。

---

## 9. 技能、知识库、文件

- **共享技能**：`shared/skills`。仓库自带两个自研技能：`agent-bridge`（Brain 工作流）与 `shared-knowledge`（知识库使用）。setup 会把它们链接到：
  - `~/.agents/skills`（DSH/Agent Skills 全局）
  - `~/.codex/skills`（Codex）
  - `~/.gemini/config/skills`（Antigravity 全局）
  - `~/.gemini/antigravity/skills`（Antigravity app）
  - 第三方技能（MATLAB、论文写作等）未随仓库分发；用户可自行安装到 `shared/skills` 或原有目录，setup 会合并/链接。Antigravity 不跟随嵌套 junction 时，setup 会通过 `~/.gemini/config/skills.json` 显式登记外部 catalog（例如 MATLAB）。
- **共享知识库**：`shared/knowledge`；入口 `INDEX.md`；`kb_search`/`kb_add`。`topics/`、`projects.md` 默认被 `.gitignore` 忽略，避免误提交私有研究内容。
- **用户文件**：项目 `workspace`；`bridge_delegate.files[]`（单文件复制到本次 run 的 `inputs/`，目录作为额外可访问目录）；`shared/inbox`。
- **运行记录**：`state/runs/<run_id>/`：`task.md`、`manifest.json`、`result.md`、`final.md`、`codex.stdout.jsonl` / `stdout.jsonl`、`stderr`、`events` 等。`state/` 不入库。

---

## 10. 模型更新与可维护性

- **Codex**：CLI 自动发现最新版本；模型可自动选最新 `gpt-*-astra`（网关模式）或使用 `model_fallbacks`；可显式锁定。模型命名变化时改 `config.codex` 一处即可。
- **DSH**：`auto_upgrade` 从模型列表选最新匹配；可用 `dsh.model` 锁定；失败回退 `fallback_models`。
- **Brain**：在 Antigravity UI 选择模型；`brain.model_pattern` 用于守卫/提示；`state/brain.json` 记录观测值。
- 换模型后先跑 `agent-bridge doctor`；若模型守卫拒绝，更新 `brain.model_pattern` 或切换模型。

---

## 11. 安全与隐私

- **不要提交** `config.json`、`.env`、`~/.dsh/.credentials.yaml`、`~/.codex/auth.json`、账号/token/keyring 快照、`state/`、`logs/`、`backups/`、私有知识/技能、运行记录。仓库 `.gitignore` 已覆盖常见项，但请提交前自行 `git status` 检查。
- 启动器的 `profiles.json`、`launcher/.web-profile/`、官方账号快照与中转 API key（存 Windows Credential Manager）同样不入库；`backups/launcher/` 可能含 gateway 配置副本（Antigravity 要求 key 明文写入配置），不要外传。
- 配置中的 API Key 只保存在本机；`gateway set --api-key-env` 从环境变量读取后写入 `~/.gemini/config/config.json`（Antigravity 需要），请保护该文件权限；不要发到聊天或提交。
- 执行器默认 `permission:"workspace-write"`；`danger-full-access` 仅在你明确授权时使用。
- 本仓库不包含、也不分发 Antigravity、Codex、Codex++、DeepSeek Harness 或任何第三方模型/技能；请遵守各自许可证与条款。
- 日志/错误信息会做基础脱敏，但不要依赖它保护密钥；不要把密钥写进 prompt/任务文件/工作区。

---

## 12. 平台与已知限制

- **Windows 优先**：已针对 Windows 的 Antigravity/Codex/DSH 路径与 `.cmd` 启动验证。POSIX 分支（`bin/agent-bridge`、symlink、DSH 直接 spawn、Codex PATH 发现）已写入代码，但未在 macOS/Linux 上做端到端验证；如遇到 `cmd.exe`/路径/权限问题请提 issue 或按平台调整。
- **无流式 UI**：MCP 工具返回终态或 run_id；长任务靠 `bridge_status.progress`/`bridge_wait` 与工作区文件观察；Antigravity 的 MCP 客户端 180s 超时是硬限制。
- **不自动回退/重试**：额度类失败直接暂停；transient 仅有限重试；不静默换模型。`on_quota:"fallback"` 仅用于预检查时跳过已暂停执行器，不保证运行中自动切换。
- **DSH 可选**：默认禁用；未安装 DSH 时只用 Codex。
- **Codex 兼容性**：不同版本的 CLI 参数/模型目录可能变化；以 `doctor` 与实际 `codex exec --help` 为准。Codex++ 仅是可选网关。
- **Antigravity 插件/网关**：插件需 Antigravity 支持 hooks/MCP；中转站网关兼容性取决于网关协议与 tool calling/streaming 能力。
- **不是官方产品**：AgentHub 与 Google、OpenAI、DeepSeek 无关联。

---

## 13. 目录结构

```
agent-hub/
├─ config.example.json        # 复制为 config.json 后编辑（config.json 不入库）
├─ package.json
├─ README.md / LICENSE / .gitignore
├─ bin/
│  ├─ agent-bridge.cmd        # Windows
│  ├─ agent-bridge            # POSIX
│  ├─ AgentHubWeb.cmd         # 启动 Web 启动器
│  ├─ AgentHubGui.cmd         # 旧 WinForms 启动器（回退）
│  └─ AgentHubLauncher.cmd    # 控制台菜单
├─ mcp/server.mjs             # stdio MCP server
├─ src/
│  ├─ cli.mjs                 # CLI（setup/doctor/delegate/status/...）
│  ├─ core.mjs                # 运行/暂停/进度/结果
│  ├─ setup.mjs / doctor.mjs  # 安装与健康检查
│  ├─ plugin.mjs              # 生成 Antigravity 插件文件
│  ├─ antigravity-hook.mjs    # Antigravity hooks
│  ├─ gateway.mjs             # 中转站/网关配置
│  ├─ state.mjs / quota.mjs   # 暂停状态与错误分类
│  ├─ knowledge.mjs / prompt.mjs / util.mjs / locations.mjs / worker.mjs
│  └─ backends/{codex,dsh}.mjs
├─ integrations/
│  ├─ antigravity/            # plugin.json + rules + generated files 说明
│  ├─ codex/AGENTS.snippet.md # 追加到 ~/.codex/AGENTS.md
│  └─ dsh/profile/            # DSH agent-executor profile 模板
├─ shared/
│  ├─ skills/{agent-bridge,shared-knowledge}/SKILL.md
│  ├─ knowledge/{README.md,INDEX.md,topics/}
│  └─ inbox/README.md
├─ docs/{contracts.md,tool-surface.md}
├─ launcher/
│  ├─ AgentHubLauncher.ps1 / LauncherGui.ps1 / CredentialStore.ps1
│  ├─ server.mjs / mcp-bridge.mjs / codex-route.mjs
│  ├─ Start-AgentHubWeb.ps1
│  ├─ web/{index.html,styles.css,app.js,icon.svg}
│  └─ icons/                  # 图标源文件、ICO、预览
└─ tests/                     # 离线单测（node --test tests）
```

---

## 14. 测试与排障

```powershell
node --test                # 离线单测（自动发现 tests/*.test.mjs）
node src\cli.mjs doctor    # 环境检查
node src\cli.mjs status    # 暂停/最近运行
node src\cli.mjs gateway show
```

- **Antigravity 里没有 `agent-bridge` 工具**：确认 `~/.gemini/config/plugins/agent-bridge` 是真实目录且包含 `plugin.json`/`mcp_config.json`/`hooks.json`/`rules/AGENTS.md`；运行 `setup`；重启 Antigravity；`doctor` 查看 `plugin installed`。
- **模型守卫拒绝**：看 `logs/antigravity-hooks.log` 的 `PreToolUse ... model=... -> deny`；切换模型或改 `brain.model_pattern`。
- **bridge_delegate 失败/被暂停**：`status` 看 `state/quota.json`；`show <run_id>`/`state/runs/<run_id>/` 看错误与产物；按提示恢复。
- **Codex 不动/无输出**：确认进程是否在后台；`bridge_status`/`bridge_wait`；工作区文件；`doctor` 查看 CLI/model；如果看到 `MCP tool call timed out after 3m0s`，那是 MCP 客户端超时，不是执行器失败，继续等待，不要重发。
- **DSH 报缺凭据/无 adapter**：检查 `dsh.enabled`、DSH 安装、`~/.dsh/profiles/agent-executor/cordis.patch.yml` 与 `~/.dsh/.credentials.yaml` 的 `refs:`；`doctor`。
- **中转站没有走/模型不对**：`gateway show`；清理 `AGY_LLM_GATEWAY_*` 环境变量；看中转站请求日志；必要时重启 Antigravity。
- **启动器相关**：见 [launcher/README.md](launcher/README.md)（中转 URL 必须是完整地址、`ELECTRON_RUN_AS_NODE` 闪退、Codex++ 离线时用本地模型目录、MCP 重连/同步/诊断/恢复暂停）。

---

## 15. Web 启动器（图形化路由与 MCP 管理）

Windows 上可选使用 `bin\AgentHubWeb.cmd` 打开本地启动器（Node 本地服务 + Edge/Chrome 应用窗口），适合不想敲命令的场景：

- **总览**：参考 Codex++ 总览页的三列拓扑（Agent → AgentHub → Provider）+ 状态卡 + 两张控制卡。
- **Antigravity**：在 `官方账号` / `中转网关` 与具体配置之间切换并启动；切换前会检查当前官方登录态是否已保存，要求完全退出 Antigravity，不会强制结束它。所有配置共用同一份本地对话库，切换不移动对话。
- **Codex**：在 `官方额度`（`chatgpt/<模型>`）与 `中转`（`<供应商>/<模型>`）之间切换，模型经 Codex++ 网关按前缀路由。应用时只改 `~/.codex/config.toml` 顶层 `model`，并同步 `config.json` 的 `codex.model`，备份到 `backups/codex-route/`。Codex++ 未运行时可用本地模型目录兜底。新会话/AgentHub 委派生效，已打开的 Codex 实例需重启。
- **MCP / 桥接**：显示 Antigravity 中 `agent-bridge` 的连接状态、5 个工具、插件/目录；显示 Brain 守卫（Carbon / NEON）、暂停记录与最近 6 条委派；支持重新连接（`RefreshMcpServers`）、同步插件、运行诊断、恢复暂停。
- **MCP 一键开关**：`MCP · 桥接` 区右上角开关可停用/恢复整个 AgentHub 插件（MCP + hooks + rules）；关闭时把插件移到 `state/plugin-disabled/` 并调用 `RefreshMcpServers`，有运行中的桥接任务时拒绝关闭；重新打开会移回并重连。登录态、对话、历史运行记录不受影响。
- **运行中的任务保护**：有 `bridge_delegate` 任务在跑时，重新连接 / 同步插件 / 关闭 MCP 会被拒绝。MCP 重启（外部 `setup`、插件重载等）会中断 in-process Codex；MCP 启动与 Stop hook 会自动把孤立 run 标记为 `failed / interrupted` 并唤醒 Brain 报告，可用 `resume` 续跑。
- **官方账号 / 中转配置管理**：保存官方账号快照、添加/删除中转、备份对话索引、全量镜像对话、打开 Hub 目录。
- **安全**：账号快照与中转 Key 存 Windows Credential Manager；`profiles.json` 不含 Key；启动器只监听 `127.0.0.1`；服务不返回密钥。切换器不会自动改你的 live Codex 配置，直到你点「应用 Codex 路由」。

图标：主推「A · 轨道」，备选「发射星标」「发射箭头」，预览与 ICO 在 `launcher/icons/`。详细说明、接口与排障见 [launcher/README.md](launcher/README.md)。

> 启动器是 Windows 专用组件；核心 MCP/CLI 不依赖它。中转站/模型兼容性、Codex++ 连接方式（当前控制假设网关模式）以及官方账号 keyring 行为以实际环境为准。

---

## 16. 许可

MIT（见 [LICENSE](LICENSE)）。第三方工具/模型/技能不包含在本仓库内；使用时请遵守各自条款。

> 贡献/Issue 欢迎；请在提交前确保没有包含个人路径、账号、密钥、论文/项目私有数据或未授权第三方技能。
