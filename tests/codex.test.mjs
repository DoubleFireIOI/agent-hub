// Unit + opt-in live tests for src/backends/codex.mjs.
//
// Run unit tests (no quota consumed):
//   node --test tests/codex.test.mjs
//
// Run live smoke/resume tests (consumes Codex gateway quota):
//   $env:AGENT_BRIDGE_LIVE='1'; node --test tests/codex.test.mjs
//
// The old-CLI catalog-fallback live test is additionally gated:
//   $env:AGENT_BRIDGE_LIVE='1'; $env:AGENT_BRIDGE_LIVE_FALLBACK='1'; node --test tests/codex.test.mjs
//
// All temporary test artifacts live under <hub>/state/tmp/.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  resolveCodex,
  runCodex,
  parseCodexJsonl,
  composeCodexErrorText,
  buildCodexArgs,
  selectModelFromList,
  parseSemver,
  compareSemver,
  selectNewestCli,
  discoverCliCandidates,
  extractGatewayToken,
  parseCodexToml,
  sanitizeCatalogForCli,
  isCatalogParseFailure,
  runChildProcess,
} from '../src/backends/codex.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HUB = path.resolve(HERE, '..');
const TMP_ROOT = path.join(HUB, 'state', 'tmp');
const CONFIG_PATH = path.join(HUB, 'config.json');

const LIVE = process.env.AGENT_BRIDGE_LIVE === '1';
const LIVE_FALLBACK = LIVE && process.env.AGENT_BRIDGE_LIVE_FALLBACK === '1';
const LIVE_SKIP = LIVE ? false : 'live quota-consuming test; set AGENT_BRIDGE_LIVE=1 to run';
const LIVE_FALLBACK_SKIP = LIVE_FALLBACK ? false : 'set AGENT_BRIDGE_LIVE=1 and AGENT_BRIDGE_LIVE_FALLBACK=1 to run';

const DELAY = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tempDirs = [];
function makeTempDir(prefix) {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of unit-test temp dirs only.
    }
  }
});

function baseConfig(codexOverrides = {}) {
  return {
    executor: { timeout_seconds: 60, max_retries: 1 },
    codex: {
      enabled: true,
      cli: 'auto',
      cli_search_roots: [],
      model: 'auto',
      model_pattern: '^gpt-(\\d+(?:\\.\\d+)?)-astra$',
      model_fallbacks: ['gpt-6.3-astra', 'chatgpt/gpt-6.3-astra', 'gpt-6.2-astra'],
      gateway_models_url: 'http://127.0.0.1:1/gw/codex/v1/models',
      codex_config: path.join(TMP_ROOT, 'unit-no-such-config.toml'),
      gateway_token_config_key: 'experimental_bearer_token',
      ...codexOverrides,
    },
  };
}

function flagValue(args, flag) {
  const index = args.indexOf(flag);
  if (index < 0 || index + 1 >= args.length) return undefined;
  return args[index + 1];
}

// ---------------------------------------------------------------------------
// Fixtures captured from real Codex runs (v0.178.0-alpha.5 and v0.136.0)
// ---------------------------------------------------------------------------

const SMOKE_STDOUT = [
  '{"type":"thread.started","thread_id":"01a27e1d-c6e7-7c21-9199-ecb57d4b3e8c"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Codex is ignoring 1 unrecognized configuration setting. Check for typos or deprecated settings.\\n  user (C:\\\\Users\\\\user\\\\.codex\\\\config.toml): `windows.sandbox_private_desktop` is ignored. Remove windows.sandbox_private_desktop; legacy Windows sandboxes always use a private desktop.","severity":"warning"}}',
  '{"type":"item.completed","item":{"id":"item_1","type":"error","message":"Codex is ignoring 1 unrecognized configuration setting. Check for typos or deprecated settings.\\n  user (C:\\\\Users\\\\user\\\\.codex\\\\config.toml): `windows.sandbox_private_desktop` is ignored. Remove windows.sandbox_private_desktop; legacy Windows sandboxes always use a private desktop.","severity":"warning"}}',
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"I will create hello.txt and verify its contents.","phase":"commentary"}}',
  '{"type":"item.started","item":{"id":"item_3","type":"tool_call","tool":"exec"}}',
  '{"type":"item.started","item":{"id":"item_4","type":"command_execution","command":"Set-Content -LiteralPath hello.txt -Value \'hello from codex\' -NoNewline -Encoding ASCII","aggregated_output":"","exit_code":null,"status":"in_progress"}}',
  '{"type":"item.completed","item":{"id":"item_4","type":"command_execution","command":"Set-Content -LiteralPath hello.txt -Value \'hello from codex\' -NoNewline -Encoding ASCII","aggregated_output":"","exit_code":0,"status":"completed"}}',
  '{"type":"item.completed","item":{"id":"item_3","type":"tool_call","tool":"exec"}}',
  '{"type":"item.completed","item":{"id":"item_5","type":"agent_message","text":"DONE","phase":"final_answer"}}',
  '{"type":"turn.completed","usage":{"input_tokens":53308,"cached_input_tokens":26945,"cache_write_input_tokens":0,"output_tokens":109,"reasoning_output_tokens":15}}',
].join('\n');

// Old CLI 0.136.0 event shape: no `phase`, no config warnings, agent_message id starts at item_0.
const OLD_CLI_STDOUT = [
  '{"type":"thread.started","thread_id":"01a27e1f-51a1-7053-b5c2-16455cb13d77"}',
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"OK"}}',
  '{"type":"turn.completed","usage":{"input_tokens":20502,"cached_input_tokens":0,"output_tokens":5,"reasoning_output_tokens":0}}',
].join('\n');

const OLD_CLI_CATALOG_ERROR = [
  "Error: failed to parse model_catalog_json path `C:\\Users\\user\\.codex\\model-catalogs\\codex-plus-gateway.json` as JSON: unknown variant `max`, expected one of `none`, `minimal`, `low`, `medium`, `high`, `xhigh` at line 26 column 25",
].join('\n');

const OLD_CLI_CATALOG_ERROR_2 = [
  "Error: failed to parse model_catalog_json path `C:\\Users\\user\\AgentHub\\state\\tmp\\sanitized-catalog.json` as JSON: unknown variant `audio`, expected `text` or `image` at line 1 column 429582",
].join('\n');

const MODEL_METADATA_WARNING =
  'Model metadata for `gpt-does-not-exist-xyz` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.';

