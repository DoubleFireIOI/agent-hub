// AgentHub orchestration core: choose backend, prepare run, execute, pause, report.
import fs from 'node:fs';
import path from 'node:path';
import {
  loadConfig, ensureDir, nowIso, newRunId, readJson, writeJsonAtomic, appendLog,
  redactSecrets, shortText, sleep, readTailText, readTailLines, firstLine, isDirectory, isFile,
} from './util.mjs';
import {
  readQuota, getPause, isPaused, pause, resume, listPauses, readBrain, pauseSummaryText,
} from './state.mjs';
import { classifyError, shouldPauseKind, pauseReasonForKind, extractErrorSnippet } from './quota.mjs';
import { buildTaskPrompt, summarizeFinal, resultPathFor } from './prompt.mjs';
import { kbSearch, kbAdd, kbList, formatKbSearch } from './knowledge.mjs';

export { kbSearch, kbAdd, kbList, formatKbSearch };

export function makeLogger(config, { echo = false } = {}) {
  const file = path.join(config._paths.logs, 'bridge.log');
  return (msg) => {
    const line = redactSecrets(String(msg));
    appendLog(file, line);
    if (echo) process.stderr.write(`[bridge] ${line}\n`);
  };
}

export function terminalStatus(status) {
  return ['completed', 'paused', 'failed'].includes(status);
}

async function loadBackend(name) {
  if (name === 'codex') {
    return await import('./backends/codex.mjs');
  }
  if (name === 'dsh') {
    return await import('./backends/dsh.mjs');
  }
  throw new Error(`Unknown executor: ${name}`);
}

function backendEnabled(config, name) {
  if (name === 'codex') return config.codex?.enabled !== false;
  if (name === 'dsh') return config.dsh?.enabled !== false;
  return false;
}

function fallbackCandidates(config, requested) {
  const def = config.executor?.default || 'codex';
  const order = config.executor?.fallback_order || ['codex', 'dsh'];
  if (requested === 'auto') return [def, ...order.filter((x) => x !== def)];
  return [requested];
}

function pauseEntryFor(config, executor, model) {
  const q = readQuota(config);
  return getPause(q, executor, model);
}

function pausedResult({ config, executor, model, entry, runId = null, requestedBy = 'auto', message }) {
  const modelLabel = entry?.model && entry.model !== '*' ? entry.model : (model || '*');
  const text = message || `执行器 ${executor}${modelLabel && modelLabel !== '*' ? ` / ${modelLabel}` : ''} 当前处于暂停状态。`;
  return {
    status: 'paused',
    paused: true,
    run_id: runId,
    executor,
    model: modelLabel,
    kind: entry?.kind || entry?.reason || 'paused',
    error: text,
    summary: text,
    final_message: '',
    stop_instruction: 'STOP NOW. 不要重试，不要切换模型或执行器。向用户说明哪个模型被暂停，并告知恢复方式（在 Antigravity 输入 /bridge-resume，或运行 agent-bridge resume --backend ...），然后结束本轮。',
    pause: entry || null,
  };
}

async function resolveExecutor(config, executor, options, log) {
  const mod = await loadBackend(executor);
  const fn = executor === 'codex' ? mod.resolveCodex : mod.resolveDsh;
  if (typeof fn !== 'function') throw new Error(`${executor} backend does not export resolve function`);
  const res = await fn({
    config,
    env: process.env,
    log,
    modelOverride: options.model || null,
    providerOverride: options.provider || options.providerOverride || null,
  });
  if (options.model) res.model = options.model;
  if (options.provider) res.provider = options.provider;
  return { mod, res };
}

function normalizeFiles(config, workspace, files) {
  const out = [];
  for (const raw of Array.isArray(files) ? files : []) {
    if (!raw) continue;
    const source = path.isAbsolute(raw) ? raw : path.resolve(workspace, raw);
    if (isFile(source)) {
      out.push({ source, kind: 'file' });
    } else if (isDirectory(source)) {
      out.push({ source, kind: 'dir' });
    } else {
      throw new Error(`files[] path not found: ${source}`);
    }
  }
  return out;
}

