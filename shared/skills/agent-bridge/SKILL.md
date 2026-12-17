---
name: agent-bridge
description: "在 Antigravity（Gemini 4 Carbon / NEON，Brain）中把执行工作委派给 Codex（默认）或 DeepSeek Harness（DSH）执行器：用 bridge_delegate/bridge_status/bridge_wait 规划、委派、等待与验收，按暂停规则停止/恢复，并用 kb_search/kb_add 读写共享知识。Use before delegating implementation, experiments, or file edits to an executor, or when handling a paused bridge run."
---

# AgentHub 委派工作流（agent-bridge）

本技能供 **Brain（Antigravity，Gemini 4 Carbon / NEON）** 使用。Brain 负责理解需求、查共享知识、定计划、写验收、核对证据并答复；执行器（Codex / DSH）在指定工作区实际读文件、改代码/稿件、运行命令与实验并回报。参数/CLI 以 `docs/tool-surface.md`、`config.json` 和工具说明为准；不要承诺未配置的功能（无流式输出、无自动回退、无自动重试、无自动恢复）。

## 0. 何时使用

- **用**：需要读/改项目文件、写代码或稿件、运行 MATLAB/Python/命令、做文献抽取或批量处理、需要独立执行上下文的长任务。
- **不用**：纯问答/解释、需求不清需要先向用户澄清、需要用户做决定、或 Brain 轻量读文件就能回答的问题。
- **不要**：把规划/反思/验收整体丢给执行器；一次委派只给一个可验收目标；不要递归委派。

## 1. 开工前

1. 读 `<Hub>/shared/knowledge/INDEX.md`（或 `kb_search`），再读相关主题与项目索引；知识库用法见 `shared-knowledge` 技能。
2. 明确：目标与交付物；工作区（绝对路径）；输入文件（绝对路径）；可写/只读范围；验收标准与验证命令；执行器/模型（默认 codex，不擅自换）。
3. 若用户说“继续”或之前暂停过：先用 `bridge_status({})` 查暂停状态；暂停未清除前不要硬派任务，按 §5 处理。
4. 用户文件放 `workspace` 或经 `files[]` 传入；不要把大文件全文贴进 `instruction`。

## 2. MCP 工具速查（工具名可能带 server 前缀，按后缀识别）

| 工具 | 参数 | 说明 |
|---|---|---|
| `bridge_delegate` | `instruction`（必填）；`plan`（内联文本）；`workspace`（**绝对项目目录**）；`files`（路径数组）；`executor`（`auto`/`codex`/`dsh`）；`model`（可选）；`resume`（上一轮 run_id）；`background`（默认 false）；`timeout_seconds`；`permission`（默认 `workspace-write`） | 委派任务。同步最多等约 **120s**：完成返回 `[AGENT_BRIDGE_RESULT]`，未完成返回 `[AGENT_BRIDGE_STARTED]` + run_id（任务继续，**不要重新派发，也不要本轮循环等待**）；`background:true` 立即返回 STARTED。预计 >2 分钟或时长不确定时优先用它。 |
| `bridge_status` | `{run_id?}` | 不传 run_id：暂停状态 + 最近 runs；传 run_id：状态/摘要/错误；running 时带 `progress`（最近命令/消息/事件文件）。 |
| `bridge_wait` | `{run_id, timeout_seconds?}` | 等待到终态或超时。**`timeout_seconds` 取 5–120，默认 90**；超时/仍在 running 不是失败，**不要循环再等**——报告 run_id 与状态并结束本轮，待用户要求时再查一次。终态返回 RESULT/PAUSED/FAILED。 |
| `kb_search` | `{query, limit?}` | 检索共享知识库全部 `.md/.txt`（空 query 列文件）。 |
| `kb_add` | `{title, content, tags?, path?}` | 写入共享知识；path 相对 `shared/knowledge`，仅 `.md`，默认 `topics/<slug>.md`；文件已存在时生成 `-2`，不覆盖。 |

- **`workspace` 必须显式传绝对路径**；它是执行器 cwd 和主要可写区域，不传会落到 bridge 进程 cwd。
- **`plan` 是内联文本**，不是文件路径；把计划直接放参数，或先在 workspace 写 `PLAN.md` 并在 plan/instruction 中引用。
- **`files`**：普通文件复制到本次 run 的 `inputs/`（只读输入副本）；目录作为额外可访问目录（不复制）。要修改的目标放 `workspace` 内；相对路径按 workspace 解析。
- **`executor`**：默认 codex；dsh 仅在用户明确要求时使用。`auto` 使用配置默认，不因暂停静默切换。
- **`resume`**：传上一轮 `run_id` 字符串；不能换执行器；上一轮没有 session 时需重新委派。
- **`permission`**：默认 workspace-write；`danger-full-access` 仅用户明确要求时用。

> **省 Brain 额度（重要）**：Codex 执行时，Brain 每调用一次 `bridge_wait` 或 `bridge_status`，都是一次新的 Brain（Carbon/NEON）推理（整段上下文重发），会持续消耗 Antigravity 额度。长任务请用 `background:true`，收到 `[AGENT_BRIDGE_STARTED]` 后结束本轮；不要每 2 分钟轮询。**Stop wait 默认开启**：结束本轮后，Stop hook 会在后台 run 结束时等待并自动以 `continue` 唤醒你一次（带结果摘要）；收到自动唤醒后直接验收/汇报，不要重新派发。若 Stop wait 被禁用/超时/用户取消，则按用户询问再查一次。只有用户明确要求“等它跑完/查看结果/看进度”时，才调用 `bridge_wait`（单次最多 120s）；若仍在运行，报告 run_id 并结束本轮。启动器「MCP · 桥接 → 最近委派」也可查看运行状态。

