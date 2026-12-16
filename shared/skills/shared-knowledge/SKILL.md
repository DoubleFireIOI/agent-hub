---
name: shared-knowledge
description: "使用 AgentHub 共享知识库（<Hub>/shared/knowledge）进行检索与沉淀：规划前先读 INDEX.md 或用 kb_search，任务后把可复用结论用 kb_add 写回。Use before planning domain tasks and when recording durable findings."
---

# 共享知识库使用技能

共享知识库是 Brain（Antigravity）与执行器（Codex / DSH）的共同长期记忆，位于 `<Hub>/shared/knowledge`（`<Hub>` 为 AgentHub 根目录）。入口是 `INDEX.md`；工具是 `kb_search` / `kb_add`（由 agent-bridge MCP 提供），CLI 为 `agent-bridge kb search|add|list`。

## 1. 什么时候用

- 规划任何领域任务前：先读 `INDEX.md`，再按路由读 1–2 个主题条目；不确定关键词就用 `kb_search`。
- 任务结束后：把可复用的结论、口径、坑、文献定位用 `kb_add` 写回；临时日志、大段原文、未核实信息不要写入。
- 需要用户提供的文件时，不要把全文贴进知识库；在 workspace 或 `shared/inbox` 中引用路径。

## 2. 检索

1. 读 `<Hub>/shared/knowledge/INDEX.md`（任务路由 + 核心事实）。
2. 用 `kb_search({query, limit})` 或 CLI `kb search`；支持中文/英文、空 query 列文件。
3. 找到条目后打开对应 `.md` 文件核对上下文；引用时给路径与日期/条件，区分“已验证/待核实”。
4. `projects.md` 可记录工作区、版本、文献/Zotero 位置；如不存在可创建（默认只在本机，不要提交私有项目信息）。

## 3. 沉淀

- 用 `kb_add({title, content, tags, path?})`：`path` 相对 `shared/knowledge`，仅 `.md`；缺省 `topics/<slug>.md`。**目标文件已存在时不覆盖，会生成 `-2` 新文件**；修订旧条目请直接编辑原文件，避免重复。
- `kb_add` 成功时自动向 `INDEX.md` 追加链接（若存在）。
- 条目写法：标题 + 结论/事实 + 绝对路径指针 + 日期/条件 + 已验证/待核实；不复制大文件，不写凭据/密钥/临时日志。
- 适合沉淀：术语口径、版本红线、实验配置与结果摘要、文献结论与定位、工作流坑、跨任务决策。
- 不适合沉淀：一次性调试输出、大段原文/受版权保护全文、未核实的猜测、个人隐私。

## 4. 维护

- 定期检查 `INDEX.md` 是否有死链/过期结论；版本敏感结论标注日期与适用版本。
- 多版本/多投稿并存时，先确认目标版本，不要跨版本混用数字、公式编号、术语。
- 知识库是本地共享资产：默认不随代码仓库提交私有内容；`.gitignore` 已忽略 `topics/`、`projects.md` 等个人笔记。
- 自检：`kb_search` 能搜到新增内容；`INDEX.md` 有链接；文件路径可读；没有密钥/隐私。
