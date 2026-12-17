// Tests for src/backends/dsh.mjs (AgentHub DSH executor backend).
//
// Run unit/offline tests (no model calls):
//   node --test tests/dsh.test.mjs
// Run the live smoke + resume test as well (consumes Bailian quota):
//   $env:DSH_LIVE='1'; node --test tests/dsh.test.mjs
//
// The live test is opt-in on purpose; the backend's live path was verified
// separately (see docs/research/dsh.md) and through the core E2E run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  resolveDsh,
  runDsh,
  parseCredentialRefs,
  parseEnvFile,
  pickNewestModel,
  parseDshEvents,
  buildOverlayYaml,
  buildDshArgs,
  quoteCmdArg,
} from '../src/backends/dsh.mjs';
import { classifyError } from '../src/quota.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TMP_ROOT = path.join(ROOT, 'state', 'tmp');
const CONFIG_PATH = fs.existsSync(path.join(ROOT, 'config.json'))
  ? path.join(ROOT, 'config.json')
  : path.join(ROOT, 'config.example.json');
const REAL_CONFIG = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const REAL_DSH = REAL_CONFIG.dsh || {};

const SPAWN_ENV = {
  ComSpec: process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe',
  SystemRoot: process.env.SystemRoot || 'C:\\Windows',
  PATH: process.env.PATH || '',
};