function copyInputs(runDir, fileEntries) {
  const inputsDir = path.join(runDir, 'inputs');
  const copied = [];
  const dirs = [];
  const used = new Set();
  for (const ent of fileEntries) {
    if (ent.kind === 'dir') {
      dirs.push(ent.source);
      continue;
    }
    ensureDir(inputsDir);
    const base = path.basename(ent.source);
    let name = base;
    let i = 2;
    while (used.has(name.toLowerCase())) {
      const ext = path.extname(base);
      name = `${path.basename(base, ext)}-${i++}${ext}`;
    }
    used.add(name.toLowerCase());
    const dest = path.join(inputsDir, name);
    fs.copyFileSync(ent.source, dest);
    const rec = { source: ent.source, kind: 'file', copied_to: dest, name };
    copied.push(rec);
  }
  return { copied, dirs, inputsDir };
}

function writeManifest(config, runDir, manifest) {
  manifest.updated_at = nowIso();
  writeJsonAtomic(path.join(runDir, 'manifest.json'), manifest);
}

function writeResultFile(runDir, result) {
  const lines = [
    `# Agent Bridge Result`,
    '',
    `- run_id: ${result.run_id}`,
    `- status: ${result.status}`,
    `- executor: ${result.executor}`,
    `- model: ${result.model || ''}`,
    `- workspace: ${result.workspace || ''}`,
    `- session_id: ${result.session_id || ''}`,
    `- started_at: ${result.started_at || ''}`,
    `- finished_at: ${result.finished_at || ''}`,
    `- duration_seconds: ${result.duration_seconds ?? ''}`,
    `- kind: ${result.kind || ''}`,
    '',
    `## Summary`,
    '',
    result.summary || '',
    '',
    `## Error`,
    '',
    result.error || '',
    '',
    `## Final message`,
    '',
    result.final_message || '',
    '',
  ];
  const p = resultPathFor(runDir);
  fs.writeFileSync(p, lines.join('\n'), 'utf8');
  return p;
}

function buildPauseMessage(config, executor, model, kind, errorText) {
  const snippet = extractErrorSnippet(redactSecrets(errorText || ''), 500);
  const label = `${executor}${model ? ` / ${model}` : ''}`;
  const why = snippet || kind;
  return `${label} 已暂停（${kind}）：${why}`;
}

/**
 * Delegate a task. If options.background is true, returns immediately with
 * run_id while the run continues in-process (use bridge_wait/status).
 */
