// AgentHub Launcher web UI server.
// Local only: binds 127.0.0.1, serves launcher/web and proxies actions to
// AgentHubLauncher.ps1 -Api over stdin/stdout (no secrets on command lines).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { getMcpStatus, refreshMcp, syncPlugin, resumeBridge, doctorBridge, getPluginDir, setMcpEnabled } from './mcp-bridge.mjs';
import { getCodexRouteStatus, applyCodexRoute } from './codex-route.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.join(__dirname, 'web');
const PROFILE_DIR = path.join(__dirname, '.web-profile');
const PS1 = path.join(__dirname, 'AgentHubLauncher.ps1');
const SYSROOT = process.env.SystemRoot || 'C:\\Windows';
const PS_EXE = path.join(SYSROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const HOST = '127.0.0.1';
const BASE_PORT = 31888;
const MAX_PORT = 31908;
const APP_ID = 'agenthub-launcher';
const noOpen = process.argv.includes('--no-open') || process.env.AGENT_HUB_NO_OPEN === '1';

let server = null;
let port = 0;
let lastActivity = Date.now();

function sendJson(res, status, value) {
  if (res.writableEnded) return;
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readBody(req, limit = 262144) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve(null);
      try { resolve(JSON.parse(text)); } catch { reject(new Error('请求 JSON 无效')); }
    });
    req.on('error', reject);
  });
}

function runPowerShell(payload, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(PS_EXE, ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1, '-Api'], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(new Error('无法启动 PowerShell：' + err.message));
      return;
    }
    let out = '';
    let err = '';
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill(); } catch {}
      reject(new Error('操作超时，请稍后重试。'));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error('无法启动 PowerShell：' + e.message));
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const text = out.trim();
      let parsed = null;
      if (text) {
        try { parsed = JSON.parse(text); } catch {}
        if (!parsed) {
          const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          for (let i = lines.length - 1; i >= 0 && i >= lines.length - 8; i--) {
            try {
              const candidate = JSON.parse(lines[i]);
              if (candidate && typeof candidate === 'object') { parsed = candidate; break; }
            } catch {}
          }
        }
      }
      if (parsed) return resolve(parsed);
      const detail = (err.trim() || text.slice(-400) || `PowerShell 退出码 ${code}`).replace(/\s+/g, ' ').slice(0, 500);
      reject(new Error(detail));
    });
    try { child.stdin.end(JSON.stringify(payload), 'utf8'); } catch (e) {
      if (!done) { done = true; clearTimeout(timer); reject(new Error('无法发送请求：' + e.message)); }
    }
  });
}

// Serialize state/actions so a switch or capture never overlaps another request.
let queue = Promise.resolve();
function enqueue(task) {
  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
}

let mcpQueue = Promise.resolve();
function enqueueMcp(task) {
  const next = mcpQueue.then(task, task);
  mcpQueue = next.catch(() => {});
  return next;
}

