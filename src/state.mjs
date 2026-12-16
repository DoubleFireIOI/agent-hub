// Shared quota/pause and brain-observation state. Safe for concurrent processes.
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, withLock, readJson, writeJsonAtomic, nowIso } from './util.mjs';

export function quotaFile(config) {
  return path.join(config._state_dir, 'quota.json');
}

export function brainFile(config) {
  return path.join(config._state_dir, 'brain.json');
}

function defaultQuota() {
  return { version: 1, paused: {}, updated_at: null };
}

export function readQuota(config) {
  const q = readJson(quotaFile(config), null);
  if (!q || typeof q !== 'object') return defaultQuota();
  if (!q.paused || typeof q.paused !== 'object') q.paused = {};
  return q;
}

export function writeQuota(config, quota) {
  quota.updated_at = nowIso();
  writeJsonAtomic(quotaFile(config), quota);
}

function keyFor(backend, model) {
  if (backend === 'brain') return 'brain:*';
  if (!model) return `${backend}:*`;
  return `${backend}:${model}`;
}

export function pauseKey(backend, model) {
  return keyFor(backend, model);
}

export function getPause(quota, backend, model) {
  if (!quota || !quota.paused) return null;
  if (backend === 'brain') {
    return quota.paused['brain:*'] || quota.paused[`brain:${model || ''}`] || null;
  }
  if (model) {
    const exact = quota.paused[`${backend}:${model}`];
    if (exact) return exact;
  }
  return quota.paused[`${backend}:*`] || null;
}

export function isPaused(quota, backend, model) {
  return Boolean(getPause(quota, backend, model));
}

export function pause({ config, backend, model, reason, message, runId = null, source = 'bridge', kind = null }) {
  const lock = path.join(config._state_dir, '.quota.lock');
  return withLock(lock, () => {
    const quota = readQuota(config);
    const key = keyFor(backend, model);
    const entry = {
      backend,
      model: model || '*',
      reason: reason || kind || 'paused',
      kind: kind || reason || 'paused',
      message: message || '',
      at: nowIso(),
      run_id: runId,
      source,
    };
    quota.paused[key] = entry;
    writeQuota(config, quota);
    return entry;
  }, { timeoutMs: 8000, staleMs: 60000 });
}

export function resume({ config, backend = 'all', model = null }) {
  const lock = path.join(config._state_dir, '.quota.lock');
  return withLock(lock, () => {
    const quota = readQuota(config);
    const removed = [];
    for (const key of Object.keys(quota.paused)) {
      const entry = quota.paused[key];
      const entryBackend = entry?.backend || key.split(':')[0];
      if (backend === 'all' || entryBackend === backend) {
        if (model && entry?.model && entry.model !== model) continue;
        removed.push({ key, ...entry });
        delete quota.paused[key];
      }
    }
    writeQuota(config, quota);
    return removed;
  }, { timeoutMs: 8000, staleMs: 60000 });
}

export function listPauses(config) {
  const q = readQuota(config);
  return Object.entries(q.paused).map(([key, entry]) => ({ key, ...entry }));
}

export function readBrain(config) {
  return readJson(brainFile(config), { last_model: null, last_seen: null, observations: [] });
}

export function recordBrainObservation(config, { model, event, conversationId, cwd, transcriptPath, source = 'hook' }) {
  try {
    ensureDir(config._state_dir);
    const lock = path.join(config._state_dir, '.brain.lock');
    return withLock(lock, () => {
      const cur = readBrain(config);
      const now = nowIso();
      cur.last_model = model || cur.last_model || null;
      cur.last_seen = now;
      cur.last_event = event || null;
      cur.conversation_id = conversationId || cur.conversation_id || null;
      cur.cwd = cwd || cur.cwd || null;
      cur.transcript_path = transcriptPath || cur.transcript_path || null;
      cur.observations = Array.isArray(cur.observations) ? cur.observations : [];
      const last = cur.observations[cur.observations.length - 1];
      if (!last || last.model !== (model || null) || last.event !== (event || null)) {
        cur.observations.push({ at: now, model: model || null, event: event || null, source });
        cur.observations = cur.observations.slice(-20);
      }
      writeJsonAtomic(brainFile(config), cur);
      return cur;
    }, { timeoutMs: 3000, staleMs: 30000 });
  } catch {
    return null;
  }
}

export function pauseSummaryText(config) {
  const pauses = listPauses(config);
  if (pauses.length === 0) return '无暂停（all backends available）';
  return pauses.map((p) => `${p.backend}${p.model && p.model !== '*' ? `/${p.model}` : ''}: ${p.reason}${p.message ? ` — ${p.message}` : ''}`).join('\n');
}