export async function delegate(options = {}, ctx = {}) {
  const config = ctx.config || loadConfig();
  const log = ctx.log || makeLogger(config, { echo: false });
  const requested = options.executor || 'auto';
  const onQuota = config.executor?.on_quota || 'pause';
  const allowFallback = requested === 'auto' && onQuota === 'fallback';
  const candidates = fallbackCandidates(config, requested);

  // Resume: inherit executor/workspace/model/session from the prior run.
  let prev = null;
  if (options.resume) {
    prev = getRun(config, options.resume);
    if (!prev) {
      return {
        status: 'failed', paused: false, kind: 'resume_not_found',
        error: `找不到要续作的 run: ${options.resume}`,
        summary: `找不到要续作的 run: ${options.resume}`,
        final_message: '',
      };
    }
    if (options.executor && options.executor !== 'auto' && options.executor !== prev.executor) {
      return {
        status: 'failed', paused: false, kind: 'resume_executor_mismatch',
        error: `续作必须使用同一执行器 ${prev.executor}，不能改成 ${options.executor}`,
        summary: `续作必须使用同一执行器 ${prev.executor}`,
        final_message: '',
      };
    }
    if (!prev.session_id) {
      return {
        status: 'failed', paused: false, kind: 'resume_no_session',
        error: `上一轮 run ${prev.run_id} 没有可续作的 session（可能在模型启动前就失败了）。请改为新的 bridge_delegate。`,
        summary: '上一轮不可续作（无 session）',
        final_message: '',
      };
    }
    if (isPaused(readQuota(config), prev.executor, prev.model)) {
      const entry = getPause(readQuota(config), prev.executor, prev.model);
      return pausedResult({ config, executor: prev.executor, model: prev.model, entry, runId: prev.run_id });
    }
    candidates.length = 0;
    candidates.push(prev.executor);
  }

  let chosen = null;
  let lastPause = null;
  let lastResolveError = null;
  for (const name of candidates) {
    if (!backendEnabled(config, name)) continue;
    const q = readQuota(config);
    const wild = getPause(q, name, null);
    if (wild) {
      lastPause = { executor: name, model: '*', entry: wild };
      if (allowFallback && !prev) continue;
      return pausedResult({ config, executor: name, model: null, entry: wild });
    }
    if (options.model) {
      const exact = getPause(q, name, options.model);
      if (exact) {
        lastPause = { executor: name, model: options.model, entry: exact };
        if (allowFallback && !prev) continue;
        return pausedResult({ config, executor: name, model: options.model, entry: exact });
      }
    }
    try {
      const { mod, res } = await resolveExecutor(config, name, {
        model: options.model || (prev ? prev.model : null),
        provider: options.provider || (prev ? prev.provider : null),
      }, log);
      const model = res.model || options.model || (prev ? prev.model : '*');
      const exact = getPause(q, name, model);
      if (exact) {
        lastPause = { executor: name, model, entry: exact };
        if (allowFallback && !prev) continue;
        return pausedResult({ config, executor: name, model, entry: exact });
      }
      chosen = { name, mod, res, model };
      break;
    } catch (err) {
      lastResolveError = err;
      log(`resolve ${name} failed: ${err.message}`);
      if (allowFallback && !prev) continue;
      const cls = classifyError({ exitCode: 1, errorText: err.message, backend: name });
      if (shouldPauseKind(cls.kind)) {
        const entry = pause({
          config, backend: name, model: options.model || null,
          reason: pauseReasonForKind(cls.kind), kind: cls.kind,
          message: `执行器解析失败：${shortText(err.message, 400)}`, source: 'bridge-resolve',
        });
        return pausedResult({ config, executor: name, model: options.model || null, entry });
      }
      return {
        status: 'failed', paused: false, kind: cls.kind || 'resolve_failed',
        executor: name, model: options.model || null,
        error: `无法初始化执行器 ${name}: ${err.message}`,
        summary: `无法初始化执行器 ${name}`,
        final_message: '',
      };
    }
  }
  if (!chosen) {
    if (lastPause) {
      return pausedResult({ config, executor: lastPause.executor, model: lastPause.model, entry: lastPause.entry });
    }
    return {
      status: 'failed', paused: false, kind: 'no_executor',
      error: lastResolveError ? lastResolveError.message : '没有可用的执行器（全部禁用或解析失败）',
      summary: '没有可用的执行器',
      final_message: '',
    };
  }

  const { name: executor, mod, res, model } = chosen;
  const workspace = path.resolve(options.workspace || prev?.workspace || config.executor?.default_workspace || process.cwd());
  if (!isDirectory(workspace)) {
    return {
      status: 'failed', paused: false, kind: 'bad_workspace',
      executor, model,
      error: `workspace 不存在或不是目录: ${workspace}`,
      summary: `workspace 不存在: ${workspace}`,
      final_message: '',
    };
  }

  let fileEntries;
  try {
    fileEntries = normalizeFiles(config, workspace, options.files || []);
  } catch (err) {
    return {
      status: 'failed', paused: false, kind: 'bad_files',
      executor, model, workspace,
      error: err.message, summary: err.message, final_message: '',
    };
  }

  const runId = options.runId || newRunId();
  const runDir = path.join(config._paths.runs, runId);
  ensureDir(runDir);
  let copied;
  try {
    copied = copyInputs(runDir, fileEntries);
  } catch (err) {
    return {
      status: 'failed', paused: false, kind: 'input_copy_failed',
      executor, model, workspace, run_id: runId,
      error: `复制输入文件失败: ${err.message}`, summary: '复制输入文件失败', final_message: '',
    };
  }

  const instruction = String(options.instruction || '').trim();
  if (!instruction) {
    return {
      status: 'failed', paused: false, kind: 'empty_instruction',
      executor, model, workspace, run_id: runId,
      error: 'bridge_delegate 需要非空的 instruction',
      summary: '缺少 instruction', final_message: '',
    };
  }
  const plan = String(options.plan || (prev?.plan || '')).trim();
  const permission = options.permission || config.executor?.permission || 'workspace-write';
  const timeoutSeconds = Number(options.timeout_seconds || options.timeoutSeconds || config.executor?.timeout_seconds || 3600);
  const timeoutMs = Math.max(1000, timeoutSeconds * 1000);
  const addDirs = [config._paths.shared, ...(copied.dirs || [])].filter(Boolean);
  const knowledgeIndex = path.join(config._paths.knowledge, 'INDEX.md');
  const resumeNote = prev
    ? `这是对上一轮 run ${prev.run_id} 的续作，沿用同一后端会话${prev.session_id ? ` (${prev.session_id})` : ''}。上一轮的成果与上下文仍在；请在此基础上继续，不要重复完成已完成的步骤。`
    : '';
  const prompt = buildTaskPrompt({
    runId, plan, instruction, workspace, runDir,
    shared: config._paths.shared, knowledgeIndex,
    inputFiles: copied.copied, inputDirs: copied.dirs,
    executor, model, resumeNote,
  });
  const taskPath = path.join(runDir, 'task.md');
  fs.writeFileSync(taskPath, prompt, 'utf8');

  const startedAt = nowIso();
  const manifest = {
    run_id: runId,
    status: 'running',
    worker_pid: process.pid,
    created_at: startedAt,
    updated_at: startedAt,
    executor,
    model,
    provider: res.provider || null,
    cli: res.cli || null,
    cli_version: res.version || null,
    workspace,
    permission,
    instruction,
    plan,
    files: copied.copied,
    input_dirs: copied.dirs,
    add_dirs: addDirs,
    task_path: taskPath,
    resumed_from: prev?.run_id || null,
    session_id: prev?.session_id || null,
    timeout_seconds: timeoutSeconds,
    pause_policy: onQuota,
  };
  writeManifest(config, runDir, manifest);
  log(`run ${runId} started: executor=${executor} model=${model} workspace=${workspace}${prev ? ` resume=${prev.run_id}` : ''}`);

  const execute = async () => {
    const result = await executeRun({
      config, log, mod, executor, model, provider: res.provider || null,
      prompt, workspace, runDir, manifest, prev, permission, addDirs,
      timeoutMs, resumeSessionId: prev?.session_id || null,
    });
    return result;
  };

  if (options.background) {
    execute().catch((err) => {
      log(`run ${runId} background error: ${err.stack || err.message}`);
      try {
        const m = getRun(config, runId) || manifest;
        m.status = 'failed';
        m.finished_at = nowIso();
        m.error = shortText(err.stack || err.message, 1000);
        writeManifest(config, runDir, m);
      } catch {}
    });
    return {
      status: 'running', paused: false, run_id: runId, executor, model,
      workspace, session_id: manifest.session_id,
      summary: `任务已在后台启动（${executor} / ${model}）。请把 run_id 告诉用户并结束本轮；不要循环 bridge_wait/bridge_status（每次调用都会消耗 Brain 额度）。用户之后要看结果时再查询一次。`,
      final_message: '',
      result_path: resultPathFor(runDir),
      stop_instruction: '不要自动重复启动同一任务。收到 STARTED 后向用户报告 run_id 并结束本轮，不要循环 bridge_wait/bridge_status；用户之后要看结果时再查询一次。',
    };
  }
  return await execute();
}

