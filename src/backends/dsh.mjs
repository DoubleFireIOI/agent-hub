// AgentHub DSH executor backend (DeepSeek Harness headless).
//
// Contract: docs/contracts.md. Resolves the DSH CLI, reads credential refs from
// the DSH credential store (YAML `refs:` map) and injects them into the child
// environment, optionally auto-upgrades the Bailian model from the OpenAI-
// compatible /models endpoint, writes a run-scoped `--patch` overlay (pinning
// the provider routes + default model), and runs:
//
//   dsh --profile agent-executor --patch <runDir>/agent-default-model.patch.yml \
//       --json --permission-mode workspace-write --approval-policy never \
//       [--add-dir <dir>]... [--session-id <id>] -
//
// with the full prompt on stdin. The overlay is applied last by the DSH
// launcher, after the profile layer and after $DSH_HOME/cordis.patch.yml, so the
// bridge never depends on Codex++'s dynamic ~/.dsh/cordis.patch.yml or /gw/dsh.
//
// Exports per contract: resolveDsh, runDsh.
// Pure helpers exported for tests/docs: parseCredentialRefs, parseEnvFile,
// pickNewestModel, parseDshEvents, buildOverlayYaml, buildDshArgs, quoteCmdArg.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const IS_WIN = process.platform === 'win32';
const DEFAULT_TIMEOUT_MS = 3600 * 1000;
const VERSION_TIMEOUT_MS = 30 * 1000;
const MODELS_TIMEOUT_MS = 8 * 1000;
const KILL_GRACE_MS = 8 * 1000;

/** Static facts about the DSH profile template in integrations/dsh/profile/. */
export const DSH_DEFAULTS = {
  profile: 'agent-executor',
  provider: 'bailian',
  model: 'deepseek-v4.1-flash-1214',
  modelPattern: '^deepseek-v4\\.1-flash-\\d+$',
  modelsUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/models',
  cliCandidates: [
    'C:\\Program Files\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd',
  ],
  providers: {
    bailian: {
      displayName: 'Bailian',
      apiKeyEnv: 'BAILIAN_API_KEY',
      api: 'openai-completions',
      baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      defaultModels: [
        { id: 'deepseek-v4.1-flash-1214', name: 'DeepSeek-V4.1-Flash-1214', input: ['text', 'image'] },
      ],
    },
    codexplus: {
      displayName: 'Codex++',
      apiKeyEnv: 'CODEXPLUS_GATEWAY_KEY',
      api: 'openai-completions',
      baseURL: 'http://127.0.0.1:57321/gw/dsh/v1',
      defaultModels: [
        { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', input: ['text'] },
        { id: 'gpt-6-astra', name: 'GPT-6-Astra', input: ['text', 'image'] },
      ],
    },
  },
};

// Version lookups cost an Electron boot; cache by CLI path + mtime + size.
const versionCache = new Map();

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function pickDshConfig(config) {
  if (!config || typeof config !== 'object') return {};
  if (config.dsh && typeof config.dsh === 'object') return config.dsh;
  if (config.profile || config.cli || config.cli_candidates || config.credential_file || config.models_url || config.model_pattern) {
    return config;
  }
  return {};
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = typeof item === 'string' && IS_WIN ? item.toLowerCase() : item;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function stripBom(text) {
  return String(text ?? '').replace(/^\uFEFF/, '');
}

function yamlScalar(value) {
  const s = String(value);
  if (s !== '' && /^[A-Za-z0-9_][A-Za-z0-9_./@-]*$/.test(s) && !/^(true|false|null|yes|no|on|off|~)$/i.test(s)) {
    return s;
  }
  return JSON.stringify(s);
}

function displayNameForModel(id) {
  return String(id)
    .split('-')
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join('-');
}

function modelDef(providerKey, id) {
  const provider = DSH_DEFAULTS.providers[providerKey];
  const known = provider?.defaultModels?.find((m) => m.id === id);
  if (known) return { id: known.id, name: known.name, input: [...known.input] };
  return {
    id,
    name: displayNameForModel(id),
    input: providerKey === 'bailian' ? ['text', 'image'] : ['text'],
  };
}

function normalizeFallbacks(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ provider: 'bailian', model: item.trim() });
    } else if (item && typeof item === 'object' && typeof item.model === 'string' && item.model.trim()) {
      const provider = typeof item.provider === 'string' && item.provider.trim() ? item.provider.trim() : 'bailian';
      out.push({ provider, model: item.model.trim() });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Credential / env parsing (never log or return values)
// ---------------------------------------------------------------------------

function parseYamlScalar(raw) {
  let v = stripBom(String(raw ?? '')).trim();
  if (v === '') return '';
  if (v.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'/.exec(v);
    return m ? m[1].replace(/''/g, "'") : v.slice(1);
  }
  if (v.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"/.exec(v);
    if (m) {
      try {
        return JSON.parse(`"${m[1]}"`);
      } catch {
        return m[1];
      }
    }
    return v.slice(1);
  }
  v = v.replace(/\s+#.*$/, '').trim();
  if (/^(~|null|Null|NULL)$/.test(v)) return '';
  return v;
}

/**
 * Parse the top-level `refs:` map from ~/.dsh/.credentials.yaml.
 * Only direct single-line `KEY: value` children of top-level `refs:` are read;
 * the `records:` section (which contains unrelated secrets) is ignored.
 * @param {string} text raw YAML text
 * @returns {Record<string,string>}
 */
export function parseCredentialRefs(text) {
  const refs = {};
  const lines = stripBom(text).split(/\r?\n/);
  let inRefs = false;
  let childIndent = null;
  for (const line of lines) {
    if (!inRefs) {
      if (/^refs:\s*(?:#.*)?$/.test(line)) {
        inRefs = true;
        childIndent = null;
      }
      continue;
    }
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) break; // next top-level key
    if (childIndent === null) childIndent = indent;
    if (indent !== childIndent) continue; // nested/block content
    const m = /^\s+([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const value = parseYamlScalar(m[2]);
    if (value !== '') refs[m[1]] = value;
  }
  return refs;
}

/**
 * Parse KEY=VALUE lines from a dotenv-style file (~/.dsh/.env).
 * @param {string} text
 * @returns {Record<string,string>}
 */
export function parseEnvFile(text) {
  const out = {};
  for (const raw of stripBom(text).split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (v.startsWith("'")) {
      const q = /^'((?:[^']|'')*)'/.exec(v);
      if (q) v = q[1].replace(/''/g, "'");
    } else if (v.startsWith('"')) {
      const q = /^"((?:[^"\\]|\\.)*)"/.exec(v);
      if (q) {
        try {
          v = JSON.parse(`"${q[1]}"`);
        } catch {
          v = q[1];
        }
      }
    } else {
      v = v.replace(/\s+#.*$/, '').trim();
    }
    out[m[1]] = v;
  }
  return out;
}

