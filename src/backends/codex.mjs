// Codex executor backend for AgentHub.
//
// Contract: docs/contracts.md (v1, "Backend contract").
// Exports: resolveCodex(), runCodex() plus pure helpers used by tests.
//
// Design notes (see docs/research/codex.md for the empirical findings):
//  - Never log / persist credentials. The gateway bearer token is read from
//    ~/.codex/config.toml only to query the local model list; it is never
//    returned, logged or written to runDir.
//  - Prompt always goes through stdin (`-`), never argv.
//  - Discovery prefers the newest semver CLI that can parse the current
//    ~/.codex config + model catalog (verified with `codex debug models`).
//  - If the selected CLI rejects `model_catalog_json` (older CLIs reject the
//    Codex++ catalog's `max`/`ultra`/`persistent` reasoning efforts and
//    `audio` input modality), runCodex retries once with a sanitized copy of
//    the catalog under runDir and `-c model_catalog_json=...`.
//  - Resume uses `codex exec resume <thread_id> ...` which does NOT accept
//    -C / -s / --add-dir; we spawn with cwd=workspace and pass
//    `-c sandbox_mode="workspace-write"` and, when needed,
//    `-c sandbox_workspace_write.writable_roots=[...]`.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HUB_ROOT = path.resolve(HERE, '..', '..');

const DEFAULT_MODEL_PATTERN = '^gpt-(\\d+(?:\\.\\d+)?)-astra$';
const DEFAULT_MODEL_FALLBACKS = ['gpt-6.3-astra', 'chatgpt/gpt-6.3-astra', 'gpt-6.2-astra'];
const DEFAULT_GATEWAY_TOKEN_KEY = 'experimental_bearer_token';
const DEFAULT_PERMISSION = 'workspace-write';
const DEFAULT_TIMEOUT_MS = 3600 * 1000;
const VERSION_PROBE_TIMEOUT_MS = 15 * 1000;
const CONFIG_PROBE_TIMEOUT_MS = 20 * 1000;
const GATEWAY_TIMEOUT_MS = 8 * 1000;
const KILL_GRACE_MS = 10 * 1000;

// Reasoning efforts accepted by codex-cli 0.136.0. The Codex++ catalog also
// lists `max`, `ultra`, `persistent`, which newer CLIs (0.178.0-alpha.5) know.
const SANITIZED_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
// Input modalities accepted by codex-cli 0.136.0 (`audio` is rejected).
const SANITIZED_MODALITIES = ['text', 'image'];