const GATEWAY_MODEL_IDS = [
  'chatgpt/gpt-6.1-sol',
  'chatgpt/gpt-6-astra',
  'chatgpt/gpt-6.1-terra',
  'chatgpt/gpt-6-sol',
  'chatgpt/gpt-6.2-astra',
  'chatgpt/gpt-6.3-astra',
  '0x25（ccswitch）/gpt-6-astra',
  'chatgpt-api/gpt-6-astra',
  'chatgpt-api/gpt-6.2-astra',
  '0.06/gpt-6-astra',
  '0.06/gpt-6.2-astra',
  '0.06/gpt-6.3-astra',
  '11/gpt-6-astra',
  '11/gpt-6.2-astra',
  '11/gpt-6.3-astra',
  'relay-a/gpt-6-astra',
  'gpt-6-astra',
  'gpt-6.2-astra',
  'gpt-6.3-astra',
];

const SAMPLE_TOML = [
  'model = "chatgpt/gpt-6.1-sol"',
  'model_provider = "openai"',
  "model_catalog_json = 'C:\\Users\\user\\.codex\\model-catalogs\\codex-plus-gateway.json'",
  'approval_policy = "on-request"',
  '',
  '[model_providers.custom]',
  'name = "Codex++ gateway"',
  'wire_api = "responses"',
  'requires_openai_auth = true',
  'base_url = "http://127.0.0.1:57321/gw/codex/v1"',
  'experimental_bearer_token = "fake-token-custom"',
  '',
  '[model_providers.other]',
  "base_url = 'http://127.0.0.1:9999/v1'",
  "experimental_bearer_token = 'fake-token-other'",
  '',
  '[features]',
  'memories = true',
  '',
  '[sandbox_workspace_write]',
  'network_access = true',
].join('\n');

// ---------------------------------------------------------------------------
// Semver + CLI selection
// ---------------------------------------------------------------------------

test('semver: parse and compare (release > prerelease, numeric identifiers, minor wins)', () => {
  const parsed = parseSemver('codex-cli 0.178.0-alpha.5');
  assert.deepEqual(parsed, { major: 0, minor: 178, patch: 0, prerelease: ['alpha', '5'] });
  assert.equal(parseSemver('not a version'), null);
  assert.ok(compareSemver('0.178.0-alpha.5', '0.136.0') > 0, '0.178.0-alpha.5 beats 0.136.0 (minor wins)');
  assert.ok(compareSemver('0.136.0', '0.136.0-rc.1') > 0, 'release beats prerelease of same version');
  assert.ok(compareSemver('0.178.0', '0.178.0-alpha.5') > 0);
  assert.ok(compareSemver('0.178.0-alpha.10', '0.178.0-alpha.5') > 0, 'numeric prerelease identifiers compare numerically');
  assert.ok(compareSemver('1.0.0', '0.999.0') > 0);
  assert.equal(compareSemver('0.136.0', '0.136.0'), 0);
});

test('selectNewestCli: semver beats mtime; unparseable versions are ignored', () => {
  const candidates = [
    { cli: 'C:\\path-old\\codex.exe', version: '0.136.0', mtimeMs: 999999 },
    { cli: 'C:\\bundled\\codex.exe', version: '0.178.0-alpha.5', mtimeMs: 1 },
    { cli: 'C:\\mid\\codex.exe', version: '0.170.0', mtimeMs: 5000 },
    { cli: 'C:\\broken\\codex.exe', version: 'unknown', mtimeMs: 9999999 },
  ];
  const picked = selectNewestCli(candidates);
  assert.equal(picked.cli, 'C:\\bundled\\codex.exe');
  assert.equal(picked.version, '0.178.0-alpha.5');
  assert.equal(selectNewestCli([]), null);
  assert.equal(selectNewestCli([{ cli: 'x', version: 'nope' }]), null);
  // Equal versions: mtime breaks the tie.
  const tied = selectNewestCli([
    { cli: 'a', version: '0.136.0', mtimeMs: 1 },
    { cli: 'b', version: '0.136.0', mtimeMs: 2 },
  ]);
  assert.equal(tied.cli, 'b');
});

test('discoverCliCandidates: recursive search roots + PATH, dedupe, ignore helper exes', () => {
  const root = makeTempDir('codex-root-');
  const pathDir = makeTempDir('codex-path-');
  const emptyLocal = makeTempDir('codex-local-');
  fs.mkdirSync(path.join(root, 'hashA'), { recursive: true });
  fs.writeFileSync(path.join(root, 'hashA', 'codex.exe'), 'fake');
  fs.writeFileSync(path.join(root, 'codex.exe'), 'fake');
  fs.writeFileSync(path.join(root, 'hashA', 'codex-command-runner.exe'), 'fake');
  fs.writeFileSync(path.join(root, 'hashA', 'node.exe'), 'fake');
  fs.writeFileSync(path.join(pathDir, 'codex.exe'), 'fake');

  const env = {
    ...process.env,
    PATH: pathDir,
    Path: '',
    LOCALAPPDATA: emptyLocal,
    USERPROFILE: emptyLocal,
  };
  const candidates = discoverCliCandidates({ config: baseConfig({ cli_search_roots: [root] }), env });
  const clis = candidates.map((c) => c.cli);
  assert.equal(candidates.length, 3, `expected 3 deduped candidates, got ${JSON.stringify(clis)}`);
  assert.ok(clis.includes(path.resolve(root, 'codex.exe')));
  assert.ok(clis.includes(path.resolve(root, 'hashA', 'codex.exe')));
  assert.ok(clis.includes(path.resolve(pathDir, 'codex.exe')));
  assert.ok(!clis.some((c) => c.includes('codex-command-runner')));
  assert.ok(!clis.some((c) => c.includes('node.exe')));
  assert.equal(candidates.filter((c) => c.source === 'search-root').length, 2);
  assert.equal(candidates.filter((c) => c.source === 'path').length, 1);
  // Missing roots are ignored, not fatal.
  assert.deepEqual(
    discoverCliCandidates({
      config: baseConfig({ cli_search_roots: [path.join(root, 'does-not-exist')] }),
      env: { ...env, PATH: '' },
    }),
    [],
  );
});

// ---------------------------------------------------------------------------
// Model selection
// ---------------------------------------------------------------------------

test('selectModelFromList: newest bare GPT-*-Astra wins', () => {
  const res = selectModelFromList({ models: GATEWAY_MODEL_IDS });
  assert.equal(res.model, 'gpt-6.3-astra');
  assert.equal(res.modelSource, 'gateway-bare');
  assert.deepEqual(res.warnings, []);

  const newer = selectModelFromList({ models: [...GATEWAY_MODEL_IDS, 'gpt-6.4-astra', 'gpt-6.10-astra'] });
  assert.equal(newer.model, 'gpt-6.10-astra', 'version parts compare numerically (6.10 > 6.4)');

  const sixFour = selectModelFromList({ models: [...GATEWAY_MODEL_IDS, 'gpt-6.4-astra'] });
  assert.equal(sixFour.model, 'gpt-6.4-astra');
});

