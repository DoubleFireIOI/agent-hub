// Agent Bridge MCP server (stdio, newline-delimited JSON-RPC 2.0).
// Spawned by Antigravity via the agent-bridge plugin's mcp_config.json.
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, appendLog, redactSecrets, shortText, nowIso } from '../src/util.mjs';
import {
  delegate, getStatus, getRun, waitForRun, formatResult, formatStatus, makeLogger,
  kbSearch, kbAdd, formatKbSearch,
} from '../src/core.mjs';

const SERVER_NAME = 'agent-bridge';
const SERVER_VERSION = '1.0.0';
const TOOL_NAMES = ['bridge_delegate', 'bridge_status', 'bridge_wait', 'kb_search', 'kb_add'];
// Antigravity's MCP client times out a tool call after ~180s. Keep every
// blocking MCP wait comfortably below that; return "still running" and let
// Carbon poll again instead of surfacing a client-side timeout error.
const MCP_WAIT_DEFAULT_SECONDS = 90;
const MCP_WAIT_MAX_SECONDS = 120;
const MCP_SYNC_WAIT_SECONDS = 120;

let config;
let log;
try {
  config = loadConfig();
  log = (msg) => appendLog(path.join(config._paths.logs, 'mcp.log'), `[${nowIso()}] ${redactSecrets(String(msg))}`);
} catch (err) {
  process.stderr.write(`agent-bridge MCP failed to load config: ${err.message}\n`);
  process.exit(1);
}

function write(obj) {
  try {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  } catch (err) {
    log(`write failed: ${err.message}`);
  }
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (err) { return err && err.code === 'EPERM'; }
}

// Runs are executed in-process by the MCP server. When Antigravity restarts
// the MCP server (plugin sync, plugin reload, crash), any previous running
// manifest is orphaned; mark it failed so Stop hooks/runs lists do not wait
// forever on a worker that no longer exists.
function reconcileOrphanedRuns() {
  const runsDir = config._paths.runs;
  let names = [];
  try { names = fs.readdirSync(runsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return; }
  for (const name of names) {
    const file = path.join(runsDir, name, 'manifest.json');
    let m = null;
    try { m = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { continue; }
    if (!m || !['running', 'queued'].includes(m.status)) continue;
    const wp = Number(m.worker_pid) || 0;
    // Leave runs owned by another live process (e.g. a CLI background worker).
    if (wp && wp !== process.pid && pidAlive(wp)) continue;
    try { fs.copyFileSync(file, path.join(runsDir, name, 'manifest.running-backup.json')); } catch {}
    const now = nowIso();
    m.status = 'failed';
    m.finished_at = now;
    m.updated_at = now;
    m.error = `interrupted: MCP server restarted at ${now} while this run was executing; the worker (pid ${wp || 'unknown'}) is gone. Resume with bridge_delegate({resume:"${m.run_id}", ...}) if you want to continue.`;
    m.result = { status: 'failed', kind: 'interrupted', paused: false, summary: '运行被中断（MCP 重启，worker 已不在）', error: m.error, pause: null };
    try {
      fs.writeFileSync(file, `${JSON.stringify(m, null, 2)}\n`, 'utf8');
      log(`reconciled orphaned run ${m.run_id} (worker_pid=${wp || '?'}) -> failed`);
    } catch (err) {
      log(`reconcile failed for ${m.run_id}: ${err.message}`);
    }
  }
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], isError };
}