/**
 * Build the child environment: dotenv < credential refs < base env.
 * `baseEnv` defaults to process.env; an explicit env object (tests) replaces the
 * ambient environment as the base, while credential refs and ~/.dsh/.env still
 * fill in keys the base does not provide. Values are never logged or returned.
 */
function loadChildEnv({ d, baseEnv }) {
  const envBase = baseEnv && typeof baseEnv === 'object' ? baseEnv : process.env;
  const dshHome = typeof envBase.DSH_HOME === 'string' && envBase.DSH_HOME.trim()
    ? envBase.DSH_HOME
    : path.join(os.homedir(), '.dsh');
  const credFile = typeof d.credential_file === 'string' && d.credential_file.trim()
    ? path.resolve(d.credential_file.trim())
    : path.join(dshHome, '.credentials.yaml');
  const dotEnvFile = typeof d.env_file === 'string' && d.env_file.trim()
    ? path.resolve(d.env_file.trim())
    : path.join(path.dirname(credFile), '.env');
  const warnings = [];
  let refs = {};
  let dotEnv = {};
  try {
    refs = parseCredentialRefs(fs.readFileSync(credFile, 'utf8'));
  } catch (err) {
    if (err && err.code !== 'ENOENT') warnings.push(`could not read credentials file ${credFile}: ${err.code || err.message}`);
  }
  try {
    dotEnv = parseEnvFile(fs.readFileSync(dotEnvFile, 'utf8'));
  } catch (err) {
    if (err && err.code !== 'ENOENT') warnings.push(`could not read env file ${dotEnvFile}: ${err.code || err.message}`);
  }
  const env = {};
  for (const [k, v] of Object.entries(dotEnv)) if (typeof v === 'string' && v !== '') env[k] = v;
  for (const [k, v] of Object.entries(refs)) if (typeof v === 'string' && v !== '') env[k] = v;
  for (const [k, v] of Object.entries(envBase)) if (v !== undefined && v !== '') env[k] = v;
  return { env, refs, dotEnv, credFile, dotEnvFile, dshHome, warnings };
}

// ---------------------------------------------------------------------------
// CLI discovery / version
// ---------------------------------------------------------------------------

function comspecPath(env) {
  return (
    env?.ComSpec ||
    env?.COMSPEC ||
    process.env.ComSpec ||
    path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
  );
}

/**
 * Quote one argument for a `cmd.exe /d /s /c` command line. Arguments with
 * characters outside the safe set are wrapped in double quotes. Windows paths
 * and DSH ids never contain embedded double quotes; `%` expansion by cmd.exe is
 * a documented limitation for paths that literally contain `%`.
 */
export function quoteCmdArg(arg) {
  const s = String(arg);
  if (s === '') return '""';
  if (/^[A-Za-z0-9_./:\\=+-]+$/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

function resolveCli(d, env) {
  const tried = [];
  const explicit = typeof d.cli === 'string' && d.cli.trim() && d.cli.trim().toLowerCase() !== 'auto'
    ? d.cli.trim()
    : null;
  let explicitMissing = null;
  if (explicit) {
    const p = path.resolve(explicit);
    tried.push(p);
    if (isFile(p)) return { cli: p, source: 'config', tried, explicitMissing: null };
    explicitMissing = p;
  }
  const envCandidates = [env.DSH_CLI, env.AGENT_BRIDGE_DSH_CLI, env.DSH_EXECUTOR_CLI].filter(
    (v) => typeof v === 'string' && v.trim(),
  );
  for (const raw of envCandidates) {
    const p = path.resolve(raw.trim());
    tried.push(p);
    if (isFile(p)) return { cli: p, source: 'env', tried, explicitMissing };
  }
  const candidates = Array.isArray(d.cli_candidates) ? d.cli_candidates : DSH_DEFAULTS.cliCandidates;
  for (const raw of candidates) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const p = path.resolve(raw.trim());
    tried.push(p);
    if (isFile(p)) return { cli: p, source: 'candidate', tried, explicitMissing };
  }
  const pathDirs = String(env.PATH || env.Path || env.path || '')
    .split(path.delimiter)
    .filter(Boolean);
  const names = IS_WIN ? ['dsh.cmd', 'dsh.exe', 'dsh.bat', 'dsh'] : ['dsh'];
  for (const dir of pathDirs) {
    for (const name of names) {
      const p = path.join(dir, name);
      tried.push(p);
      if (isFile(p)) return { cli: p, source: 'path', tried, explicitMissing };
    }
  }
  return { cli: null, source: 'not-found', tried, explicitMissing };
}

/**
 * Spawn the DSH CLI. On Windows a `.cmd` needs `cmd.exe /d /s /c` with the whole
 * command wrapped in an outer pair of quotes (`/s` strips them), and Node must
 * pass the arguments verbatim. `dsh.cmd` lives under a path containing spaces.
 */
function spawnDsh(cli, args, { cwd, env, stdio = ['pipe', 'pipe', 'pipe'] } = {}) {
  if (IS_WIN) {
    const full = `"${cli}" ${args.map(quoteCmdArg).join(' ')}`;
    return spawn(comspecPath(env), ['/d', '/s', '/c', `"${full}"`], {
      cwd,
      env,
      stdio,
      windowsVerbatimArguments: true,
      windowsHide: true,
    });
  }
  return spawn(cli, args, { cwd, env, stdio, windowsHide: true });
}

/** Kill the whole process tree rooted at `child.pid` (cmd.exe -> Electron/Node). */
function killProcessTree(child) {
  return new Promise((resolve) => {
    const pid = child?.pid;
    if (!pid) {
      try {
        child?.kill('SIGKILL');
      } catch {}
      resolve();
      return;
    }
    if (!IS_WIN) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {}
      }
      resolve();
      return;
    }
    let done = false;
    let timer = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    try {
      const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
      const tk = spawn(taskkill, ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      tk.on('error', () => {
        try {
          child.kill('SIGKILL');
        } catch {}
        finish();
      });
      tk.on('close', finish);
      timer = setTimeout(finish, 5000);
      if (timer.unref) timer.unref();
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {}
      finish();
    }
  });
}