test('selectModelFromList: bare slug preferred even when a prefixed slug has a higher version', () => {
  const models = ['gpt-6-astra', 'chatgpt/gpt-6.3-astra', 'chatgpt/gpt-6.2-astra'];
  const res = selectModelFromList({ models });
  assert.equal(res.model, 'gpt-6-astra');
  assert.equal(res.modelSource, 'gateway-bare');
});

test('selectModelFromList: prefixed fallback when no bare slug matches (chatgpt preferred)', () => {
  const models = [
    'chatgpt/gpt-6-astra',
    'chatgpt/gpt-6.2-astra',
    'chatgpt/gpt-6.3-astra',
    '0.06/gpt-6.3-astra',
    '11/gpt-6.2-astra',
  ];
  const res = selectModelFromList({ models });
  assert.equal(res.model, 'chatgpt/gpt-6.3-astra');
  assert.equal(res.modelSource, 'gateway-prefixed');

  // Without chatgpt, config.model_fallbacks order breaks ties.
  const noChatgpt = ['0.06/gpt-6.3-astra', '11/gpt-6.3-astra'];
  const res2 = selectModelFromList({
    models: noChatgpt,
    fallbacks: ['gpt-6.3-astra', '11/gpt-6.3-astra', '0.06/gpt-6.3-astra'],
  });
  assert.equal(res2.model, '11/gpt-6.3-astra');
  assert.equal(res2.modelSource, 'gateway-prefixed');

  // Highest version still wins when no fallback order mentions the prefixed ids.
  const res3 = selectModelFromList({
    models: ['0.06/gpt-6.2-astra', '11/gpt-6.3-astra'],
    fallbacks: ['gpt-6.3-astra'],
  });
  assert.equal(res3.model, '11/gpt-6.3-astra');
  assert.equal(res3.modelSource, 'gateway-prefixed');
});

test('selectModelFromList: explicit config model / override win without consulting the list', () => {
  const fromConfig = selectModelFromList({ models: GATEWAY_MODEL_IDS, configured: 'gpt-6.2-astra' });
  assert.equal(fromConfig.model, 'gpt-6.2-astra');
  assert.equal(fromConfig.modelSource, 'config');

  const fromOverride = selectModelFromList({ models: [], configured: 'gpt-6.2-astra', override: 'gpt-6.3-astra' });
  assert.equal(fromOverride.model, 'gpt-6.3-astra');
  assert.equal(fromOverride.modelSource, 'override');
});

test('selectModelFromList: fallbacks when gateway has no matching model or is unavailable', () => {
  // Gateway list without any `gpt-*-astra` model: first configured fallback that is present wins.
  const present = selectModelFromList({
    models: ['chatgpt/gpt-6.1-sol', 'gpt-5.6-luna'],
    fallbacks: ['gpt-6.3-astra', 'chatgpt/gpt-6.1-sol'],
  });
  assert.equal(present.model, 'chatgpt/gpt-6.1-sol');
  assert.equal(present.modelSource, 'fallback');
  assert.ok(present.warnings.length >= 1);

  // Gateway list without any fallback: first fallback is used with a warning.
  const absent = selectModelFromList({
    models: ['gpt-6.1-sol'],
    fallbacks: ['gpt-6.3-astra', 'chatgpt/gpt-6.3-astra'],
  });
  assert.equal(absent.model, 'gpt-6.3-astra');
  assert.equal(absent.modelSource, 'fallback');
  assert.match(absent.warnings.join(' '), /no gateway model matched/);

  // Gateway unavailable (empty list): first configured fallback, no warning here
  // (resolveCodex adds the gateway failure warning).
  const unavailable = selectModelFromList({ models: [], fallbacks: ['gpt-6.3-astra', 'gpt-6.2-astra'] });
  assert.equal(unavailable.model, 'gpt-6.3-astra');
  assert.equal(unavailable.modelSource, 'fallback');
  assert.deepEqual(unavailable.warnings, []);

  // No fallbacks at all: default fallback with a warning.
  const none = selectModelFromList({ models: [], fallbacks: [] });
  assert.equal(none.model, 'gpt-6.3-astra');
  assert.equal(none.modelSource, 'default');
  assert.match(none.warnings.join(' '), /no model matched/);
});

test('selectModelFromList: invalid pattern falls back to the default pattern with a warning', () => {
  const res = selectModelFromList({ models: ['gpt-6.3-astra'], pattern: '^gpt-(\\d+' });
  assert.equal(res.model, 'gpt-6.3-astra');
  assert.equal(res.modelSource, 'gateway-bare');
  assert.match(res.warnings.join(' '), /invalid model_pattern/);
});

// ---------------------------------------------------------------------------
// TOML config / gateway token extraction
// ---------------------------------------------------------------------------

test('parseCodexToml + extractGatewayToken: provider selection, quoting, no token leakage', () => {
  const parsed = parseCodexToml(SAMPLE_TOML);
  assert.equal(parsed.top.get('model'), 'chatgpt/gpt-6.1-sol');
  assert.equal(
    parsed.top.get('model_catalog_json'),
    'C:\\Users\\user\\.codex\\model-catalogs\\codex-plus-gateway.json',
  );
  assert.equal(parsed.sections.get('model_providers.custom').get('base_url'), 'http://127.0.0.1:57321/gw/codex/v1');
  assert.equal(parsed.sections.get('features').get('memories'), 'true');

  const gw = 'http://127.0.0.1:57321/gw/codex/v1/models';
  assert.equal(extractGatewayToken(SAMPLE_TOML, 'experimental_bearer_token', gw), 'fake-token-custom');
  assert.equal(
    extractGatewayToken(SAMPLE_TOML, 'experimental_bearer_token', 'http://127.0.0.1:9999/v1/models'),
    'fake-token-other',
  );
  // No matching base_url: first model_providers.* section is used.
  assert.equal(extractGatewayToken(SAMPLE_TOML, 'experimental_bearer_token', ''), 'fake-token-custom');
  // Missing key -> null.
  assert.equal(extractGatewayToken(SAMPLE_TOML, 'some_other_key', gw), null);
  // Top-level token also supported.
  assert.equal(extractGatewayToken('experimental_bearer_token = "top-level-token"', 'experimental_bearer_token', ''), 'top-level-token');
  // Key name is configurable.
  assert.equal(extractGatewayToken('[model_providers.x]\napi_key = "abc"', 'api_key', ''), 'abc');
});

test('extractGatewayToken: double-quoted values with escapes and inline comments', () => {
  const toml = [
    '[model_providers.custom]',
    'base_url = "http://127.0.0.1:57321/gw/codex/v1" # gateway',
    'experimental_bearer_token = "tok\\"quoted" # comment',
  ].join('\n');
  assert.equal(extractGatewayToken(toml, 'experimental_bearer_token', ''), 'tok"quoted');
});

// ---------------------------------------------------------------------------
// JSONL event parsing
// ---------------------------------------------------------------------------

