// Health check for AgentHub installation.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, isSymlinkOrJunction, isDirectory, safeRealpath, nowIso } from './util.mjs';
import { listPauses, readBrain } from './state.mjs';
import { skillSourcePaths, antigravityPluginPath, dshProfilePath, dshCredentialsPath, homeDir } from './locations.mjs';
import { summarizeGateway, patternMatches, gatewayEnvOverrides } from './gateway.mjs';
import { pluginSourceDir, renderPluginFiles } from './plugin.mjs';

function check(list, { name, ok, critical = true, detail = '', hint = '' }) {
  list.push({ name, ok: Boolean(ok), critical, detail: String(detail || ''), hint: String(hint || '') });
}

function hasSkillMd(dir) {
  try { return fs.existsSync(path.join(dir, 'SKILL.md')); } catch { return false; }
}

function countSkillDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() || e.isSymbolicLink()).filter((e) => hasSkillMd(path.join(dir, e.name))).length;
  } catch { return 0; }
}

function linkTarget(p) {
  try {
    if (!isSymlinkOrJunction(p)) return null;
    return fs.realpathSync.native(p);
  } catch { return null; }
}

function readCredentialKeys(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const keys = [];
    let inRefs = false;
    for (const line of raw.split(/\r?\n/)) {
      if (/^refs:\s*$/.test(line)) { inRefs = true; continue; }
      if (inRefs) {
        if (/^\S/.test(line) && !/^\s*$/.test(line)) { inRefs = false; continue; }
        const m = line.match(/^\s{2}([A-Z0-9_]+):\s*(.*)$/);
        if (m) keys.push(m[1]);
      }
    }
    return keys;
  } catch { return []; }
}

