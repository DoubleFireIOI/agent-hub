# AgentHub 工具与命令速查

> 实现与 `config.json` / `src/core.mjs` 对齐。工具名可能被 Antigravity 加上 MCP server 前缀；认后半段即可。

## MCP 工具（Antigravity 中的 Brain 调用）

### `bridge_delegate`
把“已经决定方向”的任务交给执行器（默认 Codex；可选 DSH）。

| 参数 | 类型 | 说明 |
|---|---|---|
| `instruction` | string，必填 | 给执行器的落地指令与验收标准 |
| `plan` | string | 大脑的方案/方向/约束，内联文本（不是文件路径） |
| `workspace` | string | 执行器的工作目录（绝对路径）；**强烈建议总是传**。省略时用 bridge 进程 cwd |
| `files` | string[] | 用户提供的文件/目录：单文件复制到 run 的 `inputs/`；目录作为额外可访问目录（不复制）。绝对路径优先，相对路径按 workspace 解析 |
| `executor` | `"auto"` / `"codex"` / `"dsh"` | 默认 `codex`；`dsh` 需已安装/启用；`auto` 用配置默认执行器 |
| `model` | string | 可选覆盖模型；通常不传，让配置自动解析 |
| `resume` | string | 上一轮 `run_id`；续作同一后端会话（Codex thread / DSH session） |
| `background` | boolean | `true` 立即返回 run_id；`false` 时最多同步等待约 120s，未完成则返回 `[AGENT_BRIDGE_STARTED]`（任务继续在后台运行，不要重新启动） |
| `timeout_seconds` | integer | 可选，默认配置 3600（执行器超时，不是 MCP 等待） |
| `permission` | `"workspace-write"` / `"danger-full-access"` | 默认 `workspace-write` |

返回文本块以标记开头：
- `[AGENT_BRIDGE_RESULT]`：完成；含 summary、最终消息、run_id、session_id、result_path。
- `[AGENT_BRIDGE_PAUSED]`：**停止**；含暂停原因/模型/run_id 与恢复方式。不要重试、不要换模型。
- `[AGENT_BRIDGE_FAILED]`：失败（如超时、参数错误）；不要自动重试，报告用户。
- `[AGENT_BRIDGE_STARTED]`：`background:true`，或同步等待到 120s 仍未完成；含 run_id 与当前 progress。**记录 run_id、告知用户并结束本轮，不要循环调用 `bridge_wait`/`bridge_status`**（每次调用都是一次新的 Brain 模型推理，会持续消耗 Antigravity 额度）；用户之后要求看结果时再查一次，不要重新派发。

### `bridge_status`
- `{}`：显示暂停状态、最近观测到的大脑模型、最近 runs（running 的 run 会带 progress 摘要）。用于用户询问状态/进度或委派前后确认，**不要循环轮询**。
- `{run_id}`：显示单个 run 的状态/摘要/错误；running 时带 `progress`（最近的命令/消息/事件文件大小与修改时间）。同样按需调用，不要循环轮询。

### `bridge_wait`
- `{run_id, timeout_seconds?}`：等待后台 run 到终态（completed/paused/failed）并返回对应标记。`timeout_seconds` **默认 90、最大 120**（Antigravity MCP 客户端约 180s 超时；不要传更大值）；超时会返回 running 状态与 progress。**不要循环再等**：向用户报告 run_id/状态并结束本轮，待用户要求时再查询一次；不要重复启动任务。仅当用户明确要求“等它完成/查看结果”时使用。

### Stop hook 自动唤醒（`stop_wait`）

- Brain 以 `background:true` 结束本轮后，`Stop` hook 会根据 `PreToolUse` 记录的会话标记，在本地等待该会话启动的后台 run（不调用任何模型，不消耗大脑额度）。
- run 结束（completed / paused / failed）后，Stop hook 返回 `{"decision":"continue","reason":"..."}`，Antigravity 只再调用一次 Brain 来验收/汇报；之后正常停止，不循环。
- 配置（`config.json`）：`stop_wait.enabled`（默认 `true`）、`stop_wait.max_seconds`（默认 `3600`）、`stop_wait.poll_ms`（默认 `1000`）；Stop hook 超时由 setup 自动设为 `max_seconds + 120` 秒。
- 禁用、超时（超过 `max_seconds`）、用户取消或 hook 被中断时 fail-open：Brain 正常停止，后台 run 继续；用户之后手动查看/询问即可。等待期间 Antigravity 该轮会保持“运行中”，不要关闭窗口或取消。
- 若 run 的 `worker_pid` 已不在（worker 崩溃/MCP 重启），Stop hook 会把它标记为 `failed / interrupted` 并立即 `continue` 唤醒 Brain 报告；MCP 启动时也会清理上一进程遗留的 running 记录；可用 `bridge_delegate({resume:"<run_id>", ...})` 续跑。
- 若 Brain 在后台 run 运行期间报错暂停（例如 NEON High EOF/quota），Stop hook 不再丢弃完成标记：保留 `needsNotify` 标记；pause 清除后的下一次 `PreInvocation` 会把已完成/失败的 run 结果注入系统消息（Stop hook 也会在下一个 Stop 通知），不会出现“Codex 已完成但 Brain 没收到信号”。期间 Antigravity 的自动重试只会被 PreInvocation 终止，不会清除标记。
- 当前按“会话 + 启动时间窗口”匹配 run；多会话同时委派时可能等待到同一时间窗口内的其他 run，建议同一时间只跑一个长任务。

### `kb_search`
- `{query, limit?}`：在 `shared/knowledge` 的 `.md/.txt` 中检索；空 query 列出文件。

