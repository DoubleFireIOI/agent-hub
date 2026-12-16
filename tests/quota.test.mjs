import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyError } from '../src/quota.mjs';

test('classifies quota wording', () => {
  for (const s of [
    '429 Too Many Requests: quota exhausted',
    'RESOURCE_EXHAUSTED',
    'insufficient_quota: You exceeded your current quota',
    '账户余额不足，额度已用完',
    'MODEL_CAPACITY_EXHAUSTED',
  ]) {
    const r = classifyError({ exitCode: 1, errorText: s, backend: 'codex' });
    assert.equal(r.kind, 'quota', s);
    assert.equal(r.pause, true, s);
  }
});

test('classifies rate limit separately', () => {
  const r = classifyError({ exitCode: 1, errorText: '429 Too Many Requests', backend: 'dsh' });
  assert.equal(r.kind, 'rate_limit');
  assert.equal(r.pause, true);
});

test('classifies auth / model / credential failures as pause', () => {
  assert.equal(classifyError({ exitCode: 1, errorText: '401 Unauthorized: invalid api key', backend: 'codex' }).kind, 'auth');
  assert.equal(classifyError({ exitCode: 1, errorText: 'MISSING_CREDENTIAL: no credential for provider "bailian"', backend: 'dsh' }).kind, 'missing_credential');
  assert.equal(classifyError({ exitCode: 1, errorText: '503 共享供应商里没有供应商提供模型 X', backend: 'dsh' }).kind, 'model_unavailable');
  assert.equal(classifyError({ exitCode: 1, errorText: 'no adapter registered for provider "bailian"', backend: 'dsh' }).kind, 'model_unavailable');
});

test('transient is retryable and not paused', () => {
  const r = classifyError({ exitCode: 1, errorText: 'fetch failed: ECONNRESET', backend: 'codex' });
  assert.equal(r.kind, 'transient');
  assert.equal(r.pause, false);
  assert.equal(r.retryable, true);
});

test('timeout is never auto-retried', () => {
  const r = classifyError({ exitCode: null, errorText: '', timedOut: true, backend: 'codex' });
  assert.equal(r.kind, 'timeout');
  assert.equal(r.pause, false);
  assert.equal(r.retryable, false);
});

test('exit 0 with text mentioning quota is ok', () => {
  const r = classifyError({ exitCode: 0, errorText: 'warning: quota mentioned in task output', finalText: 'done', backend: 'codex' });
  assert.equal(r.kind, 'ok');
});
