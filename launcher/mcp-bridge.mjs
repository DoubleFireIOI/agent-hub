// AgentHub MCP / bridge status for the launcher web UI.
// Reads Antigravity's local language-server hub (GetMcpServerStates/GetAllPlugins)
// and AgentHub state files; no secrets are returned.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HOME = process.env.USERPROFILE || os.homedir();
const HUB_ROOT = path.resolve(__dirname, '..');
const AGY_ROOT = path.join(HOME, '.gemini', 'antigravity');
const DAEMON_DIR = path.join(AGY_ROOT, 'daemon');
const PLUGIN_DIR = path.join(HOME, '.gemini', 'config', 'plugins', 'agent-bridge');
const STATE_DIR = path.join(HUB_ROOT, 'state');
const RUNS_DIR = path.join(STATE_DIR, 'runs');
const PLUGIN_DISABLED_DIR = path.join(STATE_DIR, 'plugin-disabled', 'agent-bridge');
const CLI_PATH = path.join(HUB_ROOT, 'src', 'cli.mjs');
const EXPECTED_TOOLS = ['bridge_delegate', 'bridge_status', 'bridge_wait', 'kb_search', 'kb_add'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (err) { return err && err.code === 'EPERM'; }
}

function listHubs() {
  let names = [];
  try { names = fs.readdirSync(DAEMON_DIR).filter((n) => /^hub_.*\.json$/i.test(n)); } catch { return []; }
  const hubs = [];
  const bootMs = Date.now() - os.uptime() * 1000;
  for (const name of names) {
    const file = path.join(DAEMON_DIR, name);
    try {
      const st = fs.statSync(file);
      // Hub files survive reboots; a pre-boot hub cannot belong to the current
      // Antigravity process (its old PID may have been reused by another app).
      if (st.mtimeMs < bootMs - 2000) continue;
      const data = readJson(file, null);
      if (data && typeof data === 'object') hubs.push({ ...data, file, name, mtimeMs: st.mtimeMs });
    } catch {}
  }
  hubs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return hubs;
}

function findHub() {
  for (const h of listHubs()) {
    if (!pidAlive(h.pid)) continue;
    const httpPort = Number(h.httpPort);
    if (!Number.isFinite(httpPort) || httpPort <= 0) continue;
    return { ...h, address: `http://127.0.0.1:${httpPort}`, httpPort };
  }
  return null;
}