function makeTempDir(prefix) {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  return fs.mkdtempSync(path.join(TMP_ROOT, prefix));
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A fake `dsh.cmd` + Node script driven by the prompt ("MODE:XXX ...").
// It exercises the real cmd.exe quoting path, stdin delivery, argv shape,
// credential injection (only booleans/lengths are captured, never values),
// event/error parsing, and process-tree killing on timeout.
const FAKE_DSH_SOURCE = String.raw`
import { readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  process.stdout.write('9.9.9-fake\n');
  process.exitCode = 0;
} else {
  const capture = process.env.FAKE_DSH_CAPTURE || '';
  const prompt = readFileSync(0, 'utf8');
  const sidAt = argv.indexOf('--session-id');
  const sessionId = sidAt >= 0 && argv[sidAt + 1] ? argv[sidAt + 1] : 'session-fake-0001';
  const addAt = argv.indexOf('--add-dir');
  const record = {
    argv,
    cwd: process.cwd(),
    prompt,
    sessionId,
    addDir: addAt >= 0 ? argv[addAt + 1] : null,
    hasFakeToken: Boolean(process.env.FAKE_DSH_TOKEN),
    fakeTokenLen: (process.env.FAKE_DSH_TOKEN || '').length,
    hasBailianKey: Boolean(process.env.BAILIAN_API_KEY),
  };
  if (capture) writeFileSync(capture, JSON.stringify(record), 'utf8');
  const match = /^MODE:([A-Z_]+)/.exec(prompt.trim());
  const mode = match ? match[1] : 'OK';
  const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
  const completed = { kind: 'completed' };
  const reply = (text, usage) => {
    emit({ type: 'status', phase: 'step_start', turn: 1, step: 1 });
    if (text) emit({ type: 'text', text });
    emit({ type: 'status', phase: 'step_end', turn: 1, step: 1, usage });
    emit({ type: 'status', phase: 'turn_end', turn: 1, reason: completed });
    emit({ type: 'final', sessionId, reason: completed, text });
  };
  if (mode === 'RAWONLY') {
    process.stdout.write('fatal: plain stdout only\n');
    process.exitCode = 1;
  } else if (mode === 'BADSESSION') {
    const message = 'session "session-missing" does not exist; omit --session-id to start a new Session';
    emit({ type: 'error', message });
    process.stderr.write('dsh: ' + message + '\n');
    process.exitCode = 1;
  } else if (mode === 'SLEEP') {
    emit({ type: 'session', sessionId, cwd: process.cwd() });
    emit({ type: 'status', phase: 'turn_start', turn: 1 });
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    if (capture) {
      writeFileSync(capture + '.pids.json', JSON.stringify({ wrapperPid: process.pid, childPid: child.pid }), 'utf8');
    }
    setInterval(() => {}, 1000);
  } else {
    emit({ type: 'session', sessionId, cwd: process.cwd() });
    emit({ type: 'status', phase: 'turn_start', turn: 1 });
    if (mode === 'RAW') {
      emit({ type: 'status', phase: 'step_start', turn: 1, step: 1 });
      process.stdout.write('not a json banner\n');
      emit({ type: 'text', text: 'RAW_OK' });
      emit({ type: 'status', phase: 'step_end', turn: 1, step: 1, usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } });
      emit({ type: 'status', phase: 'turn_end', turn: 1, reason: completed });
      emit({ type: 'final', sessionId, reason: completed, text: 'RAW_OK' });
    } else if (mode === 'ERROR') {
      emit({ type: 'status', phase: 'step_start', turn: 1, step: 1 });
      emit({ type: 'status', phase: 'step_end', turn: 1, step: 1, usage: { inputTokens: 10, outputTokens: 0, totalTokens: 10 } });
      const reason = { kind: 'error', error: { code: 'QUOTA_EXCEEDED', message: 'insufficient quota for test model' } };
      emit({ type: 'status', phase: 'turn_end', turn: 1, reason });
      emit({ type: 'final', sessionId, reason, text: '' });
      process.stderr.write('dsh: QUOTA_EXCEEDED: insufficient quota for test model\n');
      process.exitCode = 1;
    } else if (mode === 'MISSING') {
      const reason = { kind: 'error', error: { code: 'MISSING_CREDENTIAL', message: 'no credential for provider route "bailian"; BAILIAN_API_KEY is not set' } };
      emit({ type: 'status', phase: 'turn_end', turn: 1, reason });
      emit({ type: 'final', sessionId, reason, text: '' });
      process.stderr.write('dsh: MISSING_CREDENTIAL: no credential for provider route "bailian"; BAILIAN_API_KEY is not set\n');
      process.exitCode = 1;
    } else if (mode === 'AUTH') {
      const reason = { kind: 'error', error: { code: 'AUTH', message: '401: Incorrect API key provided', status: 401 } };
      emit({ type: 'status', phase: 'turn_end', turn: 1, reason });
      emit({ type: 'final', sessionId, reason, text: '' });
      process.stderr.write('dsh: AUTH: 401: Incorrect API key provided\n');
      process.exitCode = 1;
    } else if (mode === 'UNKNOWNMODEL') {
      const reason = { kind: 'error', error: { code: 'UNKNOWN_MODEL', message: 'pi-ai provider "bailian" has no configured model "x"' } };
      emit({ type: 'status', phase: 'turn_end', turn: 1, reason });
      emit({ type: 'final', sessionId, reason, text: '' });
      process.stderr.write('dsh: UNKNOWN_MODEL: pi-ai provider "bailian" has no configured model "x"\n');
      process.exitCode = 1;
    } else {
      reply('FAKE_OK', { inputTokens: 100, outputTokens: 5, totalTokens: 105 });
    }
  }
}
`;

function makeFixture(t, { configOverrides = {} } = {}) {
  const dir = makeTempDir('dsh-test-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fakeDir = path.join(dir, 'fake cli');
  fs.mkdirSync(fakeDir, { recursive: true });
  const scriptPath = path.join(fakeDir, 'fake dsh.mjs');
  fs.writeFileSync(scriptPath, FAKE_DSH_SOURCE, 'utf8');
  const cmdPath = path.join(fakeDir, 'dsh fake.cmd');
  fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, 'utf8');
  const ws = path.join(dir, 'ws with space');
  const addDir = path.join(dir, 'add dir with space');
  const runDir = path.join(dir, 'run dir 1');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(addDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  const credFile = path.join(dir, 'credentials.yaml');
  fs.writeFileSync(
    credFile,
    [
      'version: 1',
      'records:',
      '  client-connection/browser-session:',
      '    kind: client-connection',
      '    payload:',
      '      token: should-not-be-read-into-refs',
      'refs:',
      '  BAILIAN_API_KEY: sk-test-fake',
      '  FAKE_DSH_TOKEN: sentinel-token-abc123',
      '',
    ].join('\n'),
    'utf8',
  );
  const capture = path.join(dir, 'capture.json');
  // Isolated DSH_HOME with a copy of the profile template so resolveDsh's
  // profile-existence check passes without touching ~/.dsh.
  const dshHome = path.join(dir, 'dsh home');
  fs.cpSync(path.join(ROOT, 'integrations', 'dsh', 'profile'), path.join(dshHome, 'profiles', 'agent-executor'), { recursive: true });
  const env = { ...SPAWN_ENV, DSH_HOME: dshHome, FAKE_DSH_CAPTURE: capture };
  const config = {
    dsh: {
      enabled: true,
      cli: cmdPath,
      cli_candidates: [],
      profile: 'agent-executor',
      provider: 'bailian',
      model: 'deepseek-v4.1-flash-1214',
      auto_upgrade: false,
      model_pattern: '^deepseek-v4\\.1-flash-\\d+$',
      models_url: 'https://models.invalid/v1/models',
      fallback_models: [],
      credential_file: credFile,
      credential_refs: ['BAILIAN_API_KEY', 'FAKE_DSH_TOKEN'],
      env_file: path.join(dir, 'no-such.env'),
      ...configOverrides,
    },
  };
  return { dir, fakeDir, cmdPath, scriptPath, ws, addDir, runDir, credFile, capture, env, config };
}

function baseRunOptions(fixture, extra = {}) {
  return {
    prompt: 'MODE:OK do the thing\n',
    workspace: fixture.ws,
    runDir: fixture.runDir,
    permission: 'workspace-write',
    addDirs: [fixture.addDir],
    timeoutMs: 30000,
    config: fixture.config,
    env: fixture.env,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Pure parsing / selection helpers
// ---------------------------------------------------------------------------

test('parseCredentialRefs reads only the top-level refs map and handles YAML quoting', () => {
  const yaml = [
    'version: 1',
    'records:',
    '  client-connection/browser-session:',
    '    kind: client-connection',
    '    payload:',
    '      token: should-not-leak',
    '      nested:',
    '        refs:',
    '          NOT_A_REF: nested-value',
    'refs:',
    '  PLAIN_KEY: plain-value',
    "  SINGLE_KEY: 'single ''quoted'' value'",
    '  DOUBLE_KEY: "double quoted value"',
    '  HASH_KEY: value-with-#-inside',
    '  COMMENTED_KEY: value # trailing comment',
    '  EMPTY_KEY: ""',
    'next_top_level: 1',
    '',
  ].join('\n');
  const refs = parseCredentialRefs(yaml);
  assert.deepEqual(refs, {
    PLAIN_KEY: 'plain-value',
    SINGLE_KEY: "single 'quoted' value",
    DOUBLE_KEY: 'double quoted value',
    HASH_KEY: 'value-with-#-inside',
    COMMENTED_KEY: 'value',
  });
  assert.equal(refs.NOT_A_REF, undefined);
  assert.equal(refs.EMPTY_KEY, undefined);
  // UTF-8 BOM (e.g. from PowerShell 5.1 Set-Content) must not break parsing.
  assert.deepEqual(parseCredentialRefs(`\uFEFF${yaml}`), refs);
});

test('parseCredentialRefs returns {} when refs is absent or malformed', () => {
  assert.deepEqual(parseCredentialRefs('version: 1\nrecords: {}\n'), {});
  assert.deepEqual(parseCredentialRefs(''), {});
  assert.deepEqual(parseCredentialRefs('refs: {}\n'), {});
});

test('parseEnvFile parses dotenv lines, export, quotes and comments', () => {
  const env = parseEnvFile([
    '# comment',
    'PLAIN=value',
    'export EXPORTED=yes',
    'SINGLE=\'single quoted\'',
    'DOUBLE="double quoted"',
    'WITH_COMMENT=value # trailing',
    'EMPTY=',
    'not a valid line',
    '',
  ].join('\n'));
  assert.deepEqual(env, {
    PLAIN: 'value',
    EXPORTED: 'yes',
    SINGLE: 'single quoted',
    DOUBLE: 'double quoted',
    WITH_COMMENT: 'value',
    EMPTY: '',
  });
});

test('pickNewestModel picks the highest numeric suffix matching the pattern', () => {
  const pattern = '^deepseek-v4\\.1-flash-\\d+$';
  const ids = [
    'deepseek-v4.1-flash',
    'deepseek-v4.1-flash-0925',
    'deepseek-v4.1-flash-1017',
    'deepseek-v4.1-flash-1214',
    'deepseek-v4.1-flash-999',
    'vanchin/deepseek-v4.1-flash-1214',
    'deepseek-v4-flash-0731',
  ];
  assert.equal(pickNewestModel(ids, pattern), 'deepseek-v4.1-flash-1214');
  assert.equal(pickNewestModel(['deepseek-v4.1-flash-999', 'deepseek-v4.1-flash-1214'], pattern), 'deepseek-v4.1-flash-1214');
  assert.equal(pickNewestModel(['deepseek-v4.1-flash-1017'], pattern), 'deepseek-v4.1-flash-1017');
  assert.equal(pickNewestModel(['deepseek-v4-flash-0731'], pattern), null);
  assert.equal(pickNewestModel([], pattern), null);
  assert.equal(pickNewestModel(['deepseek-v4.1-flash-1017'], new RegExp(pattern)), 'deepseek-v4.1-flash-1017');
  assert.equal(pickNewestModel(['deepseek-v4.1-flash-1017'], '['), null);
});

test('parseDshEvents extracts session, final text, errors and summed usage', () => {
  const raw = [
    JSON.stringify({ type: 'session', sessionId: 'session-abc', cwd: 'C:\\ws' }),
    JSON.stringify({ type: 'status', phase: 'turn_start', turn: 1 }),
    JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 1 }),
    JSON.stringify({ type: 'tool_call', tool: 'write', input: { file_path: 'x.txt' } }),
    JSON.stringify({ type: 'tool_result', status: 'completed', result: 'ok' }),
    JSON.stringify({ type: 'status', phase: 'step_end', turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, cacheReadTokens: 50 } }),
    JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 2 }),
    JSON.stringify({ type: 'thinking', text: 'hmm' }),
    JSON.stringify({ type: 'text', text: 'first text' }),
    JSON.stringify({ type: 'status', phase: 'step_end', turn: 1, step: 2, usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 } }),
    JSON.stringify({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'completed' } }),
    JSON.stringify({ type: 'final', sessionId: 'session-abc', reason: { kind: 'completed' }, text: 'FINAL ANSWER' }),
  ].join('\n');
  const summary = parseDshEvents(raw);
  assert.equal(summary.sessionId, 'session-abc');
  assert.equal(summary.finalText, 'FINAL ANSWER');
  assert.equal(summary.finalReason.kind, 'completed');
  assert.equal(summary.sawError, false);
  assert.equal(summary.errorMessages.length, 0);
  assert.equal(summary.errorCodes.length, 0);
  assert.equal(summary.malformed.length, 0);
  assert.equal(summary.usageSteps, 2);
  assert.deepEqual(summary.usage, { inputTokens: 120, outputTokens: 15, totalTokens: 135, cacheReadTokens: 50 });
  assert.equal(summary.events.length, 12);
});

