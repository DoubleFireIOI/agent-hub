// Tests for the brain model guard: Carbon and NEON are allowed; other models are rejected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const HOOK = path.join(ROOT, 'src', 'antigravity-hook.mjs');
const CONFIG_SRC = fs.existsSync(path.join(ROOT, 'config.json'))
  ? path.join(ROOT, 'config.json')
  : path.join(ROOT, 'config.example.json');

function makeHub() {
  const dir = fs.mkdtempSync(path.join(ROOT, 'state', 'tmp', 'brain-guard-'));
  fs.mkdirSync(path.join(dir, 'state', 'runs'), { recursive: true });
  const cfg = JSON.parse(fs.readFileSync(CONFIG_SRC, 'utf8'));
  cfg.hub_root = dir;
  cfg.brain = { ...(cfg.brain || {}), enforce_model: true, model_pattern: 'carbon|neon' };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2), 'utf8');
  return { dir, env: { ...process.env, AGENT_BRIDGE_HUB: dir } };
}

function runHook(hub, event, payload) {
  const r = spawnSync(process.execPath, [HOOK, event], {
    input: JSON.stringify(payload), encoding: 'utf8', env: hub.env, timeout: 30000,
  });
  if (r.error) throw r.error;
  return JSON.parse(r.stdout.trim() || '{}');
}

function preToolFor(model) {
  return {
    hookEventName: 'PreToolUse', conversationId: 'conv-guard', modelName: model, transcriptPath: '',
    toolCall: { name: 'call_mcp_tool', args: { ServerName: 'agent-bridge', ToolName: 'bridge_delegate' } },
  };
}

test('brain guard allows Carbon and NEON, rejects other models', () => {
  const hub = makeHub();
  try {
    assert.equal(runHook(hub, 'PreToolUse', preToolFor('gemini-4-carbon-high')).decision, 'allow');
    assert.equal(runHook(hub, 'PreToolUse', preToolFor('gemini-4-neon-high')).decision, 'allow');
    const denied = runHook(hub, 'PreToolUse', preToolFor('gpt-6.3-astra'));
    assert.equal(denied.decision, 'deny');
    assert.match(denied.reason, /Carbon|NEON/);
  } finally {
    fs.rmSync(hub.dir, { recursive: true, force: true });
  }
});

test('PreInvocation guard allows NEON and terminates on unsupported models', () => {
  const hub = makeHub();
  try {
    const cfgPath = path.join(hub.dir, 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.brain.enforce_scope = 'all';
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
    const neon = runHook(hub, 'PreInvocation', {
      hookEventName: 'PreInvocation', conversationId: 'conv-guard', modelName: 'gemini-4-neon-high', transcriptPath: '',
    });
    assert.equal(neon.terminationBehavior || '', '');
    const bad = runHook(hub, 'PreInvocation', {
      hookEventName: 'PreInvocation', conversationId: 'conv-guard', modelName: 'gpt-6.3-astra', transcriptPath: '',
    });
    assert.equal(bad.terminationBehavior, 'terminate');
  } finally {
    fs.rmSync(hub.dir, { recursive: true, force: true });
  }
});

function stopPayload(model, error) {
  return {
    hookEventName: 'Stop', conversationId: 'conv-stop', modelName: model,
    terminationReason: 'NO_TOOL_CALL', continuationActive: false, transcriptPath: '', error,
  };
}

test('image-generation 503 is a tool failure and does not pause the Brain', () => {
  const hub = makeHub();
  try {
    const imageError = 'image failed to generate: transport error (Unavailable, HTTP 503): No capacity available for model gemini-nano-banana-3 on the server: UNAVAILABLE (code 503): No capacity available for model gemini-nano-banana-3 on the server';
    runHook(hub, 'Stop', stopPayload('gemini-4-hydrogen-tiered-high', imageError));
    const quotaPath = path.join(hub.dir, 'state', 'quota.json');
    const quota = fs.existsSync(quotaPath) ? JSON.parse(fs.readFileSync(quotaPath, 'utf8')) : { paused: {} };
    assert.equal(quota.paused?.['brain:*'], undefined);
  } finally {
    fs.rmSync(hub.dir, { recursive: true, force: true });
  }
});

test('a real brain-model capacity error still pauses the Brain', () => {
  const hub = makeHub();
  try {
    const brainError = 'transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-carbon-medium on the server';
    runHook(hub, 'Stop', stopPayload('gemini-4-carbon-medium', brainError));
    const quota = JSON.parse(fs.readFileSync(path.join(hub.dir, 'state', 'quota.json'), 'utf8'));
    assert.ok(quota.paused?.['brain:*']);
    assert.match(String(quota.paused['brain:*'].kind || ''), /model_unavailable|api_error|quota/);
  } finally {
    fs.rmSync(hub.dir, { recursive: true, force: true });
  }
});