const ARTIFACT_NAMES = {
  stdout: 'codex.stdout.jsonl',
  stderr: 'codex.stderr.txt',
  lastMessage: 'codex.last-message.txt',
  sanitizedCatalog: 'codex.catalog.sanitized.json',
  attempt1Stdout: 'codex.attempt1.stdout.jsonl',
  attempt1Stderr: 'codex.attempt1.stderr.txt',
  attempt1LastMessage: 'codex.attempt1.last-message.txt',
};

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function isFile(p) {
  try {
    return !!p && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDirectory(p) {
  try {
    return !!p && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function mkdirp(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // Callers surface errors through the returned result / thrown errors.
  }
}

function dedupe(values) {
  const out = [];
  const seen = new Set();
  for (const v of values || []) {
    if (typeof v !== 'string') continue;
    const s = v.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function truncate(text, max = 600) {
  const s = String(text ?? '');
  return s.length <= max ? s : `${s.slice(0, max)}…`;
}

function firstLine(text, max = 400) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  return truncate(s.split(/\r?\n/).find((l) => l.trim()) || '', max);
}

function redact(text, secret) {
  const s = String(text ?? '');
  if (!secret) return s;
  return s.split(String(secret)).join('[redacted]');
}

function toAbsolute(p) {
  return path.resolve(String(p));
}

function normalizeWarningText(text) {
  return String(text ?? '').trim();
}

// ---------------------------------------------------------------------------
// Config / TOML helpers
// ---------------------------------------------------------------------------

function loadConfig({ config, env = process.env } = {}) {
  if (isObject(config)) return config;
  const cfgPath = env && env.AGENT_BRIDGE_CONFIG
    ? env.AGENT_BRIDGE_CONFIG
    : path.join(HUB_ROOT, 'config.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function codexOptions(config, env = process.env) {
  const c = isObject(config) && isObject(config.codex) ? config.codex : {};
  const userProfile = (env && (env.USERPROFILE || env.HOME)) || os.homedir();
  return {
    cli: typeof c.cli === 'string' && c.cli.trim() ? c.cli.trim() : 'auto',
    searchRoots: Array.isArray(c.cli_search_roots) ? c.cli_search_roots.filter((x) => typeof x === 'string' && x.trim()) : [],
    model: typeof c.model === 'string' && c.model.trim() ? c.model.trim() : 'auto',
    modelPattern: typeof c.model_pattern === 'string' && c.model_pattern ? c.model_pattern : DEFAULT_MODEL_PATTERN,
    modelFallbacks: Array.isArray(c.model_fallbacks) ? c.model_fallbacks.filter((x) => typeof x === 'string' && x.trim()) : DEFAULT_MODEL_FALLBACKS,
    gatewayModelsUrl: typeof c.gateway_models_url === 'string' ? c.gateway_models_url.trim() : '',
    codexConfigPath: typeof c.codex_config === 'string' && c.codex_config.trim()
      ? c.codex_config.trim()
      : path.join(userProfile, '.codex', 'config.toml'),
    gatewayTokenKey: typeof c.gateway_token_config_key === 'string' && c.gateway_token_config_key.trim()
      ? c.gateway_token_config_key.trim()
      : DEFAULT_GATEWAY_TOKEN_KEY,
  };
}

function stripTomlComment(line) {
  let out = '';
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      out += ch;
      if (quote === '"' && ch === '\\' && i + 1 < line.length) {
        out += line[++i];
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '#') break;
    out += ch;
  }
  return out;
}

// Minimal TOML scalar reader: enough for `token = "..."`, `base_url = '...'`,
// `model_catalog_json = '...'`. Arrays/tables are not needed by this backend.
function parseTomlScalar(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s[0] === '"') {
    let out = '';
    for (let i = 1; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length) {
        const next = s[++i];
        const escapes = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', b: '\b', f: '\f' };
        if (next === 'u' && i + 4 < s.length) {
          const hex = s.slice(i + 1, i + 5);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
            continue;
          }
        }
        out += escapes[next] ?? next;
        continue;
      }
      if (ch === '"') break;
      out += ch;
    }
    return out;
  }
  if (s[0] === "'") {
    const end = s.indexOf("'", 1);
    return end >= 0 ? s.slice(1, end) : s.slice(1);
  }
  return s;
}

function normalizeTomlKey(key) {
  return String(key ?? '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim();
}

// Returns { top: Map, sections: Map<name, Map> }. Nested tables are kept by
// their dotted name (e.g. "model_providers.custom").
export function parseCodexToml(text) {
  const top = new Map();
  const sections = new Map();
  let current = top;
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const header = line.match(/^\[\[?\s*(.+?)\s*\]\]?$/);
    if (header) {
      const name = normalizeTomlKey(header[1]);
      let map = sections.get(name);
      if (!map) {
        map = new Map();
        sections.set(name, map);
      }
      current = map;
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = normalizeTomlKey(line.slice(0, eq));
    if (!key) continue;
    current.set(key, parseTomlScalar(line.slice(eq + 1)));
  }
  return { top, sections };
}

// Reads the gateway bearer token from the Codex config TOML without ever
// exposing it. Prefers the `[model_providers.*]` section whose base_url
// matches the gateway URL (or the first provider section as fallback).
export function extractGatewayToken(tomlText, tokenKey = DEFAULT_GATEWAY_TOKEN_KEY, gatewayUrl = '') {
  const { top, sections } = parseCodexToml(tomlText);
  const key = tokenKey || DEFAULT_GATEWAY_TOKEN_KEY;
  const candidates = [];
  for (const [name, map] of sections) {
    if (map.has(key)) {
      candidates.push({
        section: name,
        token: map.get(key),
        baseUrl: map.get('base_url') || '',
      });
    }
  }
  if (top.has(key)) {
    candidates.push({ section: '', token: top.get(key), baseUrl: '' });
  }
  const valid = candidates.filter((c) => typeof c.token === 'string' && c.token.trim());
  if (!valid.length) return null;
  if (gatewayUrl) {
    try {
      const gw = new URL(gatewayUrl);
      const match = valid.find((c) => {
        if (!c.baseUrl) return false;
        try {
          const base = new URL(c.baseUrl);
          return base.host === gw.host;
        } catch {
          return c.baseUrl.includes(gw.host);
        }
      });
      if (match) return match.token.trim();
    } catch {
      // Invalid gateway URL: fall through to provider-preference order.
    }
  }
  const preferred = valid.find((c) => c.section.startsWith('model_providers.')) || valid[0];
  return preferred.token.trim();
}

// Derives `.../models` from the gateway provider's base_url when
// config.codex.gateway_models_url is not set. Returns '' when unavailable.
function deriveGatewayModelsUrl(tomlText, tokenKey = DEFAULT_GATEWAY_TOKEN_KEY) {
  const { sections } = parseCodexToml(tomlText);
  const providers = [];
  for (const [name, map] of sections) {
    if (!name.startsWith('model_providers.')) continue;
    const baseUrl = map.get('base_url');
    if (typeof baseUrl === 'string' && baseUrl.trim()) {
      providers.push({ hasToken: map.has(tokenKey), baseUrl: baseUrl.trim() });
    }
  }
  const chosen = providers.find((p) => p.hasToken) || providers[0];
  if (!chosen) return '';
  return `${chosen.baseUrl.replace(/\/+$/, '')}/models`;
}

const TOML_BARE_SAFE = /^[A-Za-z0-9_./\\:-]+$/;

// Formats a string as a TOML value for `-c key=value`. Prefers a literal
// string (single quotes, no escape processing) so Windows paths stay readable.
function tomlString(value) {
  const s = String(value);
  if (!s.includes("'") && !/[\u0000-\u001f\u007f]/.test(s)) return `'${s}'`;
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
}

// ---------------------------------------------------------------------------
// Semver helpers + CLI discovery
// ---------------------------------------------------------------------------

export function parseSemver(text) {
  if (text && typeof text === 'object' && 'major' in text) return text;
  const s = String(text ?? '');
  const m = s.match(/(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  };
}

export function compareSemver(a, b) {
  const pa = typeof a === 'string' || a === null || a === undefined ? parseSemver(a) : a;
  const pb = typeof b === 'string' || b === null || b === undefined ? parseSemver(b) : b;
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  const ra = pa.prerelease || [];
  const rb = pb.prerelease || [];
  if (!ra.length && !rb.length) return 0;
  if (!ra.length) return 1; // release > prerelease
  if (!rb.length) return -1;
  const len = Math.max(ra.length, rb.length);
  for (let i = 0; i < len; i++) {
    if (ra[i] === undefined) return -1;
    if (rb[i] === undefined) return 1;
    const x = String(ra[i]);
    const y = String(rb[i]);
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d) return d < 0 ? -1 : 1;
    } else if (xn !== yn) {
      return xn ? -1 : 1;
    } else {
      const c = x.localeCompare(y);
      if (c) return c < 0 ? -1 : 1;
    }
  }
  return 0;
}

// Pure selector: newest semver wins (mtime only breaks ties). Candidates
// without a parseable version are ignored.
export function selectNewestCli(candidates = []) {
  const valid = (candidates || []).filter((c) => c && c.cli && c.version && parseSemver(c.version));
  if (!valid.length) return null;
  return valid
    .slice()
    .sort((a, b) => compareSemver(b.version, a.version) || (Number(b.mtimeMs) || 0) - (Number(a.mtimeMs) || 0))[0];
}

function isCodexBinaryName(name) {
  const n = String(name || '').toLowerCase();
  if (process.platform === 'win32') return n === 'codex.exe';
  return n === 'codex' || n === 'codex.exe';
}

function defaultSearchRoots(env = process.env) {
  const roots = [];
  const localAppData = env && (env.LOCALAPPDATA || (env.USERPROFILE ? path.join(env.USERPROFILE, 'AppData', 'Local') : ''));
  if (localAppData) {
    roots.push(path.join(localAppData, 'OpenAI', 'Codex', 'bin'));
    roots.push(path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin'));
  }
  return roots;
}

function findCodexBinaries(root, maxDepth = 3) {
  const results = [];
  if (!root) return results;
  if (isFile(root)) {
    if (isCodexBinaryName(path.basename(root))) results.push(root);
    return results;
  }
  if (!isDirectory(root)) return results;
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) stack.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        if (isCodexBinaryName(entry.name)) results.push(full);
      }
    }
  }
  return results;
}

function envPathValue(env) {
  if (!env) return '';
  return env.PATH || env.Path || env.path || '';
}