async function executeRun({ config, log, mod, executor, model, provider, prompt, workspace, runDir, manifest, prev, permission, addDirs, timeoutMs, resumeSessionId }) {
  const maxRetries = Math.max(0, Number(config.executor?.max_retries ?? 1));
  const retryDelay = Number(config.executor?.retry_delay_ms ?? 2000);
  let attempt = 0;
  let res = null;
  let cls = null;
  let lastError = '';
  let lastKind = '';
  let pausedEntry = null;

  while (true) {
    attempt++;
    log(`run ${manifest.run_id} attempt ${attempt}: ${executor}/${model}`);
    try {
      const runFn = executor === 'codex' ? mod.runCodex : mod.runDsh;
      if (typeof runFn !== 'function') throw new Error(`${executor} backend does not export run function`);
      res = await runFn({
        prompt,
        workspace,
        runDir,
        resumeSessionId,
        model,
        provider,
        permission,
        addDirs,
        timeoutMs,
        config,
        log,
      });
    } catch (err) {
      lastError = err.message || String(err);
      res = {
        ok: false, exitCode: 1, timedOut: false, sessionId: null,
        finalText: '', errorText: lastError, stdoutPath: null, stderrPath: null,
        eventsPath: null, model, provider, warnings: [],
      };
      cls = classifyError({ exitCode: 1, errorText: lastError, backend: executor });
      lastKind = cls.kind;
      if (shouldPauseKind(cls.kind)) break;
      if (attempt <= maxRetries) { await sleep(retryDelay); continue; }
      break;
    }

    const errorText = String(res.errorText || '').trim();
    cls = classifyError({
      exitCode: res.exitCode,
      errorText,
      timedOut: res.timedOut,
      finalText: res.finalText,
      backend: executor,
    });
    lastKind = cls.kind;
    if (cls.kind === 'ok') break;
    if (cls.kind === 'timeout') break;
    lastError = errorText || cls.message;
    if (shouldPauseKind(cls.kind)) break;
    if (attempt <= maxRetries && cls.retryable) {
      log(`run ${manifest.run_id} attempt ${attempt} failed (${cls.kind}), retrying after ${retryDelay}ms`);
      await sleep(retryDelay);
      continue;
    }
    break;
  }

  // Decide terminal status.
  let status;
  let kind = lastKind;
  let errorMessage = '';
  let pauseMessage = '';
  if (cls && cls.kind === 'ok') {
    status = 'completed';
    kind = 'ok';
  } else if (res?.timedOut || cls?.kind === 'timeout') {
    status = 'failed';
    kind = 'timeout';
    errorMessage = `执行超时（${manifest.timeout_seconds}s）。没有自动重试；请确认任务是否仍在运行，或缩短任务后由用户决定是否重试。`;
  } else {
    // Any non-quota retryable class that exhausted retries becomes a paused repeated_error.
    const pauseKind = shouldPauseKind(cls?.kind) ? cls.kind : 'repeated_error';
    status = 'paused';
    kind = pauseKind;
    errorMessage = lastError || cls?.message || '执行失败';
    pauseMessage = buildPauseMessage(config, executor, model, pauseKind, errorMessage);
    pausedEntry = pause({
      config, backend: executor, model,
      reason: pauseReasonForKind(pauseKind), kind: pauseKind,
      message: pauseMessage,
      runId: manifest.run_id, source: 'bridge', 
    });
  }

  const sessionId = res?.sessionId || manifest.session_id || null;
  const finalText = res?.finalText || '';
  const finishedAt = nowIso();
  const duration = Math.max(0, (Date.parse(finishedAt) - Date.parse(manifest.created_at)) / 1000);
  const result = {
    status,
    paused: status === 'paused',
    kind,
    run_id: manifest.run_id,
    executor,
    model,
    provider: provider || null,
    workspace,
    session_id: sessionId,
    resumed_from: prev?.run_id || null,
    started_at: manifest.created_at,
    finished_at: finishedAt,
    duration_seconds: Number(duration.toFixed(1)),
    attempts: attempt,
    summary: status === 'completed' ? summarizeFinal(finalText) : (errorMessage || summarizeFinal(finalText)),
    final_message: finalText,
    error: status === 'completed' ? '' : errorMessage,
    stop_instruction: status === 'paused'
      ? 'STOP NOW. 不要重试，不要切换模型或执行器。向用户说明哪个模型被暂停、原因，以及恢复方式（在 Antigravity 输入 /bridge-resume，或运行 agent-bridge resume --backend ...）。本轮不要再调用执行工具。'
      : '',
    pause: pausedEntry || null,
    result_path: resultPathFor(runDir),
    task_path: manifest.task_path,
    events_path: res?.eventsPath || res?.stdoutPath || null,
    stdout_path: res?.stdoutPath || null,
    stderr_path: res?.stderrPath || null,
    usage: res?.usage || null,
    warnings: res?.warnings || [],
    cli: res?.cli || manifest.cli || null,
    cli_version: res?.version || manifest.cli_version || null,
  };
  result.workspace = workspace;

  manifest.status = status;
  manifest.finished_at = finishedAt;
  manifest.duration_seconds = result.duration_seconds;
  manifest.session_id = sessionId;
  manifest.result = {
    status, kind, paused: result.paused, summary: result.summary,
    error: errorMessage, pause: pausedEntry || null,
  };
  manifest.final_message_excerpt = shortText(finalText, 1200);
  manifest.error = errorMessage ? shortText(errorMessage, 1200) : '';
  manifest.attempts = attempt;
  manifest.usage = result.usage;
  manifest.events_path = result.events_path;
  manifest.stdout_path = result.stdout_path;
  manifest.stderr_path = result.stderr_path;
  writeManifest(config, runDir, manifest);
  writeResultFile(runDir, result);
  try {
    fs.writeFileSync(path.join(runDir, 'final.md'), finalText || '', 'utf8');
  } catch {}

  if (status === 'paused') {
    log(`run ${manifest.run_id} PAUSED (${kind}): ${shortText(pauseMessage, 400)}`);
  } else if (status === 'completed') {
    log(`run ${manifest.run_id} completed in ${result.duration_seconds}s`);
  } else {
    log(`run ${manifest.run_id} FAILED (${kind}): ${shortText(errorMessage, 400)}`);
  }
  return result;
}