test('parseDshEvents surfaces quota / missing-credential / auth errors from events', () => {
  const make = (code, message, status) => [
    JSON.stringify({ type: 'session', sessionId: 'session-err', cwd: 'C:\\ws' }),
    JSON.stringify({ type: 'status', phase: 'turn_start', turn: 1 }),
    JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 1 }),
    JSON.stringify({ type: 'status', phase: 'step_end', turn: 1, step: 1, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }),
    JSON.stringify({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'error', error: { code, message, ...(status ? { status } : {}) } } }),
    JSON.stringify({ type: 'final', sessionId: 'session-err', reason: { kind: 'error', error: { code, message } }, text: '' }),
  ].join('\n');
  const quota = parseDshEvents(make('QUOTA_EXCEEDED', 'insufficient quota for model'));
  assert.equal(quota.sessionId, 'session-err');
  assert.equal(quota.finalText, '');
  assert.equal(quota.sawError, true);
  assert.deepEqual(quota.errorCodes, ['QUOTA_EXCEEDED']);
  assert.deepEqual(quota.errorMessages, ['QUOTA_EXCEEDED: insufficient quota for model']);
  assert.equal(classifyError({ exitCode: 1, errorText: quota.errorMessages.join('\n'), backend: 'dsh' }).kind, 'quota');

  const missing = parseDshEvents(make('MISSING_CREDENTIAL', 'no credential for provider route "bailian"; BAILIAN_API_KEY is not set'));
  assert.equal(classifyError({ exitCode: 1, errorText: missing.errorMessages.join('\n'), backend: 'dsh' }).kind, 'missing_credential');

  const auth = parseDshEvents(make('AUTH', '401: Incorrect API key provided', 401));
  assert.equal(classifyError({ exitCode: 1, errorText: auth.errorMessages.join('\n'), backend: 'dsh' }).kind, 'auth');

  const unknown = parseDshEvents(make('UNKNOWN_MODEL', 'pi-ai provider "bailian" has no configured model "x"'));
  assert.equal(classifyError({ exitCode: 1, errorText: unknown.errorMessages.join('\n'), backend: 'dsh' }).kind, 'model_unavailable');
});

test('parseDshEvents handles malformed stdout and falls back to the last text event', () => {
  const raw = [
    'dsh: some launcher banner',
    JSON.stringify({ type: 'session', sessionId: 'session-partial', cwd: 'C:\\ws' }),
    JSON.stringify({ type: 'text', text: 'PARTIAL TEXT' }),
    'another raw line',
  ].join('\n');
  const summary = parseDshEvents(raw);
  assert.equal(summary.sessionId, 'session-partial');
  assert.equal(summary.finalText, 'PARTIAL TEXT');
  assert.equal(summary.malformed.length, 2);
  assert.equal(summary.sawError, false);
  assert.equal(summary.usage, null);
  assert.equal(summary.usageSteps, 0);

  const errorEvent = parseDshEvents(`${JSON.stringify({ type: 'error', message: 'boom' })}\n`);
  assert.equal(errorEvent.sawError, true);
  assert.deepEqual(errorEvent.errorMessages, ['boom']);
});

