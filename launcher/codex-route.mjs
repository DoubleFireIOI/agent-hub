// Codex route control for the launcher: switch Codex between the official
// ChatGPT quota and a relay provider through the Codex++ local gateway.
// It only edits the top-level `model` in ~/.codex/config.toml (plus the
// AgentHub Codex executor model), keeping backups; no keys are returned.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HOME = process.env.USERPROFILE || os.homedir();
const HUB_ROOT = path.resolve(__dirname, '..');
const CODEX_CONFIG = process.env.AGENT_HUB_CODEX_CONFIG || path.join(HOME, '.codex', 'config.toml');
const AGENTHUB_CONFIG = process.env.AGENT_HUB_CONFIG || path.join(HUB_ROOT, 'config.json');
const ROUTE_STATE = process.env.AGENT_HUB_CODEX_ROUTE_STATE || path.join(HUB_ROOT, 'state', 'codex-route.json');
const CACHE_FILE = process.env.AGENT_HUB_CODEX_ROUTE_CACHE || path.join(HUB_ROOT, 'state', 'codex-route-cache.json');
const BACKUP_ROOT = process.env.AGENT_HUB_CODEX_ROUTE_BACKUPS || path.join(HUB_ROOT, 'backups', 'codex-route');

const OFFICIAL_PREFIX = 'chatgpt';
const NON_RELAY_PREFIXES = new Set(['chatgpt', 'chatgpt-api', 'openai-official（ccswitch）']);
const PREFERRED_MODELS = ['gpt-6.1-sol', 'gpt-6.3-astra', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6.2-sol'];
const PREFERRED_RELAY = (process.env.AGENTHUB_CODEX_RELAY_PROVIDER || '').trim().toLowerCase();

function readText(file) {
  try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return ''; }
}