test('parseCodexJsonl: real 0.178.0-alpha.5 smoke fixture', () => {
  const parsed = parseCodexJsonl(SMOKE_STDOUT);
  assert.equal(parsed.sessionId, '01a27e1d-c6e7-7c21-9199-ecb57d4b3e8c');
  assert.equal(parsed.finalText, 'DONE');
  assert.equal(parsed.sawThreadStarted, true);
  assert.equal(parsed.sawTurnCompleted, true);
  // Two identical config-warning items are deduplicated into one warning.
  assert.equal(parsed.warnings.length, 1);
  assert.match(parsed.warnings[0], /windows\.sandbox_private_desktop/);
  assert.deepEqual(parsed.fatalErrors, []);
  assert.equal(parsed.turnFailed, null);
  assert.deepEqual(parsed.nonJsonLines, []);
  assert.equal(parsed.eventCount, 11);
  assert.deepEqual(parsed.usage, {
    input_tokens: 53308,
    cached_input_tokens: 26945,
    cache_write_input_tokens: 0,
    output_tokens: 109,
    reasoning_output_tokens: 15,
  });
});

test('parseCodexJsonl: old 0.136.0 fixture (no phase, no warnings)', () => {
  const parsed = parseCodexJsonl(OLD_CLI_STDOUT);
  assert.equal(parsed.sessionId, '01a27e1f-51a1-7053-b5c2-16455cb13d77');
  assert.equal(parsed.finalText, 'OK');
  assert.deepEqual(parsed.warnings, []);
  assert.deepEqual(parsed.fatalErrors, []);
  assert.equal(parsed.usage.input_tokens, 20502);
});

test('parseCodexJsonl: error item + turn.failed are fatal; session id kept; warnings stay warnings', () => {
  const stdout = [
    '{"type":"thread.started","thread_id":"thread-quota-1"}',
    `{"type":"item.completed","item":{"id":"item_0","type":"error","message":${JSON.stringify(MODEL_METADATA_WARNING)},"severity":"warning"}}`,
    '{"type":"turn.started"}',
    '{"type":"item.completed","item":{"id":"item_1","type":"error","message":"stream error: quota exceeded","severity":"error"}}',
    '{"type":"turn.failed","error":{"message":"You exceeded your current quota. Check your plan and billing details.","type":"insufficient_quota"}}',
  ].join('\n');
  const parsed = parseCodexJsonl(stdout);
  assert.equal(parsed.sessionId, 'thread-quota-1');
  assert.equal(parsed.finalText, '');
  assert.deepEqual(parsed.warnings, [MODEL_METADATA_WARNING]);
  assert.deepEqual(parsed.fatalErrors, ['stream error: quota exceeded']);
  assert.match(parsed.turnFailed, /exceeded your current quota/);
  assert.match(parsed.turnFailed, /insufficient_quota/);
  assert.equal(parsed.sawTurnCompleted, false);

  const errorText = composeCodexErrorText({
    stderr: 'some stderr line\n',
    parsed,
    exitCode: 1,
    timedOut: false,
    timeoutMs: 1000,
    spawnError: null,
    cli: 'codex.exe',
    lastMessage: 'assistant text must not leak into errorText',
  });
  assert.ok(errorText.startsWith('some stderr line'));
  assert.match(errorText, /stream error: quota exceeded/);
  assert.match(errorText, /turn\.failed: You exceeded your current quota/);
  assert.ok(!errorText.includes(MODEL_METADATA_WARNING), 'warnings must not be treated as errors');
  assert.ok(!errorText.includes('assistant text'), 'final assistant text must not be in errorText');
});

test('parseCodexJsonl: top-level error events, severity handling, last agent_message wins', () => {
  const stdout = [
    '{"type":"thread.started","thread_id":"t-1"}',
    '{"type":"error","message":"Reconnecting... 1/5","severity":"warning"}',
    '{"type":"error","message":"fatal top-level error"}',
    '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"first"}}',
    '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"second"}}',
    '{"type":"item.completed","item":{"id":"i3","type":"command_execution","command":"echo hi","aggregated_output":"hi","exit_code":0}}',
  ].join('\n');
  const parsed = parseCodexJsonl(stdout);
  assert.equal(parsed.finalText, 'second');
  assert.deepEqual(parsed.warnings, ['Reconnecting... 1/5']);
  assert.deepEqual(parsed.fatalErrors, ['fatal top-level error']);
  assert.match(parsed.sessionId, /^t-1$/);
});

test('parseCodexJsonl: malformed lines, BOM, CRLF, blank lines and truncated JSON are tolerated', () => {
  const stdout = [
    '\uFEFF{"type":"thread.started","thread_id":"t-bom"}',
    '',
    'this is not json',
    '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"hello"}}',
    '{"type":"item.completed","item":',
    '123',
    '   ',
    '{"type":"turn.completed","usage":{"input_tokens":1}}',
  ].join('\r\n');
  const parsed = parseCodexJsonl(stdout);
  assert.equal(parsed.sessionId, 't-bom');
  assert.equal(parsed.finalText, 'hello');
  assert.equal(parsed.usage.input_tokens, 1);
  assert.equal(parsed.nonJsonLines.length, 3);
  assert.equal(parsed.nonJsonLines[0], 'this is not json');
  assert.equal(parsed.nonJsonLines[1], '{"type":"item.completed","item":');
  assert.equal(parsed.nonJsonLines[2], '123');
  assert.doesNotThrow(() => parseCodexJsonl(''));
  assert.deepEqual(parseCodexJsonl(undefined), {
    sessionId: null,
    finalText: '',
    usage: null,
    warnings: [],
    fatalErrors: [],
    turnFailed: null,
    nonJsonLines: [],
    eventCount: 0,
    sawThreadStarted: false,
    sawTurnCompleted: false,
  });
});

test('composeCodexErrorText: stderr first, timeout/spawn markers, non-JSON stdout only on failure', () => {
  const base = { parsed: parseCodexJsonl(''), exitCode: 0, timedOut: false, timeoutMs: 100, spawnError: null, cli: 'codex.exe', lastMessage: '' };
  assert.equal(composeCodexErrorText({ ...base, stderr: 'benign websocket ERROR\n' }), 'benign websocket ERROR');

  const timeoutText = composeCodexErrorText({ ...base, stderr: '', exitCode: null, timedOut: true });
  assert.match(timeoutText, /timed out after 100 ms/);
  assert.match(timeoutText, /process tree terminated/);

  const spawnText = composeCodexErrorText({ ...base, stderr: '', exitCode: null, spawnError: 'spawn codex.exe ENOENT' });
  assert.match(spawnText, /Failed to start Codex CLI \(codex\.exe\): spawn codex\.exe ENOENT/);

  const nonJsonParsed = parseCodexJsonl('plain stdout error text');
  assert.match(
    composeCodexErrorText({ ...base, parsed: nonJsonParsed, stderr: '', exitCode: 1 }),
    /non-JSON stdout: plain stdout error text/,
  );
  assert.equal(
    composeCodexErrorText({ ...base, parsed: nonJsonParsed, stderr: '', exitCode: 0 }),
    '',
    'non-JSON stdout is not an error when exit code is 0',
  );
});