test('buildOverlayYaml restates provider routes, adds upgraded models and sets the default model', () => {
  const yaml = buildOverlayYaml({
    provider: 'bailian',
    model: 'deepseek-v4.1-flash-1300',
    configuredModel: 'deepseek-v4.1-flash-1214',
    fallbackModels: [
      { provider: 'codexplus', model: 'deepseek-v4-flash' },
      { provider: 'codexplus', model: 'gpt-6-astra' },
    ],
  });
  assert.equal(yaml.startsWith('\uFEFF'), false, 'overlay must be UTF-8 without BOM');
  assert.match(yaml, /^- id: llm-pi-ai$/m);
  assert.match(yaml, /^- id: agent-default-model$/m);
  assert.match(yaml, /providers:\n\s+bailian:/);
  assert.match(yaml, /providers:[\s\S]*codexplus:/);
  assert.match(yaml, /^\s+baseURL: "https:\/\/dashscope\.aliyuncs\.com\/compatible-mode\/v1"$/m);
  assert.match(yaml, /^\s+baseURL: "http:\/\/127\.0\.0\.1:57321\/gw\/dsh\/v1"$/m);
  assert.match(yaml, /maxRetries: 0/);
  // upgraded model and configured baseline are both configured on bailian
  assert.match(yaml, /- id: deepseek-v4\.1-flash-1300/);
  assert.match(yaml, /- id: deepseek-v4\.1-flash-1214/);
  assert.match(yaml, /- id: deepseek-v4-flash/);
  assert.match(yaml, /- id: gpt-6-astra/);
  // agent-default-model points at the resolved pair
  assert.match(yaml, /- id: agent-default-model\n  config:\n    provider: bailian\n    model: deepseek-v4\.1-flash-1300\n$/);
  assert.throws(() => buildOverlayYaml({ provider: 'nope', model: 'm' }), /unsupported DSH provider/);
  assert.throws(() => buildOverlayYaml({ provider: 'bailian', model: '' }), /model is required/);
});

test('buildOverlayYaml supports a codexplus default model', () => {
  const yaml = buildOverlayYaml({
    provider: 'codexplus',
    model: 'deepseek-v4-flash',
    fallbackModels: [{ provider: 'codexplus', model: 'gpt-6-astra' }],
  });
  assert.match(yaml, /- id: agent-default-model\n  config:\n    provider: codexplus\n    model: deepseek-v4-flash\n$/);
  assert.match(yaml, /providers:\n\s+bailian:/);
  assert.match(yaml, /- id: deepseek-v4\.1-flash-1214/);
});

test('buildDshArgs maps the contract flags onto the verified invocation', () => {
  const args = buildDshArgs({
    profile: 'agent-executor',
    patchPath: 'C:\\run dir\\agent-default-model.patch.yml',
    permissionMode: 'workspace-write',
    addDirs: ['C:\\shared', 'C:\\other dir'],
    resumeSessionId: 'session-123',
  });
  assert.deepEqual(args, [
    '--profile', 'agent-executor',
    '--patch', 'C:\\run dir\\agent-default-model.patch.yml',
    '--json',
    '--permission-mode', 'workspace-write',
    '--approval-policy', 'never',
    '--add-dir', 'C:\\shared',
    '--add-dir', 'C:\\other dir',
    '--session-id', 'session-123',
    '-',
  ]);
  const fresh = buildDshArgs({ profile: 'p', patchPath: 'x.yml' });
  assert.deepEqual(fresh.slice(-1), ['-']);
  assert.equal(fresh.includes('--session-id'), false);
  assert.throws(() => buildDshArgs({ profile: 'p' }), /patchPath is required/);
});

test('quoteCmdArg quotes paths with spaces and cmd metacharacters only when needed', () => {
  assert.equal(quoteCmdArg('--profile'), '--profile');
  assert.equal(quoteCmdArg('D:\\Programs\\DeepSeek Harness\\dsh.cmd'), '"D:\\Programs\\DeepSeek Harness\\dsh.cmd"');
  assert.equal(quoteCmdArg('a&b'), '"a&b"');
  assert.equal(quoteCmdArg(''), '""');
  assert.equal(quoteCmdArg('C:\\a\\b-c_d.e=f+g'), 'C:\\a\\b-c_d.e=f+g');
});

// ---------------------------------------------------------------------------
// resolveDsh with a fake CLI / fake /models endpoint (offline)
// ---------------------------------------------------------------------------

test('resolveDsh auto-upgrades to the newest matching Bailian model and never leaks credential values', async (t) => {
  const fixture = makeFixture(t, { configOverrides: { auto_upgrade: true, models_url: 'https://models.invalid/v1/models' } });
  let fetchCalls = 0;
  const fetchImpl = async (url, opts) => {
    fetchCalls += 1;
    assert.equal(url, 'https://models.invalid/v1/models');
    assert.equal(opts.headers.Authorization, 'Bearer sk-test-fake');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          { id: 'deepseek-v4.1-flash' },
          { id: 'deepseek-v4.1-flash-1017' },
          { id: 'deepseek-v4.1-flash-1214' },
          { id: 'deepseek-v4.1-flash-1300' },
          { id: 'vanchin/deepseek-v4.1-flash-1300' },
          { id: 'deepseek-v4-flash-0731' },
        ],
      }),
    };
  };
  const res = await resolveDsh({ config: fixture.config, env: fixture.env, fetchImpl });
  assert.equal(fetchCalls, 1);
  assert.equal(res.cli, fixture.cmdPath);
  assert.equal(res.version, '9.9.9-fake');
  assert.equal(res.cliSource, 'config');
  assert.equal(res.provider, 'bailian');
  assert.equal(res.model, 'deepseek-v4.1-flash-1300');
  assert.equal(res.source, 'models-api');
  assert.deepEqual(res.fallbackModels, []);
  assert.deepEqual(res.credentials.found, ['BAILIAN_API_KEY', 'FAKE_DSH_TOKEN']);
  assert.deepEqual(res.credentials.missing, []);
  assert.deepEqual(res.credentials.injected, ['BAILIAN_API_KEY', 'FAKE_DSH_TOKEN']);
  assert.equal(res.warnings.length, 0, `unexpected warnings: ${res.warnings.join(' | ')}`);

  const serialized = JSON.stringify(res);
  for (const secret of ['sk-test-fake', 'sentinel-token-abc123', 'should-not-be-read-into-refs']) {
    assert.equal(serialized.includes(secret), false, 'resolve result must not contain credential values');
  }
});