export function getRun(config, runId) {
  if (!runId) return null;
  const dir = path.join(config._paths.runs, String(runId));
  const manifest = readJson(path.join(dir, 'manifest.json'), null);
  if (!manifest) return null;
  const resultPath = resultPathFor(dir);
  let finalMessage = '';
  try { finalMessage = fs.readFileSync(path.join(dir, 'final.md'), 'utf8'); } catch {}
  const run = { ...manifest, manifest_path: path.join(dir, 'manifest.json'), result_path: resultPath, final_message: finalMessage };
  if (manifest.status === 'running') {
    try { run.progress = readRunProgress(config, runId); } catch {}
  }
  return run;
}

// Summarize the latest executor activity from its live stdout/events file.
// Codex streams `codex.stdout.jsonl` while running; DSH currently writes at the end.
export function readRunProgress(config, runId) {
  const dir = path.join(config._paths.runs, String(runId));
  const manifest = readJson(path.join(dir, 'manifest.json'), null);
  if (!manifest) return null;
  if (manifest.status !== 'running') return null;
  const candidates = ['codex.stdout.jsonl', 'stdout.jsonl', 'events.jsonl']
    .map((name) => path.join(dir, name))
    .filter((p) => { try { return fs.existsSync(p) && fs.statSync(p).size > 0; } catch { return false; } });
  if (!candidates.length) {
    return { available: false, note: '执行器尚未写出事件文件（可能在启动/等待模型响应）' };
  }
  candidates.sort((a, b) => {
    try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs || fs.statSync(b).size - fs.statSync(a).size; } catch { return 0; }
  });
  const eventsFile = candidates[0];
  let st;
  try { st = fs.statSync(eventsFile); } catch { return null; }
  const lines = readTailLines(eventsFile, 384 * 1024);
  const progress = {
    available: true,
    events_file: eventsFile,
    bytes: st.size,
    modified_at: new Date(st.mtimeMs).toISOString(),
    last_event_type: null,
    last_command: null,
    last_message: null,
    last_reasoning: null,
    last_tool: null,
    last_error: null,
  };
  for (const line of lines) {
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    if (!j || typeof j !== 'object') continue;
    // Codex JSONL
    if (j.type && (j.type.startsWith('item.') || j.type === 'turn.started' || j.type === 'turn.completed' || j.type === 'turn.failed')) {
      progress.last_event_type = j.type;
      const it = j.item || {};
      if (it.type === 'command_execution') {
        progress.last_command = {
          status: it.status || (j.type === 'item.started' ? 'in_progress' : ''),
          command: shortText(String(it.command || '').replace(/\s+/g, ' '), 320),
        };
      } else if (it.type === 'agent_message') {
        progress.last_message = shortText(it.text || '', 500);
      } else if (it.type === 'reasoning') {
        const rt = Array.isArray(it.summary_text) ? it.summary_text.join(' ') : (it.text || '');
        if (rt) progress.last_reasoning = shortText(rt, 300);
      } else if (it.type === 'tool_call') {
        progress.last_tool = it.tool || it.name || '';
      } else if (it.type === 'error') {
        progress.last_error = shortText(it.message || '', 400);
      }
      continue;
    }
    // DSH JSONL
    if (j.type === 'text' && j.text) {
      progress.last_event_type = 'text';
      progress.last_message = shortText(j.text, 500);
    } else if (j.type === 'tool_call') {
      progress.last_event_type = 'tool_call';
      progress.last_tool = j.tool || j.name || '';
      progress.last_command = { status: 'tool_call', command: shortText(JSON.stringify(j.args || j.arguments || j).slice(0, 300), 300) };
    } else if (j.type === 'tool_result') {
      progress.last_event_type = 'tool_result';
      progress.last_command = { status: 'tool_result', command: shortText(JSON.stringify(j.result || j).slice(0, 260), 260) };
    } else if (j.type === 'status') {
      progress.last_event_type = `status:${j.phase || ''}`;
    } else if (j.type === 'final') {
      progress.last_event_type = 'final';
      if (j.text) progress.last_message = shortText(j.text, 500);
    }
  }
  return progress;
}