function readJson(file, fallback = null) {
  try { return JSON.parse(readText(file)); } catch { return fallback; }
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Atomic write: a hard reboot during write must not leave a NUL-filled file.
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    try {
      fs.renameSync(tmp, file);
    } catch {
      try { fs.unlinkSync(tmp); } catch {}
      fs.writeFileSync(file, text, 'utf8');
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function writeJson(file, value) {
  writeText(file, JSON.stringify(value, null, 2) + '\n');
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`;
}

function unquote(value) {
  const s = String(value || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    try { return s.startsWith('"') ? JSON.parse(s) : s.slice(1, -1); } catch { return s.slice(1, -1); }
  }
  return s;
}

/** Small TOML reader for the few keys this module needs (no full parser). */
function parseCodexToml(text) {
  const top = {};
  const sections = {};
  let current = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      const m = line.match(/^\[([^\]]+)\]/);
      if (m) { current = m[1].trim().replace(/^["']|["']$/g, ''); sections[current] = sections[current] || {}; }
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (current) sections[current][key] = value;
    else top[key] = value;
  }
  return { top, sections };
}

function buildGatewayInfo(parsed) {
  const sections = parsed.sections || {};
  const providers = Object.entries(sections)
    .filter(([name]) => name.startsWith('model_providers.'))
    .map(([name, table]) => ({ name: name.slice('model_providers.'.length), ...table }));
  const currentProvider = unquote(parsed.top.model_provider || '');
  let chosen = providers.find((p) => p.name === currentProvider && /\/gw\/codex\/v1\/?$/i.test(String(p.base_url || '')));
  if (!chosen) chosen = providers.find((p) => /\/gw\/codex\/v1\/?$/i.test(String(p.base_url || '')));
  if (!chosen) chosen = providers.find((p) => /127\.0\.0\.1:57321/i.test(String(p.base_url || '')));
  const openaiBase = unquote(parsed.top.openai_base_url || '');
  let baseUrl = chosen && chosen.base_url ? unquote(chosen.base_url) : openaiBase;
  if (!baseUrl) baseUrl = 'http://127.0.0.1:57321/gw/codex/v1';
  let modelsUrl = '';
  if (/\/gw\/codex\/v1\/?$/i.test(baseUrl)) modelsUrl = `${baseUrl.replace(/\/+$/, '')}/models`;
  else if (/\/v1\/?$/i.test(baseUrl)) modelsUrl = `${baseUrl.replace(/\/+$/, '')}/models`;
  else modelsUrl = `${baseUrl.replace(/\/+$/, '')}/v1/models`;
  const token = chosen && chosen.experimental_bearer_token ? unquote(chosen.experimental_bearer_token) : '';
  const catalogPath = unquote(parsed.top.model_catalog_json || '') || path.join(HOME, '.codex', 'model-catalogs', 'codex-plus-gateway.json');
  return { baseUrl, modelsUrl, token, providerName: chosen ? chosen.name : '', openaiBase, catalogPath, providers: providers.map((p) => ({ name: p.name, baseUrl: unquote(p.base_url || '') })) };
}

async function fetchGatewayModels(gateway) {
  const headers = { Accept: 'application/json' };
  if (gateway.token) headers.Authorization = `Bearer ${gateway.token}`;
  try {
    const res = await fetch(gateway.modelsUrl, { headers, signal: AbortSignal.timeout(4500) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const ids = (Array.isArray(json && json.data) ? json.data : [])
      .map((x) => (x && typeof x === 'object' ? x.id : x))
      .filter((x) => typeof x === 'string' && x.trim())
      .map((x) => x.trim());
    if (!ids.length) throw new Error('模型列表为空');
    const cache = { fetchedAt: new Date().toISOString(), modelsUrl: gateway.modelsUrl, models: ids };
    try { writeJson(CACHE_FILE, cache); } catch {}
    return { ok: true, models: ids, cached: false, error: '' };
  } catch (err) {
    const cache = readJson(CACHE_FILE, null);
    let models = cache && Array.isArray(cache.models) ? cache.models : [];
    if (!models.length) {
      // Codex++ keeps its generated model catalog on disk; it remains usable
      // while the local gateway is not running (e.g. right after a reboot).
      const catalog = readJson(gateway.catalogPath, null);
      const list = catalog && Array.isArray(catalog.models) ? catalog.models : [];
      models = list.map((m) => (m && typeof m === 'object' ? (m.slug || m.id || m.name) : m)).filter((x) => typeof x === 'string' && x.trim());
    }
    return { ok: false, models, cached: models.length > 0, error: err && err.message ? err.message : String(err) };
  }
}

function groupModels(ids) {
  const groups = new Map();
  for (const id of ids) {
    const slash = id.indexOf('/');
    if (slash <= 0) continue;
    const prefix = id.slice(0, slash);
    const model = id.slice(slash + 1);
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push(model);
  }
  const official = (groups.get(OFFICIAL_PREFIX) || []).map((m) => `${OFFICIAL_PREFIX}/${m}`);
  const relay = [];
  for (const [prefix, models] of groups) {
    if (NON_RELAY_PREFIXES.has(prefix)) continue;
    relay.push({ id: prefix, label: prefix, models: models.slice() });
  }
  relay.sort((a, b) => {
    if (PREFERRED_RELAY) {
      const aw = a.id.toLowerCase().includes(PREFERRED_RELAY) ? 0 : 1;
      const bw = b.id.toLowerCase().includes(PREFERRED_RELAY) ? 0 : 1;
      if (aw !== bw) return aw - bw;
    }
    return a.id.localeCompare(b.id);
  });
  return { groups, officialModels: official, relayProviders: relay };
}

function suffixOf(model) {
  const s = String(model || '');
  const i = s.indexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

function pickRelayModel(provider, officialModel, currentModel, savedModel) {
  const models = provider && Array.isArray(provider.models) ? provider.models : [];
  if (!models.length) return '';
  if (savedModel && models.includes(savedModel)) return savedModel;
  const suffix = suffixOf(officialModel);
  if (suffix && models.includes(suffix)) return suffix;
  if (currentModel && models.includes(suffixOf(currentModel))) return suffixOf(currentModel);
  for (const preferred of PREFERRED_MODELS) {
    if (models.includes(preferred)) return preferred;
  }
  return models[0];
}

function readCodexModelInfo(parsed) {
  const model = unquote(parsed.top.model || '');
  const provider = unquote(parsed.top.model_provider || '');
  const slash = model.indexOf('/');
  const prefix = slash > 0 ? model.slice(0, slash) : '';
  let mode = 'other';
  let modeLabel = '其他';
  if (prefix === OFFICIAL_PREFIX) { mode = 'official'; modeLabel = '官方额度'; }
  else if (slash > 0 && !NON_RELAY_PREFIXES.has(prefix)) { mode = 'relay'; modeLabel = '中转'; }
  else if (prefix === 'chatgpt-api') { modeLabel = '官方 API'; }
  return { model, provider, prefix, mode, modeLabel };
}

export async function getCodexRouteStatus() {
  const text = readText(CODEX_CONFIG);
  const parsed = parseCodexToml(text);
  const gatewayInfo = buildGatewayInfo(parsed);
  const fetched = await fetchGatewayModels(gatewayInfo);
  const grouped = groupModels(fetched.models);
  const current = readCodexModelInfo(parsed);
  const saved = readJson(ROUTE_STATE, {}) || {};
  const hubCfg = readJson(AGENTHUB_CONFIG, {}) || {};
  const hubModel = String((hubCfg.codex && hubCfg.codex.model) || 'auto');

  // Official target: keep current official model, else saved, else align suffix.
  let officialModel = '';
  if (current.mode === 'official') officialModel = current.model;
  if (!officialModel && saved.officialModel && grouped.officialModels.includes(saved.officialModel)) officialModel = saved.officialModel;
  if (!officialModel) {
    const suffix = suffixOf(current.model);
    if (suffix) officialModel = grouped.officialModels.find((m) => m === `${OFFICIAL_PREFIX}/${suffix}`) || '';
  }
  if (!officialModel) officialModel = grouped.officialModels.find((m) => m === 'chatgpt/gpt-6.1-sol') || grouped.officialModels[0] || (current.mode === 'official' ? current.model : 'chatgpt/gpt-6.1-sol');

  // Relay target: keep current relay provider/model, else saved, else first provider
  // (set AGENTHUB_CODEX_RELAY_PROVIDER to prefer a named provider).
  let relayProviderId = '';
  let relayModel = '';
  if (current.mode === 'relay') {
    relayProviderId = current.prefix;
    relayModel = current.model;
  }
  if (!relayProviderId && saved.relayProvider) relayProviderId = String(saved.relayProvider);
  if (saved.relayModel && saved.relayModel.startsWith(`${relayProviderId}/`)) relayModel = String(saved.relayModel);
  let provider = grouped.relayProviders.find((p) => p.id === relayProviderId);
  if (!provider) {
    const preferred = grouped.relayProviders[0];
    if (preferred) { provider = preferred; relayProviderId = preferred.id; relayModel = ''; }
  }
  if (provider) {
    const suffix = pickRelayModel(provider, officialModel, current.model, relayModel && relayModel.startsWith(`${provider.id}/`) ? suffixOf(relayModel) : '');
    relayModel = `${provider.id}/${suffix}`;
    relayProviderId = provider.id;
  }

  const officialTargetValid = grouped.officialModels.length ? grouped.officialModels.includes(officialModel) : Boolean(officialModel);
  const relayTargetValid = provider ? provider.models.includes(suffixOf(relayModel)) : Boolean(relayModel);
  const gateway = {
    running: fetched.ok,
    modelsUrl: gatewayInfo.modelsUrl,
    baseUrl: gatewayInfo.baseUrl,
    modelsCount: fetched.models.length,
    cached: fetched.cached,
    error: fetched.error || '',
  };
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    configPath: CODEX_CONFIG,
    agenthubConfigPath: AGENTHUB_CONFIG,
    gateway,
    current: {
      model: current.model,
      provider: current.provider,
      mode: current.mode,
      modeLabel: current.modeLabel,
      prefix: current.prefix,
    },
    targets: {
      officialModel,
      relayProvider: relayProviderId,
      relayModel,
      officialValid: officialTargetValid,
      relayValid: relayTargetValid,
      savedMode: saved.mode || '',
    },
    options: {
      officialModels: grouped.officialModels.length ? grouped.officialModels : (officialModel ? [officialModel] : []),
      relayProviders: grouped.relayProviders,
    },
    agenthub: {
      model: hubModel,
      synced: Boolean(current.model && hubModel === current.model),
    },
    canApply: Boolean(current.model || grouped.officialModels.length || grouped.relayProviders.length),
  };
}

function replaceTopLevelModel(text, target) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let inTable = false;
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith('[')) { inTable = true; continue; }
    if (!inTable && /^model\s*=/.test(t)) { idx = i; break; }
  }
  const newLine = `model = ${JSON.stringify(target)}`;
  if (idx >= 0) {
    lines[idx] = newLine;
  } else {
    let insert = lines.findIndex((l) => l.trim().startsWith('['));
    if (insert < 0) insert = lines.length;
    lines.splice(insert, 0, newLine);
  }
  return lines.join(eol);
}

export async function applyCodexRoute({ mode, officialModel, relayProvider, relayModel } = {}) {
  const status = await getCodexRouteStatus();
  const requestedMode = String(mode || '').trim();
  if (requestedMode !== 'official' && requestedMode !== 'relay') throw new Error('路由模式只能是 official 或 relay。');

  let target = '';
  let appliedMode = requestedMode;
  if (requestedMode === 'official') {
    target = String(officialModel || status.targets.officialModel || '').trim();
    if (!/^chatgpt\/[^\s]+$/.test(target)) throw new Error('官方模型必须是 chatgpt/<模型名> 形式。');
    const allowed = status.options.officialModels || [];
    if (allowed.length && !allowed.includes(target)) throw new Error(`官方模型不在当前 Codex++ 网关目录中：${target}`);
  } else {
    const provider = String(relayProvider || status.targets.relayProvider || '').trim();
    const model = String(relayModel || status.targets.relayModel || '').trim();
    if (!provider || !model) throw new Error('请选择中转供应商和模型。');
    if (!model.startsWith(`${provider}/`)) throw new Error('中转模型必须属于所选供应商（<供应商>/<模型>）。');
    const option = (status.options.relayProviders || []).find((p) => p.id === provider);
    if (option && !option.models.includes(suffixOf(model))) throw new Error(`模型 ${model} 不在供应商 ${provider} 的模型列表中。`);
    if (!option && status.gateway.running) throw new Error(`当前网关没有供应商 ${provider}。`);
    if (/^(chatgpt|chatgpt-api)\//i.test(model)) throw new Error('中转模型不能使用官方前缀。');
    target = model;
  }

  const beforeText = readText(CODEX_CONFIG);
  if (!beforeText) throw new Error(`找不到 Codex 配置：${CODEX_CONFIG}`);
  const beforeParsed = parseCodexToml(beforeText);
  const beforeModel = unquote(beforeParsed.top.model || '');
  const afterText = replaceTopLevelModel(beforeText, target);
  const afterParsed = parseCodexToml(afterText);
  if (unquote(afterParsed.top.model || '') !== target) throw new Error('写入后校验 Codex 模型失败。');

  const ts = stamp();
  const backupDir = path.join(BACKUP_ROOT, ts);
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    if (fs.existsSync(CODEX_CONFIG)) fs.copyFileSync(CODEX_CONFIG, path.join(backupDir, 'config.toml'));
    if (fs.existsSync(AGENTHUB_CONFIG)) fs.copyFileSync(AGENTHUB_CONFIG, path.join(backupDir, 'agenthub-config.json'));
    if (fs.existsSync(ROUTE_STATE)) fs.copyFileSync(ROUTE_STATE, path.join(backupDir, 'codex-route.json'));
  } catch {}

  writeText(CODEX_CONFIG, afterText);

  let agenthubUpdated = false;
  const hubCfg = readJson(AGENTHUB_CONFIG, null);
  if (hubCfg && typeof hubCfg === 'object') {
    if (!hubCfg.codex || typeof hubCfg.codex !== 'object') hubCfg.codex = {};
    hubCfg.codex.model = target;
    writeJson(AGENTHUB_CONFIG, hubCfg);
    agenthubUpdated = true;
  }

  const state = {
    version: 1,
    mode: appliedMode,
    officialModel: status.targets.officialModel,
    relayProvider: status.targets.relayProvider,
    relayModel: status.targets.relayModel,
    appliedModel: target,
    updatedAt: new Date().toISOString(),
  };
  if (requestedMode === 'relay') {
    const slash = target.indexOf('/');
    state.relayProvider = target.slice(0, slash);
    state.relayModel = target;
    if (!state.officialModel) state.officialModel = status.targets.officialModel;
  } else {
    state.officialModel = target;
  }
  writeJson(ROUTE_STATE, state);

  const after = await getCodexRouteStatus();
  return {
    ok: true,
    applied: {
      mode: appliedMode,
      model: target,
      previousModel: beforeModel,
      changed: beforeModel !== target,
      agenthubUpdated,
    },
    backupDir,
    status: after,
  };
}