test('resolveDsh falls back to the configured model when /models fails', async (t) => {
  const fixture = makeFixture(t, { configOverrides: { auto_upgrade: true, models_url: 'https://models.invalid/v1/models' } });
  const fetchImpl = async () => {
    throw new Error('fetch failed');
  };
  const res = await resolveDsh({ config: fixture.config, env: fixture.env, fetchImpl });
  assert.equal(res.model, 'deepseek-v4.1-flash-1214');
  assert.equal(res.source, 'config');
  assert.ok(res.warnings.some((w) => /model auto-upgrade failed \(fetch failed\)/.test(w)), res.warnings.join(' | '));

  const httpFail = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const res2 = await resolveDsh({ config: fixture.config, env: fixture.env, fetchImpl: httpFail });
  assert.equal(res2.model, 'deepseek-v4.1-flash-1214');
  assert.ok(res2.warnings.some((w) => /HTTP 503/.test(w)), res2.warnings.join(' | '));
});

test('resolveDsh honours modelOverride and providerOverride without calling /models', async (t) => {
  const fixture = makeFixture(t, {
    configOverrides: {
      auto_upgrade: true,
      models_url: 'https://models.invalid/v1/models',
      fallback_models: [{ provider: 'codexplus', model: 'deepseek-v4-flash' }, { provider: 'codexplus', model: 'gpt-6-astra' }],
    },
  });
  const fetchImpl = async () => {
    throw new Error('fetch must not be called when modelOverride is set');
  };
  const override = await resolveDsh({
    config: fixture.config,
    env: fixture.env,
    modelOverride: 'deepseek-v4.1-flash-1017',
    fetchImpl,
  });
  assert.equal(override.model, 'deepseek-v4.1-flash-1017');
  assert.equal(override.provider, 'bailian');
  assert.equal(override.source, 'override');
  assert.ok(override.warnings.some((w) => /fallback provider "codexplus" credential CODEXPLUS_GATEWAY_KEY is not available/.test(w)));

  const codex = await resolveDsh({
    config: fixture.config,
    env: fixture.env,
    providerOverride: 'codexplus',
    fetchImpl,
  });
  assert.equal(codex.provider, 'codexplus');
  assert.equal(codex.model, 'deepseek-v4-flash');
  assert.equal(codex.source, 'fallback-config');
  assert.ok(
    codex.warnings.some((w) => /provider "codexplus" credential CODEXPLUS_GATEWAY_KEY is not available/.test(w)),
    codex.warnings.join(' | '),
  );
});

test('resolveDsh warns about a missing primary credential and skips auto-upgrade', async (t) => {
  const fixture = makeFixture(t, { configOverrides: { auto_upgrade: true } });
  // credentials file with no BAILIAN_API_KEY refs and an env without it
  fs.writeFileSync(path.join(fixture.dir, 'empty-credentials.yaml'), 'version: 1\nrefs:\n  SOME_OTHER_KEY: x\n', 'utf8');
  fixture.config.dsh.credential_file = path.join(fixture.dir, 'empty-credentials.yaml');
  fixture.config.dsh.credential_refs = ['BAILIAN_API_KEY'];
  const fetchImpl = async () => {
    throw new Error('fetch must not be called without a Bailian key');
  };
  const res = await resolveDsh({ config: fixture.config, env: fixture.env, fetchImpl });
  assert.equal(res.model, 'deepseek-v4.1-flash-1214');
  assert.ok(res.warnings.some((w) => /provider "bailian" credential BAILIAN_API_KEY is not available/.test(w)), res.warnings.join(' | '));
  assert.ok(res.warnings.some((w) => /model auto-upgrade skipped/.test(w)), res.warnings.join(' | '));
  assert.deepEqual(res.credentials.missing, ['BAILIAN_API_KEY']);
  assert.equal(res.credentials.found.includes('BAILIAN_API_KEY'), false);
});

test('resolveDsh rejects an unsupported provider and a missing CLI', async (t) => {
  const fixture = makeFixture(t);
  await assert.rejects(
    resolveDsh({ config: fixture.config, env: fixture.env, providerOverride: 'nope' }),
    /unsupported DSH provider "nope"/,
  );

  const missing = makeFixture(t, { configOverrides: { cli: path.join('C:\\nonexistent', 'dsh missing.cmd'), cli_candidates: [] } });
  const noPathEnv = { ...SPAWN_ENV, PATH: '' };
  await assert.rejects(resolveDsh({ config: missing.config, env: noPathEnv }), /DSH CLI not found/);
});

test('resolveDsh matches real profile/template assumptions for cli_candidates when cli is auto', async (t) => {
  const fixture = makeFixture(t, { configOverrides: { cli: 'auto', cli_candidates: ['C:\\nonexistent\\dsh.cmd', null] } });
  // Put the fake CLI on DSH_CLI (env override) and keep the configured candidate list stale.
  const res = await resolveDsh({
    config: fixture.config,
    env: { ...fixture.env, DSH_CLI: fixture.cmdPath },
  });
  assert.equal(res.cli, fixture.cmdPath);
  assert.equal(res.cliSource, 'env');
});

// ---------------------------------------------------------------------------
// runDsh with a fake CLI (offline, real cmd.exe quoting)
// ---------------------------------------------------------------------------