export function listRuns(config, limit = 12) {
  const dir = config._paths.runs;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const runs = [];
  for (const name of names) {
    const m = readJson(path.join(dir, name, 'manifest.json'), null);
    if (m) runs.push({
      run_id: m.run_id || name,
      status: m.status,
      executor: m.executor,
      model: m.model,
      workspace: m.workspace,
      created_at: m.created_at,
      finished_at: m.finished_at || null,
      duration_seconds: m.duration_seconds || null,
      summary: m.result?.summary || m.final_message_excerpt || '',
      kind: m.result?.kind || null,
      resumed_from: m.resumed_from || null,
      progress: m.status === 'running' ? readRunProgress(config, m.run_id || name) : null,
    });
  }
  runs.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return runs.slice(0, limit);
}

export function getStatus(config = loadConfig()) {
  const q = readQuota(config);
  const pauses = listPauses(config);
  const brain = readBrain(config);
  return {
    hub: config._hub_root,
    config_path: config._configPath,
    paused: pauses,
    brain,
    runs: listRuns(config, 10),
    executor: config.executor,
  };
}

export async function waitForRun(config, runId, { timeoutSeconds = 3600, pollMs = 1000 } = {}) {
  const start = Date.now();
  const deadline = start + Math.max(1, timeoutSeconds) * 1000;
  while (true) {
    const run = getRun(config, runId);
    if (run && terminalStatus(run.status)) {
      return {
        status: run.status,
        run_id: runId,
        executor: run.executor,
        model: run.model,
        workspace: run.workspace,
        session_id: run.session_id || null,
        duration_seconds: run.duration_seconds ?? null,
        summary: run.result?.summary || run.final_message_excerpt || '',
        final_message: run.final_message || '',
        error: run.error || run.result?.error || '',
        kind: run.result?.kind || null,
        paused: run.status === 'paused',
        result_path: run.result_path,
        stop_instruction: run.status === 'paused'
          ? 'STOP NOW. 不要重试，不要切换模型或执行器。向用户说明哪个模型被暂停，并告知恢复方式（/bridge-resume 或 agent-bridge resume）。'
          : '',
        wait_timed_out: false,
      };
    }
    if (Date.now() >= deadline) {
      return {
        status: run?.status || 'running',
        run_id: runId,
        executor: run?.executor,
        model: run?.model,
        workspace: run?.workspace,
        summary: `等待超时（${timeoutSeconds}s），任务状态: ${run?.status || 'running'}。不要继续循环等待；请把 run_id 和当前状态告诉用户并结束本轮，用户之后要看结果时再查询一次；不要重新启动任务。`,
        final_message: '',
        error: '',
        kind: run?.result?.kind || null,
        paused: run?.status === 'paused',
        wait_timed_out: true,
        result_path: run?.result_path || null,
        progress: readRunProgress(config, runId),
      };
    }
    await sleep(pollMs);
  }
}

