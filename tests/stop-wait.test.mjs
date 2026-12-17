// Tests for the Stop-hook background waiter (config.stop_wait).
// Runs the hook binary against an isolated temporary hub; no model calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const HOOK = path.join(ROOT, 'src', 'antigravity-hook.mjs');
const CONFIG_SRC = fs.existsSync(path.join(ROOT, 'config.json'))
  ? path.join(ROOT, 'config.json')
  : path.join(ROOT, 'config.example.json');

function makeHub() {
  const dir = fs.mkdtempSync(path.join(ROOT, 'state', 'tmp', 'stop-wait-'));
  fs.mkdirSync(path.join(dir, 'state', 'runs'), { recursive: true });
  const cfg = JSON.parse(fs.readFileSync(CONFIG_SRC, 'utf8'));
  cfg.hub_root = dir;
  cfg.stop_wait = { enabled: true, max_seconds: 30, poll_ms: 200 };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2), 'utf8');
  return { dir, env: { ...process.env, AGENT_BRIDGE_HUB: dir } };
}

function runHookSync(hub, event, payload) {
  const r = spawnSync(process.execPath, [HOOK, event], {
    input: JSON.stringify(payload), encoding: 'utf8', env: hub.env, timeout: 30000,
  });
  if (r.error) throw r.error;
  return { out: r.stdout.trim(), code: r.status };
}

function runHookAsync(hub, event, payload) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [HOOK, event], { env: hub.env });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', reject);
    p.on('close', (code) => resolve({ out: out.trim(), code }));
    p.stdin.end(JSON.stringify(payload));
  });
}

function writeRun(hub, runId, manifest) {
  const runDir = path.join(hub.dir, 'state', 'runs', runId);
  fs.mkdirSync(runDir, { recursive: true });
  const full = {
    run_id: runId,
    executor: 'codex',
    model: 'chatgpt/gpt-6.3-astra',
    workspace: path.join(hub.dir, 'workspace'),
    created_at: new Date().toISOString(),
    result_path: path.join(runDir, 'result.md'),
    ...manifest,
  };
  fs.writeFileSync(path.join(runDir, 'manifest.json'), JSON.stringify(full, null, 2), 'utf8');
  return { runDir, manifest: full };
}

function preToolPayload(conversationId, tool = 'bridge_delegate') {
  return {
    hookEventName: 'PreToolUse', conversationId, modelName: 'gemini-4-carbon-medium', transcriptPath: '',
    toolCall: { name: 'call_mcp_tool', args: { ServerName: 'agent-bridge', ToolName: tool } },
  };
}

function stopPayload(conversationId, extra = {}) {
  return {
    hookEventName: 'Stop', conversationId, modelName: 'gemini-4-carbon-medium',
    terminationReason: 'NO_TOOL_CALL', continuationActive: false, transcriptPath: '', ...extra,
  };
}

test('Stop hook waits for the session background run and returns continue once', async () => {
  const hub = makeHub();
  const conv = 'conv-test-' + Date.now();
  try {
    const pre = runHookSync(hub, 'PreToolUse', preToolPayload(conv));
    assert.equal(JSON.parse(pre.out).decision, 'allow');
    const markerDir = path.join(hub.dir, 'state', 'hook-stop-wait');
    assert.equal(fs.readdirSync(markerDir).length, 1);

    const runId = 'run-test-' + Date.now();
    const run = writeRun(hub, runId, { status: 'running' });
    const pending = runHookAsync(hub, 'Stop', stopPayload(conv));
    await new Promise((r) => setTimeout(r, 500));
    run.manifest.status = 'completed';
    run.manifest.result = { status: 'completed', kind: 'ok', summary: 'STOP_WAIT_OK' };
    run.manifest.final_message_excerpt = 'STOP_WAIT_OK';
    fs.writeFileSync(path.join(run.runDir, 'manifest.json'), JSON.stringify(run.manifest, null, 2), 'utf8');

    const stop = await pending;
    const parsed = JSON.parse(stop.out);
    assert.equal(parsed.decision, 'continue');
    assert.match(parsed.reason, /后台桥接运行已完成/);
    assert.match(parsed.reason, new RegExp(runId));
    assert.match(parsed.reason, /STOP_WAIT_OK/);
    assert.equal(fs.existsSync(markerDir) && fs.readdirSync(markerDir).length > 0, false);

    // The follow-up Stop (after Brain reports) must be allowed immediately.
    const second = runHookSync(hub, 'Stop', stopPayload(conv, { continuationActive: true }));
    assert.deepEqual(JSON.parse(second.out), {});
  } finally {
    fs.rmSync(hub.dir, { recursive: true, force: true });
  }
});

test('Stop hook reports paused runs via continue and clears its marker', async () => {
  const hub = makeHub();
  const conv = 'conv-paused-' + Date.now();
  try {
    runHookSync(hub, 'PreToolUse', preToolPayload(conv));
    const runId = 'run-paused-' + Date.now();
    const run = writeRun(hub, runId, { status: 'running' });
    const pending = runHookAsync(hub, 'Stop', stopPayload(conv));
    await new Promise((r) => setTimeout(r, 500));
    run.manifest.status = 'paused';
    run.manifest.result = { status: 'paused', kind: 'quota', summary: 'quota reached' };
    fs.writeFileSync(path.join(run.runDir, 'manifest.json'), JSON.stringify(run.manifest, null, 2), 'utf8');

    const stop = await pending;
    const parsed = JSON.parse(stop.out);
    assert.equal(parsed.decision, 'continue');
    assert.match(parsed.reason, /已暂停/);
    assert.match(parsed.reason, new RegExp(runId));
    const markerDir = path.join(hub.dir, 'state', 'hook-stop-wait');
    assert.equal(fs.existsSync(markerDir) && fs.readdirSync(markerDir).length > 0, false);
  } finally {
    fs.rmSync(hub.dir, { recursive: true, force: true });
  }
});