test('runDsh runs with the contract args, stdin prompt, credential injection and artifact files', async (t) => {
  const fixture = makeFixture(t);
  const logs = [];
  let spawnedPid = null;
  const prompt = 'MODE:OK create the file and reply\n';
  const res = await runDsh(
    baseRunOptions(fixture, {
      prompt,
      log: (line) => logs.push(String(line)),
      onSpawn: (child) => {
        spawnedPid = child.pid;
      },
    }),
  );

  assert.equal(res.ok, true, `errorText=${res.errorText}`);
  assert.equal(res.exitCode, 0);
  assert.equal(res.timedOut, false);
  assert.equal(res.sessionId, 'session-fake-0001');
  assert.equal(res.finalText, 'FAKE_OK');
  assert.equal(res.errorText, '');
  assert.equal(res.model, 'deepseek-v4.1-flash-1214');
  assert.equal(res.provider, 'bailian');
  assert.equal(res.cli, fixture.cmdPath);
  assert.equal(res.version, '9.9.9-fake');
  assert.deepEqual(res.usage, { inputTokens: 100, outputTokens: 5, totalTokens: 105 });
  assert.equal(typeof spawnedPid, 'number');

  for (const p of [res.stdoutPath, res.stderrPath, res.eventsPath, res.patchPath, res.metaPath]) {
    assert.ok(fs.existsSync(p), `missing artifact ${p}`);
    assert.ok(p.startsWith(fixture.runDir), `artifact outside runDir: ${p}`);
  }
  const eventsText = fs.readFileSync(res.eventsPath, 'utf8');
  assert.ok(eventsText.includes('"type":"session"'));
  assert.ok(eventsText.includes('"type":"final"'));
  assert.ok(eventsText.includes('"FAKE_OK"'));
  assert.equal(fs.readFileSync(res.stderrPath, 'utf8'), '');
  assert.match(fs.readFileSync(res.patchPath, 'utf8'), /- id: agent-default-model\n  config:\n    provider: bailian\n    model: deepseek-v4\.1-flash-1214/);

  // The fake captured what the child actually received.
  const captured = JSON.parse(fs.readFileSync(fixture.capture, 'utf8'));
  assert.equal(captured.prompt, prompt);
  assert.equal(captured.cwd.toLowerCase(), fixture.ws.toLowerCase());
  assert.equal(captured.addDir, fixture.addDir);
  assert.equal(captured.sessionId, 'session-fake-0001');
  assert.equal(captured.hasFakeToken, true, 'credential ref FAKE_DSH_TOKEN must be injected into child env');
  assert.equal(captured.fakeTokenLen, 'sentinel-token-abc123'.length);
  assert.equal(captured.hasBailianKey, true);
  assert.deepEqual(captured.argv, [
    '--profile', 'agent-executor',
    '--patch', res.patchPath,
    '--json',
    '--permission-mode', 'workspace-write',
    '--approval-policy', 'never',
    '--add-dir', fixture.addDir,
    '-',
  ]);

  // No secret values in logs, metadata, or the returned result.
  const metaText = fs.readFileSync(res.metaPath, 'utf8');
  const all = `${logs.join('\n')}\n${metaText}\n${JSON.stringify(res)}`;
  for (const secret of ['sk-test-fake', 'sentinel-token-abc123', 'should-not-be-read-into-refs']) {
    assert.equal(all.includes(secret), false, 'secret value leaked into logs/meta/result');
  }
  assert.equal(metaText.includes('FAKE_DSH_TOKEN'), true, 'metadata should list credential ref names');
});

test('runDsh resumes with --session-id and echoes the resumed session id', async (t) => {
  const fixture = makeFixture(t);
  const res = await runDsh(
    baseRunOptions(fixture, {
      prompt: 'MODE:OK continue\n',
      resumeSessionId: 'session-resume-123',
    }),
  );
  assert.equal(res.ok, true, res.errorText);
  assert.equal(res.sessionId, 'session-resume-123');
  const captured = JSON.parse(fs.readFileSync(fixture.capture, 'utf8'));
  const idx = captured.argv.indexOf('--session-id');
  assert.ok(idx > 0);
  assert.equal(captured.argv[idx + 1], 'session-resume-123');
  assert.equal(captured.argv[captured.argv.length - 1], '-');
});

test('runDsh error events produce errorText that quota.mjs classifies correctly', async (t) => {
  const cases = [
    ['ERROR', 'quota', /QUOTA_EXCEEDED/],
    ['MISSING', 'missing_credential', /MISSING_CREDENTIAL/],
    ['AUTH', 'auth', /401/],
    ['UNKNOWNMODEL', 'model_unavailable', /UNKNOWN_MODEL/],
  ];
  for (const [mode, expectedKind, pattern] of cases) {
    const fixture = makeFixture(t);
    const res = await runDsh(baseRunOptions(fixture, { prompt: `MODE:${mode} run\n` }));
    assert.equal(res.ok, false, `${mode}: expected failure`);
    assert.equal(res.exitCode, 1, `${mode}: exit code`);
    assert.equal(res.timedOut, false);
    assert.equal(res.sessionId, 'session-fake-0001', `${mode}: session id should still be reported`);
    assert.equal(res.finalText, '', `${mode}: final text`);
    assert.match(res.errorText, pattern, `${mode}: errorText=${res.errorText}`);
    const cls = classifyError({ exitCode: res.exitCode, errorText: res.errorText, backend: 'dsh' });
    assert.equal(cls.kind, expectedKind, `${mode}: classified as ${cls.kind} (${res.errorText})`);
    assert.equal(fs.readFileSync(res.stderrPath, 'utf8').includes('dsh:'), true);
  }
});

test('runDsh handles raw stdout, direct error events and a bad resume id', async (t) => {
  // raw banner on stdout is kept as _raw in events.jsonl and does not break parsing
  {
    const fixture = makeFixture(t);
    const res = await runDsh(baseRunOptions(fixture, { prompt: 'MODE:RAW run\n' }));
    assert.equal(res.ok, true, res.errorText);
    assert.equal(res.finalText, 'RAW_OK');
    assert.ok(res.warnings.some((w) => /non-JSON line/.test(w)), res.warnings.join(' | '));
    const eventsText = fs.readFileSync(res.eventsPath, 'utf8');
    assert.ok(eventsText.includes('"_raw"'));
    assert.ok(eventsText.includes('not a json banner'));
    assert.ok(fs.readFileSync(res.stdoutPath, 'utf8').includes('not a json banner'));
  }
  // plain non-JSON stdout on a failing run becomes errorText
  {
    const fixture = makeFixture(t);
    const res = await runDsh(baseRunOptions(fixture, { prompt: 'MODE:RAWONLY run\n' }));
    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 1);
    assert.match(res.errorText, /fatal: plain stdout only/);
    assert.ok(res.warnings.some((w) => /non-JSON line/.test(w)));
  }
  // direct `{type:"error"}` event (unknown session) => sessionId stays null
  {
    const fixture = makeFixture(t);
    const res = await runDsh(
      baseRunOptions(fixture, {
        prompt: 'MODE:BADSESSION run\n',
        resumeSessionId: 'session-missing',
      }),
    );
    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 1);
    assert.equal(res.sessionId, null, 'a resume target that DSH could not adopt must not be reported as known');
    assert.match(res.errorText, /does not exist/);
    const eventsText = fs.readFileSync(res.eventsPath, 'utf8');
    assert.ok(eventsText.includes('"type":"error"'));
  }
});