/**
 * Collect stdout/stderr/exit of a child, with timeout that kills the process
 * tree. Always resolves; never rejects.
 */
function collectProcess(child, { timeoutMs = 0, onTimeout = null } = {}) {
  return new Promise((resolve) => {
    const outChunks = [];
    const errChunks = [];
    let settled = false;
    let timedOut = false;
    let spawnError = null;
    let timer = null;
    let fallbackTimer = null;
    const finish = (exitCode, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (fallbackTimer) clearTimeout(fallbackTimer);
      resolve({
        exitCode: typeof exitCode === 'number' ? exitCode : null,
        signal: signal ?? null,
        timedOut,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        spawnError,
      });
    };
    if (child.stdout) child.stdout.on('data', (d) => outChunks.push(Buffer.isBuffer(d) ? d : Buffer.from(String(d))));
    if (child.stderr) child.stderr.on('data', (d) => errChunks.push(Buffer.isBuffer(d) ? d : Buffer.from(String(d))));
    child.on('error', (err) => {
      spawnError = err;
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          if (typeof onTimeout === 'function') onTimeout();
        } catch {}
        fallbackTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {}
          finish(null, 'SIGKILL');
        }, KILL_GRACE_MS + 4000);
        killProcessTree(child).catch(() => {});
      }, timeoutMs);
    }
  });
}