export function formatResult(result) {
  if (!result) return '[AGENT_BRIDGE_FAILED]\nstatus: failed\nreason: empty result\n[/AGENT_BRIDGE_FAILED]';
  const status = result.status || 'failed';
  if (status === 'completed') {
    const final = String(result.final_message || '');
    const finalPart = final.length > 14000 ? `${final.slice(0, 9000)}\n…[omitted ${final.length - 12000} chars; full message in result file]…\n${final.slice(-3000)}` : final;
    return [
      '[AGENT_BRIDGE_RESULT]',
      `status: completed`,
      `executor: ${result.executor}`,
      `model: ${result.model || ''}`,
      `run_id: ${result.run_id}`,
      `session_id: ${result.session_id || ''}`,
      `workspace: ${result.workspace || ''}`,
      `duration_seconds: ${result.duration_seconds ?? ''}`,
      `result_path: ${result.result_path || ''}`,
      '',
      '## Summary',
      result.summary || '',
      '',
      '## Final message',
      finalPart || '（无最终消息）',
      '',
      '[/AGENT_BRIDGE_RESULT]',
    ].join('\n');
  }
  if (status === 'paused') {
    return [
      '[AGENT_BRIDGE_PAUSED]',
      `status: paused`,
      `executor: ${result.executor || ''}`,
      `model: ${result.model || ''}`,
      `run_id: ${result.run_id || ''}`,
      `kind: ${result.kind || ''}`,
      `reason: ${result.error || result.summary || ''}`,
      `workspace: ${result.workspace || ''}`,
      `result_path: ${result.result_path || ''}`,
      '',
      '## STOP — 不要重试',
      result.stop_instruction || 'STOP NOW. 不要重试，不要切换模型或执行器。向用户说明暂停原因和恢复方式。',
      '',
      '恢复方式：用户在 Antigravity 输入 `/bridge-resume`（默认清除全部暂停；可加 `codex`/`dsh`/`brain` 只清指定项），或运行 `agent-bridge resume --backend codex|dsh|brain|all`。恢复后可用 bridge_delegate({resume:"<run_id>", ...}) 续作同一会话。',
      '[/AGENT_BRIDGE_PAUSED]',
    ].join('\n');
  }
  if (status === 'running') {
    const prog = result.progress || null;
    const progLines = [];
    if (prog) {
      if (!prog.available) progLines.push(`progress: ${prog.note || '暂无实时事件'}`);
      else {
        progLines.push(`progress: events=${prog.bytes} bytes, modified=${prog.modified_at}`);
        if (prog.last_command) progLines.push(`last_command[${prog.last_command.status || ''}]: ${prog.last_command.command || ''}`);
        if (prog.last_tool) progLines.push(`last_tool: ${prog.last_tool}`);
        if (prog.last_message) progLines.push(`last_message: ${prog.last_message}`);
        if (prog.last_error) progLines.push(`last_error: ${prog.last_error}`);
      }
    }
    return [
      '[AGENT_BRIDGE_STARTED]',
      `status: running`,
      `executor: ${result.executor || ''}`,
      `model: ${result.model || ''}`,
      `run_id: ${result.run_id || ''}`,
      `workspace: ${result.workspace || ''}`,
      `result_path: ${result.result_path || ''}`,
      '',
      result.summary || '任务已在后台启动。',
      ...(progLines.length ? ['', ...progLines] : []),
      '',
      '下一步：把 run_id 告诉用户并结束本轮；不要循环等待（每次 bridge_wait/bridge_status 都是一次新的 Brain 推理，会消耗 Antigravity 额度）。用户要求看结果/进度时，再调用一次 bridge_wait 或 bridge_status；不要自动重新启动同一任务。',
      '[/AGENT_BRIDGE_STARTED]',
    ].join('\n');
  }
  return [
    '[AGENT_BRIDGE_FAILED]',
    `status: failed`,
    `executor: ${result.executor || ''}`,
    `model: ${result.model || ''}`,
    `run_id: ${result.run_id || ''}`,
    `kind: ${result.kind || ''}`,
    `error: ${result.error || result.summary || ''}`,
    `workspace: ${result.workspace || ''}`,
    `result_path: ${result.result_path || ''}`,
    '',
    '## 处理方式',
    '不要自动重试同一失败任务。向用户报告错误与已生成的文件；若需要重试，由用户确认。',
    '[/AGENT_BRIDGE_FAILED]',
  ].join('\n');
}