test('runDsh timeout kills the whole process tree and reports timedOut', { timeout: 30000 }, async (t) => {
  const fixture = makeFixture(t);
  const res = await runDsh(
    baseRunOptions(fixture, {
      prompt: 'MODE:SLEEP run\n',
      timeoutMs: 1500,
      resumeSessionId: 'session-timeout-resume',
    }),
  );
  assert.equal(res.timedOut, true);
  assert.equal(res.ok, false);
  assert.notEqual(res.exitCode, 0);
  assert.match(res.errorText, /timed out after 1500ms/);
  assert.match(res.errorText, /process tree was killed/);
  assert.equal(res.sessionId, 'session-timeout-resume');
  const pidsPath = `${fixture.capture}.pids.json`;
  assert.ok(fs.existsSync(pidsPath), 'fake CLI should have recorded its pids');
  const { wrapperPid, childPid } = JSON.parse(fs.readFileSync(pidsPath, 'utf8'));
  assert.equal(typeof wrapperPid, 'number');
  assert.equal(typeof childPid, 'number');
  // Give Windows a moment to reap the killed tree.
  let alive = true;
  for (let i = 0; i < 20 && alive; i += 1) {
    await sleep(150);
    alive = isAlive(wrapperPid) || isAlive(childPid);
  }
  assert.equal(alive, false, `process tree still alive: wrapper=${wrapperPid} child=${childPid}`);
});

test('runDsh returns a failure result when the CLI is missing', async (t) => {
  const fixture = makeFixture(t, { configOverrides: { cli: path.join('C:\\nonexistent', 'dsh missing.cmd'), cli_candidates: [] } });
  const res = await runDsh(
    baseRunOptions(fixture, {
      env: { ...SPAWN_ENV, PATH: '' },
      timeoutMs: 5000,
    }),
  );
  assert.equal(res.ok, false);
  assert.equal(res.exitCode, null);
  assert.equal(res.timedOut, false);
  assert.match(res.errorText, /DSH CLI not found/);
  assert.equal(res.cli, '');
  for (const p of [res.stdoutPath, res.stderrPath, res.eventsPath]) {
    assert.ok(fs.existsSync(p), `missing artifact ${p}`);
  }
  assert.ok(fs.existsSync(res.metaPath));
});

test('runDsh rejects missing prompt/workspace/runDir as argument errors', async () => {
  await assert.rejects(runDsh({ workspace: 'C:\\x', runDir: 'C:\\y' }), /prompt is required/);
  await assert.rejects(runDsh({ prompt: 'x', workspace: '', runDir: 'C:\\y' }), /workspace is required/);
  await assert.rejects(runDsh({ prompt: 'x', workspace: 'C:\\x' }), /runDir is required/);
});

// ---------------------------------------------------------------------------
// Offline integration: the real DSH CLI composes our overlay last
// ---------------------------------------------------------------------------

const HOSTILE_HOME_PATCH = [
  '# Simulates a dynamic Codex++-style $DSH_HOME/cordis.patch.yml that replaces',
  '# the provider routes wholesale and points agent-default-model at codexplus.',
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      codexplus:',
  '        displayName: Codex++',
  '        apiKeyEnv: CODEXPLUS_GATEWAY_KEY',
  '        api: openai-completions',
  '        baseURL: http://127.0.0.1:57321/gw/dsh/v1',
  '        models:',
  '          - id: gpt-6-astra',
  '            name: GPT-6-Astra',
  '            input:',
  '              - text',
  '- id: agent-default-model',
  '  config:',
  '    provider: codexplus',
  '    model: gpt-6-astra',
  '',
].join('\n');

function findRealCli() {
  const explicit = REAL_DSH.cli && REAL_DSH.cli !== 'auto' ? REAL_DSH.cli : null;
  if (explicit && fs.existsSync(explicit)) return explicit;
  for (const cand of REAL_DSH.cli_candidates || []) {
    if (typeof cand === 'string' && fs.existsSync(cand)) return cand;
  }
  return null;
}

function runRealDsh(cli, args, env, timeout = 60000) {
  if (process.platform !== 'win32') {
    return spawnSync(cli, args, { env, encoding: 'utf8', timeout });
  }
  const full = `"${cli}" ${args.map(quoteCmdArg).join(' ')}`;
  return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${full}"`], {
    env,
    encoding: 'utf8',
    timeout,
    windowsVerbatimArguments: true,
    windowsHide: true,
  });
}