function resolveExplicitCli(value, env = process.env) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const direct = path.resolve(raw);
  if (isFile(direct)) return direct;
  if (!raw.includes('/') && !raw.includes('\\')) {
    for (const dir of envPathValue(env).split(path.delimiter)) {
      if (!dir) continue;
      const candidate = path.join(dir, process.platform === 'win32' ? `${raw}.exe` : raw);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

// Lists candidate `codex` binaries from configured search roots (recursively,
// e.g. <root>/<hash>/codex.exe) and then from PATH. Results are deduplicated by
// absolute path and tagged with their source.
export function discoverCliCandidates({ config, env = process.env } = {}) {
  const opts = codexOptions(loadConfig({ config, env }), env);
  const roots = [...opts.searchRoots, ...defaultSearchRoots(env)];
  const seen = new Set();
  const candidates = [];
  const add = (cliPath, source) => {
    const abs = path.resolve(cliPath);
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key) || !isFile(abs)) return;
    seen.add(key);
    candidates.push({ cli: abs, source });
  };
  for (const root of roots) {
    for (const found of findCodexBinaries(root)) add(found, 'search-root');
  }
  for (const dir of envPathValue(env).split(path.delimiter)) {
    if (!dir) continue;
    const names = process.platform === 'win32' ? ['codex.exe'] : ['codex', 'codex.exe'];
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isFile(candidate)) add(candidate, 'path');
    }
  }
  return candidates;
}

// ---------------------------------------------------------------------------
// Low-level child process runner (stdin prompt, captured output, timeout,
// process-tree kill). Exported for unit tests.
// ---------------------------------------------------------------------------

function terminateProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore: the process may already be gone.
        }
      });
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore.
      }
    }
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // Ignore.
    }
  }
}

/**
 * Spawn `command` with `args`, optionally write `input` to stdin, capture
 * stdout/stderr, persist them to stdoutPath/stderrPath when given, and kill
 * the whole process tree on timeout.
 *
 * Resolves (never rejects) with:
 *   { exitCode, signal, stdout, stderr, timedOut, spawnError, spawnErrorCode,
 *     elapsedMs, stdoutPath, stderrPath }
 */
export function runChildProcess({
  command,
  args = [],
  cwd,
  env = process.env,
  input,
  timeoutMs = 0,
  onSpawn = null,
  stdoutPath = null,
  stderrPath = null,
  captureStdout = true,
  captureStderr = true,
  log = () => {},
} = {}) {
  return new Promise((resolve) => {
    const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;
    const startedAt = Date.now();
    let child = null;
    let settled = false;
    let timedOut = false;
    let spawnError = null;
    let spawnErrorCode = null;
    let timer = null;
    let hardTimer = null;
    const outChunks = [];
    const errChunks = [];
    const collectOut = captureStdout || !!stdoutPath;
    const collectErr = captureStderr || !!stderrPath;
    const fileErrors = [];
    let outFd = null;
    let errFd = null;
    // Stream to disk while running so bridge_status can show live progress.
    // The buffers are still kept for event parsing at the end.
    try {
      if (stdoutPath) { mkdirp(path.dirname(stdoutPath)); outFd = fs.openSync(stdoutPath, 'w'); }
    } catch (err) { fileErrors.push(`stdout: ${err.message}`); }
    try {
      if (stderrPath) { mkdirp(path.dirname(stderrPath)); errFd = fs.openSync(stderrPath, 'w'); }
    } catch (err) { fileErrors.push(`stderr: ${err.message}`); }

    const finish = (exitCode, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (hardTimer) clearTimeout(hardTimer);
      const elapsedMs = Date.now() - startedAt;
      const outBuf = Buffer.concat(outChunks);
      const errBuf = Buffer.concat(errChunks);
      try {
        if (outFd !== null) {
          fs.closeSync(outFd);
          outFd = null;
        } else if (stdoutPath) {
          mkdirp(path.dirname(stdoutPath));
          fs.writeFileSync(stdoutPath, outBuf);
        }
      } catch (err) {
        fileErrors.push(`stdout: ${err.message}`);
      }
      try {
        if (errFd !== null) {
          fs.closeSync(errFd);
          errFd = null;
        } else if (stderrPath) {
          mkdirp(path.dirname(stderrPath));
          fs.writeFileSync(stderrPath, errBuf);
        }
      } catch (err) {
        fileErrors.push(`stderr: ${err.message}`);
      }
      if (fileErrors.length) log(`[codex] failed to persist output files: ${fileErrors.join('; ')}`);
      resolve({
        exitCode: exitCode === undefined ? null : exitCode,
        signal: signal ?? null,
        stdout: captureStdout ? outBuf.toString('utf8') : '',
        stderr: captureStderr ? errBuf.toString('utf8') : '',
        timedOut,
        spawnError: spawnError ? spawnError.message || String(spawnError) : null,
        spawnErrorCode,
        elapsedMs,
        stdoutPath: stdoutPath || null,
        stderrPath: stderrPath || null,
      });
    };

    try {
      child = spawn(command, args, {
        cwd: cwd || undefined,
        env,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      spawnError = err;
      spawnErrorCode = err && err.code ? err.code : null;
      finish(null, null);
      return;
    }

    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (collectOut) outChunks.push(buf);
        if (outFd !== null) {
          try { fs.writeSync(outFd, buf); } catch (err) { fileErrors.push(`stdout stream: ${err.message}`); }
        }
      });
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (collectErr) errChunks.push(buf);
        if (errFd !== null) {
          try { fs.writeSync(errFd, buf); } catch (err) { fileErrors.push(`stderr stream: ${err.message}`); }
        }
      });
    }
    child.on('error', (err) => {
      if (!spawnError) {
        spawnError = err;
        spawnErrorCode = err && err.code ? err.code : null;
      }
      // A spawn failure (e.g. ENOENT) may not be followed by 'close'.
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));

    if (child.stdin) {
      child.stdin.on('error', () => {
        // EPIPE if the child exits before consuming stdin; the exit status is
        // reported through stdout/stderr/exitCode.
      });
      try {
        if (input !== undefined && input !== null) child.stdin.write(String(input));
        child.stdin.end();
      } catch {
        // Ignore stdin write failures; process result still reported.
      }
    }

    if (typeof onSpawn === 'function') {
      try {
        onSpawn(child);
      } catch (err) {
        log(`[codex] onSpawn callback threw: ${err && err.message ? err.message : String(err)}`);
      }
    }

    if (effectiveTimeout > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        log(`[codex] timeout after ${effectiveTimeout}ms; terminating process tree (pid ${child && child.pid})`);
        terminateProcessTree(child);
        // Safety net: if the tree kill somehow does not produce 'close'.
        hardTimer = setTimeout(() => finish(child ? child.exitCode : null, child ? child.signalCode : null), KILL_GRACE_MS);
      }, effectiveTimeout);
    }
  });
}

// ---------------------------------------------------------------------------
// CLI + model resolution
// ---------------------------------------------------------------------------

async function probeVersion(cli) {
  const res = await runChildProcess({
    command: cli,
    args: ['--version'],
    timeoutMs: VERSION_PROBE_TIMEOUT_MS,
    captureStdout: true,
    captureStderr: true,
  });
  if (res.spawnError || res.timedOut || res.exitCode !== 0) return null;
  const semver = parseSemver(`${res.stdout || ''}\n${res.stderr || ''}`);
  if (!semver) return null;
  const version = `${semver.major}.${semver.minor}.${semver.patch}${semver.prerelease.length ? `-${semver.prerelease.join('.')}` : ''}`;
  return { version, raw: `${res.stdout || ''}${res.stderr || ''}`.trim() };
}

