// Helpers for Antigravity's Enterprise Gateway mode (~/.gemini/config/config.json).
// Routes Antigravity's model traffic to a relay/gateway instead of Google.
import fs from 'node:fs';
import path from 'node:path';
import {
  ensureDir, nowIso, localStamp, writeJsonAtomic, redactSecrets,
} from './util.mjs';
import { homeDir } from './locations.mjs';

export function agentConfigPath(config) {
  const dir = config?.antigravity?.global_config_dir || path.join(homeDir(), '.gemini', 'config');
  return path.join(dir, 'config.json');
}

function backupDir(config, ts) {
  return path.join(config._paths.backups, ts || localStamp());
}

export function readAgentConfig(config) {
  const p = agentConfigPath(config);
  try {
    return { path: p, exists: true, doc: JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) };
  } catch {
    return { path: p, exists: false, doc: {} };
  }
}

export function gatewayEnvOverrides(env = process.env) {
  return Object.keys(env || {}).filter((k) => k.startsWith('AGY_LLM_GATEWAY_')).sort();
}

export function patternMatches(pattern, model) {
  try { return new RegExp(pattern || 'carbon|neon', 'i').test(String(model || '')); } catch { return /carbon|neon/i.test(String(model || '')); }
}

export function summarizeGateway(config, env = process.env) {
  const { path: configPath, exists, doc } = readAgentConfig(config);
  const gw = doc.gateway && typeof doc.gateway === 'object' ? doc.gateway : null;
  const models = doc.models && typeof doc.models === 'object' ? doc.models : null;
  const list = Array.isArray(models?.list) ? models.list.map((m) => (typeof m === 'string' ? m : m?.modelId)).filter(Boolean) : [];
  const apiKey = gw?.apiKey ? String(gw.apiKey) : '';
  return {
    path: configPath,
    exists,
    gatewayEnabled: Boolean(gw?.enabled),
    url: gw?.url || '',
    wireProtocol: gw?.wireProtocol || '',
    apiKeyPresent: Boolean(apiKey),
    apiKeyMasked: apiKey ? `${apiKey.slice(0, 4)}…${apiKey.slice(-3)}` : '',
    defaultModelId: models?.defaultModelId || '',
    models: list,
    tiers: models?.tiers || null,
    envOverrides: gatewayEnvOverrides(env),
    customHeaders: gw?.customHeaders ? Object.keys(gw.customHeaders) : [],
  };
}

export function formatGatewayStatus(summary, config) {
  const lines = [];
  lines.push('Antigravity gateway mode');
  lines.push(`config: ${summary.path}${summary.exists ? '' : ' (missing)'}`);
  if (!summary.gatewayEnabled) {
    lines.push('enabled: false (official Google account / plugin mode)');
    if (summary.url) lines.push(`url in file: ${summary.url} (gateway disabled)`);
    if (summary.defaultModelId) lines.push(`default model in file: ${summary.defaultModelId}`);
  } else {
    lines.push('enabled: true (ALL inference goes to the gateway; Google sign-in is bypassed)');
    lines.push(`url: ${summary.url || '(missing)'}`);
    lines.push(`wireProtocol: ${summary.wireProtocol || '(missing)'}`);
    lines.push(`apiKey: ${summary.apiKeyPresent ? summary.apiKeyMasked : '(missing)'}`);
    lines.push(`defaultModelId: ${summary.defaultModelId || '(missing)'}`);
    lines.push(`models.list: ${summary.models.length ? summary.models.join(', ') : '(empty)'}`);
    if (summary.tiers) {
      const t = Object.entries(summary.tiers).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('|') : v}`).join('; ');
      lines.push(`models.tiers: ${t}`);
    }
    if (summary.customHeaders?.length) lines.push(`customHeaders: ${summary.customHeaders.join(', ')}`);
  }
  if (summary.envOverrides.length) lines.push(`WARNING env overrides present: ${summary.envOverrides.join(', ')} (these override config.json; remove from user/system env if stale)`);
  if (config?.brain) {
    const target = summary.defaultModelId || '';
    const ok = !target || patternMatches(config.brain.model_pattern, target);
    lines.push(`brain.model_pattern: ${config.brain.model_pattern} -> ${target ? (ok ? 'matches defaultModelId' : 'DOES NOT MATCH defaultModelId') : 'n/a'}`);
    lines.push(`brain.enforce_model: ${Boolean(config.brain.enforce_model)} (scope: ${config.brain.enforce_scope || 'bridge'})`);
  }
  return lines.join('\n');
}

export function setGateway(config, {
  url, model, wireProtocol = 'openai', apiKey = '', displayName = '', customHeaders = undefined, ts = localStamp(),
} = {}) {
  if (!url || !/^https?:\/\//i.test(url)) throw new Error('gateway url must be a full http(s) URL, e.g. https://relay.example/api');
  try {
    const parsed = new URL(url);
    if (!parsed.hostname) throw new Error('missing host');
  } catch {
    throw new Error('gateway url must be a full http(s) URL with a host, e.g. https://relay.example/api (not just https://)');
  }
  if (!model) throw new Error('gateway model id is required');
  if (!['openai', 'genai'].includes(wireProtocol)) throw new Error('wireProtocol must be "openai" or "genai"');
  const { path: configPath, exists, doc } = readAgentConfig(config);
  const oldKey = doc?.gateway?.apiKey ? String(doc.gateway.apiKey) : '';
  const key = apiKey || oldKey;
  if (!key) throw new Error('gateway apiKey is required (pass --api-key-env NAME with the env var set, or --api-key, or keep an existing key)');
  let backup = null;
  if (exists) {
    backup = path.join(backupDir(config, ts), 'antigravity-config.json');
    ensureDir(path.dirname(backup));
    fs.copyFileSync(configPath, backup);
  }
  const next = { ...doc };
  next.gateway = {
    ...(doc.gateway && typeof doc.gateway === 'object' ? doc.gateway : {}),
    enabled: true,
    url,
    apiKey: key,
    wireProtocol,
  };
  if (customHeaders && typeof customHeaders === 'object' && !Array.isArray(customHeaders)) {
    next.gateway.customHeaders = customHeaders;
  }
  next.models = {
    ...(doc.models && typeof doc.models === 'object' ? doc.models : {}),
    defaultModelId: model,
    list: [{ modelId: model, displayName: displayName || model }],
    tiers: { flash: [model], flashLite: [model], pro: [model] },
  };
  ensureDir(path.dirname(configPath));
  writeJsonAtomic(configPath, next);
  const summary = summarizeGateway(config);
  return { backup, summary, configPath };
}

export function clearGateway(config, { ts = localStamp() } = {}) {
  const { path: configPath, exists, doc } = readAgentConfig(config);
  if (!exists) return { backup: null, changed: false };
  const backup = path.join(backupDir(config, ts), 'antigravity-config.json');
  ensureDir(path.dirname(backup));
  fs.copyFileSync(configPath, backup);
  const next = { ...doc };
  delete next.gateway;
  delete next.models;
  writeJsonAtomic(configPath, next);
  return { backup, changed: true };
}
