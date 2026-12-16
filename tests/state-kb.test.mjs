import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/util.mjs';
import { pause, resume, isPaused, readQuota, listPauses } from '../src/state.mjs';
import { kbAdd, kbSearch } from '../src/knowledge.mjs';

function tempConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-test-'));
  const config = loadConfig();
  config._state_dir = path.join(dir, 'state');
  config._paths = {
    ...config._paths,
    state: config._state_dir,
    runs: path.join(config._state_dir, 'runs'),
    logs: path.join(dir, 'logs'),
    knowledge: path.join(dir, 'knowledge'),
    state_backup: path.join(dir, 'backup'),
  };
  fs.mkdirSync(config._state_dir, { recursive: true });
  fs.mkdirSync(config._paths.knowledge, { recursive: true });
  return { config, dir };
}

test('pause/resume per backend+model and wildcard', () => {
  const { config, dir } = tempConfig();
  assert.equal(isPaused(readQuota(config), 'codex', 'gpt-6.3-astra'), false);
  pause({ config, backend: 'codex', model: 'gpt-6.3-astra', reason: 'quota', kind: 'quota', message: ' exhausted' });
  assert.equal(isPaused(readQuota(config), 'codex', 'gpt-6.3-astra'), true);
  assert.equal(isPaused(readQuota(config), 'codex', 'gpt-6.4-astra'), false, 'model-specific pause must not block another model');
  pause({ config, backend: 'brain', model: 'gemini-4-carbon-high', reason: 'quota', kind: 'quota', message: 'x' });
  assert.equal(isPaused(readQuota(config), 'brain', 'anything'), true, 'brain pause is global');
  assert.equal(listPauses(config).length, 2);
  const removed = resume({ config, backend: 'codex' });
  assert.equal(removed.length, 1);
  assert.equal(isPaused(readQuota(config), 'codex', 'gpt-6.3-astra'), false);
  assert.equal(isPaused(readQuota(config), 'brain', 'anything'), true);
  const removedAll = resume({ config, backend: 'all' });
  assert.equal(removedAll.length, 1);
  assert.equal(isPaused(readQuota(config), 'brain', 'x'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('kb add and search round-trip (Chinese)', () => {
  const { config, dir } = tempConfig();
  const added = kbAdd(config, { title: '事件触发估计笔记', content: '事件触发机制下分布式非线性估计，注意术语一致性。', tags: ['控制', '估计'] });
  assert.match(added.path, /^topics\//);
  const res = kbSearch(config, '事件触发 估计');
  assert.ok(res.results.length >= 1);
  assert.equal(res.results[0].path, added.path);
  const res2 = kbSearch(config, '分布式非线性');
  assert.ok(res2.results.some((r) => r.path === added.path));
  fs.rmSync(dir, { recursive: true, force: true });
});