// `codex debug models` loads config.toml + the configured model catalog and
// prints the resolved catalog; it makes no network/model call and is fast.
async function probeCatalog(cli) {
  return runChildProcess({
    command: cli,
    args: ['debug', 'models'],
    timeoutMs: CONFIG_PROBE_TIMEOUT_MS,
    captureStdout: false, // catalog JSON is several MB; discard it
    captureStderr: true,
  });
}

async function resolveCli({ config, env, log, warnings }) {
  const opts = codexOptions(config, env);
  let candidates = [];
  let explicit = false;
  if (opts.cli && opts.cli !== 'auto') {
    const found = resolveExplicitCli(opts.cli, env);
    if (found) {
      candidates = [{ cli: found, source: 'config' }];
      explicit = true;
    } else {
      warnings.push(`configured Codex CLI not found: ${opts.cli}; falling back to auto-discovery`);
    }
  }
  if (!candidates.length) candidates = discoverCliCandidates({ config, env });

  const probed = [];
  for (const cand of candidates) {
    const version = await probeVersion(cand.cli);
    if (version) probed.push({ ...cand, version: version.version, rawVersion: version.raw });
    else warnings.push(`skipping Codex CLI that failed the version probe: ${cand.cli}`);
  }
  if (!probed.length) {
    warnings.push('no usable Codex CLI found in configured search roots or PATH; falling back to `codex` on PATH');
    return { cli: 'codex', version: 'unknown', cliSource: 'fallback' };
  }
  probed.sort((a, b) => compareSemver(b.version, a.version) || String(a.cli).localeCompare(String(b.cli)));

  if (explicit) {
    const chosen = probed[0];
    const compat = await probeCatalog(chosen.cli);
    if (compat.spawnError) {
      warnings.push(`configured Codex CLI ${chosen.cli} failed to start during config probe: ${compat.spawnError}`);
    } else if (compat.timedOut) {
      warnings.push(`configured Codex CLI ${chosen.cli} timed out during config probe`);
    } else if (compat.exitCode !== 0) {
      if (isCatalogParseFailure(compat.stderr)) {
        warnings.push(`configured Codex CLI ${chosen.cli} (${chosen.version}) rejects the current model catalog; runCodex will retry with a sanitized catalog`);
      } else {
        warnings.push(`configured Codex CLI ${chosen.cli} (${chosen.version}) failed the config probe (exit ${compat.exitCode}): ${firstLine(compat.stderr)}`);
      }
    }
    log(`[codex] using configured CLI ${chosen.cli} (${chosen.version})`);
    return { cli: chosen.cli, version: chosen.version, cliSource: 'config' };
  }

  // Auto mode: pick the newest semver CLI that can load the current config
  // and model catalog. Newer-but-incompatible CLIs are skipped when an older
  // compatible CLI exists; if none pass, the newest is returned and runCodex's
  // sanitized-catalog fallback handles the catalog parse failure.
  const catalogFailures = [];
  for (const cand of probed) {
    const compat = await probeCatalog(cand.cli);
    if (!compat.spawnError && !compat.timedOut && compat.exitCode === 0) {
      if (cand !== probed[0]) {
        warnings.push(`selected Codex CLI ${cand.version} (${cand.cli}); newer CLI (${probed[0].version}) failed the config probe`);
      }
      log(`[codex] selected CLI ${cand.cli} (${cand.version}, source=${cand.source})`);
      return { cli: cand.cli, version: cand.version, cliSource: cand.source };
    }
    if (compat.timedOut) {
      warnings.push(`Codex CLI ${cand.version} (${cand.cli}) timed out during the config probe; skipping`);
      continue;
    }
    if (compat.spawnError) {
      warnings.push(`Codex CLI ${cand.version} (${cand.cli}) failed to start during the config probe: ${compat.spawnError}`);
      continue;
    }
    if (isCatalogParseFailure(compat.stderr)) {
      catalogFailures.push(cand);
      warnings.push(`Codex CLI ${cand.version} (${cand.cli}) cannot parse the configured model catalog; skipping for now`);
      continue;
    }
    if (/unrecognized subcommand|unknown subcommand|unexpected argument/i.test(compat.stderr || '')) {
      warnings.push(`Codex CLI ${cand.version} (${cand.cli}) does not support 'debug models'; assuming it is compatible`);
      log(`[codex] selected CLI ${cand.cli} (${cand.version}, source=${cand.source}; unverified)`);
      return { cli: cand.cli, version: cand.version, cliSource: cand.source };
    }
    warnings.push(`Codex CLI ${cand.version} (${cand.cli}) failed the config probe (exit ${compat.exitCode}): ${firstLine(compat.stderr)}`);
  }

  const fallback = catalogFailures[0] || probed[0];
  warnings.push(`no Codex CLI passed the config probe; using ${fallback.cli} (${fallback.version}); runCodex will retry with a sanitized catalog if needed`);
  log(`[codex] selected CLI ${fallback.cli} (${fallback.version}, source=${fallback.source}; config probe failed)`);
  return { cli: fallback.cli, version: fallback.version, cliSource: fallback.source };
}

export function normalizeModelIds(models) {
  const list = Array.isArray(models) ? models : [];
  const ids = [];
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) ids.push(item.trim());
    else if (isObject(item)) {
      const id = item.id || item.slug || item.name;
      if (typeof id === 'string' && id.trim()) ids.push(id.trim());
    }
  }
  return ids;
}