export function formatStatus(status) {
  const lines = [];
  lines.push('AgentHub status');
  lines.push(`hub: ${status.hub}`);
  lines.push(`config: ${status.config_path}`);
  lines.push('');
  lines.push('## Pauses');
  if (!status.paused.length) lines.push('无（executors available）');
  for (const p of status.paused) {
    lines.push(`- ${p.backend}${p.model && p.model !== '*' ? `/${p.model}` : ''}: ${p.reason || p.kind} — ${p.message || ''} (${p.at || ''}, run ${p.run_id || '-'})`);
  }
  lines.push('');
  lines.push('## Brain');
  lines.push(`last_model: ${status.brain?.last_model || '(not observed yet)'}`);
  lines.push(`last_seen: ${status.brain?.last_seen || '-'}`);
  lines.push(`conversation: ${status.brain?.conversation_id || '-'}`);
  lines.push('');
  lines.push('## Recent runs');
  if (!status.runs.length) lines.push('暂无运行记录');
  for (const r of status.runs) {
    const p = r.progress && r.progress.available
      ? ` | progress: ${(r.progress.last_command && r.progress.last_command.command) || (r.progress.last_message && r.progress.last_message) || r.progress.last_tool || r.progress.last_event_type || ''}`
      : '';
    lines.push(`- ${r.run_id} [${r.status}] ${r.executor}/${r.model} — ${r.summary || ''} (${r.created_at})${p}`);
  }
  return lines.join('\n');
}

export function pauseBackend(config, backend, model, reason = 'manual', message = '') {
  return pause({ config, backend, model, reason, message: message || '手动暂停', source: 'cli' });
}

export function resumeBackends(config, backend = 'all', model = null) {
  return resume({ config, backend, model });
}