const TOOLS = [
  {
    name: 'bridge_delegate',
    description: [
      'Delegate an implementation/experiment/writing task to an execution agent (Codex GPT-6.3-Astra by default, or DeepSeek Harness/DSH).',
      'Use this after you (the planning brain) have decided the plan. It creates a run in the shared AgentHub, runs the executor in the given workspace,',
      'and returns the executor final message. For tasks likely to take more than ~2 minutes (or of uncertain duration), set background=true immediately: it returns [AGENT_BRIDGE_STARTED] with a run_id; report the run_id to the user and END YOUR TURN.',
      'Do NOT poll bridge_wait/bridge_status in a loop: every Antigravity tool call is a new brain model turn and burns Carbon quota while Codex is working. A synchronous call waits at most ~120s; if it returns [AGENT_BRIDGE_STARTED], never re-launch it and do not loop bridge_wait; report the run_id and end the turn. Later, when the user asks for the result, call bridge_wait or bridge_status once.',
      'If the result is [AGENT_BRIDGE_PAUSED], STOP: do not retry or switch models; report to the user.',
      'For follow-up work, pass resume=<previous run_id> to continue the same executor session.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        instruction: { type: 'string', description: 'Clear execution task/acceptance criteria for the executor. Required.' },
        plan: { type: 'string', description: 'The brain plan/decision/context (inline text) to include in task.md.' },
        workspace: { type: 'string', description: 'Absolute path of the project directory the executor works in. Strongly recommended; defaults to bridge process cwd.' },
        files: { type: 'array', items: { type: 'string' }, description: 'Files/directories to share: files are copied into run inputs/, directories are added as extra accessible dirs. Absolute recommended; relative resolves against workspace.' },
        executor: { type: 'string', enum: ['auto', 'codex', 'dsh'], description: 'Execution backend. auto uses config default (codex). codex = GPT-6.3-Astra, dsh = DeepSeek Harness.' },
        model: { type: 'string', description: 'Optional model override; normally omit and let config auto-resolve.' },
        resume: { type: 'string', description: 'Previous run_id to continue in the same backend session.' },
        background: { type: 'boolean', description: 'If true, return immediately with a run_id. Recommended for long tasks; report the run_id and end the turn instead of polling.' },
        timeout_seconds: { type: 'integer', minimum: 30, description: 'Execution timeout in seconds (default config, usually 3600).' },
        permission: { type: 'string', enum: ['workspace-write', 'danger-full-access'], description: 'Sandbox/permission mode for the executor (default workspace-write).' },
      },
      required: ['instruction'],
    },
  },
  {
    name: 'bridge_status',
    description: 'Check AgentHub pause state, last observed brain model, and recent runs. With run_id, return one run status. Use when the user asks for status/progress or to confirm pause state; do NOT call it in a polling loop (each call is a new Antigravity model turn and consumes Carbon quota). Never re-launch a task just because a wait timed out.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        run_id: { type: 'string', description: 'Optional run id to inspect.' },
      },
    },
  },
  {
    name: 'bridge_wait',
    description: 'Wait for a background run to finish (completed, paused, or failed) and return the result. Use only when the user explicitly asks to wait for or check the result (or when resuming a known run). Waits at most 120 seconds per call to stay below the MCP client timeout; if it returns still-running, report the run_id and END YOUR TURN - do NOT call bridge_wait or bridge_status again in a loop. Every call is a new Antigravity model turn and burns Carbon quota. Never start a duplicate run.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        run_id: { type: 'string', description: 'Run id returned by bridge_delegate(background=true).' },
        timeout_seconds: { type: 'integer', minimum: 5, maximum: 120, description: 'Max seconds to wait (default 90; capped at 120 to stay under Antigravity MCP timeout).' },
      },
      required: ['run_id'],
    },
  },
  {
    name: 'kb_search',
    description: 'Search the shared knowledge base (AgentHub/shared/knowledge). Read INDEX.md first; use this to find relevant prior notes before planning/executing.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: 'Keywords or question (Chinese/English). Empty query lists files.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Max results (default 8).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'kb_add',
    description: 'Add a durable note to the shared knowledge base (Markdown under AgentHub/shared/knowledge). Use for decisions, terminology, literature findings, experiment conclusions. Keep it concise and source-linked.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', description: 'Note title.' },
        content: { type: 'string', description: 'Markdown content.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags.' },
        path: { type: 'string', description: 'Optional relative path under shared/knowledge, e.g. topics/my-note.md.' },
      },
      required: ['title', 'content'],
    },
  },
];

function normalizeToolName(name) {
  let n = String(name || '');
  // Some clients prefix MCP tool names with server name.
  for (const prefix of ['mcp__agent-bridge__', 'agent-bridge_', 'agent_bridge_', 'agent-bridge.', 'agent_bridge.']) {
    if (n.startsWith(prefix)) n = n.slice(prefix.length);
  }
  return n;
}