function compareDottedVersion(a, b) {
  const pa = String(a ?? '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b ?? '').split('.').map((x) => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length, 1);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Pure model selection.
 *  - override / explicit config model win.
 *  - else newest bare slug matching `pattern` (e.g. gpt-6.3-astra).
 *  - else newest prefixed slug whose last segment matches `pattern`
 *    (chatgpt/... preferred, then config.model_fallbacks order, then name).
 *  - else configured fallbacks (present-in-list first, then first fallback).
 */
export function selectModelFromList({
  models = [],
  pattern = DEFAULT_MODEL_PATTERN,
  fallbacks = [],
  configured = 'auto',
  override = null,
  defaultFallback = DEFAULT_MODEL_FALLBACKS[0],
} = {}) {
  const warnings = [];
  if (override) return { model: String(override), modelSource: 'override', warnings };
  if (configured && configured !== 'auto') return { model: String(configured), modelSource: 'config', warnings };

  const ids = normalizeModelIds(models);
  const fb = (Array.isArray(fallbacks) ? fallbacks : []).map((x) => String(x)).filter(Boolean);

  let regex;
  try {
    regex = new RegExp(String(pattern || DEFAULT_MODEL_PATTERN), 'u');
  } catch {
    warnings.push(`invalid model_pattern ${JSON.stringify(pattern)}; using ${DEFAULT_MODEL_PATTERN}`);
    regex = new RegExp(DEFAULT_MODEL_PATTERN, 'u');
  }
  const matchPattern = (value) => {
    const m = regex.exec(value);
    regex.lastIndex = 0;
    return m;
  };

  const bare = [];
  const prefixed = [];
  for (const id of ids) {
    const full = matchPattern(id);
    if (full) {
      bare.push({ id, version: full[1] || '0' });
      continue;
    }
    const slash = id.lastIndexOf('/');
    if (slash > 0) {
      const suffix = id.slice(slash + 1);
      const part = matchPattern(suffix);
      if (part) prefixed.push({ id, version: part[1] || '0', prefix: id.slice(0, slash) });
    }
  }
  const byVersionDesc = (a, b) => compareDottedVersion(b.version, a.version);

  if (bare.length) {
    bare.sort((a, b) => byVersionDesc(a, b) || a.id.localeCompare(b.id));
    return { model: bare[0].id, modelSource: 'gateway-bare', warnings };
  }
  if (prefixed.length) {
    const fbIndex = (id) => {
      const i = fb.indexOf(id);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    prefixed.sort(
      (a, b) =>
        byVersionDesc(a, b) ||
        fbIndex(a.id) - fbIndex(b.id) ||
        (a.prefix === 'chatgpt' ? 0 : 1) - (b.prefix === 'chatgpt' ? 0 : 1) ||
        a.id.localeCompare(b.id),
    );
    if (fb.length) {
      const prefixedIds = new Set(prefixed.map((p) => p.id));
      if (!fb.some((f) => prefixedIds.has(f))) {
        warnings.push(`no bare model matched ${pattern}; using prefixed model ${prefixed[0].id}`);
      }
    }
    return { model: prefixed[0].id, modelSource: 'gateway-prefixed', warnings };
  }

  if (fb.length) {
    if (ids.length) {
      const present = fb.find((f) => ids.includes(f));
      if (present) {
        warnings.push(`no gateway model matched ${pattern}; using fallback ${present}`);
        return { model: present, modelSource: 'fallback', warnings };
      }
      warnings.push(`no gateway model matched ${pattern} or configured fallbacks; using ${fb[0]}`);
      return { model: fb[0], modelSource: 'fallback', warnings };
    }
    return { model: fb[0], modelSource: 'fallback', warnings };
  }
  const def = defaultFallback || DEFAULT_MODEL_FALLBACKS[0];
  warnings.push(`no model matched ${pattern} and no fallbacks are configured; using ${def}`);
  return { model: def, modelSource: 'default', warnings };
}

function extractModelIdsFromGateway(json) {
  if (Array.isArray(json)) return normalizeModelIds(json);
  if (isObject(json)) {
    if (Array.isArray(json.data)) return normalizeModelIds(json.data);
    if (Array.isArray(json.models)) return normalizeModelIds(json.models);
  }
  return [];
}

async function resolveModel({ config, env, log, warnings, modelOverride = null, providerOverride = null }) {
  const opts = codexOptions(config, env);
  if (modelOverride) {
    log(`[codex] model override: ${modelOverride}`);
    return { model: String(modelOverride), modelSource: 'override' };
  }
  if (opts.model && opts.model !== 'auto') {
    log(`[codex] configured model: ${opts.model}`);
    return { model: opts.model, modelSource: 'config' };
  }

  let toml = '';
  try {
    toml = fs.readFileSync(opts.codexConfigPath, 'utf8');
  } catch (err) {
    warnings.push(`could not read Codex config ${opts.codexConfigPath}: ${err && err.message ? err.message : String(err)}`);
  }

  const token = toml ? extractGatewayToken(toml, opts.gatewayTokenKey, opts.gatewayModelsUrl) : null;
  const gatewayUrl = opts.gatewayModelsUrl || (toml ? deriveGatewayModelsUrl(toml, opts.gatewayTokenKey) : '');
  let models = null;
  if (!gatewayUrl) {
    warnings.push('gateway_models_url is not configured and no provider base_url was found; skipping gateway model discovery');
  } else if (!token) {
    warnings.push(`no gateway token (${opts.gatewayTokenKey}) found in ${opts.codexConfigPath}; skipping gateway model discovery`);
  } else {
    try {
      const res = await fetch(gatewayUrl, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
      });
      if (!res.ok) {
        warnings.push(`gateway model list request failed: HTTP ${res.status}`);
      } else {
        const json = await res.json();
        models = extractModelIdsFromGateway(json);
        if (!models.length) {
          warnings.push('gateway model list was empty');
          models = null;
        }
      }
    } catch (err) {
      const code = err && err.cause && err.cause.code ? ` (${err.cause.code})` : '';
      warnings.push(`gateway model list request failed: ${redact(err && err.message ? err.message : String(err), token)}${code}`);
    }
  }

  const picked = selectModelFromList({
    models: models || [],
    pattern: opts.modelPattern,
    fallbacks: opts.modelFallbacks,
    configured: opts.model,
    override: null,
  });
  warnings.push(...picked.warnings);
  log(`[codex] model ${picked.model} (${picked.modelSource})`);
  return { model: picked.model, modelSource: picked.modelSource };
}

/**
 * resolveCodex({ config, env, log, modelOverride, providerOverride })
 * -> { cli, version, model, source: { cli, model }, cliSource, modelSource,
 *      cliPath, warnings }
 *
 * `providerOverride` is accepted for interface symmetry with the DSH backend
 * and ignored (Codex uses its own ~/.codex provider configuration).
 */
export async function resolveCodex({
  config = null,
  env = process.env,
  log = () => {},
  modelOverride = null,
  providerOverride = null,
} = {}) {
  const cfg = loadConfig({ config, env });
  const warnings = [];
  const safeLog = typeof log === 'function' ? log : () => {};

  const cliRes = await resolveCli({ config: cfg, env, log: safeLog, warnings });
  const modelRes = await resolveModel({ config: cfg, env, log: safeLog, warnings, modelOverride, providerOverride });

  const result = {
    cli: cliRes.cli,
    version: cliRes.version,
    model: modelRes.model,
    source: { cli: cliRes.cliSource, model: modelRes.modelSource },
    cliSource: cliRes.cliSource,
    modelSource: modelRes.modelSource,
    cliPath: cliRes.cli,
    warnings: dedupe(warnings.map(normalizeWarningText)),
  };
  safeLog(`[codex] resolved: cli=${result.cli} (${result.version}) model=${result.model} source=${JSON.stringify(result.source)}`);
  return result;
}

// ---------------------------------------------------------------------------
// Argument builder
// ---------------------------------------------------------------------------

/**
 * Builds the argv passed to the Codex CLI (prompt is NOT included; it goes on
 * stdin via the trailing `-`).
 *
 * Verified invocations:
 *  new:    exec --json --skip-git-repo-check -C <ws> -s workspace-write
 *          -c approval_policy="never" --add-dir <dir> -m <model>
 *          --output-last-message <file> -
 *  resume: exec resume <tid> --json --skip-git-repo-check -c approval_policy="never"
 *          -c sandbox_mode="workspace-write"
 *          -c sandbox_workspace_write.writable_roots=['<dir>'] -m <model>
 *          --output-last-message <file> -     (spawned with cwd=<ws>)
 *  danger: ... --dangerously-bypass-approvals-and-sandbox (no -s / -c approval /
 *          --add-dir; works for both start and resume).
 */
export function buildCodexArgs({
  workspace,
  permission = DEFAULT_PERMISSION,
  addDirs = [],
  model = null,
  resumeSessionId = null,
  lastMessagePath = null,
  catalogOverridePath = null,
} = {}) {
  const resuming = !!resumeSessionId;
  const args = resuming ? ['exec', 'resume', String(resumeSessionId)] : ['exec'];
  args.push('--json', '--skip-git-repo-check');

  const mode = permission === 'danger-full-access' ? 'danger-full-access' : 'workspace-write';
  const dirs = dedupe((Array.isArray(addDirs) ? addDirs : []).map((d) => (typeof d === 'string' && d.trim() ? toAbsolute(d) : '')));
  const overrides = [];

  if (!resuming) args.push('-C', toAbsolute(workspace || '.'));

  if (mode === 'danger-full-access') {
    args.push('--dangerously-bypass-approvals-and-sandbox');
  } else {
    overrides.push('approval_policy="never"');
    if (resuming) {
      // `exec resume` has no -s / --add-dir flags; pass them as config overrides
      // and rely on the spawn cwd for the primary workspace.
      overrides.push('sandbox_mode="workspace-write"');
      if (dirs.length) {
        overrides.push(`sandbox_workspace_write.writable_roots=[${dirs.map(tomlString).join(', ')}]`);
      }
    } else {
      args.push('-s', 'workspace-write');
      for (const dir of dirs) args.push('--add-dir', dir);
    }
  }

  for (const override of overrides) args.push('-c', override);
  if (catalogOverridePath) args.push('-c', `model_catalog_json=${tomlString(catalogOverridePath)}`);
  if (model) args.push('-m', String(model));
  if (lastMessagePath) args.push('--output-last-message', String(lastMessagePath));
  args.push('-');
  return args;
}

// ---------------------------------------------------------------------------
// JSONL parsing + error composition
// ---------------------------------------------------------------------------

function extractErrorMessage(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (isObject(value)) {
    const message = value.message ?? value.error?.message ?? value.detail ?? value.reason;
    const code = value.code ?? value.type ?? value.error?.code ?? value.error?.type;
    if (typeof message === 'string' && message.trim()) {
      const msg = message.trim();
      if (code && !msg.includes(String(code))) return `${msg} (code: ${code})`;
      return msg;
    }
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function isWarningSeverity(severity) {
  const s = String(severity || '').toLowerCase();
  return s === 'warning' || s === 'warn' || s === 'info';
}

/**
 * Robustly parses Codex `--json` JSONL stdout.
 * Returns { sessionId, finalText, usage, warnings, fatalErrors, turnFailed,
 *           nonJsonLines, eventCount, sawThreadStarted, sawTurnCompleted }.
 *
 *  - thread.started          -> sessionId (thread_id)
 *  - item.completed agent_message -> last text becomes finalText
 *  - item.completed error    -> severity warning -> warnings; otherwise fatalErrors
 *  - turn.completed          -> usage
 *  - turn.failed             -> turnFailed
 *  - type:"error"            -> warnings vs fatalErrors by severity
 *  - non-JSON / truncated lines are recorded in nonJsonLines, never thrown.
 */
export function parseCodexJsonl(text) {
  const warnings = [];
  const fatalErrors = [];
  const nonJsonLines = [];
  let sessionId = null;
  let finalText = '';
  let usage = null;
  let turnFailed = null;
  let eventCount = 0;
  let sawThreadStarted = false;
  let sawTurnCompleted = false;

  const pushUnique = (arr, msg) => {
    const s = String(msg ?? '').trim();
    if (s && !arr.includes(s)) arr.push(s);
  };

  const raw = String(text ?? '').replace(/^\uFEFF/, '');
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      nonJsonLines.push(line);
      continue;
    }
    if (!isObject(ev)) {
      nonJsonLines.push(line);
      continue;
    }
    eventCount++;
    const type = ev.type;
    if (type === 'thread.started') {
      if (typeof ev.thread_id === 'string' && ev.thread_id) {
        sessionId = ev.thread_id;
        sawThreadStarted = true;
      }
      continue;
    }
    if (type === 'turn.started') continue;
    if (type === 'turn.completed') {
      sawTurnCompleted = true;
      if (isObject(ev.usage)) usage = ev.usage;
      continue;
    }
    if (type === 'turn.failed') {
      turnFailed = extractErrorMessage(ev.error ?? ev.message ?? ev);
      continue;
    }
    if (type === 'error') {
      const msg = extractErrorMessage(ev.error ?? ev.message ?? ev);
      if (isWarningSeverity(ev.severity ?? ev.error?.severity)) pushUnique(warnings, msg);
      else pushUnique(fatalErrors, msg);
      continue;
    }
    if (type === 'item.completed') {
      const item = ev.item;
      if (!isObject(item)) continue;
      if (item.type === 'agent_message') {
        if (typeof item.text === 'string') finalText = item.text;
        continue;
      }
      if (item.type === 'error') {
        const msg = extractErrorMessage(item.message ?? item);
        if (isWarningSeverity(item.severity ?? item.error?.severity)) pushUnique(warnings, msg);
        else pushUnique(fatalErrors, msg);
        continue;
      }
      continue;
    }
    // item.started / item.updated / other event types carry no terminal state.
  }

  return {
    sessionId,
    finalText,
    usage,
    warnings,
    fatalErrors,
    turnFailed,
    nonJsonLines,
    eventCount,
    sawThreadStarted,
    sawTurnCompleted,
  };
}

export function isCatalogParseFailure(text) {
  const s = String(text ?? '');
  if (!s) return false;
  if (!/model_catalog_json|model[-_ ]catalog/i.test(s)) return false;
  return /failed to parse|unknown variant|invalid type|unknown field|expected one of/i.test(s);
}

// Builds a catalog copy accepted by older CLIs:
//  - supported_reasoning_levels filtered to none/minimal/low/medium/high/xhigh
//  - default_reasoning_level clamped to that set
//  - input_modalities filtered to text/image
// Never mutates the input object.
export function sanitizeCatalogForCli(catalog) {
  if (!isObject(catalog)) throw new Error('model catalog must be a JSON object');
  const clone = JSON.parse(JSON.stringify(catalog));
  const allowedEfforts = new Set(SANITIZED_EFFORTS);
  const allowedModalities = new Set(SANITIZED_MODALITIES);
  let changes = 0;
  const models = Array.isArray(clone.models) ? clone.models : [];
  for (const model of models) {
    if (!isObject(model)) continue;
    if (Array.isArray(model.supported_reasoning_levels)) {
      const filtered = model.supported_reasoning_levels.filter((level) => {
        if (!isObject(level)) return false;
        return allowedEfforts.has(String(level.effort));
      });
      if (filtered.length !== model.supported_reasoning_levels.length) changes++;
      model.supported_reasoning_levels = filtered.length
        ? filtered
        : [{ effort: 'medium', description: 'Balanced speed and reasoning depth' }];
    }
    if (typeof model.default_reasoning_level === 'string' && !allowedEfforts.has(model.default_reasoning_level)) {
      model.default_reasoning_level = 'medium';
      changes++;
    }
    if (Array.isArray(model.input_modalities)) {
      const filtered = model.input_modalities.filter((m) => allowedModalities.has(String(m)));
      if (filtered.length !== model.input_modalities.length) changes++;
      model.input_modalities = filtered.length ? filtered : ['text'];
    }
  }
  return { catalog: clone, changes };
}

function findModelCatalogPath({ config, env = process.env, stderr = '' }) {
  const opts = codexOptions(config, env);
  let catalogPath = null;
  try {
    const toml = fs.readFileSync(opts.codexConfigPath, 'utf8');
    const { top } = parseCodexToml(toml);
    if (typeof top.get('model_catalog_json') === 'string' && top.get('model_catalog_json').trim()) {
      catalogPath = top.get('model_catalog_json').trim();
    }
  } catch {
    // Fall back to the path embedded in the CLI error message.
  }
  if (!catalogPath) {
    const m = String(stderr || '').match(/model_catalog_json[^`]*`([^`]+)`/i);
    if (m && m[1]) catalogPath = m[1].trim();
  }
  return catalogPath || null;
}

export function composeCodexErrorText({ stderr, parsed, exitCode, timedOut, timeoutMs, spawnError, cli, lastMessage }) {
  const parts = [];
  const add = (value) => {
    const s = String(value ?? '').trim();
    if (s && !parts.includes(s)) parts.push(s);
  };
  // stderr is always included verbatim (contract).
  add(stderr);
  // Explicit backend error events are appended regardless of exit code so a
  // `turn.failed` with exit 0 is still visible to the classifier.
  for (const err of parsed.fatalErrors || []) add(err);
  if (parsed.turnFailed) add(`turn.failed: ${parsed.turnFailed}`);
  if (exitCode !== 0 && parsed.nonJsonLines && parsed.nonJsonLines.length) {
    add(`non-JSON stdout: ${parsed.nonJsonLines.join('\n')}`);
  }
  if (timedOut) add(`Codex run timed out after ${timeoutMs} ms; process tree terminated`);
  if (spawnError) add(`Failed to start Codex CLI (${cli}): ${spawnError}`);
  // Never put the assistant's final text into errorText.
  void lastMessage;
  return parts.join('\n');
}

function moveIfExists(from, to) {
  try {
    if (fs.existsSync(from)) {
      fs.rmSync(to, { force: true });
      fs.renameSync(from, to);
    }
  } catch {
    // Best-effort preservation of the failed attempt's artifacts.
  }
}

function readTextIfExists(filePath) {
  try {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  } catch {
    return '';
  }
}

function buildRunResult({
  proc,
  parsed,
  lastMessageText,
  cli,
  version,
  model,
  resumeSessionId = null,
  timeoutMs,
  baseWarnings = [],
  extraWarnings = [],
  stdoutPath,
  stderrPath,
  eventsPath,
}) {
  const warnings = dedupe([...baseWarnings, ...extraWarnings, ...parsed.warnings].map(normalizeWarningText));
  if (proc.exitCode === 0 && !proc.timedOut && !proc.spawnError && parsed.nonJsonLines.length) {
    for (const line of parsed.nonJsonLines) {
      warnings.push(truncate(`non-JSON stdout line ignored: ${line}`, 500));
    }
  }
  // Contract: last `item.completed` agent_message is the final text; the
  // `--output-last-message` file is a fallback when no event carried text.
  const finalText = parsed.finalText || (typeof lastMessageText === 'string' ? lastMessageText.trim() : '');
  const sessionId = parsed.sessionId || resumeSessionId || null;
  const ok =
    !proc.timedOut &&
    !proc.spawnError &&
    proc.exitCode === 0 &&
    !parsed.turnFailed &&
    parsed.fatalErrors.length === 0;
  const errorText = composeCodexErrorText({
    stderr: proc.stderr,
    parsed,
    exitCode: proc.exitCode,
    timedOut: proc.timedOut,
    timeoutMs,
    spawnError: proc.spawnError,
    cli,
    lastMessage: lastMessageText,
  });
  return {
    ok,
    exitCode: proc.exitCode === undefined ? null : proc.exitCode,
    timedOut: !!proc.timedOut,
    sessionId,
    finalText,
    errorText,
    stdoutPath,
    stderrPath,
    eventsPath: eventsPath || stdoutPath,
    model,
    cli,
    version: version || 'unknown',
    usage: parsed.usage || null,
    warnings: dedupe(warnings),
  };
}

// ---------------------------------------------------------------------------
// runCodex
// ---------------------------------------------------------------------------

/**
 * Runs one Codex turn non-interactively.
 *
 * See docs/contracts.md for the parameter / return contract. Artifacts written
 * under runDir: codex.stdout.jsonl, codex.stderr.txt, codex.last-message.txt
 * (and codex.attempt1.* / codex.catalog.sanitized.json when the catalog
 * fallback triggers). Prompt is always sent on stdin via `-`.
 *
 * Optional extras (not required by core): `resolved` (a prior resolveCodex()
 * result), `cli` and `version` overrides.
 */
export async function runCodex({
  prompt,
  workspace,
  runDir,
  resumeSessionId = null,
  model = null,
  provider = null,
  permission = DEFAULT_PERMISSION,
  addDirs = [],
  timeoutMs,
  config = null,
  log = () => {},
  onSpawn = null,
  resolved = null,
  cli = null,
  version = null,
} = {}) {
  const safeLog = typeof log === 'function' ? log : () => {};
  const env = process.env;
  const cfg = loadConfig({ config, env });

  if (typeof workspace !== 'string' || !workspace.trim()) {
    throw new Error('runCodex: workspace is required');
  }
  if (typeof runDir !== 'string' || !runDir.trim()) {
    throw new Error('runCodex: runDir is required');
  }
  const workspaceAbs = toAbsolute(workspace);
  if (!isDirectory(workspaceAbs)) {
    throw new Error(`runCodex: workspace does not exist or is not a directory: ${workspaceAbs}`);
  }
  const runDirAbs = toAbsolute(runDir);
  mkdirp(runDirAbs);

  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : Number.isFinite(cfg?.executor?.timeout_seconds) && cfg.executor.timeout_seconds > 0
        ? cfg.executor.timeout_seconds * 1000
        : DEFAULT_TIMEOUT_MS;

  // Resolve CLI/model unless core already did (or explicit overrides supplied).
  let res = isObject(resolved) ? resolved : null;
  if (!res) {
    res = await resolveCodex({ config: cfg, env, log: safeLog, modelOverride: model || null, providerOverride: provider || null });
  }
  const cliPath = cli || res.cli || 'codex';
  const cliVersion = version || res.version || 'unknown';
  const modelUsed = model || res.model || '';
  if (!modelUsed) throw new Error('runCodex: no model resolved and no model override provided');
  const baseWarnings = Array.isArray(res.warnings) ? res.warnings : [];

  const stdoutPath = path.join(runDirAbs, ARTIFACT_NAMES.stdout);
  const stderrPath = path.join(runDirAbs, ARTIFACT_NAMES.stderr);
  const lastMessagePath = path.join(runDirAbs, ARTIFACT_NAMES.lastMessage);

  const normalizedPermission = permission === 'danger-full-access' ? 'danger-full-access' : DEFAULT_PERMISSION;
  const normalizedAddDirs = dedupe((Array.isArray(addDirs) ? addDirs : []).map((d) => (typeof d === 'string' && d.trim() ? toAbsolute(d) : '')));

  const executeAttempt = async ({ args, attemptStdoutPath, attemptStderrPath, attemptLastMessagePath }) => {
    try {
      fs.rmSync(attemptLastMessagePath, { force: true });
    } catch {
      // Ignore stale last-message files.
    }
    safeLog(
      `[codex] run ${resumeSessionId ? `resume ${resumeSessionId}` : 'new'} | cli=${cliPath} (${cliVersion}) model=${modelUsed} permission=${normalizedPermission} workspace=${workspaceAbs}`,
    );
    const proc = await runChildProcess({
      command: cliPath,
      args,
      cwd: workspaceAbs,
      env,
      input: prompt === undefined || prompt === null ? '' : String(prompt),
      timeoutMs: effectiveTimeoutMs,
      onSpawn,
      stdoutPath: attemptStdoutPath,
      stderrPath: attemptStderrPath,
      captureStdout: true,
      captureStderr: true,
      log: safeLog,
    });
    const lastMessageText = readTextIfExists(attemptLastMessagePath);
    const parsed = parseCodexJsonl(proc.stdout);
    return { proc, parsed, lastMessageText };
  };

  const args = buildCodexArgs({
    workspace: workspaceAbs,
    permission: normalizedPermission,
    addDirs: normalizedAddDirs,
    model: modelUsed,
    resumeSessionId,
    lastMessagePath,
  });

  const first = await executeAttempt({ args, attemptStdoutPath: stdoutPath, attemptStderrPath: stderrPath, attemptLastMessagePath: lastMessagePath });

  // ---- Catalog parse fallback -------------------------------------------
  // If the CLI failed before starting a turn because it rejects the current
  // model_catalog_json (e.g. older CLI + `max` effort), sanitize a copy of
  // the catalog under runDir and retry once with -c model_catalog_json=...
  let finalAttempt = first;
  const extraWarnings = [];
  let fallbackUsed = false;
  let sanitizedCatalogPath = null;
  if (!first.proc.timedOut && !first.proc.spawnError && first.proc.exitCode !== 0 && isCatalogParseFailure(first.proc.stderr)) {
    const catalogPath = findModelCatalogPath({ config: cfg, env, stderr: first.proc.stderr });
    if (!catalogPath || !isFile(catalogPath)) {
      extraWarnings.push(`catalog parse failure detected, but the model catalog file could not be read (${catalogPath || 'unknown path'}); not retrying`);
    } else {
      try {
        const original = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
        const { catalog, changes } = sanitizeCatalogForCli(original);
        if (!changes) {
          extraWarnings.push('catalog parse failure detected, but sanitizing reasoning efforts/modalities changed nothing; not retrying');
        } else {
          const sanitizedPath = path.join(runDirAbs, ARTIFACT_NAMES.sanitizedCatalog);
          fs.writeFileSync(sanitizedPath, JSON.stringify(catalog));
          sanitizedCatalogPath = sanitizedPath;
          // Preserve attempt 1 artifacts for debugging before the retry
          // overwrites the standard paths.
          moveIfExists(stdoutPath, path.join(runDirAbs, ARTIFACT_NAMES.attempt1Stdout));
          moveIfExists(stderrPath, path.join(runDirAbs, ARTIFACT_NAMES.attempt1Stderr));
          moveIfExists(lastMessagePath, path.join(runDirAbs, ARTIFACT_NAMES.attempt1LastMessage));
          const retryArgs = buildCodexArgs({
            workspace: workspaceAbs,
            permission: normalizedPermission,
            addDirs: normalizedAddDirs,
            model: modelUsed,
            resumeSessionId,
            lastMessagePath,
            catalogOverridePath: sanitizedPath,
          });
          extraWarnings.push(
            `catalog fallback: ${cliPath} (${cliVersion}) rejected model_catalog_json; retried with sanitized catalog ${sanitizedPath}`,
          );
          safeLog(`[codex] catalog parse failure detected; retrying with sanitized catalog ${sanitizedPath}`);
          const second = await executeAttempt({
            args: retryArgs,
            attemptStdoutPath: stdoutPath,
            attemptStderrPath: stderrPath,
            attemptLastMessagePath: lastMessagePath,
          });
          finalAttempt = second;
          fallbackUsed = true;
        }
      } catch (err) {
        extraWarnings.push(`catalog fallback could not be prepared: ${err && err.message ? err.message : String(err)}`);
      }
    }
  }

  const result = buildRunResult({
    proc: finalAttempt.proc,
    parsed: finalAttempt.parsed,
    lastMessageText: finalAttempt.lastMessageText,
    cli: cliPath,
    version: cliVersion,
    model: modelUsed,
    resumeSessionId,
    timeoutMs: effectiveTimeoutMs,
    baseWarnings,
    extraWarnings,
    stdoutPath,
    stderrPath,
    eventsPath: stdoutPath,
  });
  if (fallbackUsed) {
    result.fallbackUsed = true;
    result.sanitizedCatalogPath = sanitizedCatalogPath;
  }
  safeLog(
    `[codex] finished ok=${result.ok} exit=${result.exitCode} timedOut=${result.timedOut} elapsed=${finalAttempt.proc.elapsedMs}ms session=${result.sessionId || '-'}`,
  );
  return result;
}

// Default export for convenience (not required by the contract).
export default { resolveCodex, runCodex };
