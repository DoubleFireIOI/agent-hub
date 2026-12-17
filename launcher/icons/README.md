# AgentHub 启动器图标

预览：`preview.png`

## 方案

| 方案 | 文件 | 说明 |
|---|---|---|
| **A · 轨道（主推）** | `agenthub-orbit.svg` / `agenthub-orbit.ico` | A 字 + 倾斜轨道 + 金色节点；对应 AgentHub / Antigravity 的“A”和账号/中转切换的“轨道”。 |
| 发射星标 | `launch-star.svg` / `launch-star.ico` | 延续网页星标，蓝紫渐变底，品牌感更强。 |
| 发射箭头 | `launch-arrow.svg` / `launch-arrow.ico` | 向上箭头 + 轨道，强调“启动”动作。 |

主推 `A · 轨道` 已用于：

- 桌面快捷方式 `AgentHub 启动器` 的图标；
- Web 界面左上角品牌标、启动页标志和 favicon（`launcher/web/icon.svg`）。

## 文件

- `*.svg`：矢量源文件（1024×1024 viewBox）。
- `*-256/-128/-64/-48/-32/-24/-16.png`：各尺寸透明 PNG（大尺寸可从 SVG 重新导出）。
- `*.ico`：含 256/128/64/48/32/24/16 多尺寸的 Windows 图标。
- `preview.png`：三套方案在深色背景下的预览（大图 + 小尺寸）。

## 替换

1. 选一套 `.ico`，右键桌面 `AgentHub 启动器` → 属性 → 更改图标，选择该文件；或改快捷方式的 `IconLocation`。
2. 如需同步网页 favicon/品牌标，把对应 `.svg` 复制为 `launcher/web/icon.svg`（主推方案已是该文件）。