## 3. 标准流程（Plan → Delegate → Verify → Report）

1. **规划**：写清目标、已知事实/路径、可写范围、步骤、验收标准、风险/暂停点、交付格式。
2. **委派**：`bridge_delegate({instruction, plan, workspace, files, executor, ...})`；`instruction` 自包含，写清“不要做什么”和验收命令。
3. **读标记**：
   - `[AGENT_BRIDGE_RESULT]` → 验收（§4）。
   - `[AGENT_BRIDGE_PAUSED]` → **立即停止**，不重试/不换模型/执行器/不自动恢复；按 §5 报告。
   - `[AGENT_BRIDGE_FAILED]` → 读错误与 result/日志判因；不盲目重复同一调用。
   - `[AGENT_BRIDGE_STARTED]` → 记 run_id，告诉用户任务在后台运行、如何看进度（启动器「最近委派」或稍后询问），然后**结束本轮**；**不要循环调用 `bridge_wait`/`bridge_status`**。若 Stop wait 开启，后台 run 完成时 Stop hook 会自动注入唤醒消息；收到后按终态验收/汇报，不要重新派发。若没有自动唤醒（禁用/超时/取消），用户之后要求看结果时，再调用一次 `bridge_wait`（≤120s）或 `bridge_status`；仍在运行则报告 run_id 并再次结束本轮。
4. **验收**：核对产物文件、diff、测试/命令输出、是否越界；不要照抄执行器结论。
5. **收尾**：可复用结论用 `kb_add` 沉淀；报告完成项、证据、未完成/风险、run_id（如有暂停）。

## 4. 计划模板（传给 `plan`）

```markdown
# 任务计划：<标题>
## 目标（可验收）
## 背景与已知事实（知识库/文档路径；待核实项）
## 工作区与文件（workspace 绝对路径；输入；输出/修改；禁止改动）
## 执行步骤（读什么→做什么→如何自检）
## 验收标准（产物/命令/预期；不越界）
## 约束与暂停点（配额/鉴权/模型不可用立即停；不虚构；需用户决策先问）
## 交付与报告格式（改动文件；关键输出；未完成/风险；大段日志写文件）
```

## 5. 暂停与恢复

**触发类别**：`quota`、`rate_limit`、`auth`、`model_unavailable`、`missing_credential`、`repeated_error` 会暂停；不做自动重试；transient 最多按 `executor.max_retries` 重试；超时不应循环重试。

收到 `[AGENT_BRIDGE_PAUSED]`：

1. 立即停止：不再调用 `bridge_delegate`，不重试、不换执行器/模型、不自动恢复。
2. 向用户报告：run_id、执行器/模型、暂停原因、已完成到哪一步、result_path/进度、如何恢复。
3. 用户恢复：在 Antigravity 输入 `/bridge-resume`（默认清全部；可 `/bridge-resume codex|dsh|brain`），或终端 `agent-bridge resume --backend codex|dsh|brain|all`。`resume` **只清暂停，不重跑**。
4. 用户确认继续后：`bridge_delegate({resume:"<run_id>", instruction:"继续完成…", ...})`；同一后端会话续作。若执行器拒绝续作，按错误提示新开 run。
5. 大脑自身报额度/服务错误：hook 会暂停并阻止下一轮；恢复方式同上，恢复后让 Agent 继续原任务。

## 6. 模型守卫与执行器

- 调用桥接工具时，当前模型名必须匹配 `config.brain.model_pattern`（默认 `carbon|neon`）；不匹配会被 `PreToolUse` 拒绝。被拒时请用户切到 Carbon 或 NEON 再试；普通对话不受影响。
- Codex 默认（GPT-6.3-Astra 等，由 `config.codex` 决定）；DSH 为兼容备选（由 `config.dsh` 决定，默认可能禁用）。模型自动解析/更新规则见 README。
- 切换模型/执行器必须用户明确同意；记录在计划与交付中。

## 7. CLI 与监控

```powershell
agent-bridge status
agent-bridge show <run_id>
agent-bridge delegate --instruction "..." --workspace "..." --executor codex
agent-bridge wait <run_id> --timeout 120
agent-bridge pause --backend codex
agent-bridge resume --backend codex
agent-bridge doctor
```

- 长任务用 `background:true`；收到 STARTED 后结束本轮，不要循环 `bridge_wait`/`bridge_status`（每次调用都是一次新的 Brain 推理，会消耗 Antigravity 额度）。用户之后要看结果时再查一次；`bridge_status` 的 `progress` 可看最近命令/消息。
- 运行记录在 `state/runs/<run_id>/`（task.md、manifest.json、result.md、final.md、stdout/stderr）；工作区文件也是进度证据。
- Antigravity MCP 客户端约 180s 超时，因此 bridge 把单次等待限制在 120s；不要传更大的 `bridge_wait` 超时。

## 8. 安全与边界

只改授权范围；不改用户配置/共享技能/Hub 配置；不输出密钥；不虚构文献、数据、证明；仿真不写成证明；未获全文的文献如实标注；大段日志写文件。
