# Antigravity plugin source

This directory contains the static parts of the AgentHub Antigravity plugin:

- `plugin.json` — plugin manifest
- `rules/AGENTS.md` — always-on Brain orchestration rule
- `mcp_config.json` / `hooks.json` — **generated at install time** by `agent-bridge setup`, because they need this machine's Node executable and AgentHub root path. They are intentionally not tracked.

`agent-bridge setup`:

1. builds the generated JSON files from `src/plugin.mjs`;
2. installs the plugin as a **real directory** at `~/.gemini/config/plugins/agent-bridge` (Antigravity's scanner skips junction/symlink directories);
3. keeps the installed copy in sync on later runs;
4. links `shared/skills` into Antigravity's global skills dir and adds a `skills.json` entry for any junctioned external skill catalogs.

Do not copy this directory directly into `~/.gemini/config/plugins`; run `agent-bridge setup` instead (or regenerate `mcp_config.json`/`hooks.json` with your absolute paths).