async function detectVersion(cli, env, d, logFn) {
  const warnings = [];
  let cacheKey = null;
  try {
    const st = fs.statSync(cli);
    cacheKey = `${cli}|${st.mtimeMs}|${st.size}`;
    if (versionCache.has(cacheKey)) return { version: versionCache.get(cacheKey), warnings };
  } catch {}
  const timeoutMs = positiveNumber(d.version_timeout_ms, VERSION_TIMEOUT_MS);
  let child;
  try {
    child = spawnDsh(cli, ['--version'], { cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    return { version: '', warnings: [`could not run dsh --version: ${err.message || String(err)}`] };
  }
  const done = await collectProcess(child, { timeoutMs });
  if (done.spawnError) {
    warnings.push(`dsh --version failed to spawn: ${done.spawnError.message || String(done.spawnError)}`);
    return { version: '', warnings };
  }
  if (done.timedOut) {
    warnings.push(`dsh --version timed out after ${timeoutMs}ms`);
    return { version: '', warnings };
  }
  let version = '';
  const m = /(?:^|\n)\s*v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(done.stdout);
  if (m) version = m[1];
  if (!version && done.exitCode === 0) {
    const first = done.stdout.trim().split(/\r?\n/)[0]?.trim() || '';
    if (first && first.length <= 80) version = first;
  }
  if (!version) {
    warnings.push(`could not determine dsh version from --version (exit ${done.exitCode ?? 'null'})`);
  } else if (cacheKey) {
    versionCache.set(cacheKey, version);
  }
  if (done.exitCode !== 0 && !version) {
    logFn(`dsh: --version exited with code ${done.exitCode}`);
  }
  return { version, warnings };
}

// ---------------------------------------------------------------------------
// Model selection
// ---------------------------------------------------------------------------

/**
 * Extract the newest model id matching `pattern`. "Newest" = highest numeric
 * suffix (e.g. deepseek-v4.1-flash-1214 > -1017), tie-broken lexicographically.
 * @param {string[]} ids
 * @param {string|RegExp} pattern
 * @returns {string|null}
 */
export function pickNewestModel(ids, pattern) {
  let re;
  try {
    re = pattern instanceof RegExp
      ? new RegExp(pattern.source, pattern.flags.replace(/g/g, ''))
      : new RegExp(String(pattern));
  } catch {
    return null;
  }
  const matches = (Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && re.test(id));
  if (matches.length === 0) return null;
  const trailing = (id) => {
    const m = /(\d+)\s*$/.exec(id);
    return m ? Number(m[1]) : -1;
  };
  matches.sort((a, b) => trailing(b) - trailing(a) || (a < b ? 1 : a > b ? -1 : 0));
  return matches[0];
}

async function fetchModelIds({ url, apiKey, timeoutMs, fetchImpl }) {
  if (typeof fetchImpl !== 'function') return { ids: null, error: 'fetch is not available' };
  const controller = new AbortController();
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {}
      const err = new Error(`timeout after ${timeoutMs}ms`);
      err.name = 'TimeoutError';
      reject(err);
    }, timeoutMs);
  });
  try {
    const res = await Promise.race([
      Promise.resolve(
        fetchImpl(url, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
          signal: controller.signal,
        }),
      ),
      timeout,
    ]);
    if (!res || !res.ok) {
      const status = res ? res.status : 'no response';
      return { ids: null, error: `HTTP ${status}` };
    }
    const body = await res.json();
    const raw = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : null;
    if (!raw) return { ids: null, error: 'unexpected /models response shape' };
    const ids = raw
      .map((item) => (typeof item === 'string' ? item : item && (item.id ?? item.model)))
      .filter((id) => typeof id === 'string' && id !== '');
    return { ids, error: null };
  } catch (err) {
    const name = err?.name;
    const message = name === 'TimeoutError' || name === 'AbortError'
      ? `timeout after ${timeoutMs}ms`
      : err?.message || String(err);
    return { ids: null, error: message };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function chooseModel({ d, env, warnings, logFn, modelOverride, providerOverride, fetchImpl }) {
  const configuredProvider = typeof d.provider === 'string' && d.provider.trim()
    ? d.provider.trim()
    : DSH_DEFAULTS.provider;
  const provider = typeof providerOverride === 'string' && providerOverride.trim()
    ? providerOverride.trim()
    : configuredProvider;
  if (!DSH_DEFAULTS.providers[provider]) {
    throw new Error(
      `unsupported DSH provider "${provider}" (supported: ${Object.keys(DSH_DEFAULTS.providers).join(', ')}; ` +
        'add it to integrations/dsh/profile/cordis.patch.yml and src/backends/dsh.mjs)',
    );
  }
  const fallbacks = normalizeFallbacks(d.fallback_models);
  for (const fb of fallbacks) {
    if (!DSH_DEFAULTS.providers[fb.provider]) {
      warnings.push(`fallback model provider "${fb.provider}" is not defined in the DSH profile; it will be ignored`);
    }
  }
  const configuredModel = typeof d.model === 'string' && d.model.trim() && d.model.trim().toLowerCase() !== 'auto'
    ? d.model.trim()
    : null;
  const override = typeof modelOverride === 'string' && modelOverride.trim() ? modelOverride.trim() : null;

  let model = null;
  let source = 'config';
  if (override) {
    model = override;
    source = 'override';
  } else if (provider !== configuredProvider) {
    const fb = fallbacks.find((f) => f.provider === provider);
    if (fb) {
      model = fb.model;
      source = 'fallback-config';
    } else if (configuredModel) {
      model = configuredModel;
      source = 'config';
    } else {
      model = DSH_DEFAULTS.providers[provider].defaultModels?.[0]?.id || DSH_DEFAULTS.model;
      source = 'default';
    }
  } else if (configuredModel) {
    model = configuredModel;
    source = 'config';
  }

  const autoUpgrade = d.auto_upgrade !== false;
  const pattern = d.model_pattern || DSH_DEFAULTS.modelPattern;
  const providerDef = DSH_DEFAULTS.providers[provider];
  const apiKey = env[providerDef.apiKeyEnv];
  const shouldAutoUpgrade = !override && provider === 'bailian' && autoUpgrade;
  if (shouldAutoUpgrade) {
    if (!apiKey) {
      warnings.push(
        `model auto-upgrade skipped: ${providerDef.apiKeyEnv} is not available; using ${model || 'default'}`,
      );
    } else {
      const url = typeof d.models_url === 'string' && d.models_url.trim() ? d.models_url.trim() : DSH_DEFAULTS.modelsUrl;
      const timeoutMs = positiveNumber(d.models_timeout_ms, MODELS_TIMEOUT_MS);
      const list = await fetchModelIds({ url, apiKey, timeoutMs, fetchImpl });
      if (list.ids) {
        const newest = pickNewestModel(list.ids, pattern);
        if (newest) {
          if (newest !== model) logFn(`dsh: model auto-upgrade ${model || '(none)'} -> ${newest}`);
          model = newest;
          source = 'models-api';
        } else {
          warnings.push(`model auto-upgrade: no model returned by ${url} matched ${pattern}; using ${model || 'default'}`);
        }
      } else {
        warnings.push(`model auto-upgrade failed (${list.error}); using ${model || 'default'}`);
      }
    }
  }

  if (!model) {
    const fb = fallbacks.find((f) => f.provider === provider);
    model = provider === 'bailian'
      ? DSH_DEFAULTS.model
      : fb?.model || DSH_DEFAULTS.providers[provider].defaultModels?.[0]?.id || DSH_DEFAULTS.model;
    source = 'default';
  }
  return { provider, model, source, configuredProvider, configuredModel };
}

function addCredentialWarnings({ d, provider, env, credFile, dotEnvFile, warnings }) {
  const primary = DSH_DEFAULTS.providers[provider];
  if (primary && !env[primary.apiKeyEnv]) {
    warnings.push(
      `provider "${provider}" credential ${primary.apiKeyEnv} is not available ` +
        `(checked process env, refs in ${credFile}, ${dotEnvFile})`,
    );
  }
  const fallbackProviders = new Set(
    normalizeFallbacks(d.fallback_models)
      .map((f) => f.provider)
      .filter((p) => p && p !== provider && DSH_DEFAULTS.providers[p]),
  );
  for (const p of fallbackProviders) {
    const ref = DSH_DEFAULTS.providers[p].apiKeyEnv;
    if (ref && !env[ref]) warnings.push(`fallback provider "${p}" credential ${ref} is not available`);
  }
}

// ---------------------------------------------------------------------------
// Overlay / argv
// ---------------------------------------------------------------------------

function buildOverlayProviders({ provider, model, configuredModel, fallbackModels }) {
  const fbs = normalizeFallbacks(fallbackModels);
  const bailianIds = [];
  const codexIds = [];
  if (provider === 'bailian') bailianIds.push(model);
  if (configuredModel) bailianIds.push(configuredModel);
  for (const m of DSH_DEFAULTS.providers.bailian.defaultModels) bailianIds.push(m.id);
  for (const fb of fbs) if (fb.provider === 'bailian') bailianIds.push(fb.model);
  if (provider === 'codexplus') codexIds.push(model);
  for (const m of DSH_DEFAULTS.providers.codexplus.defaultModels) codexIds.push(m.id);
  for (const fb of fbs) if (fb.provider === 'codexplus') codexIds.push(fb.model);
  const build = (key, ids) => {
    const def = DSH_DEFAULTS.providers[key];
    return {
      displayName: def.displayName,
      apiKeyEnv: def.apiKeyEnv,
      api: def.api,
      baseURL: def.baseURL,
      models: dedupe(ids).map((id) => modelDef(key, id)),
    };
  };
  return {
    bailian: build('bailian', bailianIds),
    codexplus: build('codexplus', codexIds),
  };
}

/**
 * Render the run-scoped `--patch` overlay. It restates the two provider routes
 * (so a machine-local $DSH_HOME/cordis.patch.yml or a profile drift cannot
 * remove/replace them) and sets agent-default-model to the resolved pair. Any
 * auto-upgraded model is added to the bailian provider list, because DSH rejects
 * a model that is not configured on the provider route (UNKNOWN_MODEL).
 * @param {{provider: string, model: string, configuredModel?: string|null, fallbackModels?: any[]}} opts
 * @returns {string} YAML (UTF-8, no BOM)
 */
export function buildOverlayYaml({ provider, model, configuredModel = null, fallbackModels = [] } = {}) {
  if (!DSH_DEFAULTS.providers[provider]) throw new Error(`unsupported DSH provider "${provider}"`);
  if (typeof model !== 'string' || !model.trim()) throw new Error('model is required');
  const providers = buildOverlayProviders({
    provider,
    model: model.trim(),
    configuredModel: typeof configuredModel === 'string' && configuredModel.trim() ? configuredModel.trim() : null,
    fallbackModels,
  });
  const lines = [
    '# AgentHub DSH executor overlay. Generated by src/backends/dsh.mjs; do not edit.',
    '# `dsh --patch` applies this layer last: after the profile patch and after',
    '# $DSH_HOME/cordis.patch.yml, so it pins the provider routes and model.',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
  ];
  for (const [key, def] of Object.entries(providers)) {
    lines.push(`      ${yamlScalar(key)}:`);
    lines.push(`        displayName: ${yamlScalar(def.displayName)}`);
    lines.push(`        apiKeyEnv: ${yamlScalar(def.apiKeyEnv)}`);
    lines.push(`        api: ${yamlScalar(def.api)}`);
    lines.push(`        baseURL: ${yamlScalar(def.baseURL)}`);
    lines.push('        retryPolicy:');
    lines.push('          mode: normal');
    lines.push('          maxRetries: 0');
    lines.push('        models:');
    for (const m of def.models) {
      lines.push(`          - id: ${yamlScalar(m.id)}`);
      lines.push(`            name: ${yamlScalar(m.name)}`);
      lines.push('            input:');
      for (const kind of m.input) lines.push(`              - ${yamlScalar(kind)}`);
    }
  }
  lines.push('- id: agent-default-model');
  lines.push('  config:');
  lines.push(`    provider: ${yamlScalar(provider)}`);
  lines.push(`    model: ${yamlScalar(model.trim())}`);
  lines.push('');
  return lines.join('\n');
}

/**
 * Build the app argv (everything after the launcher's `--profile`/`--patch`
 * flags are already placed). Order mirrors the verified live invocation:
 * launcher flags first, then headless app flags, then `-` (read prompt on stdin).
 */
export function buildDshArgs({
  profile = DSH_DEFAULTS.profile,
  patchPath,
  permissionMode = 'workspace-write',
  addDirs = [],
  resumeSessionId = null,
} = {}) {
  if (!patchPath) throw new Error('patchPath is required');
  const args = [
    '--profile', String(profile),
    '--patch', String(patchPath),
    '--json',
    '--permission-mode', String(permissionMode),
    '--approval-policy', 'never',
  ];
  for (const dir of addDirs) args.push('--add-dir', String(dir));
  if (resumeSessionId) args.push('--session-id', String(resumeSessionId));
  args.push('-');
  return args;
}

// ---------------------------------------------------------------------------
// Event parsing
// ---------------------------------------------------------------------------

function reasonError(reason) {
  if (!reason || typeof reason !== 'object' || reason.kind !== 'error') return null;
  const err = reason.error;
  if (!err) return { code: null, message: 'turn ended with error', status: null };
  if (typeof err === 'string') return { code: null, message: err, status: null };
  if (typeof err === 'object') {
    return {
      code: typeof err.code === 'string' && err.code ? err.code : null,
      message: typeof err.message === 'string' ? err.message : '',
      status: typeof err.status === 'number' ? err.status : null,
    };
  }
  return { code: null, message: String(err), status: null };
}

function reasonText(info) {
  if (!info) return '';
  if (info.code && info.message) return `${info.code}: ${info.message}`;
  return info.message || info.code || '';
}

/**
 * Parse DSH `--json` stdout into a summary. Lines that are not JSON objects are
 * returned as `malformed` (never fatal by themselves). The final answer follows
 * the headless runner's durable semantics: the last `final` event's `text` wins;
 * without a `final`, fall back to the last committed `text` event.
 * @param {string} rawText
 * @returns {{
 *   events: object[], malformed: string[], sessionId: string|null,
 *   finalText: string, finalReason: object|null, turnEndReason: object|null,
 *   errorMessages: string[], errorCodes: string[], sawError: boolean,
 *   usage: object|null, usageSteps: number
 * }}
 */
export function parseDshEvents(rawText) {
  const events = [];
  const malformed = [];
  for (const line of stripBom(rawText).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const ev = JSON.parse(trimmed);
      if (ev && typeof ev === 'object' && !Array.isArray(ev)) events.push(ev);
      else malformed.push(line);
    } catch {
      malformed.push(line);
    }
  }
  let sessionId = null;
  let finalText = null;
  let lastText = null;
  let finalReason = null;
  let turnEndReason = null;
  let sawErrorEvent = false;
  const errorMessages = [];
  const errorCodes = [];
  const usage = {};
  let usageSteps = 0;
  const pushReason = (reason) => {
    const info = reasonError(reason);
    if (!info) return;
    const text = reasonText(info);
    if (text) errorMessages.push(text);
    if (info.code) errorCodes.push(info.code);
  };
  for (const ev of events) {
    switch (ev.type) {
      case 'session':
        if (typeof ev.sessionId === 'string' && ev.sessionId) sessionId = ev.sessionId;
        break;
      case 'final':
        if (typeof ev.sessionId === 'string' && ev.sessionId) sessionId = ev.sessionId;
        if (typeof ev.text === 'string') finalText = ev.text;
        finalReason = ev.reason ?? null;
        pushReason(ev.reason);
        break;
      case 'text':
        if (typeof ev.text === 'string') lastText = ev.text;
        break;
      case 'status':
        if (ev.phase === 'turn_end') {
          turnEndReason = ev.reason ?? null;
          pushReason(ev.reason);
        } else if (ev.phase === 'step_end' && ev.usage && typeof ev.usage === 'object') {
          usageSteps += 1;
          for (const [k, v] of Object.entries(ev.usage)) {
            if (typeof v === 'number' && Number.isFinite(v)) usage[k] = (usage[k] ?? 0) + v;
          }
        }
        break;
      case 'error':
        sawErrorEvent = true;
        if (typeof ev.code === 'string' && ev.code) errorCodes.push(ev.code);
        if (typeof ev.message === 'string' && ev.message) errorMessages.push(ev.message);
        break;
      default:
        break;
    }
  }
  // turn_end and final carry the same reason; dedupe messages and codes.
  const dedupeStrings = (arr) => [...new Set(arr.filter((x) => typeof x === 'string' && x !== ''))];
  const messages = dedupeStrings(errorMessages);
  const codes = dedupeStrings(errorCodes);
  if (finalText === null) finalText = lastText ?? '';
  const sawError =
    sawErrorEvent ||
    (finalReason && finalReason.kind === 'error') ||
    (turnEndReason && turnEndReason.kind === 'error');
  return {
    events,
    malformed,
    sessionId,
    finalText,
    finalReason,
    turnEndReason,
    errorMessages: messages,
    errorCodes: codes,
    sawError: Boolean(sawError),
    usage: usageSteps > 0 ? usage : null,
    usageSteps,
  };
}