test('Stop hook allows stopping when there is no pending delegation', () => {
  const hub = makeHub();
  try {
    const stop = runHookSync(hub, 'Stop', stopPayload('conv-no-marker-' + Date.now()));
    assert.deepEqual(JSON.parse(stop.out), {});
  } finally {
    fs.rmSync(hub.dir, { recursive: true, force: true });
  }
});

test('stop_wait.enabled=false writes no marker and never waits', () => {
  const hub = makeHub();
  try {
    const cfgPath = path.join(hub.dir, 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.stop_wait.enabled = false;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
    const conv = 'conv-disabled-' + Date.now();
    const pre = runHookSync(hub, 'PreToolUse', preToolPayload(conv));
    assert.equal(JSON.parse(pre.out).decision, 'allow');
    assert.equal(fs.existsSync(path.join(hub.dir, 'state', 'hook-stop-wait')), false);
    const stop = runHookSync(hub, 'Stop', stopPayload(conv));
    assert.deepEqual(JSON.parse(stop.out), {});
  } finally {
    fs.rmSync(hub.dir, { recursive: true, force: true });
  }
});

test('Stop hook marks a dead-worker running run as interrupted and continues', () => {
  const hub = makeHub();
  const conv = 'conv-orphan-' + Date.now();
  try {
    runHookSync(hub, 'PreToolUse', preToolPayload(conv));
    const runId = 'run-orphan-' + Date.now();
    const run = writeRun(hub, runId, { status: 'running', worker_pid: 99999999 });
    const stop = runHookSync(hub, 'Stop', stopPayload(conv));
    const parsed = JSON.parse(stop.out);
    assert.equal(parsed.decision, 'continue');
    assert.match(parsed.reason, /failed|interrupted|中断/);
    assert.match(parsed.reason, new RegExp(runId));
    const after = JSON.parse(fs.readFileSync(path.join(run.runDir, 'manifest.json'), 'utf8'));
    assert.equal(after.status, 'failed');
    assert.equal(after.result.kind, 'interrupted');
    assert.ok(fs.existsSync(path.join(run.runDir, 'manifest.running-backup.json')));
    const markerDir = path.join(hub.dir, 'state', 'hook-stop-wait');
    assert.equal(fs.existsSync(markerDir) && fs.readdirSync(markerDir).length > 0, false);
  } finally {
    fs.rmSync(hub.dir, { recursive: true, force: true });
  }
});

test('Brain pause keeps the completion marker and the next PreInvocation injects the finished run', () => {
  const hub = makeHub();
  const conv = 'conv-pause-notify-' + Date.now();
  try {
    runHookSync(hub, 'PreToolUse', preToolPayload(conv));
    const runId = 'run-pause-notify-' + Date.now();
    const run = writeRun(hub, runId, { status: 'running' });

    // Brain fails while the background run is still active: pause, but keep a
    // deferred notification marker instead of dropping the run.
    const stop = runHookSync(hub, 'Stop', stopPayload(conv, { error: 'API error (attempt 1): request failed: EOF' }));
    assert.deepEqual(JSON.parse(stop.out), {});
    const quota = JSON.parse(fs.readFileSync(path.join(hub.dir, 'state', 'quota.json'), 'utf8'));
    assert.ok(quota.paused['brain:*']);
    const markerDir = path.join(hub.dir, 'state', 'hook-stop-wait');
    const markerFile = path.join(markerDir, fs.readdirSync(markerDir)[0]);
    assert.equal(JSON.parse(fs.readFileSync(markerFile, 'utf8')).needsNotify, true);

    // User clears the pause; the run finishes.
    fs.writeFileSync(path.join(hub.dir, 'state', 'quota.json'), JSON.stringify({ version: 1, paused: {} }), 'utf8');
    run.manifest.status = 'completed';
    run.manifest.result = { status: 'completed', kind: 'ok', summary: 'LATE_SIGNAL_OK' };
    run.manifest.final_message_excerpt = 'LATE_SIGNAL_OK';
    fs.writeFileSync(path.join(run.runDir, 'manifest.json'), JSON.stringify(run.manifest, null, 2), 'utf8');

    const pre = runHookSync(hub, 'PreInvocation', {
      hookEventName: 'PreInvocation', conversationId: conv, modelName: 'gemini-4-carbon-medium', transcriptPath: '',
    });
    const preParsed = JSON.parse(pre.out);
    const injected = preParsed.injectSteps && preParsed.injectSteps[0] && preParsed.injectSteps[0].systemMessage
      ? preParsed.injectSteps[0].systemMessage.systemMessage
      : '';
    assert.match(injected, /后台桥接运行已完成/);
    assert.match(injected, new RegExp(runId));
    assert.match(injected, /LATE_SIGNAL_OK/);
    assert.equal(fs.existsSync(markerDir) && fs.readdirSync(markerDir).length > 0, false);
  } finally {
    fs.rmSync(hub.dir, { recursive: true, force: true });
  }
});
