// Install/update AgentHub integration:
//  - unify skills into shared/skills and link tool skill dirs to it
//  - install Antigravity plugin (junction)
//  - install DSH executor profile
//  - append managed block to Codex AGENTS.md
// Safe to re-run; prints a plan for --dry-run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadConfig, ensureDir, localStamp, nowIso, isSymlinkOrJunction, safeRealpath, writeJsonAtomic, readJson,
} from './util.mjs';
import { skillSourcePaths, antigravityPluginPath, dshProfilePath, homeDir } from './locations.mjs';
import { pluginSourceDir, renderPluginFiles } from './plugin.mjs';

const START = '<!-- agent-bridge:start -->';
const END = '<!-- agent-bridge:end -->';

function backupRoot(config, ts) {
  return path.join(config._paths.backups, ts);
}

function moveToBackup(config, ts, src, label) {
  if (!fs.existsSync(src)) return null;
  let dest = path.join(backupRoot(config, ts), label);
  if (fs.existsSync(dest)) dest = `${dest}-${Date.now()}`;
  ensureDir(path.dirname(dest));
  fs.renameSync(src, dest);
  return dest;
}

function createJunction(link, target) {
  ensureDir(path.dirname(link));
  if (fs.existsSync(link) || isSymlinkOrJunction(link)) {
    const st = fs.lstatSync(link);
    if (st.isSymbolicLink()) {
      if (process.platform === 'win32') fs.rmdirSync(link);
      else fs.unlinkSync(link);
    }
    else fs.rmSync(link, { recursive: true, force: true });
  }
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

function sameDir(a, b) {
  try { return safeRealpath(a) === safeRealpath(b); } catch { return false; }
}

// ---------------------------------------------------------------------------
// Skills unification
// ---------------------------------------------------------------------------
function planSkills(config) {
  const shared = config._paths.skills;
  const actions = [];
  for (const src of skillSourcePaths()) {
    if (!fs.existsSync(src.path)) { actions.push(`[dry-run] link ${src.path} -> ${shared} (new)`); continue; }
    if (isSymlinkOrJunction(src.path)) {
      if (sameDir(src.path, shared)) { actions.push(`skip ${src.label}: already linked to shared`); continue; }
      actions.push(`skip ${src.label}: is a link to ${safeRealpath(src.path)} (not touched)`); continue;
    }
    let entries = [];
    try { entries = fs.readdirSync(src.path, { withFileTypes: true }); } catch (err) { actions.push(`skip ${src.label}: ${err.message}`); continue; }
    for (const ent of entries) {
      const full = path.join(src.path, ent.name);
      const dest = path.join(shared, ent.name);
      let lst;
      try { lst = fs.lstatSync(full); } catch { continue; }
      if (lst.isSymbolicLink()) {
        let target = '';
        try { target = fs.readlinkSync(full); } catch {}
        const targetAbs = target ? path.resolve(path.dirname(full), target) : '';
        if (!targetAbs || !fs.existsSync(targetAbs)) {
          actions.push(`warn ${src.label}: broken junction ${ent.name} -> ${target}`);
          continue;
        }
        if (fs.existsSync(dest)) {
          actions.push(`keep duplicate ${src.label}/${ent.name} in backup`);
        } else {
          actions.push(`[dry-run] link ${path.join(shared, ent.name)} -> ${targetAbs}`);
        }
      } else if (lst.isDirectory()) {
        if (fs.existsSync(dest)) actions.push(`keep duplicate ${src.label}/${ent.name} in backup`);
        else actions.push(`[dry-run] move ${full} -> ${dest}`);
      } else if (lst.isFile()) {
        if (fs.existsSync(dest)) actions.push(`keep duplicate file ${src.label}/${ent.name}`);
        else actions.push(`[dry-run] copy file ${full} -> ${dest}`);
      }
    }
    actions.push(`[dry-run] backup ${src.path} -> ${path.join(backupRoot(config, localStamp()), 'skills-src', src.label)}`);
    actions.push(`[dry-run] link ${src.path} -> ${shared}`);
  }
  return actions;
}

function installSkills(config, { ts, dryRun }) {
  const shared = config._paths.skills;
  ensureDir(shared);
  const actions = [];
  for (const src of skillSourcePaths()) {
    if (!fs.existsSync(src.path)) {
      if (dryRun) { actions.push(`[dry-run] link ${src.path} -> ${shared} (new)`); continue; }
      ensureDir(path.dirname(src.path));
      createJunction(src.path, shared);
      actions.push(`linked ${src.path} -> ${shared} (new)`);
      continue;
    }
    if (isSymlinkOrJunction(src.path)) {
      if (sameDir(src.path, shared)) { actions.push(`skip ${src.label}: already linked to shared`); continue; }
      actions.push(`skip ${src.label}: is a link to ${safeRealpath(src.path)} (not touched)`); continue;
    }
    let entries = [];
    try { entries = fs.readdirSync(src.path, { withFileTypes: true }); } catch (err) { actions.push(`skip ${src.label}: ${err.message}`); continue; }
    for (const ent of entries) {
      const full = path.join(src.path, ent.name);
      const dest = path.join(shared, ent.name);
      let lst;
      try { lst = fs.lstatSync(full); } catch { continue; }
      if (lst.isSymbolicLink()) {
        let target = '';
        try { target = fs.readlinkSync(full); } catch {}
        const targetAbs = target ? path.resolve(path.dirname(full), target) : '';
        if (!targetAbs || !fs.existsSync(targetAbs)) { actions.push(`warn ${src.label}: broken junction ${ent.name} -> ${target}`); continue; }
        if (fs.existsSync(dest)) { actions.push(`keep duplicate ${src.label}/${ent.name} in backup`); continue; }
        if (dryRun) { actions.push(`[dry-run] link ${shared}\\${ent.name} -> ${targetAbs}`); continue; }
        ensureDir(shared);
        fs.symlinkSync(targetAbs, dest, process.platform === 'win32' ? 'junction' : 'dir');
        actions.push(`linked ${ent.name} -> ${targetAbs}`);
      } else if (lst.isDirectory()) {
        if (fs.existsSync(dest)) { actions.push(`keep duplicate ${src.label}/${ent.name} in backup`); continue; }
        if (dryRun) { actions.push(`[dry-run] move ${full} -> ${dest}`); continue; }
        ensureDir(shared);
        fs.renameSync(full, dest);
        actions.push(`moved ${src.label}/${ent.name} -> shared`);
      } else if (lst.isFile()) {
        if (fs.existsSync(dest)) { actions.push(`keep duplicate file ${src.label}/${ent.name}`); continue; }
        if (dryRun) { actions.push(`[dry-run] copy file ${full} -> ${dest}`); continue; }
        fs.copyFileSync(full, dest);
        actions.push(`copied file ${src.label}/${ent.name}`);
      }
    }
    if (dryRun) {
      actions.push(`[dry-run] backup ${src.path} -> ${path.join(backupRoot(config, ts), 'skills-src', src.label)}`);
      actions.push(`[dry-run] link ${src.path} -> ${shared}`);
      continue;
    }
    const backupDir = path.join(backupRoot(config, ts), 'skills-src', src.label);
    ensureDir(path.dirname(backupDir));
    if (fs.existsSync(backupDir)) fs.rmSync(backupDir, { recursive: true, force: true });
    fs.renameSync(src.path, backupDir);
    createJunction(src.path, shared);
    actions.push(`backed up ${src.label} source dir to ${backupDir}`);
    actions.push(`linked ${src.path} -> ${shared}`);
  }
  return actions;
}

// ---------------------------------------------------------------------------
// Antigravity plugin
// ---------------------------------------------------------------------------
function installPlugin(config, { ts, dryRun }) {
  const actions = [];
  const source = pluginSourceDir(config);
  const target = antigravityPluginPath(config);
  let rendered;
  try {
    rendered = renderPluginFiles(config);
  } catch (err) {
    actions.push(`ERROR cannot render plugin files: ${err.message}`);
    return actions;
  }
  const required = Object.keys(rendered);
  // Antigravity's plugin scanner (Go os.ReadDir IsDir) skips junction/symlink
  // directory entries, so the installed plugin MUST be a real directory.
  if (isSymlinkOrJunction(target)) {
    actions.push(`replace plugin junction ${target} with a real directory copy (scanner skips junctions)`);
    if (!dryRun) {
      if (process.platform === 'win32') fs.rmdirSync(target);
      else fs.unlinkSync(target);
    }
  } else if (fs.existsSync(target)) {
    let same = true;
    for (const f of required) {
      const b = path.join(target, f);
      if (!fs.existsSync(b) || fs.readFileSync(b, 'utf8') !== rendered[f]) { same = false; break; }
    }
    if (same) {
      actions.push(`skip plugin: ${target} is already a real directory and generated files are current`);
      return actions;
    }
    // Sync in place: Antigravity may have the plugin loaded and hold the dir;
    // renaming/deleting it can fail with "in use". Back up by copy, then
    // overwrite files in place so the running MCP server keeps working.
    const b = path.join(backupRoot(config, ts), 'antigravity-plugin');
    actions.push(`back up existing plugin dir to ${b} and sync files in place`);
    if (!dryRun) {
      ensureDir(path.dirname(b));
      fs.cpSync(target, b, { recursive: true, force: true });
    }
  }
  if (dryRun) {
    actions.push(`[dry-run] copy ${source} -> ${target} (real directory)`);
    return actions;
  }
  ensureDir(target);
  for (const [relative, content] of Object.entries(rendered)) {
    const dest = path.join(target, relative);
    ensureDir(path.dirname(dest));
    fs.writeFileSync(dest, content, 'utf8');
  }
  actions.push(`generated plugin files in ${target} from ${source} (real directory)`);
  return actions;
}

// ---------------------------------------------------------------------------
// DSH profile
// ---------------------------------------------------------------------------
function installDshProfile(config, { ts, dryRun }) {
  const actions = [];
  const source = path.join(config._paths.integrations, 'dsh', 'profile');
  const target = dshProfilePath(config);
  if (!fs.existsSync(path.join(source, 'cordis.patch.yml'))) {
    actions.push(`WARN missing DSH profile template: ${source}`);
    return actions;
  }
  if (fs.existsSync(target)) {
    let same = true;
    for (const f of ['cordis.patch.yml', 'package.json', 'cordis.yml', 'pnpm-workspace.yaml']) {
      const a = path.join(source, f);
      const b = path.join(target, f);
      if (!fs.existsSync(a) || !fs.existsSync(b) || fs.readFileSync(a, 'utf8') !== fs.readFileSync(b, 'utf8')) { same = false; break; }
    }
    if (same) { actions.push(`skip DSH profile: ${target} already matches template`); return actions; }
  }
  if (dryRun) {
    actions.push(`[dry-run] back up ${target} and install DSH profile from ${source}`);
    return actions;
  }
  if (fs.existsSync(target)) {
    const b = moveToBackup(config, ts, target, 'dsh-profile');
    actions.push(`backed up existing DSH profile to ${b}`);
  }
  ensureDir(target);
  fs.cpSync(source, target, { recursive: true, force: true });
  actions.push(`installed DSH profile ${target} from ${source}`);
  return actions;
}

// ---------------------------------------------------------------------------
// Antigravity skills.json: register real external skill catalogs (MATLAB)
// Antigravity follows the top-level skills link but SKIPS nested junctions, so
// junctioned skills inside shared/skills need explicit entries pointing at the
// real catalog directories.
// ---------------------------------------------------------------------------
function externalSkillCatalogs(config) {
  const shared = config._paths.skills;
  const catalogs = new Set();
  let entries = [];
  try { entries = fs.readdirSync(shared, { withFileTypes: true }); } catch { return []; }
  for (const ent of entries) {
    const full = path.join(shared, ent.name);
    let lst;
    try { lst = fs.lstatSync(full); } catch { continue; }
    if (!lst.isSymbolicLink()) continue;
    let target = '';
    try { target = fs.readlinkSync(full); } catch { continue; }
    const targetAbs = path.resolve(shared, target);
    let st;
    try { st = fs.statSync(targetAbs); } catch { continue; }
    if (!st.isDirectory() || !fs.existsSync(path.join(targetAbs, 'SKILL.md'))) continue;
    catalogs.add(path.dirname(targetAbs));
  }
  return [...catalogs].sort();
}

function installAntigravitySkillsManifest(config, { ts, dryRun }) {
  const actions = [];
  const target = path.join(config.antigravity?.global_config_dir || path.join(homeDir(), '.gemini', 'config'), 'skills.json');
  const catalogs = externalSkillCatalogs(config);
  if (!catalogs.length) {
    actions.push('no external (junctioned) skill catalogs found; skills.json unchanged');
    return actions;
  }
  let doc = { entries: [] };
  try {
    const raw = fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') doc = parsed;
  } catch {}
  if (!Array.isArray(doc.entries)) doc.entries = [];
  const existing = new Set(doc.entries.map((e) => (e && typeof e === 'object' ? String(e.path || '').replace(/\\/g, '/').toLowerCase() : '')));
  const added = [];
  for (const cat of catalogs) {
    const key = cat.replace(/\\/g, '/').toLowerCase();
    if (!existing.has(key)) {
      doc.entries.push({ path: cat.replace(/\\/g, '/') });
      existing.add(key);
      added.push(cat);
    }
  }
  if (!added.length) {
    actions.push(`skip Antigravity skills.json: already declares ${catalogs.length} external catalog(s)`);
    return actions;
  }
  if (dryRun) {
    actions.push(`[dry-run] add ${added.length} external catalog(s) to ${target}: ${added.join('; ')}`);
    return actions;
  }
  if (fs.existsSync(target)) {
    const b = path.join(backupRoot(config, ts), 'antigravity-skills.json');
    ensureDir(path.dirname(b));
    try { fs.copyFileSync(target, b); actions.push(`backed up existing skills.json to ${b}`); } catch {}
  }
  ensureDir(path.dirname(target));
  fs.writeFileSync(target, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  actions.push(`updated ${target} with ${added.length} external catalog(s): ${added.join('; ')}`);
  return actions;
}

// ---------------------------------------------------------------------------
// Codex AGENTS.md
// ---------------------------------------------------------------------------
function installCodexAgents(config, { ts, dryRun }) {
  const actions = [];
  const snippetPath = path.join(config._paths.integrations, 'codex', 'AGENTS.snippet.md');
  const target = config.codex_agents_file;
  if (!fs.existsSync(snippetPath)) {
    actions.push(`WARN missing Codex AGENTS snippet: ${snippetPath}`);
    return actions;
  }
  let snippet = fs.readFileSync(snippetPath, 'utf8').trim();
  snippet = snippet.replace(new RegExp(`${START}[\\s\\S]*?${END}`, 'g'), '').trim();
  const block = `${START}\n${snippet}\n${END}`;
  let existing = '';
  try { existing = fs.readFileSync(target, 'utf8'); } catch {}
  let next;
  if (existing.includes(START) && existing.includes(END)) {
    const i = existing.indexOf(START);
    const j = existing.indexOf(END, i) + END.length;
    next = `${existing.slice(0, i)}${block}${existing.slice(j)}`;
  } else {
    next = `${existing.trimEnd()}${existing.trim() ? '\n\n' : ''}${block}\n`;
  }
  if (next === existing) { actions.push(`skip Codex AGENTS.md: block already up to date`); return actions; }
  if (dryRun) {
    actions.push(`[dry-run] write managed block to ${target} (backup original)`);
    return actions;
  }
  if (existing) {
    const b = path.join(backupRoot(config, ts), 'codex-AGENTS.md');
    ensureDir(path.dirname(b));
    fs.writeFileSync(b, existing, 'utf8');
    actions.push(`backed up Codex AGENTS.md to ${b}`);
  }
  ensureDir(path.dirname(target));
  fs.writeFileSync(target, next, 'utf8');
  actions.push(`updated Codex AGENTS.md managed block: ${target}`);
  return actions;
}

// ---------------------------------------------------------------------------
// Knowledge/inbox fallback skeleton
// ---------------------------------------------------------------------------
function ensureKnowledgeSkeleton(config, { dryRun }) {
  const actions = [];
  const k = config._paths.knowledge;
  if (!fs.existsSync(path.join(k, 'INDEX.md'))) {
    actions.push(`${dryRun ? '[dry-run] ' : ''}create fallback INDEX.md`);
    if (!dryRun) {
      ensureDir(k);
      fs.writeFileSync(path.join(k, 'INDEX.md'), [
        '# 共享知识库索引',
        '',
      '> 由 AgentHub 自动创建的最小索引。Carbon/NEON 规划、Codex/DSH 执行前先读这里。',
        '',
        '## 主题',
        '',
        '- （待添加）',
        '',
      ].join('\n'), 'utf8');
    }
  }
  if (!fs.existsSync(path.join(config._paths.inbox, 'README.md'))) {
    actions.push(`${dryRun ? '[dry-run] ' : ''}create shared/inbox/README.md`);
    if (!dryRun) {
      ensureDir(config._paths.inbox);
      fs.writeFileSync(path.join(config._paths.inbox, 'README.md'), [
        '# 共享收件箱',
        '',
      '把需要 Carbon/NEON / Codex / DSH 共同查看的文件放到这里，或在 bridge_delegate 的 files[] 中直接传入路径。',
        'bridge 会把传入的单个文件复制到对应 run 的 inputs/ 目录，目录则通过 --add-dir 共享访问。',
        '',
      ].join('\n'), 'utf8');
    }
  }
  return actions;
}

export async function runSetup({ config = loadConfig(), dryRun = false, skipSkills = false, skipCodexAgents = false, skipPlugin = false, skipDsh = false } = {}) {
  const ts = localStamp();
  const report = { started_at: nowIso(), dry_run: dryRun, ts, hub_root: config._hub_root, actions: [] };

  if (!dryRun && config._configIsExample && !fs.existsSync(config._configPath)) {
    fs.copyFileSync(config._configSource, config._configPath);
    report.actions.push(`created ${config._configPath} from config.example.json`);
  }

  if (!dryRun) {
    for (const d of [config._paths.shared, config._paths.skills, config._paths.knowledge, config._paths.inbox, config._paths.state, config._paths.runs, config._paths.tmp, config._paths.logs, config._paths.backups]) ensureDir(d);
  }
  report.actions.push('== skills ==');
  if (skipSkills) report.actions.push('skipped (--skip-skills)');
  else report.actions.push(...(dryRun ? planSkills(config) : installSkills(config, { ts, dryRun })));

  report.actions.push('== Antigravity plugin ==');
  if (skipPlugin) report.actions.push('skipped (--skip-plugin)');
  else report.actions.push(...installPlugin(config, { ts, dryRun }));

  report.actions.push('== Antigravity skills.json ==');
  report.actions.push(...installAntigravitySkillsManifest(config, { ts, dryRun }));

  report.actions.push('== DSH profile ==');
  if (skipDsh) report.actions.push('skipped (--skip-dsh)');
  else report.actions.push(...installDshProfile(config, { ts, dryRun }));

  report.actions.push('== Codex AGENTS.md ==');
  if (skipCodexAgents) report.actions.push('skipped (--skip-codex-agents)');
  else report.actions.push(...installCodexAgents(config, { ts, dryRun }));

  report.actions.push('== Knowledge/inbox ==');
  report.actions.push(...ensureKnowledgeSkeleton(config, { dryRun }));

  report.finished_at = nowIso();
  if (!dryRun && fs.existsSync(config._paths.backups)) {
    writeJsonAtomic(path.join(backupRoot(config, ts), 'setup-report.json'), report);
  }
  return report;
}

export function printSetupReport(report) {
  const lines = [];
  lines.push(`AgentHub setup ${report.dry_run ? '(DRY RUN)' : ''} — ${report.started_at}`);
  for (const a of report.actions) {
    if (String(a).startsWith('==')) lines.push('', a);
    else lines.push(`  - ${a}`);
  }
  lines.push('');
  if (report.dry_run) lines.push('Dry run only; no changes were made. Re-run without --dry-run to apply.');
  else {
    lines.push('Next steps:');
    lines.push('  1. Restart Antigravity if the plugin does not appear automatically (Settings > Plugins / MCP Servers).');
    lines.push('  2. Select "Gemini 4 Carbon" or "NEON" as the model in Antigravity.');
    lines.push(`  3. Run: ${path.join(report.hub_root || '.', 'bin', 'agent-bridge.cmd')} doctor  (or: node ${path.join(report.hub_root || '.', 'src', 'cli.mjs')} doctor)`);
    lines.push('  4. In Antigravity, ask: "用 agent-bridge 把……落地执行".');
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}
