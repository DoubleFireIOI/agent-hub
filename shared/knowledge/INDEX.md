# 共享知识库索引

> 规划任何领域任务前先读本文件（或用 `kb_search`），再按路由读取 1–2 个主题条目。知识库只放可复用的结论与指针，不复制大文件。

## 一、按任务路由

| 任务 | 先读 | 说明 |
|---|---|---|
| 规划/委派/验收 | `shared/skills/agent-bridge/SKILL.md` | 工具、超时、暂停/恢复、模型守卫 |
| 知识检索/沉淀 | `shared/skills/shared-knowledge/SKILL.md` | `kb_search`/`kb_add` 规则 |
| 代码/实验/文档任务 | 对应项目 `AGENTS.md`、README、交接文档 | 以工作区现有约定为准 |
| 领域知识 | `topics/*.md`（如已创建） | 用自己的主题填充 |

## 二、核心事实

- AgentHub 根目录由 `config.json` 决定（默认仓库根）；运行记录在 `state/runs/<run_id>/`。
- Brain：Antigravity 中选 Gemini 4 Carbon（或 `config.brain` 配置的模型）；调用 `bridge_*` 时模型名需匹配 `brain.model_pattern`。
- 执行器：默认 Codex（`config.codex`）；DSH 可选（`config.dsh.enabled=true` 并安装/配置）。
- 暂停策略：额度/限流/认证/模型不可用/缺凭据 → 暂停，不自动重试/切换；用户 `/bridge-resume` 或 `agent-bridge resume` 后继续。
- 用户文件：放 `workspace`，或 `files[]`（单文件复制到 run `inputs/`，目录作为额外可访问目录）。
- 私有研究笔记、项目版本、文献位置等放在 `projects.md` 与 `topics/`，默认不提交公共仓库。

## 三、添加主题

用 `kb_add` 或直接写 `topics/<topic>.md`，然后在本文件增加路由。保持每条有依据/路径/日期与“已验证/待核实”标记。