async function callRpc(method, body = {}, hub, timeoutMs = 8000) {
  const url = `${hub.address}/exa.language_server_pb.LanguageServerService/${method}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': hub.csrfToken || '' },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!res.ok || !json || json.code || json.error) {
    throw new Error(`LS RPC ${method} failed (HTTP ${res.status}): ${json?.message || json?.error || text.slice(0, 300)}`);
  }
  return json;
}

function normalizeStatus(raw) {
  const s = String(raw || '').toUpperCase();
  if (s.includes('READY')) return 'ready';
  if (s.includes('ERROR') || s.includes('FAILED')) return 'error';
  if (s.includes('CONNECT') || s.includes('START') || s.includes('PENDING')) return 'connecting';
  if (s.includes('DISABLED')) return 'disabled';
  return 'unknown';
}

function readPluginDisk() {
  const pluginJson = readJson(path.join(PLUGIN_DIR, 'plugin.json'), null);
  const disabledJson = !pluginJson ? readJson(path.join(PLUGIN_DISABLED_DIR, 'plugin.json'), null) : null;
  const installed = Boolean(pluginJson);
  const disabled = !installed && Boolean(disabledJson);
  const mcpConfig = readJson(path.join(PLUGIN_DIR, 'mcp_config.json'), null);
  let hooks = false;
  try { hooks = fs.statSync(path.join(PLUGIN_DIR, 'hooks.json')).size > 0; } catch {}
  let rules = false;
  try { rules = fs.statSync(path.join(PLUGIN_DIR, 'rules', 'AGENTS.md')).size > 0; } catch {}
  const bins = mcpConfig && mcpConfig.mcpServers ? Object.values(mcpConfig.mcpServers) : [];
  const command = bins[0] && Array.isArray(bins[0].args) && bins[0].args[0] ? bins[0].args[0] : '';
  const manifest = pluginJson || disabledJson;
  return {
    installed,
    enabled: installed,
    disabled,
    version: manifest && manifest.version ? String(manifest.version) : '',
    displayName: manifest && manifest.displayName ? String(manifest.displayName) : 'Agent Bridge',
    path: installed || disabled ? (installed ? PLUGIN_DIR : PLUGIN_DISABLED_DIR) : PLUGIN_DIR,
    disabledPath: PLUGIN_DISABLED_DIR,
    mcpConfigPath: path.join(PLUGIN_DIR, 'mcp_config.json'),
    mcpConfigExists: Boolean(mcpConfig),
    hooks,
    rules,
    command,
    commandExists: Boolean(command) && fs.existsSync(command),
    serverScript: path.join(HUB_ROOT, 'mcp', 'server.mjs'),
    serverScriptExists: fs.existsSync(path.join(HUB_ROOT, 'mcp', 'server.mjs')),
  };
}

function readRuns(limit = 8) {
  let dirs = [];
  try {
    dirs = fs.readdirSync(RUNS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const full = path.join(RUNS_DIR, d.name);
        let mtimeMs = 0;
        try { mtimeMs = fs.statSync(full).mtimeMs; } catch {}
        return { name: d.name, full, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, Math.max(limit * 2, limit));
  } catch { return []; }
  const runs = [];
  for (const d of dirs) {
    const m = readJson(path.join(d.full, 'manifest.json'), null);
    if (!m) continue;
    const summary = String((m.result && m.result.summary) || m.final_message_excerpt || m.error || '')
      .replace(/\r?\n+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);
    runs.push({
      run_id: String(m.run_id || d.name),
      status: String(m.status || 'unknown'),
      executor: String(m.executor || ''),
      model: String(m.model || ''),
      workspace: String(m.workspace || ''),
      created_at: String(m.created_at || ''),
      finished_at: String(m.finished_at || ''),
      duration_seconds: m.duration_seconds == null ? null : Number(m.duration_seconds),
      summary,
      error: String(m.error || ''),
    });
    if (runs.length >= limit) break;
  }
  runs.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return runs.slice(0, limit);
}

function readBridgeState() {
  const config = readJson(path.join(HUB_ROOT, 'config.json'), {}) || {};
  const quota = readJson(path.join(STATE_DIR, 'quota.json'), { paused: {} }) || { paused: {} };
  const brain = readJson(path.join(STATE_DIR, 'brain.json'), {}) || {};
  const paused = Object.entries(quota.paused || {}).map(([key, entry]) => ({
    key,
    backend: String((entry && entry.backend) || key.split(':')[0] || ''),
    model: String((entry && entry.model) || '*'),
    kind: String((entry && (entry.kind || entry.reason)) || 'paused'),
    reason: String((entry && entry.reason) || ''),
    message: String((entry && entry.message) || ''),
    at: String((entry && entry.at) || ''),
    run_id: entry && entry.run_id ? String(entry.run_id) : null,
    source: String((entry && entry.source) || ''),
  }));
  const guard = config.brain || {};
  const pattern = String(guard.model_pattern || 'carbon|neon');
  const lastModel = String(brain.last_model || '');
  let guardMatch = true;
  try { guardMatch = new RegExp(pattern, 'i').test(lastModel || pattern); } catch {}
  let skillsCount = 0;
  try {
    skillsCount = fs.readdirSync(path.join(HUB_ROOT, 'shared', 'skills'), { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.isSymbolicLink()).length;
  } catch {}
  return {
    paused,
    pausedCount: paused.length,
    brain: {
      lastModel,
      lastSeen: String(brain.last_seen || ''),
      lastEvent: String(brain.last_event || ''),
      conversationId: String(brain.conversation_id || ''),
      cwd: String(brain.cwd || ''),
      guardMatch,
    },
    guard: {
      modelPattern: pattern,
      enforceModel: Boolean(guard.enforce_model),
      enforceScope: String(guard.enforce_scope || 'bridge'),
      preferred: String(guard.preferred || ''),
    },
    executor: {
      default: String((config.executor && config.executor.default) || ''),
      onQuota: String((config.executor && config.executor.on_quota) || ''),
      fallbackOrder: Array.isArray(config.executor && config.executor.fallback_order) ? config.executor.fallback_order : [],
      permission: String((config.executor && config.executor.permission) || ''),
    },
    runs: readRuns(6),
    shared: {
      skillsCount,
      knowledgeIndex: fs.existsSync(path.join(HUB_ROOT, 'shared', 'knowledge', 'INDEX.md')),
    },
  };
}

async function readLiveMcp(plugin) {
  const hub = findHub();
  if (!hub) {
    return {
      antigravity: { running: false, hubFound: false, hubPid: null },
      mcp: {
        state: plugin.installed ? 'offline' : (plugin.disabled ? 'disabled' : 'not_installed'),
        rawStatus: '',
        serverName: 'agent-bridge_agent-bridge',
        error: '',
        tools: [],
        pluginInAntigravity: false,
        pluginDisabled: false,
      },
      hubError: '',
    };
  }
  let states = [];
  let statesErr = '';
  let plugins = [];
  try {
    const j = await callRpc('GetMcpServerStates', {}, hub, 8000);
    states = j.states || j.response?.states || [];
    if (!Array.isArray(states)) states = [];
  } catch (err) {
    statesErr = err.message || String(err);
  }
  try {
    const j = await callRpc('GetAllPlugins', {}, hub, 8000);
    const raw = j.plugins || j.response?.plugins || [];
    plugins = Array.isArray(raw) ? raw : [];
  } catch {}
  const st = states.find((x) => {
    const spec = x.spec || {};
    return /agent-bridge/i.test(String(spec.serverName || '')) || /agent-bridge/i.test(String(spec.originalServerName || '')) || /agent-bridge/i.test(String(spec.pluginName || ''));
  });
  const loadedPlugin = plugins.find((p) => /agent-bridge/i.test(String(p.name || '')) || /agent-bridge/i.test(String(p.dir || '')));
  let state = 'not_found';
  let error = statesErr;
  let rawStatus = '';
  let tools = [];
  let serverName = 'agent-bridge_agent-bridge';
  if (st) {
    rawStatus = String(st.status || '');
    serverName = String((st.spec && st.spec.serverName) || serverName);
    state = normalizeStatus(rawStatus);
    error = String(st.error || '');
    tools = (Array.isArray(st.tools) ? st.tools : []).map((t) => String((t && t.name) || t || '')).filter(Boolean);
    if (state === 'unknown') state = 'error';
  } else if (!statesErr) {
    state = loadedPlugin ? 'not_found' : 'not_loaded';
  } else {
    state = 'error';
  }
  if (!plugin.installed) {
    if (plugin.disabled && !['ready', 'error', 'connecting'].includes(state)) state = 'disabled';
    else if (!plugin.disabled) state = 'not_installed';
  }
  return {
    antigravity: { running: true, hubFound: true, hubPid: hub.pid || null },
    mcp: {
      state,
      rawStatus,
      serverName,
      error,
      tools: tools.length ? tools : (state === 'ready' ? EXPECTED_TOOLS : []),
      pluginInAntigravity: Boolean(loadedPlugin),
      pluginDisabled: Boolean(loadedPlugin && loadedPlugin.disabled),
    },
    hubError: statesErr,
  };
}

export async function getMcpStatus() {
  const plugin = readPluginDisk();
  const bridge = readBridgeState();
  const live = await readLiveMcp(plugin);
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    antigravity: live.antigravity,
    plugin,
    mcp: live.mcp,
    bridge,
    expectedTools: EXPECTED_TOOLS,
  };
}

export async function refreshMcp({ expect = '' } = {}) {
  const active = readAllRunningRuns();
  if (active.length) {
    throw new Error(`有运行中的桥接任务（${active.map((r) => r.run_id).join(', ')}），请等它完成后再重新连接 MCP；重启 MCP 会中断正在运行的 Codex。`);
  }
  const hub = findHub();
  if (!hub) throw new Error('Antigravity 未运行，无法重新连接 MCP。');
  await callRpc('RefreshMcpServers', {}, hub, 20000);
  let result = null;
  for (let i = 0; i < 12; i++) {
    await sleep(500);
    result = await getMcpStatus();
    const st = result.mcp.state;
    if (expect === 'disabled') {
      if (['disabled', 'not_loaded', 'not_found', 'not_installed'].includes(st)) break;
    } else if (expect === 'ready') {
      if (st === 'ready' || st === 'error') break;
    } else if (['ready', 'error', 'disabled', 'not_loaded', 'not_found', 'not_installed'].includes(st)) {
      break;
    }
  }
  return result || await getMcpStatus();
}

function readAllRunningRuns() {
  let names = [];
  try { names = fs.readdirSync(RUNS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; }
  const running = [];
  for (const name of names) {
    const m = readJson(path.join(RUNS_DIR, name, 'manifest.json'), null);
    if (m && (m.status === 'running' || m.status === 'queued')) {
      running.push({ run_id: String(m.run_id || name), status: String(m.status), model: String(m.model || '') });
    }
  }
  return running;
}

function moveDir(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      fs.cpSync(from, to, { recursive: true, force: true });
      fs.rmSync(from, { recursive: true, force: true });
      return;
    }
    throw err;
  }
}

export async function setMcpEnabled(enabled) {
  const want = Boolean(enabled);
  const current = readPluginDisk();
  let changed = false;
  if (want) {
    if (!current.installed) {
      if (!fs.existsSync(path.join(PLUGIN_DISABLED_DIR, 'plugin.json'))) {
        throw new Error('找不到已停用的 AgentBridge 插件备份；请先点「同步插件」重新安装。');
      }
      if (fs.existsSync(PLUGIN_DIR)) {
        throw new Error('插件目录已存在但缺少 plugin.json，请先检查 ~/.gemini/config/plugins/agent-bridge。');
      }
      try {
        moveDir(PLUGIN_DISABLED_DIR, PLUGIN_DIR);
        changed = true;
      } catch (err) {
        throw new Error(`恢复 AgentBridge 插件失败：${err.message}`);
      }
    }
  } else {
    if (!current.installed) {
      if (!current.disabled) throw new Error('AgentBridge 插件未安装，无需关闭。');
    } else {
      const active = readAllRunningRuns();
      if (active.length) {
        throw new Error(`还有运行中的任务（${active.map((r) => r.run_id).join(', ')}），请等它们完成后再关闭 MCP。`);
      }
      try {
        if (fs.existsSync(PLUGIN_DISABLED_DIR)) fs.rmSync(PLUGIN_DISABLED_DIR, { recursive: true, force: true });
        moveDir(PLUGIN_DIR, PLUGIN_DISABLED_DIR);
        changed = true;
      } catch (err) {
        throw new Error(`停用 AgentBridge 插件失败（可能被 Antigravity 占用）：${err.message}`);
      }
    }
  }
  let refreshError = '';
  let status = null;
  try {
    status = await refreshMcp({ expect: want ? 'ready' : 'disabled' });
  } catch (err) {
    refreshError = err.message || String(err);
    status = await getMcpStatus();
  }
  const stale = !want && status && status.mcp && status.mcp.state === 'ready' && status.plugin && status.plugin.disabled;
  return { ok: true, enabled: want, changed, mcp: status, refreshError, needsRestart: Boolean(stale) };
}

function runCli(args, { timeoutMs = 120000, allowNonZero = false } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(process.execPath, [CLI_PATH, ...args], {
        cwd: HUB_ROOT,
        windowsHide: true,
        env: { ...process.env, AGENT_BRIDGE_HUB: HUB_ROOT },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(new Error('无法启动 AgentHub CLI：' + err.message));
      return;
    }
    let out = '';
    let err = '';
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill(); } catch {}
      reject(new Error('AgentHub CLI 执行超时。'));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error('无法启动 AgentHub CLI：' + e.message));
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const text = out.replace(/^\uFEFF/, '').trim();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      if (code !== 0 && !allowNonZero && !json) {
        reject(new Error((err || text || `AgentHub CLI 退出码 ${code}`).replace(/\s+/g, ' ').slice(0, 500)));
        return;
      }
      resolve({ code, text, err: err.trim(), json });
    });
  });
}

export async function syncPlugin() {
  const active = readAllRunningRuns();
  if (active.length) {
    throw new Error(`有运行中的桥接任务（${active.map((r) => r.run_id).join(', ')}），请等它完成后再同步插件；同步/重载插件会重启 MCP 并中断正在运行的 Codex。`);
  }
  const res = await runCli(['setup', '--json', '--skip-skills', '--skip-codex-agents', '--skip-dsh'], { timeoutMs: 180000 });
  const setup = res.json || { ok: true, actions: [res.text] };
  let mcp = null;
  let refreshError = '';
  try { mcp = await refreshMcp(); } catch (err) { refreshError = err.message || String(err); }
  return { ok: true, setup, mcp, refreshError };
}

export async function resumeBridge() {
  const res = await runCli(['resume', '--backend', 'all'], { timeoutMs: 30000 });
  const mcp = await getMcpStatus();
  return { ok: true, output: res.text, mcp };
}

export async function doctorBridge() {
  const res = await runCli(['doctor', '--json'], { timeoutMs: 120000, allowNonZero: true });
  if (!res.json) throw new Error(res.err || res.text || '桥接诊断没有返回 JSON。');
  return { ok: Boolean(res.json.ok), doctor: res.json };
}

export function getPluginDir() {
  return PLUGIN_DIR;
}
