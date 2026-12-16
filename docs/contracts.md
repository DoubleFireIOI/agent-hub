# AgentHub internal contracts (v1)

This file is the interface contract between the bridge core and the executor backends.
Do not change signatures without updating the core.

## Paths

- Hub root: the repository checkout by default; override with `AGENT_BRIDGE_HUB`.
- Config: `<Hub>/config.json`; if missing, `<Hub>/config.example.json` is used as a fallback. Override with `AGENT_BRIDGE_CONFIG`.
- State dir: `<Hub>/state` (override `AGENT_BRIDGE_STATE_DIR`).
- Shared skills: `<Hub>/shared/skills`
- Shared knowledge: `<Hub>/shared/knowledge`
- Shared inbox: `<Hub>/shared/inbox`
- Run dirs: `state/runs/<runId>/`
- Node: built-ins only, ESM, no npm dependencies. Recommended Node 20+.

## Backend contract

Both `src/backends/codex.mjs` and `src/backends/dsh.mjs` export:

```js
export async function resolve<Name>({ config, env = process.env, log = () => {}, modelOverride = null, providerOverride = null } = {})
// -> { cli, version, model, provider?, source, warnings: string[], env? }

export async function run<Name>({
  prompt,             // full task text, read from stdin by the backend
  workspace,          // absolute directory; process cwd for the executor
  runDir,             // absolute existing directory for this run's logs/artifacts
  resumeSessionId,    // optional previous backend session/thread id
  model,              // optional model override; default resolved
  provider,           // DSH only, optional provider override
  permission,         // "workspace-write" | "danger-full-access"
  addDirs,            // absolute directories the executor may also use
  timeoutMs,
  config,
  log = () => {},
  onSpawn,            // optional callback(childProcess)
} = {})
```

Returns:

```js
{
  ok: boolean,
  exitCode: number | null,
  timedOut: boolean,
  sessionId: string | null,   // Codex thread_id / DSH session id, even on failure if known
  finalText: string,          // last assistant answer, "" if none
  errorText: string,          // stderr + explicit backend error messages (for classification)
  stdoutPath: string,         // raw stdout (JSONL) saved under runDir
  stderrPath: string,
  eventsPath: string,         // parsed/normalized JSONL if useful; may equal stdoutPath
  model: string,
  provider?: string,
  cli: string,
  version: string,
  usage: object | null,
  warnings: string[]
}
```

Rules:
- Never log or persist API keys/tokens.
- Write raw outputs under `runDir`; create dirs if needed. Codex streams stdout while running so `bridge_status` can show progress; DSH may write at completion.
- Backends do NOT decide pause/quota. They report raw failures; core classifies.
- Prompt is passed via stdin (`-`), so long Chinese task files are not placed on the Windows command line.
- For Codex: auto-discover the newest installed CLI (PATH / `%LOCALAPPDATA%` / configured roots); prefer `-c approval_policy="never"` and `-s workspace-write` plus `--add-dir`; `danger-full-access` uses `--dangerously-bypass-approvals-and-sandbox`. Gateway model discovery (`codex.gateway_models_url`) is optional; without it use `codex.model` / `model_fallbacks`. `codex.cli` may pin a binary. Codex++ (local gateway at `127.0.0.1:57321`) is one supported option, not a requirement.
- For Codex: parse JSONL events; `thread.started` -> session id; last `item.completed` with `item.type === "agent_message"` -> final text; `item.completed` with `item.type === "error"` -> warnings vs errorText; `turn.failed` -> error. Do not treat Codex config warnings as fatal.
- For DSH: spawn `dsh` headless with `--profile <profile> --json`; prompt on stdin via `-`; add `--permission-mode`, `--approval-policy never`, `--add-dir`, optional `--session-id`. Inject credential refs from `~/.dsh/.credentials.yaml` (`refs:` map) into the child env. DSH must be installed/configured; `dsh.enabled=false` by default in the example.
- DSH's profile `agent-executor` is installed by `agent-bridge setup` from `integrations/dsh/profile/`; it defines `bailian` and `codexplus` providers. Model changes use a `--patch` overlay in `runDir`.

## Classification (core)

`src/quota.mjs` classifies `{ backend, exitCode, errorText, finalText }` into:
`quota`, `rate_limit`, `auth`, `model_unavailable`, `missing_credential`, `transient`, `timeout`, `unknown`, `ok`.
Only quota / rate_limit / auth / model_unavailable / missing_credential / repeated_error trigger the pause state.
No auto-retry on quota/auth/model/credential. Transient may retry up to `executor.max_retries`.

## Timeouts and MCP client

Antigravity's MCP client times out a tool call after about 180 seconds. The MCP server therefore:
- caps `bridge_wait` at 120s (default 90),
- starts `bridge_delegate` in the background and waits at most 120s, returning `[AGENT_BRIDGE_STARTED]` if still running,
- exposes `progress` on running runs from the executor's event file.

Never re-dispatch a run just because a wait returned still-running or a client timeout occurred.

## Local verification commands

- Unit: `node --test`
- Health: `agent-bridge doctor`
- Live executor checks are environment-specific; use `agent-bridge delegate` with a small task in a temporary workspace.
