# AgentHub 共享知识库

这是 Brain（Antigravity）与执行器（Codex / DSH）共用的长期记忆。位置：`<AgentHub-root>/shared/knowledge`。

## 文件与入口

| 文件 | 作用 | 何时读/改 |
|---|---|---|
| `INDEX.md` | 任务路由 + 核心事实入口 | 规划前先读，或 `kb_search` |
| `topics/*.md` | 主题笔记（默认由 `kb_add` 写入） | 按任务读取；可编辑/新增 |
| `projects.md` | 本机工作区/版本/文献位置（可选，默认不入库） | 找文件、确认版本时 |

## 用法

- Brain 用 `kb_search` / `kb_add`；Codex/DSH 可直接读文件，或由 Brain 把相关结论放进 `plan`/`instruction`。
- 新增：`kb_add({title, content, tags, path?})`，或直接创建 `topics/<name>.md`。
- 已存在同名文件时 `kb_add` 不覆盖，会生成 `-2`；修订请编辑原文件。
- 只记录可复用结论/路径/条件，不复制大文件，不写密钥、隐私、临时日志。
- `topics/`、`projects.md`、`*.local.md` 默认被 `.gitignore` 忽略，避免把私有研究内容提交到公共仓库；若要分享，请先脱敏并单独确认。

## 推荐条目格式

```markdown
# 标题

- 结论/事实：
- 依据/路径：
- 日期与适用版本：
- 已验证 / 待核实：
```
