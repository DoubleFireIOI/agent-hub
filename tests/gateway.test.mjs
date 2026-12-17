import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/util.mjs';
import { setGateway, clearGateway, summarizeGateway, patternMatches, readAgentConfig } from '../src/gateway.mjs';

function tempConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-gateway-'));
  const config = loadConfig();
  const agentDir = path.join(dir, 'agent-config');
  fs.mkdirSync(agentDir, { recursive: true });
  config.antigravity = { ...(config.antigravity || {}), global_config_dir: agentDir };
  config._paths = { ...config._paths, backups: path.join(dir, 'backups') };
  fs.writeFileSync(path.join(agentDir, 'config.json'), JSON.stringify({ plugins: { gsheets: { enabled: true } }, userSettings: { fontSize: 16 } }), 'utf8');
  return { config, dir, agentDir };
}

test('gateway set pins one model, tiers and keeps other settings', () => {
  const { config, dir, agentDir } = tempConfig();
  const res = setGateway(config, {
    url: 'https://relay.example/api', model: 'relay/gemini-4-carbon', wireProtocol: 'openai',
    apiKey: 'test-key-123', displayName: 'Relay Carbon',
  });
  assert.equal(res.summary.gatewayEnabled, true);
  assert.equal(res.summary.defaultModelId, 'relay/gemini-4-carbon');
  assert.deepEqual(res.summary.models, ['relay/gemini-4-carbon']);
  const doc = JSON.parse(fs.readFileSync(path.join(agentDir, 'config.json'), 'utf8'));
  assert.equal(doc.plugins.gsheets.enabled, true);
  assert.equal(doc.userSettings.fontSize, 16);
  assert.equal(doc.gateway.wireProtocol, 'openai');
  assert.deepEqual(doc.models.tiers.flash, ['relay/gemini-4-carbon']);
  assert.deepEqual(doc.models.tiers.pro, ['relay/gemini-4-carbon']);
  assert.ok(fs.existsSync(res.backup));
  // API key must not leak through summarizeGateway.
  assert.equal(JSON.stringify(res.summary).includes('test-key-123'), false);
  clearGateway(config);
  const after = readAgentConfig(config);
  assert.equal(after.doc.gateway, undefined);
  assert.equal(after.doc.models, undefined);
  assert.equal(after.doc.plugins.gsheets.enabled, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('gateway validation + brain pattern matching', () => {
  const { config, dir } = tempConfig();
  assert.throws(() => setGateway(config, { url: 'ftp://x', model: 'm', apiKey: 'k' }), /http/);
  assert.throws(() => setGateway(config, { url: 'https://', model: 'm', apiKey: 'k' }), /full http/);
  assert.throws(() => setGateway(config, { url: 'https://x', model: '', apiKey: 'k' }), /model/);
  assert.throws(() => setGateway(config, { url: 'https://x', model: 'm', wireProtocol: 'wire', apiKey: 'k' }), /wireProtocol/);
  assert.equal(patternMatches('carbon', 'relay/gemini-4-carbon'), true);
  assert.equal(patternMatches('carbon|neon', 'gemini-4-neon-high'), true);
  assert.equal(patternMatches('carbon', 'gpt-6.3-astra'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
