// Antigravity lifecycle hook dispatcher.
// Invoked as: node antigravity-hook.mjs <SessionStart|PreInvocation|PreToolUse|Stop>
// Reads protojson hook payload from stdin, writes protojson result to stdout.
// Fail-open: never crash the Antigravity agent loop.
import fs from 'node:fs';
import path from 'node:path';
import {
  loadConfig, appendLog, redactSecrets, shortText, readTailLines, nowIso,
  readJson, writeJsonAtomic, sleep,
} from './util.mjs';
import {
  readQuota, pause, resume, listPauses, readBrain, recordBrainObservation,
} from './state.mjs';
import { classifyError, shouldPauseKind } from './quota.mjs';

const eventArg = process.argv[2] || '';

function out(obj) {
  try { process.stdout.write(JSON.stringify(obj)); } catch {}
}

function safeConfig() {
  try { return loadConfig(); } catch { return null; }
}

function readPayload() {
  try {
    const raw = fs.readFileSync(0, 'utf8');
    if (!raw || !raw.trim()) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function logLine(config, msg) {
  if (!config) return;
  try { appendLog(path.join(config._paths.logs, 'antigravity-hooks.log'), `[${nowIso()}] ${msg}`); } catch {}
}

function parseSteps(transcriptPath) {
  if (!transcriptPath) return [];
  const lines = readTailLines(transcriptPath, 768 * 1024);
  const steps = [];
  for (const line of lines) {
    try {
      const j = JSON.parse(line);
      if (j && typeof j === 'object') steps.push(j);
    } catch {}
  }
  return steps;
}

function stepsForCurrentTurn(steps) {
  if (!steps.length) return [];
  let lastInput = -1;
  for (const s of steps) {
    if (s.type === 'USER_INPUT') {
      const idx = Number(s.step_index);
      if (Number.isFinite(idx)) lastInput = Math.max(lastInput, idx);
    }
  }
  if (lastInput < 0) return steps;
  return steps.filter((s) => Number(s.step_index) > lastInput);
}

function transcriptModel(steps) {
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (s && s.type === 'PLANNER_RESPONSE' && s.model) return String(s.model);
  }
  return null;
}

function isBrainModel(model, pattern) {
  if (!model) return false;
  try { return new RegExp(pattern || 'carbon|neon', 'i').test(String(model)); } catch { return /carbon|neon/i.test(String(model)); }
}

function isResumeCommand(text) {
  const s = String(text || '').trim();
  if (/^\s*\/(bridge-resume|resume)\b/i.test(s)) return true;
  if (/^\s*bridge-resume\b/i.test(s)) return true;
  if (/(恢复执行|解除暂停|恢复额度|resume\s+bridge)/i.test(s)) return true;
  return false;
}

function resumeScope(text) {
  const s = String(text || '');
  if (/\bcodex\b/i.test(s)) return 'codex';
  if (/\bdsh\b/i.test(s)) return 'dsh';
  if (/\bbrain\b/i.test(s)) return 'brain';
  return 'all';
}

const BRAIN_ERROR_HINT = /API error|streamGenerateContent|quota|rate[\s_-]?limit|too many requests|resource[_\s-]?exhausted|exhausted|limit[\s_-]?reached|MODEL_CAPACITY|PREFILL_QUEUE|\b429\b|\b503\b|额度|配额|用量上限|上限已|余额不足|欠费|unauthori[sz]ed|invalid[_\s-]?(?:api[_\s-]?key|token)|模型.{0,20}(不可用|不存在)/i;
// Image/video/audio generation runs through a separate media model
// (e.g. gemini-nano-banana-3) and is a tool-level failure, not a Brain model
// failure. It must not pause the bridge: Antigravity can surface the image
// error to the user and continue the conversation.
const TOOL_ONLY_ERROR_HINT = /(?:image|video|audio) failed to generate|failed to generate (?:an? )?(?:image|video|audio)|图片生成失败|图像生成失败|生图失败|视频生成失败|gemini-nano-banana|nano-banana|imagegen/i;

function collectErrorStrings(payload, turnSteps) {
  const out = [];
  if (payload.error && String(payload.error).trim()) out.push(String(payload.error));
  for (const s of turnSteps) {
    if (s.error && String(s.error).trim()) out.push(String(s.error));
    if (s.type === 'ERROR_MESSAGE' && s.content && String(s.content).trim()) out.push(String(s.content));
    if (s.status === 'ERROR' && s.content) out.push(String(s.content));
    if (s.type === 'PLANNER_RESPONSE' && s.status === 'ERROR' && s.content) out.push(String(s.content));
  }
  return out.filter(Boolean);
}

function detectBrainPause(errorStrings, model) {
  for (const raw of errorStrings) {
    // Our own hook/executor pause messages are not brain model failures.
    if (/\[AGENT_BRIDGE_PAUSED\]|AgentHub 已暂停|执行模型已暂停|bridge-resume|本轮已停止/.test(raw)) continue;
    if (/^file .* appears to be a binary file/i.test(raw)) continue;
    if (/^file does not exist/i.test(raw)) continue;
    if (/^cannot kill task/i.test(raw)) continue;
    if (TOOL_ONLY_ERROR_HINT.test(raw)) continue;
    const cls = classifyError({ exitCode: 1, errorText: raw, backend: 'brain' });
    if (shouldPauseKind(cls.kind)) {
      return { kind: cls.kind, message: raw };
    }
    if (BRAIN_ERROR_HINT.test(raw)) {
      return { kind: 'api_error', message: raw };
    }
  }
  return null;
}

function handleSessionStart(config, payload) {
  try {
    let model = payload.modelName && payload.modelName !== 'auto' ? String(payload.modelName) : null;
    const steps = parseSteps(payload.transcriptPath);
    if (!model) model = transcriptModel(steps);
    recordBrainObservation(config, {
      model, event: 'SessionStart', conversationId: payload.conversationId,
      cwd: payload.cwd, transcriptPath: payload.transcriptPath,
    });
    const pauses = listPauses(config);
    const pauseText = pauses.length
      ? `当前暂停：${pauses.map((p) => `${p.backend}${p.model && p.model !== '*' ? `/${p.model}` : ''}(${p.kind || p.reason})`).join('；')}。恢复：在对话中输入 /bridge-resume（或运行 agent-bridge resume --backend ...）。`
      : '当前无暂停。';
    const msg = [
      'AgentHub（Agent Bridge）已启用：你是规划大脑（Gemini 4 Carbon / NEON），需要落地执行时使用 agent-bridge MCP 工具。',
      `共享根目录：${config._paths.hub}；知识库：${config._paths.knowledge}\\INDEX.md；共享技能：${config._paths.skills}。`,
      '规则：先规划再委派（bridge_delegate）；收到 [AGENT_BRIDGE_PAUSED] 立即停止，不重试、不切换模型；用户恢复后再用 resume:<run_id> 续作。',
      pauseText,
      '详细流程见共享技能 agent-bridge 与插件规则。',
    ].join('\n');
    out({ injectSteps: [{ systemMessage: { systemMessage: msg } }] });
  } catch {
    out({ injectSteps: [] });
  }
}

function handlePreInvocation(config, payload) {
  const transcriptPath = payload.transcriptPath;
  const steps = parseSteps(transcriptPath);
  let model = payload.modelName && payload.modelName !== 'auto' ? String(payload.modelName) : null;
  if (!model) model = transcriptModel(steps);
  try {
    recordBrainObservation(config, {
      model, event: 'PreInvocation', conversationId: payload.conversationId,
      cwd: payload.cwd, transcriptPath,
    });
  } catch {}

  const userInput = String(payload.lastUserInput || '');
  const brain = config.brain || {};
  // "all" guards every conversation; "bridge" only guards bridge tool calls
  // (handled in PreToolUse), so unrelated conversations can use other models.
  const enforce = Boolean(brain.enforce_model) && (brain.enforce_scope || 'bridge') === 'all';

  // Explicit user resume command: clear pauses, then let the turn proceed.
  if (isResumeCommand(userInput)) {
    const scope = resumeScope(userInput);
    let removed = [];
    try { removed = resume({ config, backend: scope }); } catch {}
    const desc = removed.length
      ? removed.map((r) => `${r.backend}${r.model && r.model !== '*' ? `/${r.model}` : ''}`).join('、')
      : '（原本没有暂停）';
    logLine(config, `resume command scope=${scope} cleared=${removed.length}`);
    out({
      injectSteps: [{
        systemMessage: {
          systemMessage: `已解除暂停：${desc}。请继续原任务；如需续作上一轮，请调用 bridge_delegate 并传入 resume: "<上一轮 run_id>"。`,
        },
      }],
      terminationBehavior: '',
    });
    return;
  }

  // Brain quota/service pause: stop before the next model call.
  const quota = readQuota(config);
  const brainPause = quota.paused?.['brain:*'];
  if (brainPause) {
    const msg = [
      `⏸ AgentHub 已暂停（大脑模型：${brainPause.model || model || 'unknown'}）。`,
      `原因：${brainPause.kind || brainPause.reason || 'quota'} — ${shortText(brainPause.message || '', 300)}`,
      '本轮不会继续调用模型，也不会重试。',
      '恢复：在对话中输入 `/bridge-resume`（清除全部暂停）或 `/bridge-resume brain`，或运行 `agent-bridge resume --backend brain`。恢复后请让 Agent 继续原任务。',
    ].join('\n');
    logLine(config, `PreInvocation terminate: brain paused (${brainPause.kind || brainPause.reason})`);
    out({ injectSteps: [{ errorMessage: { userMessage: msg } }], terminationBehavior: 'terminate' });
    return;
  }

  // If the bridge returned [AGENT_BRIDGE_PAUSED] earlier in this turn, stop the loop.
  const turnSteps = stepsForCurrentTurn(steps);
  const pausedStep = [...turnSteps].reverse().find((s) => {
    // Only actual tool-result steps count. SessionStart instructions and other
    // system messages also mention the [AGENT_BRIDGE_PAUSED] marker; treating
    // those as a pause would terminate every first turn.
    if (!s || s.type !== 'GENERIC') return false;
    const text = `${s.content || ''}\n${s.error || ''}`;
    return text.includes('[AGENT_BRIDGE_PAUSED]') && text.includes('[/AGENT_BRIDGE_PAUSED]');
  });
  if (pausedStep) {
    const pauses = listPauses(config);
    const detail = pauses.map((p) => `${p.backend}${p.model && p.model !== '*' ? `/${p.model}` : ''}：${p.kind || p.reason}`).join('；') || '执行模型已暂停';
    const msg = [
      `⏸ 执行模型已暂停（${detail}）。`,
      '本轮已停止，不会重试或切换模型。',
      '恢复：在对话中输入 `/bridge-resume`（或 `/bridge-resume codex` / `dsh`），或运行 `agent-bridge resume --backend ...`；恢复后让 Agent 用 bridge_delegate({resume:"<run_id>"}) 续作。',
    ].join('\n');
    logLine(config, `PreInvocation terminate: bridge paused marker in turn`);
    out({ injectSteps: [{ errorMessage: { userMessage: msg } }], terminationBehavior: 'terminate' });
    return;
  }

  // Optional strict model guard (disabled by default to avoid breaking other conversations).
  if (enforce && model && !isBrainModel(model, brain.model_pattern)) {
    const msg = `当前模型为 ${model}，不是 AgentHub 允许的规划大脑（${brain.preferred || 'Gemini 4 Carbon / NEON'}）。请切换到 Gemini 4 Carbon 或 NEON 后重试；本轮不执行。`;
    logLine(config, `PreInvocation terminate: wrong brain model ${model}`);
    out({ injectSteps: [{ errorMessage: { userMessage: msg } }], terminationBehavior: 'terminate' });
    return;
  }

  const pending = pendingCompletionNotification(config, payload.conversationId);
  if (pending) {
    clearDelegateMarker(config, payload.conversationId);
    logLine(config, `PreInvocation inject pending completion: conversation=${payload.conversationId} runs=${pending.runs.map((r) => `${r.run_id}:${r.status}`).join(',')}`);
    out({ injectSteps: [{ systemMessage: { systemMessage: pending.text } }], terminationBehavior: '' });
    return;
  }
  out({ injectSteps: [], terminationBehavior: '' });
}

const STOP_WAIT_DEFAULT_MAX_SECONDS = 3600;
const STOP_WAIT_SLACK_MS = 3000;
const STOP_WAIT_GRACE_MS = 5000;

function stopWaitSettings(config) {
  const sw = config?.stop_wait || {};
  return {
    enabled: sw.enabled !== false,
    maxSeconds: Math.max(30, Number(sw.max_seconds) || STOP_WAIT_DEFAULT_MAX_SECONDS),
    pollMs: Math.max(250, Math.min(5000, Number(sw.poll_ms) || 1000)),
  };
}

function stopMarkerPath(config, conversationId) {
  const id = String(conversationId || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'unknown';
  return path.join(config._paths.state, 'hook-stop-wait', `${id}.json`);
}

function recordDelegateMarker(config, payload) {
  const sw = stopWaitSettings(config);
  if (!sw.enabled) return;
  const conversationId = String(payload.conversationId || '');
  if (!conversationId) return;
  const file = stopMarkerPath(config, conversationId);
  const cur = readJson(file, null);
  const pending = cur && Array.isArray(cur.pending)
    ? cur.pending.filter((p) => p && Number.isFinite(Number(p.at)))
    : [];
  pending.push({ at: Date.now() });
  writeJsonAtomic(file, {
    conversationId,
    pending: pending.slice(-10),
    updated_at: nowIso(),
  });
  logLine(config, `Stop-wait marker: conversation=${conversationId} pending=${Math.min(pending.length, 10)}`);
}

function clearDelegateMarker(config, conversationId) {
  if (!conversationId) return;
  try { fs.unlinkSync(stopMarkerPath(config, conversationId)); } catch {}
}

function markMarkerNeedsNotify(config, conversationId) {
  if (!conversationId) return;
  const file = stopMarkerPath(config, conversationId);
  const cur = readJson(file, null);
  if (!cur) return;
  cur.needsNotify = true;
  cur.updated_at = nowIso();
  try { writeJsonAtomic(file, cur); } catch {}
}

function pendingCompletionNotification(config, conversationId) {
  if (!conversationId) return null;
  const marker = readJson(stopMarkerPath(config, conversationId), null);
  if (!marker || !marker.needsNotify) return null;
  const pending = Array.isArray(marker.pending)
    ? marker.pending.filter((p) => p && Number.isFinite(Number(p.at)))
    : [];
  if (!pending.length) return null;
  const needsNotify = Boolean(marker.needsNotify);
  const since = Math.min(...pending.map((p) => Number(p.at))) - STOP_WAIT_SLACK_MS;
  const all = runsSince(config, since);
  if (all.some(isActiveRun)) return null;
  if (!all.length) return null;
  return { runs: all, text: buildStopContinueReason(all) };
}

function markerNeedsCompletionWatch(config, conversationId) {
  if (!conversationId) return false;
  const marker = readJson(stopMarkerPath(config, conversationId), null);
  if (!marker) return false;
  if (marker.needsNotify) return true;
  const pending = Array.isArray(marker.pending)
    ? marker.pending.filter((p) => p && Number.isFinite(Number(p.at)))
    : [];
  if (!pending.length) return false;
  const since = Math.min(...pending.map((p) => Number(p.at))) - STOP_WAIT_SLACK_MS;
  return runsSince(config, since).some(isActiveRun);
}

function listRunManifests(config) {
  let names = [];
  try {
    names = fs.readdirSync(config._paths.runs, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
  const runs = [];
  for (const name of names) {
    const run = readJson(path.join(config._paths.runs, name, 'manifest.json'), null);
    if (!run || !run.run_id) continue;
    run._createdMs = Date.parse(run.created_at || '') || 0;
    runs.push(run);
  }
  return runs;
}

function isActiveRun(run) {
  return run.status === 'running' || run.status === 'queued';
}

function runsSince(config, sinceMs) {
  return listRunManifests(config)
    .filter((run) => run._createdMs >= sinceMs)
    .sort((a, b) => a._createdMs - b._createdMs);
}

function summarizeRunForStop(run) {
  const summary = run.result?.summary || run.final_message_excerpt || run.error || '';
  const clean = shortText(String(summary || '').replace(/\s+/g, ' ').trim(), 500);
  const parts = [`- ${run.run_id || '?'} [${run.status || 'unknown'}]`];
  if (run.model) parts.push(`model=${run.model}`);
  if (clean) parts.push(`summary=${clean}`);
  if (run.result_path) parts.push(`result=${run.result_path}`);
  return parts.join(' | ');
}

function buildStopContinueReason(runs) {
  const paused = runs.some((r) => r.status === 'paused');
  const failed = runs.some((r) => r.status === 'failed');
  let head;
  if (paused) {
    head = '后台桥接运行已暂停（paused）。请立即向用户报告暂停的 run_id、原因与恢复方式；不要重试，不要切换模型/执行器。';
  } else if (failed) {
    head = '后台桥接运行中有失败项（failed）。请读取结果/日志并向用户报告错误与已生成文件；不要自动重试失败任务。';
  } else {
    head = '后台桥接运行已完成。请核对产物/输出并向用户验收、汇报；不要重新派发同一任务。';
  }
  return [
    head,
    ...runs.map(summarizeRunForStop),
    '（这是 AgentHub Stop hook 在后台任务结束后自动注入的消息；无需再轮询 bridge_wait/bridge_status。需要完整摘要时可用 bridge_status 查询一次。）',
  ].join('\n');
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (err) { return err && err.code === 'EPERM'; }
}

function markRunOrphaned(config, run, why) {
  const dir = path.join(config._paths.runs, run.run_id);
  const file = path.join(dir, 'manifest.json');
  try {
    const m = readJson(file, null);
    if (!m || m.status !== 'running') return m;
    try { fs.copyFileSync(file, path.join(dir, 'manifest.running-backup.json')); } catch {}
    const now = nowIso();
    m.status = 'failed';
    m.finished_at = now;
    m.updated_at = now;
    m.error = `interrupted: ${why}; worker is gone. Resume with bridge_delegate({resume:"${m.run_id}", ...}) if you want to continue.`;
    m.result = { status: 'failed', kind: 'interrupted', paused: false, summary: '运行被中断（worker 已不在）', error: m.error, pause: null };
    writeJsonAtomic(file, m);
    logLine(config, `Stop wait: marked orphaned run ${m.run_id} failed (${why})`);
    return m;
  } catch (err) {
    logLine(config, `Stop wait: could not mark orphaned run ${run.run_id}: ${err.message}`);
    return null;
  }
}

async function waitForBackgroundRuns(config, payload) {
  const sw = stopWaitSettings(config);
  if (!sw.enabled) return null;
  const conversationId = String(payload.conversationId || '');
  if (!conversationId) return null;
  const marker = readJson(stopMarkerPath(config, conversationId), null);
  const pending = marker && Array.isArray(marker.pending)
    ? marker.pending.filter((p) => Number.isFinite(Number(p.at)))
    : [];
  if (!pending.length) return null;
  const since = Math.min(...pending.map((p) => Number(p.at))) - STOP_WAIT_SLACK_MS;

  let all = runsSince(config, since);
  // PreToolUse runs just before the MCP call; allow a brief grace period for the
  // run manifest to appear. This still does not call any model.
  if (!all.length) {
    const graceEnd = Date.now() + Math.min(STOP_WAIT_GRACE_MS, sw.pollMs * 5);
    while (!all.length && Date.now() < graceEnd) {
      await sleep(Math.min(500, sw.pollMs));
      all = runsSince(config, since);
    }
  }

  let active = all.filter(isActiveRun);
  if (!active.length) {
    const finished = runsSince(config, since);
    clearDelegateMarker(config, conversationId);
    if (needsNotify && finished.length) {
      logLine(config, `Stop wait done: conversation=${conversationId} runs=${finished.map((r) => `${r.run_id}:${r.status}`).join(',')} -> continue (deferred notify)`);
      return { decision: 'continue', reason: buildStopContinueReason(finished) };
    }
    return null;
  }
  const deadInitial = active.filter((r) => r.worker_pid && !pidAlive(Number(r.worker_pid)));
  for (const r of deadInitial) markRunOrphaned(config, r, `worker pid ${r.worker_pid} is not alive`);
  active = active.filter((r) => !deadInitial.some((d) => d.run_id === r.run_id));
  if (!active.length) {
    const finished = runsSince(config, since);
    clearDelegateMarker(config, conversationId);
    logLine(config, `Stop wait done: conversation=${conversationId} runs=${finished.map((r) => `${r.run_id}:${r.status}`).join(',')} -> continue (orphan)`);
    return { decision: 'continue', reason: buildStopContinueReason(finished) };
  }

  logLine(config, `Stop wait: conversation=${conversationId} active=${active.map((r) => r.run_id).join(',')} max=${sw.maxSeconds}s`);
  const deadline = Date.now() + sw.maxSeconds * 1000;
  while (Date.now() < deadline) {
    await sleep(sw.pollMs);
    const current = runsSince(config, since);
    const deadNow = current.filter((r) => isActiveRun(r) && r.worker_pid && !pidAlive(Number(r.worker_pid)));
    for (const r of deadNow) markRunOrphaned(config, r, `worker pid ${r.worker_pid} is not alive`);
    active = current.filter(isActiveRun).filter((r) => !deadNow.some((d) => d.run_id === r.run_id));
    if (!active.length) break;
  }
  if (active.length) {
    logLine(config, `Stop wait timeout after ${sw.maxSeconds}s; still running=${active.map((r) => r.run_id).join(',')}`);
    clearDelegateMarker(config, conversationId);
    return null;
  }

  const finished = runsSince(config, since);
  clearDelegateMarker(config, conversationId);
  if (!finished.length) return null;
  logLine(config, `Stop wait done: conversation=${conversationId} runs=${finished.map((r) => `${r.run_id}:${r.status}`).join(',')} -> continue`);
  return { decision: 'continue', reason: buildStopContinueReason(finished) };
}

async function handleStop(config, payload) {
  try {
    const steps = parseSteps(payload.transcriptPath);
    const turnSteps = stepsForCurrentTurn(steps);
    let model = payload.modelName && payload.modelName !== 'auto' ? String(payload.modelName) : null;
    if (!model) model = transcriptModel(steps);
    let detected = null;
    recordBrainObservation(config, {
      model, event: 'Stop', conversationId: payload.conversationId,
      cwd: payload.cwd, transcriptPath: payload.transcriptPath,
    });
    // A custom-hook termination (PreInvocation terminating because the executor
    // or brain is already paused, or because of a model guard) is not a new
    // brain API failure. Do not re-pause the brain from our own injected text.
    if (payload.terminationReason === 'TERMINAL_CUSTOM_HOOK') {
      // Keep a pending completion marker: while paused, Antigravity may
      // terminate at PreInvocation repeatedly, and we still must notify Brain
      // once the background run finishes and the pause is cleared.
      if (!markerNeedsCompletionWatch(config, payload.conversationId)) {
        clearDelegateMarker(config, payload.conversationId);
      }
      logLine(config, `Stop custom-hook termination; no new brain pause`);
      out({});
      return;
    }
    const errors = collectErrorStrings(payload, turnSteps);
    detected = detectBrainPause(errors, model);
    const errBrief = shortText(String(payload.error || errors[0] || '').replace(/\s+/g, ' ').trim(), 200);
    logLine(config, `Stop reason=${payload.terminationReason || ''} continuationActive=${Boolean(payload.continuationActive)} model=${model || ''} errors=${errors.length} detected=${detected ? detected.kind : 'none'}${errBrief ? ` error=${errBrief}` : ''}`);
    if (detected) {
      const quota = readQuota(config);
      if (!quota.paused?.['brain:*']) {
        const message = `大脑模型 ${model || 'unknown'} 报错：${shortText(detected.message, 500)}`;
        const entry = pause({
          config, backend: 'brain', model: model || 'unknown',
          reason: detected.kind, kind: detected.kind,
          message, source: 'antigravity-stop',
        });
        logLine(config, `brain paused: ${entry.kind} ${shortText(message, 300)}`);
      }
      if (markerNeedsCompletionWatch(config, payload.conversationId)) {
        markMarkerNeedsNotify(config, payload.conversationId);
        logLine(config, `Stop wait: brain paused; keeping completion marker for conversation=${payload.conversationId}`);
      } else {
        clearDelegateMarker(config, payload.conversationId);
      }
    } else if (payload.terminationReason === 'NO_TOOL_CALL' || !payload.terminationReason) {
      const decision = await waitForBackgroundRuns(config, payload);
      if (decision) {
        out(decision);
        return;
      }
    } else {
      clearDelegateMarker(config, payload.conversationId);
    }
  } catch (err) {
    logLine(config, `Stop hook error: ${err.message}`);
  }
  out({});
}

function handlePreToolUse(config, payload) {
  try {
    const rawName = String(payload.toolCall?.name || '');
    const args = payload.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
    const serverName = String(args.ServerName || '');
    const mcpTool = String(args.ToolName || '');
    // Antigravity records MCP calls as toolCall.name="call_mcp_tool" with
    // ServerName/ToolName inside args. Match both forms.
    const isBridge = TOOL_RE.test(rawName) || (serverName.includes('agent-bridge') && TOOL_RE.test(mcpTool));
    if (!isBridge) {
      out({ decision: 'allow' });
      return;
    }
    const payloadModel = payload.modelName && payload.modelName !== 'auto' ? String(payload.modelName) : '';
    const bridgeLabel = mcpTool.replace(/"/g, '') || rawName || 'bridge_tool';
    const quota = readQuota(config);
    if (quota.paused?.['brain:*']) {
      logLine(config, `PreToolUse ${bridgeLabel} model=${payloadModel || '?'} -> deny (brain paused)`);
      out({ decision: 'deny', reason: 'AgentHub 大脑模型已暂停。请用户输入 /bridge-resume 后再继续。' });
      return;
    }
    if (config.brain?.enforce_model) {
      const steps = parseSteps(payload.transcriptPath);
      let model = payloadModel || null;
      if (!model) model = transcriptModel(steps);
    if (model && !isBrainModel(model, config.brain.model_pattern)) {
        logLine(config, `PreToolUse ${bridgeLabel} model=${model} -> deny (model guard)`);
      out({ decision: 'deny', reason: `当前模型 ${model} 不是允许的大脑模型（Gemini 4 Carbon / NEON）；请切换后重试。` });
        return;
      }
    }
    logLine(config, `PreToolUse ${bridgeLabel} model=${payloadModel || '?'} -> allow`);
    if (/bridge_delegate/i.test(bridgeLabel)) {
      try { recordDelegateMarker(config, payload); } catch (err) { logLine(config, `Stop-wait marker error: ${err.message}`); }
    }
    out({ decision: 'allow' });
  } catch {
    out({ decision: 'allow' });
  }
}

const TOOL_RE = /bridge_delegate|bridge_status|bridge_wait|kb_search|kb_add/i;

const payload = readPayload();
const event = eventArg || payload.hookEventName || '';
const config = safeConfig();
if (!config) {
  if (event === 'PreToolUse') out({ decision: 'allow' });
  else if (event === 'Stop') out({});
  else if (event === 'SessionStart') out({ injectSteps: [] });
  else out({ injectSteps: [], terminationBehavior: '' });
  process.exit(0);
}

if (event === 'SessionStart') {
  handleSessionStart(config, payload);
} else if (event === 'PreInvocation') {
  handlePreInvocation(config, payload);
} else if (event === 'Stop') {
  await handleStop(config, payload);
} else if (event === 'PreToolUse') {
  handlePreToolUse(config, payload);
} else {
  out({});
}
