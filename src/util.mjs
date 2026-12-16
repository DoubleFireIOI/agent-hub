// Shared low-level helpers for AgentHub. Node built-ins only.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// The Hub is normally the repository checkout itself, so a clone anywhere works.
// Override with AGENT_BRIDGE_HUB for a separate data directory.
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_HUB = REPO_ROOT;

export function hubRoot() {
  return process.env.AGENT_BRIDGE_HUB || REPO_ROOT;
}

export function expandHome(value) {
  if (value === undefined || value === null) return value;
  const s = String(value);
  if (!s) return s;
  const home = process.env.AGENT_BRIDGE_HOME || os.homedir();
  if (s === '~') return home;
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(home, s.slice(2));
  if (s.startsWith('${HOME}')) return path.join(home, s.slice('${HOME}'.length).replace(/^[\\/]/, ''));
  if (s.startsWith('$HOME')) return path.join(home, s.slice('$HOME'.length).replace(/^[\\/]/, ''));
  return s;
}

export function loadConfig() {
  const configPath = process.env.AGENT_BRIDGE_CONFIG || path.join(hubRoot(), 'config.json');
  let configSource = configPath;
  if (!fs.existsSync(configSource)) {
    const example = path.join(path.dirname(configPath), 'config.example.json');
    if (fs.existsSync(example)) configSource = example;
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(configSource, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`Cannot read AgentHub config at ${configSource} (or config.example.json): ${err.message}`);
  }
  const root = process.env.AGENT_BRIDGE_HUB || expandHome(raw.hub_root) || path.dirname(configPath);
  const stateDir = process.env.AGENT_BRIDGE_STATE_DIR || path.join(root, 'state');
  const antigravity = {
    ...(raw.antigravity || {}),
    global_config_dir: expandHome(raw.antigravity?.global_config_dir || path.join(os.homedir(), '.gemini', 'config')),
  };
  const codex = {
    ...(raw.codex || {}),
    cli: expandHome(raw.codex?.cli),
    cli_search_roots: (Array.isArray(raw.codex?.cli_search_roots) ? raw.codex.cli_search_roots : []).map(expandHome),
    gateway_models_url: raw.codex?.gateway_models_url || '',
    codex_config: expandHome(raw.codex?.codex_config || path.join(os.homedir(), '.codex', 'config.toml')),
  };
  const dsh = {
    ...(raw.dsh || {}),
    cli: expandHome(raw.dsh?.cli),
    cli_candidates: Array.isArray(raw.dsh?.cli_candidates) ? raw.dsh.cli_candidates.map(expandHome) : undefined,
    credential_file: expandHome(raw.dsh?.credential_file || path.join(os.homedir(), '.dsh', '.credentials.yaml')),
  };
  const knowledge = {
    ...(raw.knowledge || {}),
    extra_search_paths: (Array.isArray(raw.knowledge?.extra_search_paths) ? raw.knowledge.extra_search_paths : []).map(expandHome),
  };
  const codexAgentsFile = expandHome(raw.codex_agents_file || path.join(os.homedir(), '.codex', 'AGENTS.md'));
  return {
    ...raw,
    antigravity,
    codex,
    dsh,
    knowledge,
    codex_agents_file: codexAgentsFile,
    _configPath: configPath,
    _configSource: configSource,
    _configIsExample: configSource !== configPath,
    _hub_root: root,
    _state_dir: stateDir,
    _paths: {
      hub: root,
      shared: path.join(root, 'shared'),
      skills: path.join(root, 'shared', 'skills'),
      knowledge: path.join(root, 'shared', 'knowledge'),
      inbox: path.join(root, 'shared', 'inbox'),
      state: stateDir,
      runs: path.join(stateDir, 'runs'),
      tmp: path.join(stateDir, 'tmp'),
      logs: path.join(root, 'logs'),
      backups: path.join(root, 'backups'),
      integrations: path.join(root, 'integrations'),
      plugin: path.join(root, 'integrations', 'antigravity'),
      bin: path.join(root, 'bin'),
    },
  };
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function nowIso() {
  return new Date().toISOString();
}

export function localStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function newRunId() {
  return `${localStamp()}-${crypto.randomBytes(3).toString('hex')}`;
}

export function newId(prefix = '') {
  return `${prefix}${crypto.randomBytes(4).toString('hex')}`;
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    // Windows can reject rename-over-existing if another process holds it briefly.
    try {
      fs.rmSync(file, { force: true });
      fs.renameSync(tmp, file);
    } catch (err2) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw err2;
    }
  }
}

export function redactSecrets(text) {
  let s = String(text ?? '');
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1<REDACTED>');
  s = s.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '<REDACTED>');
  s = s.replace(/\b(xox[baprs]-[A-Za-z0-9-]{8,})\b/g, '<REDACTED>');
  s = s.replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|experimental_bearer_token|authorization|secret|password)\s*[=:]\s*["']?)[^\s"',;}]+/gi, '$1<REDACTED>');
  return s;
}

export function shortText(text, max = 800) {
  const s = redactSecrets(String(text ?? '')).replace(/\r/g, '');
  return s.length > max ? `${s.slice(0, max)}… [truncated ${s.length - max} chars]` : s;
}

export function appendLog(file, message) {
  try {
    ensureDir(path.dirname(file));
    fs.appendFileSync(file, `[${nowIso()}] ${redactSecrets(message)}\n`, 'utf8');
  } catch {}
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isSymlinkOrJunction(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function safeRealpath(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

export function pathInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function readTailText(file, maxBytes = 262144) {
  try {
    const st = fs.statSync(file);
    const size = st.size;
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, start);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

export function readTailLines(file, maxBytes = 262144) {
  const text = readTailText(file, maxBytes);
  const lines = text.split(/\r?\n/).filter(Boolean);
  // If we started mid-line, drop the first line unless the whole file was read.
  let full = false;
  try { full = fs.statSync(file).size <= maxBytes; } catch {}
  if (!full && lines.length > 0) lines.shift();
  return lines;
}

export function readJsonLines(file) {
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try { out.push(JSON.parse(t)); } catch { out.push({ _raw: t }); }
  }
  return out;
}

export function withLock(lockPath, fn, { timeoutMs = 5000, staleMs = 30000 } = {}) {
  ensureDir(path.dirname(lockPath));
  const start = Date.now();
  let fd = null;
  while (true) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, `${process.pid} ${nowIso()}\n`);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          try { fs.rmSync(lockPath, { force: true }); } catch {}
          continue;
        }
      } catch {}
      if (Date.now() - start > timeoutMs) throw new Error(`Timed out acquiring lock ${lockPath}`);
      // Busy-wait briefly; state writes are tiny.
      const until = Date.now() + 25;
      while (Date.now() < until) {}
    }
  }
  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch {}
    try { fs.rmSync(lockPath, { force: true }); } catch {}
  }
}

export function hostname() {
  return os.hostname();
}

export function normalizeNewlines(s) {
  return String(s ?? '').replace(/\r\n?/g, '\n');
}

export function firstLine(s, max = 200) {
  const line = normalizeNewlines(s).split('\n').find((l) => l.trim());
  const t = (line || '').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

export function parseSemver(v) {
  const m = String(v || '').match(/(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!m) return [0, 0, 0, -1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? 0 : 1];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 4; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}