export async function runDoctor({ config = loadConfig(), json = false, log = () => {} } = {}) {
  const checks = [];
  const hub = config._hub_root;
  const paths = config._paths;

  check(checks, { name: 'config', ok: fs.existsSync(config._configPath), detail: config._configPath });
  check(checks, { name: 'hub dirs', ok: fs.existsSync(paths.shared) && fs.existsSync(paths.state) && fs.existsSync(paths.logs), detail: paths.hub });
  check(checks, { name: 'shared skills dir', ok: fs.existsSync(paths.skills), detail: `${paths.skills} (${countSkillDirs(paths.skills)} skills)` });
  check(checks, { name: 'knowledge INDEX', ok: fs.existsSync(path.join(paths.knowledge, 'INDEX.md')), detail: path.join(paths.knowledge, 'INDEX.md'), critical: false, hint: 'run agent-bridge setup or create INDEX.md' });

  // Skill links.
  for (const src of skillSourcePaths()) {
    const exists = fs.existsSync(src.path);
    const target = linkTarget(src.path);
    const linked = target && safeRealpath(paths.skills) === target;
    check(checks, {
      name: `skills link: ${src.label}`,
      ok: !exists || linked,
      critical: false,
      detail: exists ? (linked ? `${src.path} -> ${target}` : `${src.path} is not linked to shared (target=${target || 'real dir'})`) : `${src.path} (not present)`,
      hint: 'run agent-bridge setup --skip-codex-agents to migrate/link skills',
    });
  }

  // Antigravity follows the top-level skills link but skips nested junctions;
  // external catalogs (MATLAB) must be declared in ~/.gemini/config/skills.json.
  let externalCatalogs = 0;
  try {
    for (const ent of fs.readdirSync(paths.skills, { withFileTypes: true })) {
      const full = path.join(paths.skills, ent.name);
      if (fs.lstatSync(full).isSymbolicLink()) externalCatalogs++;
    }
  } catch {}
  let declaredCatalogs = 0;
  const skillsJsonPath = path.join(config.antigravity?.global_config_dir || path.join(homeDir(), '.gemini', 'config'), 'skills.json');
  try {
    const sj = JSON.parse(fs.readFileSync(skillsJsonPath, 'utf8').replace(/^\uFEFF/, ''));
    declaredCatalogs = Array.isArray(sj.entries) ? sj.entries.length : 0;
  } catch {}
  check(checks, {
    name: 'Antigravity external skills (MATLAB)',
    ok: externalCatalogs === 0 || declaredCatalogs > 0,
    critical: false,
    detail: externalCatalogs === 0 ? 'no external skill catalogs' : `${externalCatalogs} junctioned skills; ${skillsJsonPath} declares ${declaredCatalogs} catalog(s)`,
    hint: 'run agent-bridge setup to add MATLAB catalog entries to ~/.gemini/config/skills.json',
  });

  // Antigravity gateway mode (relay) vs official account.
  let gw = null;
  try {
    gw = summarizeGateway(config);
    if (gw.gatewayEnabled) {
      const gwValid = /^https?:\/\//i.test(gw.url) && ['openai', 'genai'].includes(gw.wireProtocol) && Boolean(gw.defaultModelId) && (gw.models.length === 0 || gw.models.includes(gw.defaultModelId));
      check(checks, {
        name: 'Antigravity gateway',
        ok: gwValid,
        detail: `enabled; url=${gw.url || '(missing)'}; wireProtocol=${gw.wireProtocol || '(missing)'}; defaultModelId=${gw.defaultModelId || '(missing)'}; list=${gw.models.length}; key=${gw.apiKeyPresent ? gw.apiKeyMasked : '(missing)'}`,
        hint: 'fix gateway/models in ~/.gemini/config/config.json or run agent-bridge gateway set',
      });
    const patternOk = patternMatches(config.brain?.model_pattern || 'carbon|neon', gw.defaultModelId);
      check(checks, {
        name: 'gateway defaultModel vs brain pattern',
        ok: patternOk,
        critical: false,
      detail: `${gw.defaultModelId || '(none)'} vs /${config.brain?.model_pattern || 'carbon|neon'}/i`,
        hint: 'update brain.model_pattern in AgentHub config so bridge enforcement accepts the relay model id',
      });
      check(checks, {
        name: 'gateway env overrides',
        ok: gw.envOverrides.length === 0,
        critical: false,
        detail: gw.envOverrides.length ? `AGY_LLM_GATEWAY_* env vars present: ${gw.envOverrides.join(', ')} (they override config.json)` : 'none',
        hint: 'remove stale AGY_LLM_GATEWAY_* exports if Antigravity uses the wrong URL/model',
      });
    } else {
      check(checks, { name: 'Antigravity gateway', ok: true, critical: false, detail: 'disabled (official Google account / plugin mode)' });
    }
  } catch (err) {
    check(checks, { name: 'Antigravity gateway', ok: false, critical: false, detail: err.message });
  }

  // Antigravity plugin.
  const pluginTarget = antigravityPluginPath(config);
  const pluginSource = pluginSourceDir(config);
  const staticFiles = ['plugin.json', 'rules/AGENTS.md'];
  const missingPluginFiles = staticFiles.filter((f) => !fs.existsSync(path.join(pluginSource, f)));
  check(checks, {
    name: 'plugin files',
    ok: missingPluginFiles.length === 0,
    detail: missingPluginFiles.length ? `missing: ${missingPluginFiles.join(', ')}` : `${pluginSource} (plugin.json + rules/AGENTS.md)`,
  });
  const pluginIsLink = isSymlinkOrJunction(pluginTarget);
  const pluginInstalled = fs.existsSync(pluginTarget) && isDirectory(pluginTarget) && !pluginIsLink;
  let pluginSynced = false;
  let rendered = null;
  try { rendered = renderPluginFiles(config); } catch {}
  if (pluginInstalled && rendered) {
    pluginSynced = Object.entries(rendered).every(([f, content]) => {
      const b = path.join(pluginTarget, f);
      try { return fs.existsSync(b) && fs.readFileSync(b, 'utf8') === content; } catch { return false; }
    });
  }
  check(checks, {
    name: 'plugin installed',
    ok: pluginInstalled,
    detail: pluginInstalled
      ? `${pluginTarget} (real directory${pluginSynced ? ', synced' : ', OUT OF SYNC'})`
      : (pluginIsLink
          ? `${pluginTarget} is a junction/symlink; Antigravity's scanner skips junctions — replace with a real directory`
          : `${pluginTarget} missing`),
    hint: 'run agent-bridge setup',
  });
  if (pluginInstalled) {
    check(checks, {
      name: 'plugin synced with source',
      ok: pluginSynced,
      critical: false,
      detail: pluginSynced ? pluginSource : `${pluginTarget} is stale compared with generated plugin files`,
      hint: 'run agent-bridge setup to regenerate the plugin files',
    });
  }

  // Hook script and MCP server.
  check(checks, { name: 'MCP server file', ok: fs.existsSync(path.join(hub, 'mcp', 'server.mjs')), detail: path.join(hub, 'mcp', 'server.mjs') });
  check(checks, { name: 'hook script', ok: fs.existsSync(path.join(hub, 'src', 'antigravity-hook.mjs')), detail: path.join(hub, 'src', 'antigravity-hook.mjs') });

  // DSH profile.
  const profile = dshProfilePath(config);
  check(checks, { name: 'DSH profile', ok: fs.existsSync(path.join(profile, 'cordis.patch.yml')), detail: profile, hint: 'run agent-bridge setup' });
  if (config.dsh?.enabled !== false) {
    const credKeys = readCredentialKeys(dshCredentialsPath(config));
    check(checks, {
      name: 'DSH credentials refs',
      ok: credKeys.length > 0,
      critical: false,
      detail: credKeys.length ? credKeys.join(', ') : `no refs found in ${dshCredentialsPath(config)}`,
    });
  }

  // Backend resolution (skip explicitly disabled backends).
  let codexRes = null;
  if (config.codex?.enabled === false) {
    check(checks, { name: 'Codex backend', ok: true, critical: false, detail: 'disabled in config' });
  } else {
    try {
      const mod = await import('./backends/codex.mjs');
      codexRes = await mod.resolveCodex({ config, env: process.env, log });
      check(checks, { name: 'Codex CLI', ok: Boolean(codexRes.cli), detail: `${codexRes.cli} (${codexRes.version || '?'})` });
      check(checks, { name: 'Codex model', ok: Boolean(codexRes.model), detail: `${codexRes.model} (${codexRes.modelSource || codexRes.source || 'resolved'})` });
    } catch (err) {
      check(checks, { name: 'Codex backend', ok: false, detail: err.message, hint: 'install Codex CLI or configure codex.cli/model' });
    }
  }
  let dshRes = null;
  if (config.dsh?.enabled === false) {
    check(checks, { name: 'DSH backend', ok: true, critical: false, detail: 'disabled in config (set dsh.enabled=true if installed)' });
  } else {
    try {
      const mod = await import('./backends/dsh.mjs');
      dshRes = await mod.resolveDsh({ config, env: process.env, log });
      check(checks, { name: 'DSH CLI', ok: Boolean(dshRes.cli), detail: `${dshRes.cli}${dshRes.version ? ` (${dshRes.version})` : ''}` });
      check(checks, { name: 'DSH model', ok: Boolean(dshRes.model), detail: `${dshRes.provider || '?'} / ${dshRes.model} (${dshRes.source || 'resolved'})` });
    } catch (err) {
      check(checks, { name: 'DSH backend', ok: false, detail: err.message, hint: 'install DeepSeek Harness or disable dsh in config' });
    }
  }

  // Codex AGENTS block.
  try {
    const agents = fs.readFileSync(config.codex_agents_file, 'utf8');
    const ok = agents.includes('<!-- agent-bridge:start -->') && agents.includes('<!-- agent-bridge:end -->');
    check(checks, { name: 'Codex AGENTS.md block', ok, critical: false, detail: ok ? config.codex_agents_file : 'managed block not found', hint: 'run agent-bridge setup' });
  } catch {
    check(checks, { name: 'Codex AGENTS.md block', ok: false, critical: false, detail: `${config.codex_agents_file} not readable`, hint: 'run agent-bridge setup' });
  }

  // Pause / brain state.
  const pauses = listPauses(config);
  const brain = readBrain(config);
  check(checks, { name: 'pause state', ok: true, critical: false, detail: pauses.length ? pauses.map((p) => `${p.backend}/${p.model}:${p.kind || p.reason}`).join('; ') : 'none' });
  check(checks, {
    name: 'brain model observed',
    ok: true,
    critical: false,
    detail: brain.last_model ? `${brain.last_model} (last seen ${brain.last_seen})` : 'not observed yet (open Antigravity with Gemini 4 Carbon or NEON and send a message)',
    hint: brain.last_model && !new RegExp(config.brain?.model_pattern || 'carbon|neon', 'i').test(brain.last_model) ? `configured brain is ${config.brain?.preferred}; switch in Antigravity` : '',
  });

  const failed = checks.filter((c) => !c.ok);
  const criticalFailed = failed.filter((c) => c.critical);
  const result = { ok: criticalFailed.length === 0, generated_at: nowIso(), hub, checks, codex: codexRes, dsh: dshRes };

  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const lines = [];
    lines.push(`AgentHub doctor — ${result.ok ? 'PASS' : 'FAIL'} (${nowIso()})`);
    lines.push(`hub: ${hub}`);
    lines.push('');
    for (const c of checks) {
      const mark = c.ok ? 'PASS' : (c.critical ? 'FAIL' : 'WARN');
      lines.push(`[${mark}] ${c.name}: ${c.detail}${!c.ok && c.hint ? `  (${c.hint})` : ''}`);
    }
    lines.push('');
    lines.push(`summary: ${checks.length - failed.length} passed, ${criticalFailed.length} critical failed, ${failed.length - criticalFailed.length} warnings`);
    process.stdout.write(`${lines.join('\n')}\n`);
  }
  return result;
}