// ---------------------------------------------------------------------------
// resolveDsh
// ---------------------------------------------------------------------------

/**
 * Resolve the DSH executor without running a task.
 * Extra options beyond the contract: `modelOverride`/`providerOverride` (the
 * core passes these), and `fetchImpl` (tests inject a fake /models fetch).
 * @returns {Promise<{cli:string, version:string, model:string, provider:string,
 *   source:string, cliSource:string, warnings:string[],
 *   fallbackModels:{provider:string,model:string}[],
 *   credentials:{file:string, dotEnvFile:string, found:string[], injected:string[], missing:string[]}}>}
 */
export async function resolveDsh({
  config,
  env = process.env,
  log = () => {},
  modelOverride = null,
  providerOverride = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const d = pickDshConfig(config);
  const baseEnv = env && typeof env === 'object' ? env : process.env;
  const logFn = typeof log === 'function' ? log : () => {};
  const warnings = [];

  const cliInfo = resolveCli(d, baseEnv);
  if (!cliInfo.cli) {
    const tried = cliInfo.tried.length ? cliInfo.tried.join('; ') : '(no candidates)';
    throw new Error(`DSH CLI not found (dsh.cli=${JSON.stringify(d.cli ?? 'auto')}); tried: ${tried}`);
  }
  if (cliInfo.explicitMissing) {
    warnings.push(`configured dsh.cli not found: ${cliInfo.explicitMissing}; using ${cliInfo.cli} (${cliInfo.source})`);
  }

  const credInfo = loadChildEnv({ d, baseEnv });
  warnings.push(...credInfo.warnings);

  const versionInfo = await detectVersion(cliInfo.cli, credInfo.env, d, logFn);
  warnings.push(...versionInfo.warnings);

  const profile = typeof d.profile === 'string' && d.profile.trim() ? d.profile.trim() : DSH_DEFAULTS.profile;
  if (!isDirectory(path.join(credInfo.dshHome, 'profiles', profile))) {
    warnings.push(
      `DSH profile "${profile}" not found under ${path.join(credInfo.dshHome, 'profiles')}; ` +
        'install it from integrations/dsh/profile (agent-bridge setup) before running',
    );
  }

  const modelInfo = await chooseModel({
    d,
    env: credInfo.env,
    warnings,
    logFn,
    modelOverride,
    providerOverride,
    fetchImpl,
  });
  addCredentialWarnings({
    d,
    provider: modelInfo.provider,
    env: credInfo.env,
    credFile: credInfo.credFile,
    dotEnvFile: credInfo.dotEnvFile,
    warnings,
  });

  const configuredRefs = Array.isArray(d.credential_refs)
    ? d.credential_refs.filter((x) => typeof x === 'string' && x)
    : [];
  const missingRefs = configuredRefs.filter((name) => !credInfo.env[name]);
  const baseKeys = new Set(Object.keys(baseEnv).filter((k) => baseEnv[k] !== undefined && baseEnv[k] !== ''));
  const credentials = {
    file: credInfo.credFile,
    dotEnvFile: credInfo.dotEnvFile,
    found: Object.keys(credInfo.refs),
    injected: Object.keys(credInfo.refs).filter((k) => !baseKeys.has(k)),
    missing: missingRefs,
  };

  const fallbacks = normalizeFallbacks(d.fallback_models);
  for (const w of warnings) logFn(`dsh: resolve warning: ${w}`);
  logFn(
    `dsh: resolved cli=${cliInfo.cli} (${cliInfo.source}) version=${versionInfo.version || '?'} ` +
      `provider=${modelInfo.provider} model=${modelInfo.model} (${modelInfo.source})`,
  );

  return {
    cli: cliInfo.cli,
    version: versionInfo.version,
    model: modelInfo.model,
    provider: modelInfo.provider,
    source: modelInfo.source,
    cliSource: cliInfo.source,
    warnings: [...new Set(warnings)],
    fallbackModels: fallbacks,
    credentials,
  };
}

// ---------------------------------------------------------------------------
// runDsh
// ---------------------------------------------------------------------------

/**
 * Run one task through DSH headless. Never throws for operational failures
 * (missing CLI, spawn error, timeout, model/provider error); those are returned
 * with ok:false and a classification-friendly errorText. Argument misuse
 * (missing prompt/workspace/runDir) throws.
 */
export async function runDsh(options = {}) {
  const {
    prompt,
    workspace,
    runDir,
    resumeSessionId = null,
    model = null,
    provider = null,
    permission,
    addDirs = [],
    timeoutMs,
    config,
    log = () => {},
    onSpawn,
    env,
    fetchImpl = globalThis.fetch,
  } = options;
  const logFn = typeof log === 'function' ? log : () => {};
  if (typeof prompt !== 'string' || prompt.trim() === '') throw new Error('runDsh: prompt is required');
  if (typeof workspace !== 'string' || !workspace.trim()) throw new Error('runDsh: workspace is required');
  if (typeof runDir !== 'string' || !runDir.trim()) throw new Error('runDsh: runDir is required');
  const workspaceAbs = path.resolve(workspace);
  const runDirAbs = path.resolve(runDir);
  if (!isDirectory(workspaceAbs)) throw new Error(`runDsh: workspace is not a directory: ${workspaceAbs}`);
  fs.mkdirSync(runDirAbs, { recursive: true });

  const paths = {
    stdoutPath: path.join(runDirAbs, 'stdout.jsonl'),
    stderrPath: path.join(runDirAbs, 'stderr.log'),
    eventsPath: path.join(runDirAbs, 'events.jsonl'),
    patchPath: path.join(runDirAbs, 'agent-default-model.patch.yml'),
    metaPath: path.join(runDirAbs, 'dsh-run.json'),
  };
  // Create empty artifacts up front so every return path points at real files.
  for (const p of [paths.stdoutPath, paths.stderrPath, paths.eventsPath]) fs.writeFileSync(p, '', 'utf8');

  const d = pickDshConfig(config);
  const baseEnv = env && typeof env === 'object' ? env : process.env;
  const warnings = [];
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();

  let cli = '';
  let version = '';
  let cliSource = null;
  let modelSource = null;
  let resolvedModel = typeof model === 'string' && model.trim() ? model.trim() : '';
  let resolvedProvider = typeof provider === 'string' && provider.trim() ? provider.trim() : '';
  let credentials = null;
  let sessionId = null;
  let exitCode = null;
  let timedOut = false;
  let finalText = '';
  let errorText = '';
  let usage = null;
  let ok = false;
  let childPid = null;
  let invocation = null;
  let permissionMode = 'workspace-write';
  let resume = null;

  let child = null;
  try {
    const resolved = await resolveDsh({
      config,
      env: baseEnv,
      log: logFn,
      modelOverride: model,
      providerOverride: provider,
      fetchImpl,
    });
    cli = resolved.cli;
    version = resolved.version;
    cliSource = resolved.cliSource;
    modelSource = resolved.source;
    resolvedModel = resolved.model;
    resolvedProvider = resolved.provider;
    credentials = resolved.credentials;
    warnings.push(...resolved.warnings);

    const profile = typeof d.profile === 'string' && d.profile.trim() ? d.profile.trim() : DSH_DEFAULTS.profile;
    if (!/^[A-Za-z0-9_.-]+$/.test(profile)) throw new Error(`runDsh: invalid profile name ${JSON.stringify(profile)}`);
    permissionMode = typeof permission === 'string' && permission.trim()
      ? permission.trim()
      : typeof config?.executor?.permission === 'string' && config.executor.permission.trim()
        ? config.executor.permission.trim()
        : 'workspace-write';
    if (permissionMode !== 'workspace-write' && permissionMode !== 'danger-full-access') {
      warnings.push(`permission preset "${permissionMode}" is outside the AgentHub contract; passing through to --permission-mode`);
    }

    const add = [];
    const seenAdd = new Set();
    for (const raw of Array.isArray(addDirs) ? addDirs : []) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      const abs = path.resolve(workspaceAbs, raw.trim());
      if (!isDirectory(abs)) {
        warnings.push(`addDir skipped (not a directory): ${abs}`);
        continue;
      }
      const key = IS_WIN ? abs.toLowerCase() : abs;
      if (seenAdd.has(key)) continue;
      seenAdd.add(key);
      add.push(abs);
    }
    resume = typeof resumeSessionId === 'string' && resumeSessionId.trim() ? resumeSessionId.trim() : null;

    const configuredModel = typeof d.model === 'string' && d.model.trim() && d.model.trim().toLowerCase() !== 'auto'
      ? d.model.trim()
      : null;
    const overlay = buildOverlayYaml({
      provider: resolvedProvider,
      model: resolvedModel,
      configuredModel,
      fallbackModels: d.fallback_models,
    });
    // UTF-8 without BOM: PowerShell's Set-Content -Encoding UTF8 would add a BOM,
    // which the DSH YAML parser rejects.
    fs.writeFileSync(paths.patchPath, overlay, 'utf8');

    const args = buildDshArgs({
      profile,
      patchPath: paths.patchPath,
      permissionMode,
      addDirs: add,
      resumeSessionId: resume,
    });
    invocation = { profile, permissionMode, addDirs: add, resumeSessionId: resume, args };
    const timeout = positiveNumber(
      timeoutMs,
      positiveNumber(
        config?.executor?.timeout_seconds ? Number(config.executor.timeout_seconds) * 1000 : null,
        DEFAULT_TIMEOUT_MS,
      ),
    );
    const credInfo = loadChildEnv({ d, baseEnv });
    warnings.push(...credInfo.warnings);
    logFn(
      `dsh: run cli=${cli} version=${version || '?'} profile=${profile} provider=${resolvedProvider} ` +
        `model=${resolvedModel} permission=${permissionMode} resume=${resume || '-'} addDirs=${add.length} ` +
        `timeoutMs=${timeout} workspace=${workspaceAbs}`,
    );

    child = spawnDsh(cli, args, { cwd: workspaceAbs, env: credInfo.env });
    childPid = child.pid ?? null;
    try {
      if (typeof onSpawn === 'function') onSpawn(child);
    } catch (err) {
      warnings.push(`onSpawn callback failed: ${err.message || String(err)}`);
    }
    child.stdin.on('error', () => {
      // EPIPE when the CLI exits before consuming stdin; the exit code/stderr
      // report the real failure.
    });
    child.stdin.end(prompt, 'utf8');

    const done = await collectProcess(child, {
      timeoutMs: timeout,
      onTimeout: () => logFn(`dsh: timeout after ${timeout}ms; killing process tree (pid ${child.pid ?? '?'})`),
    });
    exitCode = done.exitCode;
    timedOut = done.timedOut;
    if (done.spawnError) {
      warnings.push(`failed to spawn dsh: ${done.spawnError.message || String(done.spawnError)}`);
    }

    fs.writeFileSync(paths.stdoutPath, done.stdout, 'utf8');
    fs.writeFileSync(paths.stderrPath, done.stderr, 'utf8');

    const summary = parseDshEvents(done.stdout);
    const eventLines = [];
    for (const line of done.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line);
        if (ev && typeof ev === 'object' && !Array.isArray(ev)) {
          eventLines.push(JSON.stringify(ev));
          continue;
        }
      } catch {}
      eventLines.push(JSON.stringify({ type: '_raw', stream: 'stdout', text: line }));
    }
    fs.writeFileSync(paths.eventsPath, eventLines.length ? `${eventLines.join('\n')}\n` : '', 'utf8');

    finalText = summary.finalText;
    usage = summary.usage;
    sessionId = summary.sessionId;
    if (!sessionId && resume && timedOut) sessionId = resume;

    const errorParts = [];
    if (timedOut) errorParts.push(`dsh timed out after ${timeout}ms; the process tree was killed`);
    const stderrTrim = done.stderr.trim();
    if (stderrTrim) errorParts.push(stderrTrim);
    for (const msg of summary.errorMessages) {
      // DSH writes "dsh: CODE: message" to stderr for turn errors; avoid
      // duplicating what stderr already carries.
      if (stderrTrim && stderrTrim.includes(msg)) continue;
      const line = msg.startsWith('dsh:') ? msg : `dsh: ${msg}`;
      if (stderrTrim && stderrTrim.includes(line)) continue;
      errorParts.push(line);
    }
    if (done.spawnError) errorParts.push(`failed to spawn dsh: ${done.spawnError.message || String(done.spawnError)}`);
    if (done.exitCode !== 0 && !timedOut && errorParts.length === 0) {
      const raw = summary.malformed.join('\n').trim();
      errorParts.push(
        raw
          ? raw.slice(0, 4000)
          : `dsh exited with code ${done.exitCode ?? 'null'}${done.signal ? ` (signal ${done.signal})` : ''} without error output`,
      );
    }
    errorText = errorParts.join('\n').trim();

    if (summary.malformed.length > 0) {
      warnings.push(`stdout contained ${summary.malformed.length} non-JSON line(s); kept as _raw in events.jsonl`);
    }
    if (done.exitCode === 0 && summary.sawError) {
      warnings.push('dsh exited 0 but reported an error event');
    }
    ok = !timedOut && done.exitCode === 0 && !summary.sawError;
    if (ok && errorText) {
      // stderr-only warnings on a successful run are kept in errorText per
      // contract, but ok follows the exit status and terminal reason.
    }
    logFn(
      `dsh: run done ok=${ok} exit=${exitCode ?? 'null'} timedOut=${timedOut} session=${sessionId || '-'} ` +
        `finalLen=${finalText.length}`,
    );
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    errorText = message;
    ok = false;
    if (child && child.exitCode === null && !child.killed) {
      try {
        await killProcessTree(child);
      } catch {}
    }
    logFn(`dsh: run failed: ${message}`);
  }

  const finishedAt = new Date().toISOString();
  const meta = {
    cli,
    cliSource,
    version,
    profile: invocation?.profile ?? (typeof d.profile === 'string' ? d.profile : DSH_DEFAULTS.profile),
    provider: resolvedProvider || null,
    model: resolvedModel || null,
    modelSource,
    permission: permissionMode,
    resumeSessionId: resume,
    addDirs: invocation?.addDirs ?? [],
    args: invocation?.args ?? [],
    cwd: workspaceAbs,
    runDir: runDirAbs,
    childPid,
    ok,
    exitCode,
    timedOut,
    sessionId,
    usage,
    warnings: [...new Set(warnings)],
    credentials: credentials
      ? { file: credentials.file, dotEnvFile: credentials.dotEnvFile, found: credentials.found, injected: credentials.injected, missing: credentials.missing }
      : null,
    startedAt,
    finishedAt,
    durationMs: Date.now() - startedMs,
    artifacts: { ...paths },
  };
  try {
    fs.writeFileSync(paths.metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  } catch {}

  return {
    ok,
    exitCode,
    timedOut,
    sessionId,
    finalText,
    errorText,
    stdoutPath: paths.stdoutPath,
    stderrPath: paths.stderrPath,
    eventsPath: paths.eventsPath,
    model: resolvedModel || '',
    provider: resolvedProvider || undefined,
    cli,
    version,
    usage,
    warnings: [...new Set(warnings)],
    patchPath: paths.patchPath,
    metaPath: paths.metaPath,
  };
}