async function callTool(rawName, args) {
  const name = normalizeToolName(rawName);
  const a = args && typeof args === 'object' ? args : {};
  log(`tools/call ${name} args=${shortText(JSON.stringify(a), 400)}`);
  if (name === 'bridge_delegate') {
    if (!a.instruction || !String(a.instruction).trim()) {
      return textResult(formatResult({ status: 'failed', kind: 'bad_args', error: 'instruction 不能为空', summary: '缺少 instruction', executor: '', model: '' }));
    }
    try {
      if (a.background) {
        const result = await delegate({ ...a, background: true }, { config, log });
        return textResult(formatResult(result));
      }
      // Start detached in-process, then wait at most 120s. If still running,
    // return STARTED so the brain (Carbon/NEON) can report the run and end its turn; the run
      // continues in the server. Do not encourage polling: each poll is a new
      // brain model turn and burns Antigravity quota.
      const started = await delegate({ ...a, background: true }, { config, log });
      if (started.status !== 'running') return textResult(formatResult(started));
      const waited = await waitForRun(config, started.run_id, { timeoutSeconds: MCP_SYNC_WAIT_SECONDS });
      if (waited.wait_timed_out) {
        const run = getRun(config, started.run_id);
        return textResult(formatResult({
          status: 'running',
          run_id: started.run_id,
          executor: started.executor,
          model: started.model,
          workspace: started.workspace,
          result_path: started.result_path,
          summary: `任务仍在后台运行（已等待 ${MCP_SYNC_WAIT_SECONDS}s）。不要把本轮继续用于轮询；请把 run_id 和当前状态告诉用户并结束本轮。之后用户要看结果时，再调用 bridge_wait/bridge_status 查询一次，或从启动器「最近委派」查看；不要重新启动任务。`,
          final_message: '',
          progress: run?.progress || null,
        }));
      }
      return textResult(formatResult(waited));
    } catch (err) {
      log(`delegate exception: ${err.stack || err.message}`);
      return textResult(formatResult({
        status: 'failed', kind: 'internal_error',
        error: `AgentHub 内部错误: ${shortText(err.message, 500)}`,
        summary: 'AgentHub 内部错误', executor: a.executor || '', model: a.model || '',
      }));
    }
  }
  if (name === 'bridge_status') {
    try {
      if (a.run_id) {
        const run = getRun(config, a.run_id);
        if (!run) return textResult(`[AGENT_BRIDGE_FAILED]\nstatus: failed\nkind: run_not_found\nerror: 找不到 run ${a.run_id}\n[/AGENT_BRIDGE_FAILED]`);
        const brief = {
          run_id: run.run_id, status: run.status, executor: run.executor, model: run.model,
          workspace: run.workspace, session_id: run.session_id || null,
          created_at: run.created_at, finished_at: run.finished_at || null,
          duration_seconds: run.duration_seconds || null,
          summary: run.result?.summary || run.final_message_excerpt || '',
          error: run.error || run.result?.error || '',
          kind: run.result?.kind || null,
          paused: run.status === 'paused',
          result_path: run.result_path,
          progress: run.progress || null,
          final_message: String(run.final_message || '').slice(0, 6000),
        };
        return textResult(`[AGENT_BRIDGE_STATUS]\n${JSON.stringify(brief, null, 2)}\n[/AGENT_BRIDGE_STATUS]`);
      }
      return textResult(formatStatus(getStatus(config)));
    } catch (err) {
      return textResult(`[AGENT_BRIDGE_FAILED]\nstatus: failed\nkind: internal_error\nerror: ${shortText(err.message, 500)}\n[/AGENT_BRIDGE_FAILED]`);
    }
  }
  if (name === 'bridge_wait') {
    if (!a.run_id) {
      return textResult(formatResult({ status: 'failed', kind: 'bad_args', error: 'run_id 不能为空', summary: '缺少 run_id', executor: '', model: '' }));
    }
    try {
      const waitSec = Math.max(5, Math.min(Number(a.timeout_seconds) || MCP_WAIT_DEFAULT_SECONDS, MCP_WAIT_MAX_SECONDS));
      const result = await waitForRun(config, a.run_id, { timeoutSeconds: waitSec });
      return textResult(formatResult(result));
    } catch (err) {
      return textResult(formatResult({ status: 'failed', kind: 'internal_error', error: shortText(err.message, 500), summary: '等待失败', executor: '', model: '' }));
    }
  }
  if (name === 'kb_search') {
    try {
      const res = kbSearch(config, a.query || '', { limit: a.limit || 8 });
      return textResult(formatKbSearch(res));
    } catch (err) {
      return textResult(`[AGENT_BRIDGE_FAILED]\nstatus: failed\nkind: kb_error\nerror: ${shortText(err.message, 500)}\n[/AGENT_BRIDGE_FAILED]`);
    }
  }
  if (name === 'kb_add') {
    try {
      const res = kbAdd(config, { title: a.title, content: a.content, tags: a.tags || [], path: a.path });
      return textResult(`[AGENT_BRIDGE_KB_ADDED]\npath: ${res.path}\nabs_path: ${res.abs_path}\ntitle: ${res.title}\n[/AGENT_BRIDGE_KB_ADDED]`);
    } catch (err) {
      return textResult(`[AGENT_BRIDGE_FAILED]\nstatus: failed\nkind: kb_error\nerror: ${shortText(err.message, 500)}\n[/AGENT_BRIDGE_FAILED]`);
    }
  }
  return textResult(`[AGENT_BRIDGE_FAILED]\nstatus: failed\nkind: unknown_tool\nerror: 未知工具 ${rawName}\n[/AGENT_BRIDGE_FAILED]`, true);
}

