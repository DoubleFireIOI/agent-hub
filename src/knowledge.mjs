// Shared knowledge base: markdown files under shared/knowledge (+ extra paths).
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, nowIso, pathInside, shortText } from './util.mjs';

const TEXT_EXT = new Set(['.md', '.markdown', '.txt']);
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 3000;

function walk(dir, out, depth = 0) {
  if (depth > 8 || out.length >= MAX_FILES) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.isDirectory()) {
      walk(full, out, depth + 1);
    } else if (st.isFile() && TEXT_EXT.has(path.extname(ent.name).toLowerCase()) && st.size <= MAX_FILE_BYTES) {
      out.push(full);
    }
  }
}

export function knowledgeRoots(config) {
  const roots = [config._paths.knowledge];
  for (const extra of config.knowledge?.extra_search_paths || []) roots.push(path.resolve(extra));
  return roots;
}

export function listKnowledgeFiles(config) {
  const files = [];
  for (const root of knowledgeRoots(config)) walk(root, files);
  return files;
}

function normalize(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function termsFor(query) {
  const raw = normalize(query);
  if (!raw) return [];
  const parts = raw.split(/[\s,，。；;、:：/\\|()（）[\]{}"'“”‘’]+/).filter((t) => t.length >= 2);
  const terms = new Set(parts);
  // Chinese queries often have no spaces: add 2-grams as fallback evidence.
  if (/[\u4e00-\u9fff]/.test(raw) && parts.length <= 1) {
    const cjk = raw.replace(/[^\u4e00-\u9fff]/g, '');
    for (let i = 0; i + 2 <= cjk.length; i++) terms.add(cjk.slice(i, i + 2));
  }
  return [...terms].slice(0, 24);
}

function countOccurrences(hay, needle) {
  if (!needle) return 0;
  let n = 0;
  let idx = 0;
  while (true) {
    const pos = hay.indexOf(needle, idx);
    if (pos < 0) break;
    n++;
    idx = pos + needle.length;
    if (n > 50) break;
  }
  return n;
}

function makeSnippet(text, terms, query) {
  const lower = text.toLowerCase();
  let pos = lower.indexOf(normalize(query));
  if (pos < 0) {
    for (const t of terms) {
      pos = lower.indexOf(t);
      if (pos >= 0) break;
    }
  }
  if (pos < 0) pos = 0;
  const start = Math.max(0, pos - 140);
  const end = Math.min(text.length, pos + 360);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
}

export function kbSearch(config, query, { limit = 8 } = {}) {
  const q = String(query || '').trim();
  const files = listKnowledgeFiles(config);
  if (!q) {
    return {
      query: q,
      total_files: files.length,
      results: files.slice(0, limit).map((f) => ({
        path: path.relative(config._paths.knowledge, f).replace(/\\/g, '/'),
        title: titleOf(f),
        snippet: '',
        score: 0,
      })),
    };
  }
  const terms = termsFor(q);
  const qLower = normalize(q);
  const results = [];
  for (const file of files) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const lower = text.toLowerCase();
    const title = titleOf(file);
    let score = 0;
    if (lower.includes(qLower)) score += 20;
    for (const t of terms) {
      const c = countOccurrences(lower, t);
      if (c) score += Math.min(c, 10) * (t.length >= 3 ? 2 : 1);
      if (normalize(title).includes(t)) score += 3;
    }
    if (score <= 0) continue;
    results.push({
      path: path.relative(config._paths.knowledge, file).replace(/\\/g, '/'),
      abs_path: file,
      title,
      score,
      snippet: makeSnippet(text, terms, q),
    });
  }
  results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return { query: q, terms, total_files: files.length, results: results.slice(0, limit) };
}

export function titleOf(file) {
  try {
    const head = fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(0, 20);
    for (const line of head) {
      const m = line.match(/^#{1,3}\s+(.+)$/);
      if (m) return m[1].trim();
      const t = line.match(/^title:\s*["']?(.+?)["']?\s*$/);
      if (t) return t[1].trim();
    }
  } catch {}
  return path.basename(file, path.extname(file));
}

function slugify(s) {
  const base = String(s || 'note')
    .trim()
    .toLowerCase()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return base.slice(0, 60) || 'note';
}

export function kbAdd(config, { title, content, tags = [], path: relPath } = {}) {
  if (!title || !content) throw new Error('kb_add requires title and content');
  const root = config._paths.knowledge;
  ensureDir(root);
  let rel;
  if (relPath) {
    rel = String(relPath).replace(/\\/g, '/');
    if (!rel.toLowerCase().endsWith('.md')) rel += '.md';
    const abs = path.resolve(root, rel);
    if (!pathInside(root, abs)) throw new Error('kb_add path must stay inside shared/knowledge');
    rel = path.relative(root, abs).replace(/\\/g, '/');
  } else {
    rel = `topics/${slugify(title)}.md`;
  }
  let abs = path.join(root, rel);
  ensureDir(path.dirname(abs));
  if (fs.existsSync(abs)) {
    const stem = abs.replace(/\.md$/i, '');
    let i = 2;
    while (fs.existsSync(`${stem}-${i}.md`)) i++;
    abs = `${stem}-${i}.md`;
    rel = path.relative(root, abs).replace(/\\/g, '/');
  }
  const tagList = Array.isArray(tags) ? tags : String(tags || '').split(',').map((s) => s.trim()).filter(Boolean);
  const safeTitle = String(title).replace(/\r?\n/g, ' ').trim();
  const body = [
    '---',
    `title: ${JSON.stringify(safeTitle)}`,
    `date: ${nowIso()}`,
    `tags: [${tagList.map((t) => JSON.stringify(String(t))).join(', ')}]`,
    '---',
    '',
    String(content).trim(),
    '',
  ].join('\n');
  fs.writeFileSync(abs, body, 'utf8');
  // Append a discoverable link to INDEX.md if it isn't already there.
  try {
    const index = path.join(root, 'INDEX.md');
    if (fs.existsSync(index)) {
      const cur = fs.readFileSync(index, 'utf8');
      if (!cur.includes(rel)) {
        const line = `- [${safeTitle}](${rel}) — ${tagList.join(', ') || 'note'} (${nowIso().slice(0, 10)})`;
        fs.appendFileSync(index, `\n${line}\n`, 'utf8');
      }
    }
  } catch {}
  return { path: rel, abs_path: abs, title: safeTitle, tags: tagList };
}

export function kbList(config) {
  return listKnowledgeFiles(config).map((f) => ({
    path: path.relative(config._paths.knowledge, f).replace(/\\/g, '/'),
    abs_path: f,
    title: titleOf(f),
    size: fs.statSync(f).size,
  }));
}

export function formatKbSearch(res, maxSnippet = 360) {
  if (!res.results || res.results.length === 0) {
    return `未在共享知识库找到 "${res.query}" 的匹配（共 ${res.total_files} 个文件）。可以换关键词，或查看 INDEX.md。`;
  }
  return res.results.map((r, i) => {
    const sn = r.snippet.length > maxSnippet ? `${r.snippet.slice(0, maxSnippet)}…` : r.snippet;
    return `${i + 1}. ${r.title}\n   path: ${r.path}\n   score: ${r.score}\n   ${sn}`;
  }).join('\n\n');
}
