#!/usr/bin/env node
// AgentHub CLI. Run via bin/agent-bridge.cmd (Windows) or bin/agent-bridge (POSIX).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  loadConfig, newRunId, sleep,
} from './util.mjs';
import {
  delegate, getRun, listRuns, getStatus, waitForRun, formatResult, formatStatus,
  pauseBackend, resumeBackends, makeLogger, kbSearch, kbAdd, kbList, formatKbSearch,
} from './core.mjs';
import { runDoctor } from './doctor.mjs';
import { runSetup, printSetupReport } from './setup.mjs';
import { listPauses } from './state.mjs';
import { summarizeGateway, formatGatewayStatus, setGateway, clearGateway, patternMatches } from './gateway.mjs';

function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { positional.push(...args.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = args[i + 1];
        if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; }
        else flags[key] = true;
      }
    } else if (a.startsWith('-') && a.length > 2 && a[1] !== '-') {
      // Not used; treat as positional.
      positional.push(a);
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

function flagStr(flags, ...names) {
  for (const n of names) if (flags[n] !== undefined && flags[n] !== true) return String(flags[n]);
  return '';
}
function flagBool(flags, ...names) {
  return names.some((n) => flags[n] === true || flags[n] === 'true' || flags[n] === '1');
}
function splitList(v) {
  if (!v) return [];
  return String(v).split(/[;|]/).map((s) => s.trim()).filter(Boolean);
}
function readMaybeFile(value, file) {
  if (file) return fs.readFileSync(String(file), 'utf8');
  return value ? String(value) : '';
}
function printHelp() {
  const text = `AgentHub CLI (agent-bridge)

Usage: agent-bridge <command> [options]

Commands:
  status [--json]                         Show pause state, brain model, recent runs
  delegate --instruction <text> [opts]    Run a task on an executor (codex default, dsh optional)
      options: --plan <text> | --plan-file <path>
               --workspace <dir>          Executor cwd (default: current dir)
               --executor auto|codex|dsh
               --model <id>               Override resolved model
               --files "a;b"              Files (copied) or dirs (added) to share
               --resume <run_id>          Continue a previous run's backend session
               --background               Return run_id; a detached worker executes
               --timeout <seconds>
               --permission workspace-write|danger-full-access
               --json
  wait <run_id> [--timeout <sec>] [--json]
  show <run_id> [--json]
  runs [--limit <n>]
  pause --backend codex|dsh|brain|all [--model <id>] [--reason <text>] [--message <text>]
  resume [--backend codex|dsh|brain|all] [--model <id>]   (clears pauses; does not rerun)
  kb search <query> [--limit <n>]
  kb add --title <title> (--content <text> | --file <path>) [--tags a,b] [--path topics/x.md]
  kb list
  doctor [--json]
  setup [--dry-run] [--skip-skills] [--skip-codex-agents] [--skip-plugin] [--skip-dsh]
  gateway show [--json]
  gateway set --url <https://relay/...> --model <exact-model-id> [--wire-protocol openai|genai]
              [--api-key-env NAME] [--api-key KEY] [--display-name <name>]
              [--headers-json '{"x-goog-api-key":"..."}']  (or env AGY_GATEWAY_HEADERS_JSON)
  gateway clear
      Configure Antigravity Enterprise Gateway mode (routes ALL Antigravity inference to a relay).
      Prefer --api-key-env; the key is written into ~/.gemini/config/config.json. Restart Antigravity after changes.
  help

Exit codes: 0 completed/ok, 2 paused, 3 failed.
Resume a task: after clearing pause, run delegate --resume <run_id> (or in Antigravity call bridge_delegate with resume:<run_id>).
Shared knowledge index: <AgentHub-root>/shared/knowledge/INDEX.md
`;
  process.stdout.write(text);
}

async function cmdDelegate(flags) {
  const config = loadConfig();
  const log = makeLogger(config, { echo: false });
  let instruction = readMaybeFile(flagStr(flags, 'instruction'), flagStr(flags, 'instruction-file'));
  if (!instruction) {
    const pf = flagStr(flags, 'prompt-file');
    if (pf) instruction = fs.readFileSync(pf, 'utf8');
  }
  if (!instruction) {
    process.stderr.write('delegate: --instruction or --instruction-file/--prompt-file is required\n');
    return 1;
  }
  const plan = readMaybeFile(flagStr(flags, 'plan'), flagStr(flags, 'plan-file'));
  const background = flagBool(flags, 'background');
  const options = {
    instruction,
    plan,
    workspace: flagStr(flags, 'workspace') || undefined,
    executor: flagStr(flags, 'executor') || 'auto',
    model: flagStr(flags, 'model') || undefined,
    files: splitList(flagStr(flags, 'files')),
    resume: flagStr(flags, 'resume') || undefined,
    permission: flagStr(flags, 'permission') || undefined,
    timeout_seconds: flagStr(flags, 'timeout') ? Number(flagStr(flags, 'timeout')) : undefined,
    background: false,
  };
  if (background) {
    const runId = newRunId();
    options.runId = runId;
    const jobFile = path.join(config._paths.tmp, `job-${runId}.json`);
    fs.mkdirSync(config._paths.tmp, { recursive: true });
    fs.writeFileSync(jobFile, JSON.stringify(options, null, 2), 'utf8');
    const worker = path.join(config._hub_root, 'src', 'worker.mjs');
    const child = spawn(process.execPath, [worker, jobFile], {
      cwd: config._hub_root, detached: true, stdio: 'ignore', windowsHide: true, env: process.env,
    });
    child.unref();
    // Give the worker a moment to resolve and create the manifest or fail.
    let run = null;
    const start = Date.now();
    while (Date.now() - start < 12000) {
      run = getRun(config, runId);
      if (run) break;
      await sleep(250);
    }
    const res = run
      ? (['completed', 'paused', 'failed'].includes(run.status)
          ? {
              status: run.status, run_id: runId, executor: run.executor, model: run.model,
              workspace: run.workspace, session_id: run.session_id, summary: run.result?.summary || run.final_message_excerpt || '',
              error: run.error || run.result?.error || '', kind: run.result?.kind || null,
              paused: run.status === 'paused', final_message: run.final_message || '',
              result_path: run.result_path, duration_seconds: run.duration_seconds ?? null,
            }
          : { status: 'running', run_id: runId, executor: run.executor, model: run.model, workspace: run.workspace, summary: '任务已在后台启动。', final_message: '', result_path: run.result_path })
      : { status: 'running', run_id: runId, executor: options.executor, model: options.model || '', workspace: options.workspace, summary: '后台 worker 已启动；manifest 尚未生成，请稍后 bridge_status 查看。', final_message: '', result_path: null };
    if (flagBool(flags, 'json')) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else process.stdout.write(`${formatResult(res)}\n`);
    return res.status === 'paused' ? 2 : (res.status === 'failed' ? 3 : 0);
  }
  const res = await delegate(options, { config, log });
  if (flagBool(flags, 'json')) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  else process.stdout.write(`${formatResult(res)}\n`);
  return res.status === 'completed' ? 0 : (res.status === 'paused' ? 2 : 3);
}

async function cmdWait(positional, flags) {
  const runId = positional[0];
  if (!runId) { process.stderr.write('wait: run_id required\n'); return 1; }
  const config = loadConfig();
  const res = await waitForRun(config, runId, { timeoutSeconds: Number(flagStr(flags, 'timeout') || 300) });
  if (flagBool(flags, 'json')) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  else process.stdout.write(`${formatResult(res)}\n`);
  return res.status === 'completed' ? 0 : (res.status === 'paused' ? 2 : (res.wait_timed_out ? 0 : 3));
}

async function cmdStatus(flags) {
  const config = loadConfig();
  const status = getStatus(config);
  if (flagBool(flags, 'json')) process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
  else process.stdout.write(`${formatStatus(status)}\n`);
  return 0;
}

async function cmdShow(positional, flags) {
  const runId = positional[0];
  if (!runId) { process.stderr.write('show: run_id required\n'); return 1; }
  const config = loadConfig();
  const run = getRun(config, runId);
  if (!run) { process.stderr.write(`show: run not found: ${runId}\n`); return 3; }
  if (flagBool(flags, 'json')) process.stdout.write(`${JSON.stringify(run, null, 2)}\n`);
  else {
    process.stdout.write(`run_id: ${run.run_id}\nstatus: ${run.status}\nexecutor: ${run.executor}\nmodel: ${run.model}\nworkspace: ${run.workspace}\nsession_id: ${run.session_id || ''}\ncreated_at: ${run.created_at}\nfinished_at: ${run.finished_at || ''}\nresult_path: ${run.result_path}\n\n`);
    process.stdout.write(`--- summary ---\n${run.result?.summary || run.final_message_excerpt || ''}\n\n--- final message ---\n${run.final_message || ''}\n`);
    if (run.error) process.stdout.write(`\n--- error ---\n${run.error}\n`);
  }
  return 0;
}

function cmdRuns(flags) {
  const config = loadConfig();
  const runs = listRuns(config, Number(flagStr(flags, 'limit') || 20));
  if (flagBool(flags, 'json')) process.stdout.write(`${JSON.stringify(runs, null, 2)}\n`);
  else {
    if (!runs.length) process.stdout.write('暂无运行记录\n');
    for (const r of runs) process.stdout.write(`${r.run_id} [${r.status}] ${r.executor}/${r.model} — ${r.summary || ''}\n`);
  }
  return 0;
}

function cmdPause(flags) {
  const config = loadConfig();
  const backend = flagStr(flags, 'backend') || 'all';
  if (!['codex', 'dsh', 'brain', 'all'].includes(backend)) { process.stderr.write('pause: --backend must be codex|dsh|brain|all\n'); return 1; }
  if (backend === 'all') {
    for (const b of ['brain', 'codex', 'dsh']) pauseBackend(config, b, flagStr(flags, 'model') || null, flagStr(flags, 'reason') || 'manual', flagStr(flags, 'message') || '手动暂停');
  } else {
    pauseBackend(config, backend, flagStr(flags, 'model') || null, flagStr(flags, 'reason') || 'manual', flagStr(flags, 'message') || '手动暂停');
  }
  process.stdout.write(`paused. Current pauses:\n${listPauses(config).map((p) => `- ${p.backend}/${p.model}: ${p.kind || p.reason}`).join('\n') || '(none)'}\n`);
  return 0;
}

function cmdResume(flags) {
  const config = loadConfig();
  const backend = flagStr(flags, 'backend') || 'all';
  if (!['codex', 'dsh', 'brain', 'all'].includes(backend)) { process.stderr.write('resume: --backend must be codex|dsh|brain|all\n'); return 1; }
  const removed = resumeBackends(config, backend, flagStr(flags, 'model') || null);
  if (!removed.length) process.stdout.write('没有匹配的暂停记录（无需恢复）。\n');
  else process.stdout.write(`已解除暂停：\n${removed.map((r) => `- ${r.backend}${r.model && r.model !== '*' ? `/${r.model}` : ''} (${r.kind || r.reason})`).join('\n')}\n`);
  process.stdout.write('注意：resume 只清除暂停，不会自动重跑任务。请让 Agent 继续，或用 delegate --resume <run_id> 续作。\n');
  return 0;
}

function cmdKb(positional, flags) {
  const config = loadConfig();
  const sub = positional[0];
  if (sub === 'search') {
    const query = positional.slice(1).join(' ');
    const res = kbSearch(config, query, { limit: Number(flagStr(flags, 'limit') || 8) });
    process.stdout.write(`${formatKbSearch(res)}\n`);
    return 0;
  }
  if (sub === 'add') {
    const title = flagStr(flags, 'title');
    let content = flagStr(flags, 'content');
    const file = flagStr(flags, 'file');
    if (file) content = fs.readFileSync(file, 'utf8');
    const tags = (flagStr(flags, 'tags') || '').split(',').map((s) => s.trim()).filter(Boolean);
    const res = kbAdd(config, { title, content, tags, path: flagStr(flags, 'path') || undefined });
    process.stdout.write(`added: ${res.path}\n`);
    return 0;
  }
  if (sub === 'list') {
    const items = kbList(config);
    if (flagBool(flags, 'json')) process.stdout.write(`${JSON.stringify(items, null, 2)}\n`);
    else for (const it of items) process.stdout.write(`${it.path} — ${it.title}\n`);
    return 0;
  }
  process.stderr.write('kb: use search|add|list\n');
  return 1;
}

function cmdGateway(positional, flags) {
  const config = loadConfig();
  const sub = positional[0] || 'show';
  if (sub === 'show') {
    const summary = summarizeGateway(config);
    if (flagBool(flags, 'json')) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    else process.stdout.write(`${formatGatewayStatus(summary, config)}\n`);
    return 0;
  }
  if (sub === 'set') {
    const url = flagStr(flags, 'url');
    const model = flagStr(flags, 'model');
    const wireProtocol = flagStr(flags, 'wire-protocol') || 'openai';
    let apiKey = flagStr(flags, 'api-key');
    const envName = flagStr(flags, 'api-key-env') || 'AGY_LLM_GATEWAY_API_KEY';
    if (!apiKey && process.env[envName]) apiKey = process.env[envName];
    let customHeaders;
    const headersRaw = flagStr(flags, 'headers-json') || process.env.AGY_GATEWAY_HEADERS_JSON || '';
    if (headersRaw) {
      try {
        customHeaders = JSON.parse(headersRaw);
        if (!customHeaders || typeof customHeaders !== 'object' || Array.isArray(customHeaders)) throw new Error('must be a JSON object');
      } catch (err) {
        process.stderr.write(`gateway set: --headers-json invalid: ${err.message}\n`);
        return 1;
      }
    }
    let res;
    try {
      res = setGateway(config, { url, model, wireProtocol, apiKey, displayName: flagStr(flags, 'display-name'), customHeaders });
    } catch (err) {
      process.stderr.write(`gateway set: ${err.message}\n`);
      return 1;
    }
    const summary = res.summary;
    if (flagBool(flags, 'json')) {
      process.stdout.write(`${JSON.stringify({ backup: res.backup, ...summary }, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatGatewayStatus(summary, config)}\n\n`);
      process.stdout.write('已写入 Antigravity gateway 配置。请完全退出并重启 Antigravity（或新开 agy 会话）。\n');
      if (res.backup) process.stdout.write(`原配置备份：${res.backup}\n`);
    if (!patternMatches(config.brain?.model_pattern || 'carbon|neon', model)) {
      process.stdout.write(`注意：brain.model_pattern=${config.brain?.model_pattern} 不匹配 modelId=${model}；若把它作为大脑，请改 ${config._configPath} 的 brain.model_pattern。\n`);
      }
      process.stdout.write('验证：重启后在 Antigravity 选择该模型；查看 state\\brain.json 的 last_model 与中转站请求日志/账单。\n');
    }
    return 0;
  }
  if (sub === 'clear') {
    const res = clearGateway(config);
    if (flagBool(flags, 'json')) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else {
      if (!res.changed) process.stdout.write('没有可清除的 gateway 配置。\n');
      else process.stdout.write(`已清除 gateway/models 配置（回到官方 Google 账号/插件模式）。备份：${res.backup}\n请完全退出并重启 Antigravity。\n`);
    }
    return 0;
  }
  process.stderr.write('gateway: use show|set|clear\n');
  return 1;
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { printHelp(); return 0; }
  const { flags, positional } = parseFlags(argv.slice(1));
  switch (cmd) {
    case 'status': return cmdStatus(flags);
    case 'delegate': return cmdDelegate(flags);
    case 'wait': return cmdWait(positional, flags);
    case 'show': return cmdShow(positional, flags);
    case 'runs': return cmdRuns(flags);
    case 'pause': return cmdPause(flags);
    case 'resume': return cmdResume(flags);
    case 'kb': return cmdKb(positional, flags);
    case 'gateway': return cmdGateway(positional, flags);
    case 'doctor': {
      const config = loadConfig();
      const res = await runDoctor({ config, json: flagBool(flags, 'json'), log: () => {} });
      return res.ok ? 0 : 1;
    }
    case 'setup': {
      const config = loadConfig();
      const report = await runSetup({
        config,
        dryRun: flagBool(flags, 'dry-run'),
        skipSkills: flagBool(flags, 'skip-skills'),
        skipCodexAgents: flagBool(flags, 'skip-codex-agents'),
        skipPlugin: flagBool(flags, 'skip-plugin'),
        skipDsh: flagBool(flags, 'skip-dsh'),
      });
      if (flagBool(flags, 'json')) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      else printSetupReport(report);
      return 0;
    }
    default:
      process.stderr.write(`agent-bridge: unknown command "${cmd}"\n\n`);
      printHelp();
      return 1;
  }
}

main().then((code) => { process.exitCode = code ?? 0; }).catch((err) => {
  process.stderr.write(`agent-bridge fatal: ${err?.stack || err}\n`);
  process.exitCode = 1;
});