test('offline: the run overlay outranks a hostile $DSH_HOME/cordis.patch.yml and restores bailian', { timeout: 120000 }, async (t) => {
  const cli = findRealCli();
  if (!cli) {
    t.skip('DSH CLI not installed');
    return;
  }
  const dir = makeTempDir('dsh-overlay-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'dsh home');
  fs.cpSync(path.join(ROOT, 'integrations', 'dsh', 'profile'), path.join(home, 'profiles', 'agent-executor'), { recursive: true });
  fs.writeFileSync(path.join(home, 'cordis.patch.yml'), HOSTILE_HOME_PATCH, 'utf8');
  const overlayPath = path.join(dir, 'overlay.yml');
  fs.writeFileSync(
    overlayPath,
    buildOverlayYaml({
      provider: 'bailian',
      model: 'deepseek-v4.1-flash-1300',
      configuredModel: 'deepseek-v4.1-flash-1214',
      fallbackModels: [
        { provider: 'codexplus', model: 'deepseek-v4-flash' },
        { provider: 'codexplus', model: 'gpt-6-astra' },
      ],
    }),
    'utf8',
  );
  const env = { ...process.env, DSH_HOME: home };

  // Without our overlay the machine-local home patch wins: gpt-6-astra via
  // codexplus, and bailian is gone (config replacement is wholesale).
  const bare = runRealDsh(cli, ['--profile', 'agent-executor', '--dump-config'], env);
  assert.equal(bare.status, 0, `dump-config (no overlay) failed: ${bare.stderr}`);
  assert.match(bare.stdout, /- id: agent-default-model\r?\n  name: '@deepseek-ai\/dsh-agent-default-model'\r?\n  config:\r?\n    provider: codexplus\r?\n    model: gpt-6-astra/);
  assert.equal(bare.stdout.includes('bailian:'), false);

  // With the overlay generated by the backend, the overlay is applied last:
  // bailian is back, the upgraded model is configured, and it is the default.
  const patched = runRealDsh(cli, ['--profile', 'agent-executor', '--patch', overlayPath, '--dump-config'], env);
  assert.equal(patched.status, 0, `dump-config (overlay) failed: ${patched.stderr}`);
  assert.match(patched.stdout, /- id: agent-default-model\r?\n  name: '@deepseek-ai\/dsh-agent-default-model'\r?\n  config:\r?\n    provider: bailian\r?\n    model: deepseek-v4\.1-flash-1300/);
  assert.match(patched.stdout, /bailian:/);
  assert.match(patched.stdout, /- id: deepseek-v4\.1-flash-1300/);
  assert.match(patched.stdout, /- id: deepseek-v4\.1-flash-1214/);
  assert.match(patched.stdout, /- id: gpt-6-astra/);
  const patchedBy = (patched.stdout.match(/# == .*patched by [^\n]*/g) || []).filter((l) => l.includes('overlay.yml'));
  assert.ok(patchedBy.length >= 2, 'overlay should be recorded as patching llm-pi-ai and agent-default-model');
});

// ---------------------------------------------------------------------------
// Live smoke (opt-in: consumes Bailian quota; set DSH_LIVE=1)
// ---------------------------------------------------------------------------

function liveSkipReason() {
  if (process.env.DSH_LIVE !== '1') return 'live tests are opt-in; set DSH_LIVE=1 to run';
  if (process.env.DSH_SKIP_LIVE === '1') return 'DSH_SKIP_LIVE=1';
  const credFile = REAL_DSH.credential_file || path.join(process.env.USERPROFILE || '', '.dsh', '.credentials.yaml');
  let refs = {};
  try {
    refs = parseCredentialRefs(fs.readFileSync(credFile, 'utf8'));
  } catch {}
  if (!process.env.BAILIAN_API_KEY && !refs.BAILIAN_API_KEY) return 'BAILIAN_API_KEY is not available in env or credentials file';
  if (!findRealCli()) return 'DSH CLI not found';
  return null;
}

test('live: DSH edits a file in a temp workspace, then resumes the same session', { timeout: 480000 }, async (t) => {
  const skip = liveSkipReason();
  if (skip) {
    t.skip(skip);
    return;
  }
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const liveDir = path.join(TMP_ROOT, 'dsh-live', stamp);
  const ws = path.join(liveDir, 'ws with space');
  const runDir1 = path.join(liveDir, 'run1');
  const runDir2 = path.join(liveDir, 'run2');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(runDir1, { recursive: true });
  fs.mkdirSync(runDir2, { recursive: true });
  const nonce = `DSH_SMOKE_${stamp.replace(/[^A-Za-z0-9]/g, '_')}`;
  const addDirs = [path.join(ROOT, 'shared')];

  const r1 = await runDsh({
    prompt: `Create a file named smoke.txt in the current directory containing exactly this single line of text: ${nonce}\nThen reply with exactly: ${nonce}\nDo not add anything else.`,
    workspace: ws,
    runDir: runDir1,
    permission: 'workspace-write',
    addDirs,
    timeoutMs: 240000,
    config: REAL_CONFIG,
  });
  t.diagnostic(`fresh runDir=${runDir1} session=${r1.sessionId} ok=${r1.ok} model=${r1.model}`);
  assert.equal(r1.ok, true, `fresh live run failed: ${r1.errorText}`);
  assert.equal(r1.exitCode, 0);
  assert.equal(r1.timedOut, false);
  assert.equal(r1.provider, 'bailian');
  assert.match(r1.model, /^deepseek-v4\.1-flash-\d+$/);
  assert.match(r1.sessionId || '', /^session-[0-9a-f-]+$/);
  assert.ok(r1.finalText.includes(nonce), `finalText=${JSON.stringify(r1.finalText)}`);
  assert.equal(fs.readFileSync(path.join(ws, 'smoke.txt'), 'utf8').trim(), nonce);
  for (const p of [r1.patchPath, r1.stdoutPath, r1.stderrPath, r1.eventsPath, r1.metaPath]) {
    assert.ok(fs.existsSync(p), `missing live artifact ${p}`);
  }

  const resumedSuffix = `${nonce}_RESUMED`;
  const r2 = await runDsh({
    prompt: `Append a new second line to smoke.txt containing exactly the text ${resumedSuffix} (keep the existing first line unchanged). Then reply with exactly: ${resumedSuffix}\nDo not add anything else.`,
    workspace: ws,
    runDir: runDir2,
    resumeSessionId: r1.sessionId,
    permission: 'workspace-write',
    addDirs,
    timeoutMs: 240000,
    config: REAL_CONFIG,
  });
  t.diagnostic(`resume runDir=${runDir2} session=${r2.sessionId} ok=${r2.ok} model=${r2.model}`);
  assert.equal(r2.ok, true, `resume live run failed: ${r2.errorText}`);
  assert.equal(r2.exitCode, 0);
  assert.equal(r2.sessionId, r1.sessionId, 'resume must keep the same DSH session id');
  assert.ok(r2.finalText.includes(resumedSuffix), `finalText=${JSON.stringify(r2.finalText)}`);
  const lines = fs.readFileSync(path.join(ws, 'smoke.txt'), 'utf8').trim().split(/\r?\n/);
  assert.deepEqual(lines, [nonce, resumedSuffix]);

  // Sanity: no credential value appears in the returned results.
  const credFile = REAL_DSH.credential_file;
  if (credFile && fs.existsSync(credFile)) {
    const key = parseCredentialRefs(fs.readFileSync(credFile, 'utf8')).BAILIAN_API_KEY;
    if (key) assert.equal(JSON.stringify([r1, r2]).includes(key), false, 'live result leaked BAILIAN_API_KEY');
  }
});