// ---------------------------------------------------------------------------
// Catalog parse failure + sanitizer
// ---------------------------------------------------------------------------

test('isCatalogParseFailure: matches real catalog parse errors only', () => {
  assert.equal(isCatalogParseFailure(OLD_CLI_CATALOG_ERROR), true);
  assert.equal(isCatalogParseFailure(OLD_CLI_CATALOG_ERROR_2), true);
  assert.equal(isCatalogParseFailure(MODEL_METADATA_WARNING), false);
  assert.equal(isCatalogParseFailure(''), false);
  assert.equal(isCatalogParseFailure('Error: failed to parse config.toml: invalid TOML'), false);
  assert.equal(
    isCatalogParseFailure('Error: failed to parse model_catalog_json path `C:\\x.json` as JSON: expected value at line 1'),
    true,
  );
});

test('sanitizeCatalogForCli: filters max/ultra/persistent efforts and audio modality without mutating input', () => {
  const catalog = {
    models: [
      {
        slug: 'gpt-6.3-astra',
        default_reasoning_level: 'max',
        supported_reasoning_levels: [
          { effort: 'low', description: 'Fast' },
          { effort: 'medium', description: 'Balanced' },
          { effort: 'high', description: 'Deep' },
          { effort: 'xhigh', description: 'Extra deep' },
          { effort: 'max', description: 'Maximum' },
          { effort: 'ultra', description: 'Ultra' },
          { effort: 'persistent', description: 'Long running' },
        ],
        input_modalities: ['text', 'image', 'audio'],
      },
      {
        slug: 'only-unreachable-efforts',
        default_reasoning_level: 'persistent',
        supported_reasoning_levels: [{ effort: 'max' }, { effort: 'ultra' }],
        input_modalities: ['text'],
      },
      {
        slug: 'already-compatible',
        default_reasoning_level: 'high',
        supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }],
        input_modalities: ['text', 'image'],
      },
    ],
  };
  const before = JSON.stringify(catalog);
  const { catalog: sanitized, changes } = sanitizeCatalogForCli(catalog);
  assert.equal(JSON.stringify(catalog), before, 'input catalog must not be mutated');
  assert.ok(changes >= 3);

  const astra = sanitized.models[0];
  assert.deepEqual(
    astra.supported_reasoning_levels.map((l) => l.effort),
    ['low', 'medium', 'high', 'xhigh'],
  );
  assert.equal(astra.default_reasoning_level, 'medium');
  assert.deepEqual(astra.input_modalities, ['text', 'image']);

  const onlyUnreachable = sanitized.models[1];
  assert.deepEqual(onlyUnreachable.supported_reasoning_levels.map((l) => l.effort), ['medium']);
  assert.equal(onlyUnreachable.default_reasoning_level, 'medium');
  assert.deepEqual(onlyUnreachable.input_modalities, ['text']);

  const compatible = sanitized.models[2];
  assert.equal(compatible.default_reasoning_level, 'high');
  assert.deepEqual(compatible.supported_reasoning_levels.map((l) => l.effort), ['low', 'high']);

  const text = JSON.stringify(sanitized);
  for (const banned of ['"max"', '"ultra"', '"persistent"', '"audio"']) {
    assert.ok(!text.includes(banned), `sanitized catalog must not contain ${banned}`);
  }
  // Sanitizing an already compatible catalog reports no changes.
  assert.equal(sanitizeCatalogForCli(sanitized).changes, 0);
  assert.throws(() => sanitizeCatalogForCli(null), /model catalog must be a JSON object/);
});

// ---------------------------------------------------------------------------
// Argument builder
// ---------------------------------------------------------------------------

