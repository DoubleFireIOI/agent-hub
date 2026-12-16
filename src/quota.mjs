// Classify executor/brain failures so the bridge can pause instead of looping.
// Pure functions, unit-testable.

const QUOTA_PATTERNS = [
  /insufficient[_\s-]?quota/i,
  /quota[_\s-]?(?:exceeded|exhausted|reached|limit|depleted)/i,
  /exceeded[^\n]{0,40}quota/i,
  /usage[_\s-]?limit/i,
  /limit[_\s-]?reached/i,
  /out of credits?/i,
  /credit balance/i,
  /billing[^\n]{0,40}(?:hard limit|exhausted|reached)/i,
  /(?:plan|account|spending)[^\n]{0,30}limit/i,
  /you(?:'ve| have)? reached your[^\n]{0,40}limit/i,
  /额度|配额|余额不足|欠费|用量上限|使用上限|已达到[^\n]{0,10}上限|达到[^\n]{0,10}上限/i,
  /RESOURCE_EXHAUSTED/i,
  /MODEL_CAPACITY_EXHAUSTED/i,
  /PREFILL_QUEUE_OVERLOADED/i,
];

const RATE_PATTERNS = [
  /rate[_\s-]?limit/i,
  /too many requests/i,
  /\b429\b/,
  /throttl(?:ed|ing)/i,
  /RATE_LIMIT/,
];

const MISSING_CREDENTIAL_PATTERNS = [
  /MISSING_CREDENTIAL/i,
  /no credential for provider/i,
  /no API key for provider/i,
  /api key[^\n]{0,30}(?:not set|missing|required)/i,
  /credential[^\n]{0,30}(?:not set|missing|unresolved)/i,
  /BAILIAN_API_KEY[^\n]{0,30}(?:not set|missing)/i,
];

const AUTH_PATTERNS = [
  /invalid[_\s-]?(?:api[_\s-]?key|token|credential)/i,
  /\bunauthori[sz]ed\b/i,
  /\bforbidden\b/i,
  /authentication failed/i,
  /not authenticated/i,
  /本地服务 token 无效/i,
  /重新应用本地服务模式/i,
  /re-?apply[^\n]{0,30}(?:local service|mode)/i,
  /\b401\b/,
  /\b403\b/,
];

const MODEL_UNAVAILABLE_PATTERNS = [
  /UNKNOWN_MODEL/i,
  /NO_ADAPTER/i,
  /no adapter registered for provider/i,
  /model[^\n]{0,60}(?:not found|does not exist|unavailable|unsupported|unknown)/i,
  /(?:unknown|unsupported) model/i,
  /没有供应商提供模型/,
  /共享供应商里没有/,
  /模型[^\n]{0,30}(?:不存在|不可用|不支持)/,
  /\b503\b/,
  /service unavailable/i,
  /server_overloaded/i,
  /overloaded/i,
  /no available (?:provider|model)/i,
];

const TRANSIENT_PATTERNS = [
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE/i,
  /fetch failed/i,
  /socket hang up/i,
  /network error/i,
  /temporarily unavailable/i,
  /\b502\b|\b504\b/,
  /stream[^\n]{0,30}(?:failed|closed|EOF)/i,
  /upstream[^\n]{0,30}(?:failed|EOF)/i,
];

function matchAny(text, patterns) {
  return patterns.some((re) => re.test(text));
}

/**
 * Classify a backend failure. `finalText` is only used to decide whether a
 * zero-exit run actually succeeded; it is never scanned for quota words
 * (a task may legitimately discuss "quota" in its output).
 */
export function classifyError({ exitCode = null, errorText = '', timedOut = false, finalText = '', backend = 'codex' } = {}) {
  if (timedOut) {
    return { kind: 'timeout', pause: false, retryable: false, message: '执行超时（未自动重试）' };
  }
  const text = String(errorText || '');
  if (exitCode === 0) {
    return { kind: 'ok', pause: false, retryable: false, message: '' };
  }
  if (!text.trim()) {
    if (finalText && finalText.trim()) {
      return { kind: 'ok', pause: false, retryable: false, message: '' };
    }
    return { kind: 'unknown', pause: false, retryable: true, message: '执行器以非零状态退出，但没有错误文本' };
  }
  if (matchAny(text, MISSING_CREDENTIAL_PATTERNS)) {
    return { kind: 'missing_credential', pause: true, retryable: false, message: '缺少模型凭据' };
  }
  if (matchAny(text, QUOTA_PATTERNS)) {
    return { kind: 'quota', pause: true, retryable: false, message: '模型额度已耗尽' };
  }
  if (matchAny(text, RATE_PATTERNS)) {
    return { kind: 'rate_limit', pause: true, retryable: false, message: '触发模型限流/速率限制' };
  }
  if (matchAny(text, MODEL_UNAVAILABLE_PATTERNS)) {
    return { kind: 'model_unavailable', pause: true, retryable: false, message: '模型或供应商当前不可用' };
  }
  if (matchAny(text, AUTH_PATTERNS)) {
    return { kind: 'auth', pause: true, retryable: false, message: '模型认证失败' };
  }
  if (matchAny(text, TRANSIENT_PATTERNS)) {
    return { kind: 'transient', pause: false, retryable: true, message: '临时网络/服务错误' };
  }
  return { kind: 'unknown', pause: false, retryable: true, message: '执行器失败（未知原因）' };
}

export function shouldPauseKind(kind) {
  return ['quota', 'rate_limit', 'auth', 'model_unavailable', 'missing_credential'].includes(kind);
}

export function pauseReasonForKind(kind) {
  switch (kind) {
    case 'quota': return 'quota';
    case 'rate_limit': return 'rate_limit';
    case 'auth': return 'auth';
    case 'model_unavailable': return 'model_unavailable';
    case 'missing_credential': return 'missing_credential';
    default: return kind || 'error';
  }
}

export function extractErrorSnippet(text, max = 600) {
  const t = String(text || '').trim();
  if (t.length <= max) return t;
  // Prefer the tail, where CLI errors usually appear.
  return `…${t.slice(t.length - max)}`;
}

export function quotaPatternsForHook() {
  return { QUOTA_PATTERNS, RATE_PATTERNS, MISSING_CREDENTIAL_PATTERNS, AUTH_PATTERNS, MODEL_UNAVAILABLE_PATTERNS };
}