function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;
  if (method === 'initialize') {
    const protocolVersion = params?.protocolVersion || '2025-06-18';
    write({
      jsonrpc: '2.0', id,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, prompts: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    instructions: 'AgentHub: Carbon/NEON plans, Codex/DSH executes. Use bridge_delegate; stop on [AGENT_BRIDGE_PAUSED]; never auto-retry.',
      },
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled' || method === 'notifications/roots/list_changed') {
    return;
  }
  if (method === 'ping') {
    if (!isNotification) write({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    write({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (method === 'resources/list') {
    write({ jsonrpc: '2.0', id, result: { resources: [] } });
    return;
  }
  if (method === 'resources/templates/list') {
    write({ jsonrpc: '2.0', id, result: { resourceTemplates: [] } });
    return;
  }
  if (method === 'prompts/list') {
    write({ jsonrpc: '2.0', id, result: { prompts: [] } });
    return;
  }
  if (method === 'logging/setLevel') {
    if (!isNotification) write({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};
    callTool(name, args).then((result) => {
      if (!isNotification) write({ jsonrpc: '2.0', id, result });
    }).catch((err) => {
      log(`tool error: ${err.stack || err.message}`);
      if (!isNotification) write({ jsonrpc: '2.0', id, result: textResult(`[AGENT_BRIDGE_FAILED]\nstatus: failed\nkind: internal_error\nerror: ${shortText(err.message, 500)}\n[/AGENT_BRIDGE_FAILED]`) });
    });
    return;
  }
  if (!isNotification) {
    write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

  log(`MCP server starting (pid=${process.pid}, node=${process.version})`);
  reconcileOrphanedRuns();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
let buffer = '';
rl.on('line', (line) => {
  const t = line.trim();
  if (!t) return;
  // Tolerate accidental multi-line pretty JSON in tests.
  if (buffer) {
    buffer += `\n${t}`;
    try {
      const msg = JSON.parse(buffer);
      buffer = '';
      handleMessage(msg);
    } catch { /* wait for more */ }
    return;
  }
  try {
    const msg = JSON.parse(t);
    handleMessage(msg);
  } catch {
    if (t.startsWith('{')) {
      buffer = t;
    } else {
      log(`non-JSON input: ${shortText(t, 200)}`);
    }
  }
});
rl.on('close', () => {
  log('stdin closed; exiting');
  process.exit(0);
});
process.on('uncaughtException', (err) => {
  log(`uncaughtException: ${err.stack || err.message}`);
});
process.on('unhandledRejection', (err) => {
  log(`unhandledRejection: ${err?.stack || err}`);
});
