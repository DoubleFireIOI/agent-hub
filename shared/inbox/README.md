# 共享收件箱

把需要 Brain / Codex / DSH 共同查看的文件放到这里，或在 `bridge_delegate` 的 `files[]` 中直接传入路径。

- bridge 会把传入的单个文件复制到本次 run 的 `inputs/`（只读输入副本）；目录作为额外可访问目录（`--add-dir`）。
- 要修改的目标文件请放在项目 `workspace` 内，不要只放在收件箱。
- 不要把密钥、凭据、隐私信息放进这里。