let codexQueue = Promise.resolve();
function enqueueCodex(task) {
  const next = codexQueue.then(task, task);
  codexQueue = next.catch(() => {});
  return next;
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // curl / local health checks
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

async function handleState(res) {
  try {
    const data = await enqueue(() => runPowerShell({ action: 'state' }, 30000));
    sendJson(res, 200, data);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
}

async function handleAction(req, res) {
  if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: '禁止跨站请求' });
  let payload;
  try { payload = await readBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return sendJson(res, 400, { ok: false, error: '请求体无效' });
  }
  const action = String(payload.action || '');
  const timeout = action === 'backupFull' ? 900000 : action === 'backupIndex' ? 180000 : 180000;
  try {
    const result = await enqueue(() => runPowerShell(payload, timeout));
    sendJson(res, 200, result);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
}

async function handleMcpGet(res) {
  try {
    const data = await getMcpStatus();
    sendJson(res, 200, data);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
}

async function handleCodexGet(res) {
  try {
    const data = await enqueueCodex(() => getCodexRouteStatus());
    sendJson(res, 200, data);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
}

async function handleCodexApply(req, res) {
  if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: '禁止跨站请求' });
  let payload;
  try { payload = await readBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return sendJson(res, 400, { ok: false, error: '请求体无效' });
  }
  try {
    const result = await enqueueCodex(() => applyCodexRoute(payload));
    sendJson(res, 200, result);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
}

async function handleMcpAction(req, res, kind) {
  if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: '禁止跨站请求' });
  try { await readBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  try {
    let result;
    if (kind === 'refresh') result = await enqueueMcp(() => refreshMcp());
    else if (kind === 'sync') result = await enqueueMcp(() => syncPlugin());
    else if (kind === 'doctor') result = await enqueueMcp(() => doctorBridge());
    else if (kind === 'resume') result = await enqueueMcp(() => resumeBridge());
    else if (kind === 'open') {
      const child = spawn('explorer.exe', [getPluginDir()], { detached: true, stdio: 'ignore' });
      child.unref();
      result = { ok: true, path: getPluginDir() };
    } else {
      return sendJson(res, 404, { ok: false, error: '未知 MCP 操作' });
    }
    sendJson(res, 200, result);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
}

async function handleMcpToggle(req, res) {
  if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: '禁止跨站请求' });
  let payload;
  try { payload = await readBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.enabled !== 'boolean') {
    return sendJson(res, 400, { ok: false, error: '缺少 enabled（true/false）' });
  }
  try {
    const result = await enqueueMcp(() => setMcpEnabled(payload.enabled));
    sendJson(res, 200, result);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
}

function serveStatic(req, res, pathname) {
  const files = {
    '/': 'index.html',
    '/index.html': 'index.html',
    '/styles.css': 'styles.css',
    '/app.js': 'app.js',
    '/icon.svg': 'icon.svg',
  };
  const name = files[pathname];
  if (!name) return false;
  const file = path.join(WEB_DIR, name);
  if (!fs.existsSync(file)) return false;
  const mime = name.endsWith('.css') ? 'text/css; charset=utf-8'
    : name.endsWith('.js') ? 'application/javascript; charset=utf-8'
    : name.endsWith('.svg') ? 'image/svg+xml'
    : 'text/html; charset=utf-8';
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(file).pipe(res);
  return true;
}

function handle(req, res) {
  lastActivity = Date.now();
  const url = new URL(req.url, `http://${HOST}:${port || BASE_PORT}`);
  const pathname = url.pathname;
  if (req.method === 'GET' && pathname === '/api/ping') {
    return sendJson(res, 200, { ok: true, app: APP_ID });
  }
  if (req.method === 'GET' && pathname === '/api/state') {
    return handleState(res);
  }
  if (req.method === 'GET' && pathname === '/api/mcp') {
    return handleMcpGet(res);
  }
  if (req.method === 'GET' && pathname === '/api/codex') {
    return handleCodexGet(res);
  }
  if (req.method === 'POST' && pathname === '/api/codex/apply') {
    return handleCodexApply(req, res);
  }
  if (req.method === 'POST' && pathname === '/api/mcp/refresh') {
    return handleMcpAction(req, res, 'refresh');
  }
  if (req.method === 'POST' && pathname === '/api/mcp/sync') {
    return handleMcpAction(req, res, 'sync');
  }
  if (req.method === 'POST' && pathname === '/api/mcp/doctor') {
    return handleMcpAction(req, res, 'doctor');
  }
  if (req.method === 'POST' && pathname === '/api/mcp/resume') {
    return handleMcpAction(req, res, 'resume');
  }
  if (req.method === 'POST' && pathname === '/api/mcp/open') {
    return handleMcpAction(req, res, 'open');
  }
  if (req.method === 'POST' && pathname === '/api/mcp/toggle') {
    return handleMcpToggle(req, res);
  }
  if (req.method === 'POST' && pathname === '/api/action') {
    return handleAction(req, res);
  }
  if (req.method === 'POST' && pathname === '/api/shutdown') {
    if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: '禁止跨站请求' });
    sendJson(res, 200, { ok: true });
    setTimeout(() => {
      try { if (server) server.close(); } catch {}
      setTimeout(() => process.exit(0), 250);
    }, 150);
    return;
  }
  if (req.method === 'GET') {
    if (serveStatic(req, res, pathname)) return;
    if (pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  }
  sendJson(res, 404, { ok: false, error: 'not found' });
}

function ping(portToCheck) {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port: portToCheck, path: '/api/ping', timeout: 700 }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(data).app === APP_ID); } catch { resolve(false); }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function listen(portToUse) {
  return new Promise((resolve, reject) => {
    const s = http.createServer(handle);
    const onError = (e) => { s.removeListener('listening', onListening); reject(e); };
    const onListening = () => { s.removeListener('error', onError); resolve(s); };
    s.once('error', onError);
    s.once('listening', onListening);
    s.listen(portToUse, HOST);
  });
}

function findBrowser() {
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  for (const root of roots) {
    for (const rel of [
      ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
      ['Google', 'Chrome', 'Application', 'chrome.exe'],
    ]) {
      const candidate = path.join(root, ...rel);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function openAppWindow(portToUse) {
  const url = `http://127.0.0.1:${portToUse}/`;
  if (noOpen) { console.log(url); return; }
  const browser = findBrowser();
  if (browser) {
    try {
      try { fs.mkdirSync(PROFILE_DIR, { recursive: true }); } catch {}
      // A dedicated profile keeps the launcher window independent from the user's
      // normal browser session and lets --window-size take effect reliably.
      const child = spawn(browser, [
        `--app=${url}`,
        '--window-size=1220,880',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${PROFILE_DIR}`,
      ], { detached: true, stdio: 'ignore' });
      child.unref();
      return;
    } catch {}
  }
  try {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch {}
}

async function main() {
  for (let p = BASE_PORT; p <= MAX_PORT; p++) {
    if (await ping(p)) {
      openAppWindow(p);
      return;
    }
    try {
      server = await listen(p);
      port = p;
      break;
    } catch (err) {
      if (err && err.code !== 'EADDRINUSE') throw err;
    }
  }
  if (!server) {
    console.error('AgentHub launcher: no free local port');
    process.exit(1);
  }
  openAppWindow(port);
  // Keep serving while the local machine is up. The previous 3-minute idle
  // exit killed the backend whenever the app window was hidden/minimized (the
  // page stops polling while hidden), so the next fetch failed with
  // "Failed to fetch". The explicit "退出启动器" button still shuts it down;
  // a second launch reuses an existing server.
}

main().catch((err) => {
  console.error('AgentHub launcher failed:', err && err.message ? err.message : err);
  process.exit(1);
});