### `kb_add`
- `{title, content, tags?, path?}`：写入 `shared/knowledge`；`path` 相对 knowledge，`.md`，缺省为 `topics/<slug>.md`；同名文件不覆盖，会生成 `-2`。

## 命令行

入口：`bin/agent-bridge.cmd`（Windows）或 `bin/agent-bridge`（POSIX）。默认未加入 PATH。

```
agent-bridge status [--json]
agent-bridge delegate --instruction "..." [--plan "..."] [--workspace DIR]
    [--executor auto|codex|dsh] [--model ID] [--files "a;b"]
    [--resume RUN_ID] [--background] [--timeout SEC]
    [--permission workspace-write|danger-full-access] [--json]
agent-bridge wait RUN_ID [--timeout SEC] [--json]
agent-bridge show RUN_ID [--json]
agent-bridge runs [--limit N]
agent-bridge pause --backend codex|dsh|brain|all [--model ID] [--reason TEXT] [--message TEXT]
agent-bridge resume [--backend codex|dsh|brain|all] [--model ID]
agent-bridge kb search QUERY [--limit N]
agent-bridge kb add --title TITLE (--content TEXT | --file FILE) [--tags a,b] [--path topics/x.md]
agent-bridge kb list
agent-bridge doctor [--json]
agent-bridge setup [--dry-run] [--skip-skills] [--skip-codex-agents] [--skip-plugin] [--skip-dsh]
agent-bridge gateway show [--json]
agent-bridge gateway set --url URL --model MODEL_ID [--wire-protocol openai|genai] [--api-key-env ENV] [--api-key KEY] [--display-name NAME]
agent-bridge gateway clear
```

退出码：`0` 完成/正常；`2` 暂停；`3` 失败。

## 暂停、恢复与续作（关键）

- 暂停状态文件：`<Hub>/state/quota.json`；用 `agent-bridge status` 查看。
- 触发：执行器返回额度/限流/认证/模型不可用/凭据缺失错误，或重试耗尽，bridge 立即写入暂停并返回 `[AGENT_BRIDGE_PAUSED]`。不会自动重试或切换模型。
- 恢复（只解除暂停，不重跑）：
  - 在 Antigravity 对话里输入 `/bridge-resume`（默认解除全部暂停）；或 `/bridge-resume codex` / `dsh` / `brain`。
  - 终端：`agent-bridge resume --backend codex|dsh|brain|all`。
- 续作：恢复后对 Brain 说“继续”，Brain 调用 `bridge_delegate({resume:"<上次 run_id>", instruction:"继续完成…"})`；或终端 `agent-bridge delegate --resume <run_id> --instruction "继续…"`。
- 大脑（Gemini 4 Carbon / NEON）额度/服务出错：Stop hook 写暂停；下一轮 PreInvocation 会直接终止并提示，不会循环。恢复同样用 `/bridge-resume` 或 `agent-bridge resume --backend brain`。

## 模型守卫与中转站

- 默认 `brain.enforce_model=true`、`brain.enforce_scope="bridge"`：只有调用 `bridge_*`/`kb_*` 工具时检查模型名；Carbon 和 NEON 会话都可以调用 `bridge_delegate`；其他不在 `model_pattern` 内的模型会被 `PreToolUse` 拒绝，普通对话不受影响。要强制所有对话都匹配，把 `enforce_scope` 设为 `"all"`。
- 中转站/网关模式：`~/.gemini/config/config.json` 的 `gateway` + `models`（`defaultModelId`、`list`、`tiers`）；`gateway set` 会收窄模型列表并把三个 tier 都钉到目标模型，改完**完全重启 Antigravity**。`gateway show` 展示打码后的配置与 `AGY_LLM_GATEWAY_*` 覆盖变量。
- 中转站模式下 `state/brain.json` 记录的是平台上报的模型 ID；要确认上游真实模型，看中转站请求日志/账单；Antigravity 只能保证它请求了配置的 model ID。

## 模型自动解析

- Codex：自动发现最新 `codex`（PATH / 配置 roots）；配置了 `gateway_models_url` 时从网关选最新 `gpt-<version>-astra`，否则用 `codex.model`/`model_fallbacks`；可显式锁定模型。
- DSH：默认 Bailian `deepseek-v4.1-flash-1214`；`auto_upgrade:true` 时从 Bailian `/models` 选最新匹配；失败回退 `fallback_models`；需安装 DSH 并配置凭据。
- 大脑：Antigravity UI 里手动选目标模型；`config.brain.model_pattern` 用于守卫/提示；`state/brain.json` 记录最近一次观测到的模型。`gemini-4-neon-high` 当前偶发 Google API EOF，会触发 `api_error` 暂停；`gemini-4-neon-medium` / `gemini-4-carbon-medium` 实测正常，反复暂停时切到 Medium。
- 生图/视频/音频工具失败（例如 `image failed to generate`、`gemini-nano-banana-3` 返回 503/No capacity）不是 Brain 模型故障；Stop hook 会忽略这类错误，不会暂停 AgentHub。

## 共享资产

- 技能：`<Hub>/shared/skills`，setup 会链接到 `~/.agents/skills`、`~/.codex/skills`、`~/.gemini/config/skills`、`~/.gemini/antigravity/skills`。仓库只自带 `agent-bridge` 与 `shared-knowledge` 两个自研技能；第三方技能由用户自行安装。
- 知识库：`<Hub>/shared/knowledge`（先读 `INDEX.md`）；`topics/`、`projects.md` 默认不入库。
- 用户文件：项目 workspace；`shared/inbox`；或 `files[]`。
- 运行记录：`state/runs/<run_id>/`（task.md、manifest.json、result.md、final.md、stdout/stderr）。