test('buildCodexArgs: new workspace-write run matches the verified invocation', () => {
  const ws = 'C:\\Users\\user\\AgentHub\\state\\tmp\\ws';
  const add = 'C:\\Users\\user\\AgentHub\\shared';
  const last = 'C:\\Users\\user\\AgentHub\\state\\runs\\r1\\codex.last-message.txt';
  const args = buildCodexArgs({
    workspace: ws,
    permission: 'workspace-write',
    addDirs: [add],
    model: 'gpt-6.3-astra',
    lastMessagePath: last,
  });
  assert.deepEqual(args.slice(0, 2), ['exec', '--json']);
  assert.ok(args.includes('--skip-git-repo-check'));
  assert.equal(flagValue(args, '-C'), ws);
  assert.equal(flagValue(args, '-s'), 'workspace-write');
  assert.equal(flagValue(args, '-c'), 'approval_policy="never"');
  assert.equal(flagValue(args, '--add-dir'), add);
  assert.equal(flagValue(args, '-m'), 'gpt-6.3-astra');
  assert.equal(flagValue(args, '--output-last-message'), last);
  assert.equal(args[args.length - 1], '-', 'prompt is always read from stdin via -');
  assert.ok(!args.includes('resume'));
  assert.ok(!args.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(!args.includes('--ephemeral'), 'sessions must persist so the thread id can be resumed');
});

test('buildCodexArgs: resume has no -C/-s/--add-dir; uses config overrides + spawn cwd', () => {
  const ws = 'C:\\Users\\user\\AgentHub\\state\\tmp\\ws';
  const add1 = 'C:\\Users\\user\\AgentHub\\shared';
  const add2 = 'C:\\Users\\user\\AgentHub\\state\\tmp\\extra';
  const tid = '01a27e1d-c6e7-7c21-9199-ecb57d4b3e8c';
  const args = buildCodexArgs({
    workspace: ws,
    permission: 'workspace-write',
    addDirs: [add1, add2],
    model: 'gpt-6.3-astra',
    resumeSessionId: tid,
    lastMessagePath: 'C:\\run\\codex.last-message.txt',
  });
  assert.deepEqual(args.slice(0, 3), ['exec', 'resume', tid]);
  assert.ok(!args.includes('-C'), 'exec resume has no -C flag');
  assert.ok(!args.includes('-s'), 'exec resume has no -s flag');
  assert.ok(!args.includes('--add-dir'), 'exec resume has no --add-dir flag');
  assert.equal(flagValue(args, '-c'), 'approval_policy="never"');
  const overrides = args.filter((a, i) => i > 0 && args[i - 1] === '-c');
  assert.ok(overrides.includes('sandbox_mode="workspace-write"'));
  assert.ok(
    overrides.includes(`sandbox_workspace_write.writable_roots=['${add1}', '${add2}']`),
    `writable_roots override missing: ${JSON.stringify(overrides)}`,
  );
  assert.equal(flagValue(args, '-m'), 'gpt-6.3-astra');
  assert.equal(flagValue(args, '--output-last-message'), 'C:\\run\\codex.last-message.txt');
  assert.equal(args[args.length - 1], '-');

  // No addDirs: no writable_roots override.
  const noAdd = buildCodexArgs({ workspace: ws, resumeSessionId: tid, model: 'gpt-6.3-astra' });
  assert.ok(!noAdd.some((a) => a.startsWith('sandbox_workspace_write.writable_roots=')));
  assert.ok(noAdd.includes('sandbox_mode="workspace-write"'));
});

test('buildCodexArgs: danger-full-access uses --dangerously-bypass-approvals-and-sandbox for start and resume', () => {
  const ws = 'C:\\ws';
  const add = 'C:\\extra';
  const start = buildCodexArgs({ workspace: ws, permission: 'danger-full-access', addDirs: [add], model: 'gpt-6.3-astra' });
  assert.equal(start[0], 'exec');
  assert.ok(start.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(!start.includes('-s'));
  assert.ok(!start.includes('--add-dir'));
  assert.ok(!start.some((a) => a.startsWith('approval_policy=')));
  assert.equal(flagValue(start, '-C'), ws);
  assert.equal(flagValue(start, '-m'), 'gpt-6.3-astra');
  assert.equal(start[start.length - 1], '-');

  const resume = buildCodexArgs({
    workspace: ws,
    permission: 'danger-full-access',
    addDirs: [add],
    model: 'gpt-6.3-astra',
    resumeSessionId: 'tid-1',
  });
  assert.deepEqual(resume.slice(0, 3), ['exec', 'resume', 'tid-1']);
  assert.ok(resume.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(!resume.some((a) => a.startsWith('sandbox_mode=')));
  assert.ok(!resume.some((a) => a.startsWith('sandbox_workspace_write.')));
  assert.ok(!resume.some((a) => a.startsWith('approval_policy=')));
  assert.equal(resume[resume.length - 1], '-');
});

test('buildCodexArgs: catalog override + TOML quoting for paths with apostrophes', () => {
  const cat = 'C:\\Users\\user\\AgentHub\\state\\runs\\r1\\codex.catalog.sanitized.json';
  const args = buildCodexArgs({ workspace: 'C:\\ws', model: 'gpt-6.3-astra', catalogOverridePath: cat });
  const overrides = args.filter((a, i) => i > 0 && args[i - 1] === '-c');
  assert.ok(overrides.includes(`model_catalog_json='${cat}'`));

  const add = "C:\\Users\\O'Brien\\shared";
  const resume = buildCodexArgs({ workspace: 'C:\\ws', resumeSessionId: 'tid-2', addDirs: [add] });
  const roots = resume.find((a) => a.startsWith('sandbox_workspace_write.writable_roots='));
  assert.ok(roots, 'writable_roots override expected');
  assert.ok(roots.includes('"C:\\\\Users\\\\O\'Brien\\\\shared"'), `apostrophe path must use a TOML basic string, got ${roots}`);

  // Unknown permission values default to workspace-write.
  const unknown = buildCodexArgs({ workspace: 'C:\\ws', permission: 'read-only', model: 'm' });
  assert.equal(flagValue(unknown, '-s'), 'workspace-write');
  assert.ok(unknown.includes('approval_policy="never"'));
});

// ---------------------------------------------------------------------------
// Child process runner (stdin, timeout, tree kill, file persistence)
// ---------------------------------------------------------------------------

test('runChildProcess: prompt on stdin, captured stdout/stderr, files persisted under runDir', async () => {
  const runDir = makeTempDir('run-child-');
  const script = 'let d="";process.stdin.on("data",(c)=>d+=c);process.stdin.on("end",()=>{process.stdout.write("OUT:"+d);process.stderr.write("ERR-LINE\\n");});';
  const outPath = path.join(runDir, 'stdout.jsonl');
  const errPath = path.join(runDir, 'stderr.txt');
  const res = await runChildProcess({
    command: process.execPath,
    args: ['-e', script],
    input: 'hello-中文-prompt',
    stdoutPath: outPath,
    stderrPath: errPath,
    timeoutMs: 15000,
  });
  assert.equal(res.exitCode, 0);
  assert.equal(res.timedOut, false);
  assert.equal(res.spawnError, null);
  assert.equal(res.stdout, 'OUT:hello-中文-prompt');
  assert.equal(res.stderr, 'ERR-LINE\n');
  assert.equal(fs.readFileSync(outPath, 'utf8'), 'OUT:hello-中文-prompt');
  assert.equal(fs.readFileSync(errPath, 'utf8'), 'ERR-LINE\n');
});

test('runChildProcess: spawn failure resolves with spawnError (never rejects)', async () => {
  const runDir = makeTempDir('run-spawnfail-');
  const res = await runChildProcess({
    command: path.join(runDir, 'missing-codex.exe'),
    args: ['--version'],
    timeoutMs: 5000,
  });
  assert.equal(res.exitCode, null);
  assert.equal(res.timedOut, false);
  assert.match(res.spawnError, /ENOENT|not found/i);
  assert.equal(res.stdout, '');
});

test('runChildProcess: timeout kills the whole process tree', async () => {
  // Parent spawns a long-lived grandchild and stays alive itself.
  const script = [
    'const { spawn } = require("node:child_process");',
    'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
    'console.log("GRANDCHILD=" + String(child.pid));',
    'setInterval(() => {}, 1000);',
  ].join(' ');
  let spawnedPid = null;
  const res = await runChildProcess({
    command: process.execPath,
    args: ['-e', script],
    timeoutMs: 1500,
    onSpawn: (child) => {
      spawnedPid = child.pid;
    },
  });
  assert.equal(res.timedOut, true);
  assert.equal(res.spawnError, null);
  assert.ok(spawnedPid > 0, 'onSpawn should receive the child process');
  assert.ok(res.elapsedMs < 15000, `expected prompt timeout, took ${res.elapsedMs}ms`);
  assert.ok(res.exitCode !== 0, `timed-out process should not report exit code 0 (got ${res.exitCode})`);
  const match = String(res.stdout).match(/GRANDCHILD=(\d+)/);
  assert.ok(match, `expected grandchild pid on stdout, got ${JSON.stringify(res.stdout)}`);
  const grandchildPid = Number(match[1]);
  let alive = true;
  for (let i = 0; i < 40; i++) {
    try {
      process.kill(grandchildPid, 0);
      await DELAY(100);
    } catch {
      alive = false;
      break;
    }
  }
  assert.equal(alive, false, `grandchild ${grandchildPid} should be terminated with the process tree`);
});

// ---------------------------------------------------------------------------
// runCodex plumbing without consuming quota
// ---------------------------------------------------------------------------

test('runCodex: spawn failure returns structured failure and writes runDir artifacts', async () => {
  const ws = makeTempDir('run-ws-');
  const runDir = makeTempDir('run-fail-');
  const missingCli = path.join(runDir, 'definitely-missing-codex.exe');
  const resolved = { cli: missingCli, version: '0.0.0-test', model: 'gpt-6.3-astra', warnings: ['resolution warning'] };
  const res = await runCodex({
    prompt: 'hello',
    workspace: ws,
    runDir,
    model: 'gpt-6.3-astra',
    resolved,
    timeoutMs: 5000,
  });
  assert.equal(res.ok, false);
  assert.equal(res.exitCode, null);
  assert.equal(res.timedOut, false);
  assert.equal(res.sessionId, null);
  assert.equal(res.finalText, '');
  assert.match(res.errorText, /Failed to start Codex CLI/);
  assert.match(res.errorText, /ENOENT/);
  assert.equal(res.cli, missingCli);
  assert.equal(res.version, '0.0.0-test');
  assert.equal(res.model, 'gpt-6.3-astra');
  assert.equal(res.usage, null);
  assert.deepEqual(res.warnings, ['resolution warning']);
  assert.equal(res.stdoutPath, path.join(runDir, 'codex.stdout.jsonl'));
  assert.equal(res.stderrPath, path.join(runDir, 'codex.stderr.txt'));
  assert.equal(res.eventsPath, res.stdoutPath);
  assert.ok(fs.existsSync(res.stdoutPath));
  assert.ok(fs.existsSync(res.stderrPath));
  assert.equal(fs.readFileSync(res.stdoutPath, 'utf8'), '');

  // On a failed resume the requested thread id is still reported.
  const runDir2 = makeTempDir('run-fail2-');
  const res2 = await runCodex({
    prompt: 'hello again',
    workspace: ws,
    runDir: runDir2,
    resumeSessionId: 'thread-known-1',
    resolved,
    timeoutMs: 5000,
    onSpawn: (child) => {
      assert.ok(child && typeof child.pid === 'number');
    },
  });
  assert.equal(res2.ok, false);
  assert.equal(res2.sessionId, 'thread-known-1');
});

test('runCodex: invalid workspace / missing arguments are rejected', async () => {
  const runDir = makeTempDir('run-invalid-');
  const resolved = { cli: 'C:\\nope\\codex.exe', version: '0.0.0', model: 'gpt-6.3-astra', warnings: [] };
  await assert.rejects(
    () => runCodex({ prompt: 'x', workspace: path.join(runDir, 'no-such-workspace'), runDir, resolved }),
    /workspace does not exist or is not a directory/,
  );
  await assert.rejects(() => runCodex({ prompt: 'x', workspace: runDir, runDir: '' }), /runDir is required/);
  await assert.rejects(() => runCodex({ prompt: 'x', workspace: '', runDir }), /workspace is required/);
});

// ---------------------------------------------------------------------------
// Live tests (opt-in; consume Codex gateway quota)
// ---------------------------------------------------------------------------

function loadRealConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

test('live: resolveCodex picks newest semver CLI and newest bare Astra model', { skip: LIVE_SKIP, timeout: 120000 }, async () => {
  const config = loadRealConfig();
  const res = await resolveCodex({ config, env: process.env, log: () => {} });
  const bundledDir = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin', 'fda7808cfaebb6d9', 'codex.exe')
    : '';
  assert.ok(fs.existsSync(res.cli), `resolved CLI must exist: ${res.cli}`);
  assert.ok(parseSemver(res.version), `version must be semver: ${res.version}`);
  assert.ok(compareSemver(res.version, '0.136.0') >= 0);
  if (bundledDir && fs.existsSync(bundledDir)) {
    assert.equal(res.cli, bundledDir, 'newest bundled CLI (0.178.0-alpha.5) should be selected over PATH 0.136.0');
    assert.equal(res.version, '0.178.0-alpha.5');
  }
  assert.match(res.model, /^gpt-\d+(\.\d+)?-astra$/, `expected bare newest gpt-*-astra, got ${res.model}`);
  assert.equal(res.modelSource, 'gateway-bare');
  assert.equal(res.source.model, 'gateway-bare');
  assert.ok(['search-root', 'path', 'config'].includes(res.source.cli));

  // Token must never be leaked in the resolve result or warnings.
  if (fs.existsSync(config.codex.codex_config)) {
    const token = extractGatewayToken(
      fs.readFileSync(config.codex.codex_config, 'utf8'),
      config.codex.gateway_token_config_key,
      config.codex.gateway_models_url,
    );
    if (token) {
      assert.ok(!JSON.stringify(res).includes(token), 'gateway token must never appear in resolveCodex output');
      assert.ok(!res.warnings.join('\n').includes(token), 'gateway token must never appear in warnings');
    }
  }

  // Explicit config model is honored.
  const configured = await resolveCodex({
    config: { ...config, codex: { ...config.codex, model: 'gpt-6.2-astra' } },
    env: process.env,
    log: () => {},
  });
  assert.equal(configured.model, 'gpt-6.2-astra');
  assert.equal(configured.modelSource, 'config');

  // modelOverride is honored.
  const overridden = await resolveCodex({ config, env: process.env, log: () => {}, modelOverride: 'gpt-6.2-astra' });
  assert.equal(overridden.model, 'gpt-6.2-astra');
  assert.equal(overridden.modelSource, 'override');

  // Unreachable gateway -> configured fallback with warning.
  const fallback = await resolveCodex({
    config: { ...config, codex: { ...config.codex, gateway_models_url: 'http://127.0.0.1:9/gw/codex/v1/models' } },
    env: process.env,
    log: () => {},
  });
  assert.equal(fallback.model, config.codex.model_fallbacks[0]);
  assert.equal(fallback.modelSource, 'fallback');
  assert.ok(fallback.warnings.some((w) => /gateway model list request failed/.test(w)), fallback.warnings.join('\n'));
});

test('live: gpt-6.3-astra creates a file, then resume edits workspace with --add-dir', { skip: LIVE_SKIP, timeout: 600000 }, async () => {
  const config = loadRealConfig();
  const resolved = await resolveCodex({ config, env: process.env, log: () => {} });
  const tag = stamp();
  const ws = path.join(TMP_ROOT, `live-codex-ws-${tag}`);
  const addDir = path.join(TMP_ROOT, `live-codex-add-${tag}`);
  const run1Dir = path.join(TMP_ROOT, `live-codex-run1-${tag}`);
  const run2Dir = path.join(TMP_ROOT, `live-codex-run2-${tag}`);
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(addDir, { recursive: true });

  // --- Run 1: fresh thread, workspace-write, create a file ----------------
  const prompt1 = [
    'Create a file named agent-bridge-smoke.txt in the current workspace containing exactly the text: codex smoke ok',
    'Then reply with the single word DONE.',
  ].join('\n');
  const run1 = await runCodex({
    prompt: prompt1,
    workspace: ws,
    runDir: run1Dir,
    model: resolved.model,
    resolved,
    permission: 'workspace-write',
    config,
    timeoutMs: 300000,
    log: () => {},
  });
  assert.equal(run1.ok, true, `run1 failed: ${run1.errorText}`);
  assert.equal(run1.exitCode, 0);
  assert.equal(run1.timedOut, false);
  assert.equal(typeof run1.sessionId, 'string');
  assert.ok(run1.sessionId.length > 0, 'thread.started must yield a session id');
  assert.match(run1.finalText.trim(), /^DONE$/);
  assert.equal(run1.model, resolved.model);
  assert.equal(run1.cli, resolved.cli);
  assert.ok(run1.usage && run1.usage.input_tokens > 0, 'turn.completed usage must be captured');
  assert.ok(fs.existsSync(run1.stdoutPath));
  assert.ok(fs.existsSync(run1.stderrPath));
  assert.ok(fs.existsSync(path.join(run1Dir, 'codex.last-message.txt')));
  const stdoutLines = fs.readFileSync(run1.stdoutPath, 'utf8').split(/\r?\n/).filter(Boolean);
  assert.ok(stdoutLines.length >= 3);
  for (const line of stdoutLines) assert.doesNotThrow(() => JSON.parse(line), 'stdout.jsonl must be pure JSONL');
  const file1 = path.join(ws, 'agent-bridge-smoke.txt');
  assert.ok(fs.existsSync(file1), `model should have created ${file1}`);
  assert.equal(fs.readFileSync(file1, 'utf8').trim(), 'codex smoke ok');

  // --- Run 2: resume the same thread, add-dir via writable_roots ----------
  const prompt2 = [
    `Create a file named agent-bridge-adddir.txt inside the directory ${addDir} containing exactly the text: adddir ok`,
    'Then reply with the single word RESUMED.',
  ].join('\n');
  const run2 = await runCodex({
    prompt: prompt2,
    workspace: ws,
    runDir: run2Dir,
    resumeSessionId: run1.sessionId,
    model: resolved.model,
    resolved,
    permission: 'workspace-write',
    addDirs: [addDir],
    config,
    timeoutMs: 300000,
    log: () => {},
  });
  assert.equal(run2.ok, true, `run2 (resume) failed: ${run2.errorText}`);
  assert.equal(run2.exitCode, 0);
  assert.equal(run2.sessionId, run1.sessionId, 'resume must keep the same thread id');
  assert.match(run2.finalText.trim(), /^RESUMED$/);
  const file2 = path.join(addDir, 'agent-bridge-adddir.txt');
  assert.ok(fs.existsSync(file2), `resumed run should have created ${file2} via --add-dir/writable_roots`);
  assert.equal(fs.readFileSync(file2, 'utf8').trim(), 'adddir ok');
  assert.ok(fs.existsSync(run2.stdoutPath));
  // Evidence paths are kept under state/tmp for inspection.
  test.diagnostic?.(`live artifacts: ws=${ws} addDir=${addDir} run1=${run1Dir} run2=${run2Dir}`);
  console.log(`[live] run1=${run1Dir} run2=${run2Dir} ws=${ws} addDir=${addDir} thread=${run1.sessionId}`);
});

test('live: catalog parse fallback retries with a sanitized catalog (old PATH CLI 0.136.0)', { skip: LIVE_FALLBACK_SKIP, timeout: 300000 }, async (t) => {
  const config = loadRealConfig();
  const oldCli = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
  if (!fs.existsSync(oldCli)) {
    t.skip('old PATH codex.exe not present');
    return;
  }
  const versionRes = await runChildProcess({ command: oldCli, args: ['--version'], timeoutMs: 15000 });
  if (versionRes.exitCode !== 0 || !/0\.136\.0/.test(versionRes.stdout + versionRes.stderr)) {
    t.skip(`old CLI at ${oldCli} is not 0.136.0 (${(versionRes.stdout || versionRes.stderr || '').trim()}); fallback test not applicable`);
    return;
  }
  const probe = await runChildProcess({ command: oldCli, args: ['debug', 'models'], timeoutMs: 20000, captureStdout: false });
  if (probe.exitCode === 0 || !isCatalogParseFailure(probe.stderr)) {
    t.skip('old CLI accepts the current catalog; catalog fallback not triggered');
    return;
  }

  const resolved = await resolveCodex({ config, env: process.env, log: () => {} });
  const tag = stamp();
  const ws = path.join(TMP_ROOT, `live-codex-fallback-ws-${tag}`);
  const runDir = path.join(TMP_ROOT, `live-codex-fallback-run-${tag}`);
  fs.mkdirSync(ws, { recursive: true });
  const oldResolved = { ...resolved, cli: oldCli, version: '0.136.0', warnings: [] };
  const res = await runCodex({
    prompt: 'Reply with the single word FALLBACK_OK. Do not modify any files.',
    workspace: ws,
    runDir,
    model: resolved.model,
    resolved: oldResolved,
    permission: 'workspace-write',
    config,
    timeoutMs: 240000,
    log: () => {},
  });
  assert.equal(res.ok, true, `fallback run failed: ${res.errorText}`);
  assert.equal(res.cli, oldCli);
  assert.equal(res.version, '0.136.0');
  assert.equal(res.fallbackUsed, true, 'catalog fallback should have been used');
  assert.ok(res.sanitizedCatalogPath && fs.existsSync(res.sanitizedCatalogPath));
  const sanitized = JSON.parse(fs.readFileSync(res.sanitizedCatalogPath, 'utf8'));
  assert.ok(Array.isArray(sanitized.models) && sanitized.models.length > 0);
  assert.ok(!JSON.stringify(sanitized).includes('"max"'), 'sanitized catalog must not contain reasoning effort max');
  assert.match(res.finalText.trim(), /FALLBACK_OK/);
  assert.ok(res.warnings.some((w) => /catalog fallback/.test(w)), res.warnings.join('\n'));
  const attempt1Stderr = path.join(runDir, 'codex.attempt1.stderr.txt');
  assert.ok(fs.existsSync(attempt1Stderr), 'attempt 1 stderr should be preserved');
  assert.match(fs.readFileSync(attempt1Stderr, 'utf8'), /failed to parse model_catalog_json/);
  assert.ok(fs.existsSync(res.stdoutPath));
  assert.ok(fs.existsSync(res.stderrPath));
  console.log(`[live] fallback runDir=${runDir} sanitized=${res.sanitizedCatalogPath}`);
});
