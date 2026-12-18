/* AgentHub Launcher UI */
(() => {
  'use strict';

  const ICONS = {
    refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 20v-4h-4"/>',
    power: '<path d="M12 3v9"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/>',
    sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 15l.7 1.9 1.9.7-1.9.7L19 20.2l-.7-1.9-1.9-.7 1.9-.7L19 15z"/>',
    chat: '<path d="M21 11.5a8.5 8.5 0 0 1-12.2 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    rocket: '<path d="M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.8-.9.8-2.2-.1-3.1-.9-.9-2.2-.9-2.9.1z"/><path d="M12 15l-3-3a22 22 0 0 1 2-3.9A12.7 12.7 0 0 1 21 3c0 3.5-1.2 7.5-5 10a22 22 0 0 1-4 2z"/><path d="M9 12H5s.5-3 2-4.5c1.7-1.7 4-1.5 4-1.5"/><circle cx="16" cy="8" r="1.3"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>',
    userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>',
    archive: '<rect x="3" y="3" width="18" height="5" rx="1"/><path d="M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
    database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.6 2.6 0 1 1 4.3 2c-.9.7-1.8 1.2-1.8 2.5"/><circle cx="12" cy="17.2" r=".8" fill="currentColor" stroke="none"/>',
    plug: '<path d="M9 2v6"/><path d="M15 2v6"/><path d="M6 8h12v4a6 6 0 0 1-12 0V8z"/><path d="M12 18v4"/>',
    cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 7v5l3 2"/>',
    play: '<path d="M8 5v14l11-7z"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    terminal: '<path d="M4 17l6-5-6-5"/><path d="M12 19h8"/>',
    layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/><path d="M3 18l9 5 9-5"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/>',
    key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.8 12.2L20 3"/><path d="M16 7l3 3"/><path d="M18.5 4.5L21 7"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7.5" r=".8" fill="currentColor" stroke="none"/>',
    alert: '<path d="M10.3 3.9L2.4 17a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><circle cx="12" cy="17" r=".8" fill="currentColor" stroke="none"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    x: '<path d="M18 6L6 18M6 6l12 12"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M3 3l18 18"/><path d="M10.6 5.2A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2"/><path d="M6.5 6.7A17.4 17.4 0 0 0 2 12s3.5 7 10 7a10.4 10.4 0 0 0 4.3-.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    google: '<path fill="#4285F4" d="M21.6 12.23c0-.71-.06-1.39-.18-2.05H12v3.88h5.38a4.6 4.6 0 0 1-2 3.02v2.5h3.24c1.9-1.75 2.98-4.33 2.98-7.35z"/><path fill="#34A853" d="M12 22c2.7 0 4.97-.9 6.62-2.42l-3.24-2.5c-.9.6-2.05.96-3.38.96-2.6 0-4.8-1.76-5.59-4.12H3.06v2.58A10 10 0 0 0 12 22z"/><path fill="#FBBC05" d="M6.41 13.92A6 6 0 0 1 6.1 12c0-.67.11-1.32.31-1.92V7.5H3.06A10 10 0 0 0 2 12c0 1.61.39 3.14 1.06 4.5l3.35-2.58z"/><path fill="#EA4335" d="M12 5.96c1.47 0 2.79.51 3.83 1.5l2.87-2.87A9.6 9.6 0 0 0 12 2 10 10 0 0 0 3.06 7.5l3.35 2.58A5.96 5.96 0 0 1 12 5.96z"/>',
  };

  const state = {
    data: null,
    codex: null,
    codexError: null,
    codexLoading: false,
    codexBusy: false,
    codexDraft: null,
    codexDraftTouched: false,
    mcp: null,
    mcpError: null,
    mcpLoading: false,
    mcpBusy: false,
    mcpBusyKind: '',
    selectedId: null,
    autoLaunch: localStorage.getItem('agenthub.autoLaunch') !== '0',
    busy: false,
    loading: false,
    modal: null,
    pollTimer: null,
    heartbeatTimer: null,
  };

  const $ = (sel) => document.querySelector(sel);

  function friendlyError(err) {
    const msg = err && err.message ? String(err.message) : String(err || '');
    if (/Failed to fetch|NetworkError|Load failed|fetch failed|ECONNREFUSED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET/i.test(msg)) {
      return '无法连接本地启动器后端（可能已退出）；请重新打开桌面「AgentHub 启动器」快捷方式。';
    }
    return msg || '未知错误';
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function iconSvg(name) {
    if (name === 'google') {
      return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS.google}</svg>`;
    }
    const body = ICONS[name] || ICONS.info;
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  function applyIcons(root = document) {
    root.querySelectorAll('[data-icon]').forEach((el) => {
      el.innerHTML = iconSvg(el.dataset.icon);
      el.removeAttribute('data-icon');
    });
  }

  function hostOf(url) {
    try { return new URL(url).host; } catch { return String(url || ''); }
  }

  function basename(p) {
    const s = String(p || '');
    const parts = s.split(/[\\/]/);
    return parts[parts.length - 1] || s;
  }

  function formatSizeMB(mb) {
    const n = Number(mb) || 0;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} GB`;
    return `${Math.max(1, Math.round(n))} MB`;
  }

  function patternMatches(modelId, pattern) {
    try { return new RegExp(pattern || 'carbon|neon', 'i').test(String(modelId || '')); }
    catch { return true; }
  }

  function nowTime() {
    return new Date().toLocaleTimeString('zh-CN', { hour12: false });
  }

  function getSelectedProfile() {
    if (!state.data) return null;
    return state.data.profiles.find((p) => p.id === state.selectedId) || null;
  }

  async function getState() {
    const res = await fetch('/api/state', { cache: 'no-store' });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok || !data || data.ok === false) {
      throw new Error((data && data.error) || `读取状态失败（HTTP ${res.status}）`);
    }
    return data;
  }

  async function api(action, payload = {}) {
    const res = await fetch('/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...payload }),
    });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!data) throw new Error(`服务返回无效（HTTP ${res.status}）`);
    if (data.ok === false) throw new Error(data.error || '操作失败');
    if (!res.ok) throw new Error(data.error || `操作失败（HTTP ${res.status}）`);
    return data;
  }

  async function getMcp() {
    const res = await fetch('/api/mcp', { cache: 'no-store' });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok || !data || data.ok === false) {
      throw new Error((data && data.error) || `读取 MCP 状态失败（HTTP ${res.status}）`);
    }
    return data;
  }

  async function apiMcp(kind) {
    const res = await fetch(`/api/mcp/${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok) throw new Error((data && data.error) || `MCP 操作失败（HTTP ${res.status}）`);
    if (!data) throw new Error('MCP 服务返回无效');
    if (data.ok === false && !data.doctor) throw new Error(data.error || 'MCP 操作失败');
    return data;
  }

  async function apiMcpToggle(enabled) {
    const res = await fetch('/api/mcp/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: Boolean(enabled) }),
    });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok || !data || data.ok === false) {
      throw new Error((data && data.error) || `切换 MCP 失败（HTTP ${res.status}）`);
    }
    return data;
  }

  async function getCodex() {
    const res = await fetch('/api/codex', { cache: 'no-store' });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok || !data || data.ok === false) {
      throw new Error((data && data.error) || `读取 Codex 路由失败（HTTP ${res.status}）`);
    }
    return data;
  }

  async function apiCodexApply(payload) {
    const res = await fetch('/api/codex/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok || !data || data.ok === false) {
      throw new Error((data && data.error) || `应用 Codex 路由失败（HTTP ${res.status}）`);
    }
    return data;
  }

  function suffixOf(model) {
    const s = String(model || '');
    const i = s.indexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  }

  function chooseRelayModel(providerId, currentModel, officialModel) {
    const providers = (state.codex && state.codex.options && state.codex.options.relayProviders) || [];
    const provider = providers.find((p) => p.id === providerId);
    if (!provider || !Array.isArray(provider.models) || !provider.models.length) return '';
    const models = provider.models;
    for (const candidate of [currentModel, officialModel]) {
      const suffix = suffixOf(candidate);
      if (suffix && models.includes(suffix)) return `${providerId}/${suffix}`;
    }
    for (const preferred of ['gpt-6.1-sol', 'gpt-6.3-astra', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6.2-sol']) {
      if (models.includes(preferred)) return `${providerId}/${preferred}`;
    }
    return `${providerId}/${models[0]}`;
  }

  function timeAgo(value) {
    if (!value) return '';
    const t = new Date(value).getTime();
    if (!Number.isFinite(t)) return '';
    const diff = Math.max(0, Date.now() - t);
    const sec = Math.floor(diff / 1000);
    if (sec < 45) return '刚刚';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} 分钟前`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} 小时前`;
    return `${Math.floor(hr / 24)} 天前`;
  }

  function runStatusInfo(status) {
    const s = String(status || '').toLowerCase();
    if (s === 'completed') return { cls: 'completed', label: '完成' };
    if (s === 'failed') return { cls: 'failed', label: '失败' };
    if (s === 'paused') return { cls: 'paused', label: '已暂停' };
    if (s === 'running' || s === 'started') return { cls: 'running', label: '运行中' };
    if (s === 'cancelled' || s === 'canceled') return { cls: 'cancelled', label: '已取消' };
    return { cls: '', label: s || '未知' };
  }

  function toast(message, type = 'info', duration = 4200) {
    const icons = { success: 'check', error: 'alert', warn: 'alert', info: 'info' };
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="toast-icon">${iconSvg(icons[type] || 'info')}</span><span>${escapeHtml(message)}</span>`;
    $('#toasts').appendChild(el);
    setTimeout(() => {
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 230);
    }, duration);
  }

  function chooseInitialSelection(data) {
    if (state.selectedId && data.profiles.some((p) => p.id === state.selectedId)) return;
    const ids = new Set(data.profiles.map((p) => p.id));
    if (data.lastProfile && ids.has(data.lastProfile)) { state.selectedId = data.lastProfile; return; }
    if (data.official.savedProfileId && ids.has(data.official.savedProfileId)) { state.selectedId = data.official.savedProfileId; return; }
    state.selectedId = data.profiles.length > 0 ? data.profiles[0].id : null;
  }

  function renderBanners(data) {
    const items = [];
    if (data.runningCount > 0) {
      items.push(`<div class="banner running-dot">
        <span class="banner-icon">${iconSvg('alert')}</span>
        <span class="banner-text"><b>Antigravity 正在运行（${data.runningCount} 个进程）</b> — 切换前请完全退出（含托盘）；启动器不会强制关闭它。</span>
        <button class="banner-action" type="button" data-banner-action="refresh">重新检查</button>
      </div>`);
    }
    if (data.official.exists && !data.official.saved) {
      const who = data.official.email || '当前账号';
      items.push(`<div class="banner unsaved">
        <span class="banner-icon">${iconSvg('save')}</span>
        <span class="banner-text"><b>当前官方登录态尚未保存</b> — ${escapeHtml(who)} 还没有保存为配置；切换官方配置前请先保存快照，避免切走后找不回来。</span>
        <button class="banner-action" type="button" data-banner-action="save-official">保存当前账号</button>
      </div>`);
    }
    $('#bannerStack').innerHTML = items.join('');
  }

  function renderStatus(data) {
    const gw = data.gateway;
    const off = data.official;
    const conv = data.conversations;
    const modeCard = $('#modeCard');
    const officialCard = $('#officialCard');
    modeCard.classList.remove('is-relay', 'is-official', 'is-warn');
    officialCard.classList.remove('is-relay', 'is-official', 'is-warn');

    if (gw.enabled) {
      modeCard.classList.add('is-relay');
      $('#modePill').className = 'pill relay';
      $('#modePill').textContent = '中转网关';
      $('#modeValue').textContent = '中转网关';
      const host = hostOf(gw.url);
      $('#modeDetail').textContent = `${gw.defaultModelId || '未设置模型'} · ${host || gw.url || '未设置地址'}`;
    } else {
      modeCard.classList.add('is-official');
      $('#modePill').className = 'pill info';
      $('#modePill').textContent = '官方直连';
      $('#modeValue').textContent = '官方 Google 账号';
      $('#modeDetail').textContent = 'Antigravity 直连 Google 官方模型，gateway 已关闭';
    }

    if (off.exists) {
      officialCard.classList.add(off.saved ? 'is-official' : 'is-warn');
      $('#officialPill').className = off.saved ? 'pill ok' : 'pill warn';
      $('#officialPill').textContent = off.saved ? '已保存' : '未保存';
      $('#officialValue').textContent = off.email || '已登录（未知邮箱）';
      const parts = [];
      if (off.legacy) parts.push('legacy');
      if (off.unified) parts.push('unified');
      let detail = parts.length ? `凭据类型：${parts.join(' + ')}` : '凭据类型：未知';
      if (off.saved && off.savedLabel) detail += ` · 已保存为「${off.savedLabel}」`;
      if (!off.saved) detail += ' · 建议先保存当前账号';
      $('#officialDetail').textContent = detail;
    } else {
      officialCard.classList.add('is-warn');
      $('#officialPill').className = 'pill warn';
      $('#officialPill').textContent = '未登录';
      $('#officialValue').textContent = '未检测到官方登录态';
      $('#officialDetail').textContent = '请先在 Antigravity 登录 Google 账号；保存的官方快照仍可用于切换。';
    }

    const codexCard = $('#codexCard');
    if (codexCard) {
      codexCard.classList.remove('is-relay', 'is-official', 'is-warn');
      const c = state.codex;
      if (!c) {
        $('#codexPill').className = 'pill';
        $('#codexPill').textContent = '读取中';
        $('#codexValue').textContent = '—';
        $('#codexDetail').textContent = state.codexError ? `读取失败：${state.codexError}` : '正在读取 Codex 配置…';
      } else {
        const cur = c.current || {};
        if (cur.mode === 'official') codexCard.classList.add('is-official');
        else if (cur.mode === 'relay') codexCard.classList.add('is-relay');
        else codexCard.classList.add('is-warn');
        $('#codexPill').className = `pill ${cur.mode === 'official' ? 'ok' : cur.mode === 'relay' ? 'relay' : 'warn'}`;
        $('#codexPill').textContent = cur.modeLabel || '其他';
        $('#codexValue').textContent = cur.model || '—';
        $('#codexValue').title = cur.model || '';
        const gw = c.gateway || {};
        const hub = c.agenthub || {};
        const gatewayText = gw.running ? 'Codex++ 网关运行中' : (gw.cached ? 'Codex++ 网关离线（用缓存目录）' : 'Codex++ 网关离线');
        const hubText = hub.synced ? 'AgentHub 执行器已同步' : 'AgentHub 执行器未固定';
        $('#codexDetail').textContent = `${cur.modeLabel || '其他'} · ${gatewayText} · ${hubText}`;
      }
    }

    $('#convCount').textContent = String(conv.count);
    const backup = conv.lastIndexBackup ? `最近索引备份：${basename(conv.lastIndexBackup)}` : '尚未备份索引';
    $('#convDetail').textContent = `${formatSizeMB(conv.sizeMB)} · ${backup}`;
  }

  function renderProfiles(data) {
    const grid = $('#profileGrid');
    const empty = $('#emptyProfiles');
    const profiles = data.profiles || [];
    empty.classList.toggle('hidden', profiles.length > 0);
    grid.innerHTML = profiles.map((p) => {
      const selected = p.id === state.selectedId;
      const isOfficial = p.type === 'official';
      const typeLabel = isOfficial ? '官方' : '中转';
      const icon = isOfficial ? 'google' : 'bolt';
      const sub = isOfficial
        ? (p.email || '（无邮箱）')
        : `${p.modelId || '（无模型）'}${p.url ? ' · ' + hostOf(p.url) : ''}`;
      const meta = [];
      if (isOfficial) {
        meta.push(`<span class="meta-chip ${p.hasSnapshot ? 'ok' : 'warn'}">${p.hasSnapshot ? '快照已保存' : '快照未保存'}</span>`);
      } else {
        meta.push(`<span class="meta-chip">${escapeHtml(p.wireProtocol || 'openai')}</span>`);
        meta.push(`<span class="meta-chip model">${escapeHtml(p.modelId || '')}</span>`);
        meta.push(`<span class="meta-chip ${p.hasKey ? 'ok' : 'warn'}">${p.hasKey ? 'Key 已保存' : '缺少 Key'}</span>`);
      }
      if (p.isLast) meta.push('<span class="meta-chip last">最近使用</span>');
      return `<button class="profile-card${selected ? ' selected' : ''}" type="button" role="option" aria-selected="${selected}" data-id="${escapeHtml(p.id)}">
        <span class="profile-top">
          <span class="profile-icon ${isOfficial ? 'official' : 'relay'}">${iconSvg(icon)}</span>
          <span class="profile-copy">
            <span class="profile-title"><b>${escapeHtml(p.label || '未命名配置')}</b><span class="profile-type ${isOfficial ? 'official' : 'relay'}">${typeLabel}</span></span>
            <span class="profile-sub">${escapeHtml(sub)}</span>
          </span>
          <span class="radio" aria-hidden="true"></span>
        </span>
        <span class="profile-meta">${meta.join('')}</span>
      </button>`;
    }).join('');
  }

  function shortenPath(p) {
    return String(p || '').replace(/^C:\\Users\\[^\\]+/i, '~');
  }

  function mcpInfo(m) {
    if (!m) {
      return {
        label: state.mcpError ? '读取失败' : '读取中',
        pill: state.mcpError ? 'err' : '',
        dot: state.mcpError ? 'err' : 'off',
        detail: state.mcpError ? `读取 MCP 状态失败：${state.mcpError}` : '正在读取 MCP 与桥接状态…',
      };
    }
    const mc = m.mcp || {};
    if (m.plugin && m.plugin.disabled) {
      if (mc.state === 'ready') {
        return { label: '已关闭（旧连接）', pill: 'warn', dot: 'warn', detail: '插件已停用，但 Antigravity 仍加载着旧 MCP 连接；请重启 Antigravity，或稍后点「重新连接」使其彻底卸载。' };
      }
      return { label: '已关闭', pill: '', dot: 'off', detail: 'AgentHub MCP 功能已关闭（插件、hooks、rules 已移走）；打开上方开关即可恢复。' };
    }
    const tools = Array.isArray(mc.tools) && mc.tools.length ? mc.tools : (m.expectedTools || []);
    const toolText = tools.length ? `${tools.length} 个工具` : '工具列表未知';
    switch (mc.state) {
      case 'ready':
        return { label: '已连接', pill: 'ok', dot: 'ok', detail: `Antigravity 已加载 ${mc.serverName || 'agent-bridge'}，${toolText}可用。` };
      case 'error':
        return { label: '连接异常', pill: 'err', dot: 'err', detail: `MCP 连接异常：${mc.error || '未知错误'}。可点「重新连接」；若仍失败，再点「同步插件」。` };
      case 'connecting':
        return { label: '连接中', pill: 'warn', dot: 'warn', detail: 'Antigravity 正在启动或连接 agent-bridge MCP，请稍候刷新。' };
      case 'disabled':
        return { label: '已禁用', pill: 'warn', dot: 'warn', detail: 'agent-bridge 插件在 Antigravity 中处于禁用状态，请在插件设置中启用后重新连接。' };
      case 'offline':
        return { label: 'Antigravity 未运行', pill: '', dot: 'off', detail: 'Antigravity 未运行，无法查询实时 MCP 连接；启动后可点「重新连接」查看。' };
      case 'not_installed':
        return { label: '插件未安装', pill: 'err', dot: 'err', detail: '未检测到 agent-bridge Antigravity 插件；点击「同步插件」安装并重连。' };
      case 'not_loaded':
      case 'not_found':
        return { label: '未加载', pill: 'warn', dot: 'warn', detail: 'Antigravity 正在运行，但没有找到 agent-bridge MCP；点击「重新连接」或「同步插件」，必要时重启 Antigravity。' };
      default:
        return { label: mc.rawStatus || '未知状态', pill: 'warn', dot: 'warn', detail: `MCP 状态：${mc.rawStatus || mc.state || '未知'}。点击「重新连接」重试。` };
    }
  }

  function renderMcpQuick() {
    const quick = $('#mcpQuick');
    if (!quick) return;
    const dot = $('#mcpQuickDot');
    const text = $('#mcpQuickText');
    let cls = '';
    let label = 'MCP';
    let pulse = false;
    if (state.mcpBusy) {
      cls = 'warn';
      label = 'MCP 处理中';
      pulse = true;
    } else if (!state.mcp) {
      if (state.mcpError) { cls = 'err'; label = 'MCP 读取失败'; }
      else { label = 'MCP 读取中'; }
    } else if (state.mcpError) {
      cls = 'err';
      label = 'MCP 读取失败';
    } else {
      const st = state.mcp.mcp && state.mcp.mcp.state;
      const off = Boolean(state.mcp.plugin && state.mcp.plugin.disabled);
      if (off && st === 'ready') { cls = 'warn'; label = 'MCP 已关闭（旧连接）'; }
      else if (off) { cls = ''; label = 'MCP 已关闭'; }
      else if (st === 'ready') { cls = 'ok'; label = 'MCP 已连接'; }
      else if (st === 'error' || st === 'not_installed') { cls = 'err'; label = st === 'not_installed' ? 'MCP 未安装' : 'MCP 异常'; }
      else if (st === 'offline') { cls = ''; label = 'MCP 离线'; }
      else { cls = 'warn'; label = 'MCP 未连接'; }
    }
    quick.className = `mcp-quick${cls ? ' ' + cls : ''}`;
    if (dot) dot.className = `mcp-dot${cls ? ' ' + cls : ' off'}${pulse ? ' pulse' : ''}`;
    if (text) text.textContent = label;
  }

  function updateMcpControls() {
    const busy = state.mcpBusy;
    const m = state.mcp;
    const installed = Boolean(m && m.plugin && m.plugin.installed);
    const disabled = Boolean(m && m.plugin && m.plugin.disabled);
    const paused = m && m.bridge ? Number(m.bridge.pausedCount || 0) : 0;
    const set = (id, disabled, title = '') => {
      const el = $(id);
      if (!el) return;
      el.disabled = disabled;
      el.title = title || '';
    };
    set('#mcpPowerToggle', busy || !m, busy ? '正在处理 MCP 操作' : '');
    set('#mcpRefreshBtn', busy || disabled, disabled ? 'MCP 已关闭' : (busy ? '正在处理 MCP 操作' : ''));
    set('#mcpSyncBtn', busy || disabled, disabled ? 'MCP 已关闭' : (busy ? '正在处理 MCP 操作' : ''));
    set('#mcpDoctorBtn', busy || disabled, disabled ? 'MCP 已关闭' : (busy ? '正在处理 MCP 操作' : ''));
    set('#mcpOpenBtn', busy || !installed, !installed ? (disabled ? 'MCP 已关闭' : '插件尚未安装') : '');
    set('#resumeBridgeBtn', busy || paused === 0 || disabled, paused ? '' : '当前没有暂停记录');
  }

  function renderMcp() {
    renderMcpQuick();
    const m = state.mcp;
    const pill = $('#mcpPill');
    const dot = $('#mcpCardDot');
    const statusText = $('#mcpStatusText');
    const toolsEl = $('#mcpTools');
    const detailEl = $('#mcpDetail');
    const pluginRow = $('#mcpPluginRow');
    const sub = $('#mcpServerSub');
    const bridgePill = $('#bridgePill');
    const bridgeModel = $('#bridgeModel');
    const bridgeSeen = $('#bridgeSeen');
    const bridgeChips = $('#bridgeChips');
    const bridgePaused = $('#bridgePaused');
    const resumeBtn = $('#resumeBridgeBtn');
    const powerToggle = $('#mcpPowerToggle');
    const powerText = $('#mcpPowerText');
    const runsPill = $('#runsPill');
    const runsEl = $('#mcpRuns');
    if (!pill || !statusText || !toolsEl || !detailEl || !pluginRow || !sub || !bridgePill || !bridgeModel || !bridgeSeen || !bridgeChips || !bridgePaused || !resumeBtn || !runsPill || !runsEl) return;

    if (!m) {
      const info = mcpInfo(null);
      pill.className = `pill${info.pill ? ' ' + info.pill : ''}`;
      pill.textContent = info.label;
      if (dot) dot.className = `mcp-dot ${info.dot}`;
      statusText.textContent = state.mcpError ? '无法读取 MCP 状态' : '正在读取连接状态…';
      toolsEl.innerHTML = '';
      detailEl.className = `mcp-detail${state.mcpError ? ' error' : ''}`;
      detailEl.textContent = info.detail;
      pluginRow.innerHTML = '';
      bridgePill.className = 'pill';
      bridgePill.textContent = '—';
      bridgeModel.className = 'bridge-model';
      bridgeModel.textContent = '—';
      bridgeSeen.textContent = '';
      bridgeChips.innerHTML = '';
      bridgePaused.innerHTML = '';
      resumeBtn.classList.add('hidden');
      if (powerToggle) { powerToggle.checked = false; powerToggle.disabled = true; }
      if (powerText) powerText.textContent = 'MCP 读取中';
      runsPill.textContent = '—';
      runsEl.innerHTML = '<div class="mcp-empty">正在读取桥接记录…</div>';
      updateMcpControls();
      return;
    }

    const mc = m.mcp || {};
    const info = mcpInfo(m);
    const p = m.plugin || {};
    const pluginDisabled = Boolean(p.disabled);
    const installed = Boolean(p.installed);
    if (powerToggle) { powerToggle.checked = installed; powerToggle.disabled = state.mcpBusy; }
    if (powerText) powerText.textContent = state.mcpBusy ? 'MCP 处理中…' : (installed ? 'MCP 已开启' : (pluginDisabled ? 'MCP 已关闭' : 'MCP 未安装'));
    const tools = installed ? (Array.isArray(mc.tools) && mc.tools.length ? mc.tools : (m.expectedTools || [])) : [];
    const connected = mc.state === 'ready';
    pill.className = `pill${info.pill ? ' ' + info.pill : ''}`;
    pill.textContent = info.label;
    if (dot) dot.className = `mcp-dot ${info.dot}`;
    statusText.textContent = info.label;
    detailEl.className = `mcp-detail${mc.state === 'error' || mc.state === 'not_installed' ? ' error' : ''}`;
    detailEl.textContent = info.detail;
    if (state.mcpError) {
      detailEl.className = 'mcp-detail error';
      detailEl.textContent = `${info.detail} 最近读取失败：${state.mcpError}`;
      pill.className = 'pill err';
      pill.textContent = '读取失败';
    }
    sub.textContent = `${mc.serverName || 'agent-bridge'}${tools.length ? ` · ${tools.length} 个工具` : ''}`;
    toolsEl.innerHTML = !installed
      ? `<span class="mcp-empty" style="padding:0">${pluginDisabled ? 'MCP 已关闭，工具不可用' : '插件未安装'}</span>`
      : tools.length
      ? tools.map((t) => `<span class="tool-chip${connected ? '' : ' off'}">${escapeHtml(t)}</span>`).join('')
      : '<span class="mcp-empty" style="padding:0">尚未报告工具</span>';
    const pluginChips = [];
    if (p.installed) pluginChips.push(`<span class="plugin-chip ok">插件 v${escapeHtml(p.version || '?')}</span>`);
    else if (p.disabled) pluginChips.push('<span class="plugin-chip warn">插件已停用</span>');
    else pluginChips.push('<span class="plugin-chip warn">插件未安装</span>');
    if (p.hooks) pluginChips.push('<span class="plugin-chip ok">hooks 已配置</span>');
    if (p.rules) pluginChips.push('<span class="plugin-chip ok">rules 已配置</span>');
    if (p.serverScriptExists) pluginChips.push('<span class="plugin-chip ok">MCP server</span>');
    if (p.path) pluginChips.push(`<span class="plugin-chip mono" title="${escapeHtml(p.path)}">${escapeHtml(shortenPath(p.path))}</span>`);
    pluginRow.innerHTML = pluginChips.join('');

    const b = m.bridge || {};
    const brain = b.brain || {};
    const guard = b.guard || {};
    const executor = b.executor || {};
    const paused = Array.isArray(b.paused) ? b.paused : [];
    const runs = Array.isArray(b.runs) ? b.runs : [];
    bridgePill.className = paused.length ? 'pill warn' : (brain.lastModel ? 'pill ok' : 'pill info');
    bridgePill.textContent = paused.length ? `已暂停 ${paused.length}` : (brain.lastModel ? '运行正常' : '待命中');
    bridgeModel.textContent = brain.lastModel || '尚未观测到大脑模型';
    bridgeModel.className = `bridge-model${brain.lastModel && brain.guardMatch === false ? ' warn' : ''}`;
    bridgeSeen.textContent = brain.lastSeen
      ? `最近事件 ${brain.lastEvent || '—'} · ${timeAgo(brain.lastSeen)}`
      : '还没有 hook 观测记录';
    const chips = [];
    chips.push(`<span class="meta-chip ${brain.lastModel && brain.guardMatch === false ? 'warn' : 'ok'}">守卫 ${escapeHtml(guard.modelPattern || 'carbon|neon')}${guard.enforceModel ? ' · 强制' : ''}${brain.lastModel && brain.guardMatch === false ? ' · 不匹配' : ''}</span>`);
    if (/neon-high/i.test(brain.lastModel || '')) {
      chips.push('<span class="meta-chip warn">NEON High 接口偶发 EOF，建议切 NEON Medium / Carbon Medium</span>');
    }
    if (executor.default) {
      const chain = Array.isArray(executor.fallbackOrder) && executor.fallbackOrder.length ? ` → ${executor.fallbackOrder.join(' → ')}` : '';
      chips.push(`<span class="meta-chip">执行 ${escapeHtml(executor.default)}${escapeHtml(chain)}</span>`);
    }
    if (executor.onQuota) chips.push(`<span class="meta-chip">配额耗尽：${executor.onQuota === 'pause' ? '暂停' : escapeHtml(executor.onQuota)}</span>`);
    if (b.shared) {
      chips.push(`<span class="meta-chip">${Number(b.shared.skillsCount || 0)} 技能</span>`);
      chips.push(`<span class="meta-chip ${b.shared.knowledgeIndex ? 'ok' : 'warn'}">KB ${b.shared.knowledgeIndex ? '就绪' : '缺失'}</span>`);
    }
    bridgeChips.innerHTML = chips.join('');
    bridgePaused.innerHTML = paused.map((item) => {
      const who = `${item.backend || 'backend'}/${item.model || '*'}`;
      const kind = item.kind || item.reason || 'paused';
      const msg = item.message ? ` — ${item.message}` : '';
      const meta = `${timeAgo(item.at)}${item.run_id ? ` · ${item.run_id}` : ''}`;
      return `<div class="pause-item"><b>${escapeHtml(who)}</b> · ${escapeHtml(kind)}${escapeHtml(msg)}<small>${escapeHtml(meta)}</small></div>`;
    }).join('');
    resumeBtn.classList.toggle('hidden', paused.length === 0);

    runsPill.textContent = `${runs.length} 条`;
    if (!runs.length) {
      runsEl.innerHTML = '<div class="mcp-empty">还没有 bridge_delegate 运行记录。<br>在 Antigravity 中调用桥接工具后，这里会出现记录。</div>';
    } else {
      runsEl.innerHTML = runs.map((r) => {
        const st = runStatusInfo(r.status);
        const when = timeAgo(r.finished_at || r.created_at);
        const metaParts = [r.executor || '—', r.model || '—'];
        if (r.workspace) metaParts.push(basename(r.workspace));
        return `<div class="run-item">
          <div class="run-top"><span class="run-status ${st.cls}">${escapeHtml(st.label)}</span><span class="run-id">${escapeHtml(r.run_id || '')}</span><span class="run-time">${escapeHtml(when)}</span></div>
          <div class="run-meta">${escapeHtml(metaParts.join(' · '))}</div>
          <div class="run-summary">${escapeHtml(r.summary || r.error || '（无摘要）')}</div>
        </div>`;
      }).join('');
    }
    updateMcpControls();
  }

  async function loadMcpState(opts = {}) {
    if (state.mcpLoading) return;
    state.mcpLoading = true;
    try {
      const data = await getMcp();
      state.mcp = data;
      state.mcpError = null;
      renderMcp();
    } catch (err) {
      state.mcpError = friendlyError(err);
      renderMcp();
      if (!opts.silent && state.data) toast(`读取 MCP 状态失败：${state.mcpError}`, 'error');
    } finally {
      state.mcpLoading = false;
      if (state.data) renderRouteOverview();
    }
  }

  function setText(selector, text) {
    const el = $(selector);
    if (!el) return;
    el.textContent = text;
    if (text && text.length > 24) el.title = text;
    else el.removeAttribute('title');
  }

  function renderAntigravityControl() {
    const d = state.data;
    if (!d) return;
    const selected = getSelectedProfile();
    const pill = $('#antRoutePill');
    if (pill) {
      pill.className = `pill ${d.gateway.enabled ? 'relay' : 'info'}`;
      pill.textContent = d.gateway.enabled ? '当前：中转' : '当前：官方';
    }
    const select = $('#antProfileSelect');
    if (select) {
      const profiles = d.profiles || [];
      select.innerHTML = profiles.length
        ? profiles.map((p) => {
            const type = p.type === 'official' ? '官方' : '中转';
            const detail = p.type === 'official' ? (p.email || '') : (p.modelId || '');
            return `<option value="${escapeHtml(p.id)}">${type} · ${escapeHtml(p.label || '未命名')}${detail ? ' — ' + escapeHtml(detail) : ''}</option>`;
          }).join('')
        : '<option value="">暂无配置</option>';
      select.value = selected ? selected.id : '';
      select.disabled = state.busy || profiles.length === 0;
    }
    const seg = $('#antModeSeg');
    if (seg) {
      seg.querySelectorAll('[data-ant-mode]').forEach((btn) => {
        btn.classList.toggle('active', Boolean(selected && selected.type === btn.dataset.antMode));
        btn.disabled = state.busy;
      });
    }
  }

  function syncCodexDraft(force = false) {
    if (!state.codex) return;
    if (state.codexDraft && state.codexDraftTouched && !force) return;
    const s = state.codex;
    state.codexDraft = {
      mode: s.current && s.current.mode === 'relay' ? 'relay' : 'official',
      officialModel: (s.targets && s.targets.officialModel) || '',
      relayProvider: (s.targets && s.targets.relayProvider) || '',
      relayModel: (s.targets && s.targets.relayModel) || '',
    };
    if (force) state.codexDraftTouched = false;
  }

  function renderCodexControl() {
    const s = state.codex;
    const seg = $('#codexModeSeg');
    const pill = $('#codexModePill');
    const applyBtn = $('#codexApplyBtn');
    const offFields = $('#codexOfficialFields');
    const relFields = $('#codexRelayFields');
    const note = $('#codexNote');
    const curEl = $('#codexCurrent');
    if (!s) {
      if (pill) { pill.className = 'pill'; pill.textContent = '读取中'; }
      if (seg) seg.querySelectorAll('button').forEach((b) => { b.disabled = true; b.classList.remove('active'); });
      if (offFields) offFields.classList.add('hidden');
      if (relFields) relFields.classList.remove('hidden');
      if (note) { note.className = 'route-note warn'; note.textContent = state.codexError ? `读取 Codex 路由失败：${state.codexError}` : '正在读取 Codex 配置与 Codex++ 网关模型目录…'; }
      if (curEl) { curEl.textContent = '当前：—'; curEl.title = ''; }
      if (applyBtn) { applyBtn.disabled = true; const l = applyBtn.querySelector('.btn-label'); if (l) l.textContent = '应用 Codex 路由'; }
      return;
    }
    if (!state.codexDraft) syncCodexDraft(true);
    const draft = state.codexDraft || { mode: 'official', officialModel: '', relayProvider: '', relayModel: '' };
    const cur = s.current || {};
    if (pill) {
      pill.className = `pill ${cur.mode === 'official' ? 'ok' : cur.mode === 'relay' ? 'relay' : 'warn'}`;
      pill.textContent = `当前：${cur.modeLabel || '其他'}`;
    }
    if (seg) {
      seg.querySelectorAll('[data-codex-mode]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.codexMode === draft.mode);
        btn.disabled = state.codexBusy;
      });
    }
    if (offFields) offFields.classList.toggle('hidden', draft.mode !== 'official');
    if (relFields) relFields.classList.toggle('hidden', draft.mode !== 'relay');

    const official = (s.options && Array.isArray(s.options.officialModels)) ? s.options.officialModels.slice() : [];
    if (draft.officialModel && !official.includes(draft.officialModel)) official.unshift(draft.officialModel);
    const offSel = $('#codexOfficialModel');
    if (offSel) {
      offSel.innerHTML = official.length
        ? official.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('')
        : '<option value="">暂无官方模型</option>';
      offSel.value = draft.officialModel || official[0] || '';
      offSel.disabled = state.codexBusy || !official.length;
    }

    const providers = (s.options && Array.isArray(s.options.relayProviders)) ? s.options.relayProviders : [];
    const providerIds = providers.map((p) => p.id);
    if (draft.relayProvider && !providerIds.includes(draft.relayProvider)) providerIds.unshift(draft.relayProvider);
    const provSel = $('#codexRelayProvider');
    if (provSel) {
      provSel.innerHTML = providerIds.length
        ? providerIds.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('')
        : '<option value="">暂无中转供应商</option>';
      provSel.value = draft.relayProvider || providerIds[0] || '';
      provSel.disabled = state.codexBusy || !providerIds.length;
    }
    const provider = providers.find((p) => p.id === draft.relayProvider);
    let modelIds = provider && Array.isArray(provider.models) ? provider.models.map((m) => `${provider.id}/${m}`) : [];
    if (!modelIds.length && draft.relayModel) modelIds = [draft.relayModel];
    if (draft.relayModel && !modelIds.includes(draft.relayModel)) modelIds.unshift(draft.relayModel);
    const modelSel = $('#codexRelayModel');
    if (modelSel) {
      modelSel.innerHTML = modelIds.length
        ? modelIds.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(suffixOf(m))}</option>`).join('')
        : '<option value="">暂无模型</option>';
      modelSel.value = draft.relayModel || modelIds[0] || '';
      modelSel.disabled = state.codexBusy || !modelIds.length;
    }

    const gw = s.gateway || {};
    const hub = s.agenthub || {};
    if (note) {
      let text = `Codex++ 网关：${gw.running ? '运行中' : (gw.cached ? '离线（使用缓存模型目录）' : '离线')}`;
      if (!gw.running && gw.error) text += ` · ${gw.error}`;
      text += ` · ${gw.modelsCount || 0} 个模型`;
      text += ` · AgentHub 执行器：${hub.synced ? '已同步' : '未固定'}`;
      note.className = `route-note ${gw.running ? 'ok' : 'warn'}`;
      note.textContent = text;
    }
    if (curEl) {
      let text = `当前：${cur.model || '—'}（${cur.modeLabel || '其他'}）`;
      const target = draft.mode === 'official' ? draft.officialModel : draft.relayModel;
      if (target && target !== cur.model) text += ` → ${target}`;
      curEl.textContent = text;
      curEl.title = text;
    }
    if (applyBtn) {
      applyBtn.disabled = state.codexBusy || !draft.mode;
      const label = applyBtn.querySelector('.btn-label');
      if (label) label.textContent = state.codexBusy ? '应用中…' : '应用 Codex 路由';
      const icon = applyBtn.querySelector('.btn-icon');
      if (icon) icon.innerHTML = state.codexBusy ? '<span class="spinner"></span>' : iconSvg('check');
    }
  }

  function renderRouteOverview() {
    const d = state.data;
    if (!d) return;
    const gw = d.gateway || {};
    const off = d.official || {};
    const profiles = d.profiles || [];
    const relayProfile = profiles.find((p) => p.type === 'relay' && (p.url === gw.url || p.modelId === gw.defaultModelId)) || profiles.find((p) => p.type === 'relay');
    const setActive = (id, on) => { const el = $(id); if (el) el.classList.toggle('active', Boolean(on)); };
    const setPill = (id, text, cls = '') => { const el = $(id); if (el) { el.className = `pill${cls ? ' ' + cls : ''}`; el.textContent = text; } };

    setActive('#routeAgentAnt', true);
    setActive('#routeAgentCodex', Boolean(state.codex));
    setActive('#routeAgentDsh', false);
    setText('#routeAgentAntText', gw.enabled
      ? `中转 · ${relayProfile ? relayProfile.label : (gw.defaultModelId || '未配置')}`
      : `官方 · ${off.exists ? (off.email || '已登录') : '未登录'}`);
    setPill('#routeAgentAntPill', gw.enabled ? '中转' : '官方', gw.enabled ? 'relay' : 'info');
    if (state.codex) {
      const c = state.codex.current || {};
      setText('#routeAgentCodexText', `${c.modeLabel || '其他'} · ${c.model || '—'}`);
      setPill('#routeAgentCodexPill', c.mode === 'relay' ? '中转' : (c.mode === 'official' ? '官方额度' : '其他'), c.mode === 'relay' ? 'relay' : (c.mode === 'official' ? 'ok' : 'warn'));
    } else {
      setText('#routeAgentCodexText', state.codexError ? '读取失败' : '读取中…');
      setPill('#routeAgentCodexPill', '—');
    }
    setText('#routeAgentDshText', '执行器 · 备用');

    setText('#routeProvAntOfficialText', off.exists ? (off.email || '已登录') : '未登录');
    if (off.exists && off.saved) setPill('#routeProvAntOfficialPill', '已保存', 'ok');
    else if (off.exists) setPill('#routeProvAntOfficialPill', '未保存', 'warn');
    else setPill('#routeProvAntOfficialPill', '未登录', '');
    setActive('#routeProvAntOfficial', !gw.enabled);

    setText('#routeProvAntRelayText', gw.enabled
      ? `${relayProfile ? relayProfile.label : (gw.url ? hostOf(gw.url) : '未配置')}${gw.defaultModelId ? ' · ' + gw.defaultModelId : ''}`
      : (relayProfile ? `${relayProfile.label} · ${relayProfile.modelId}` : '未配置'));
    setPill('#routeProvAntRelayPill', gw.enabled ? '使用中' : '未使用', gw.enabled ? 'relay' : '');
    setActive('#routeProvAntRelay', gw.enabled);

    if (state.codex) {
      const c = state.codex.current || {};
      const targets = state.codex.targets || {};
      setText('#routeProvCodexOfficialText', c.mode === 'official' ? c.model : (targets.officialModel || '未配置'));
      setPill('#routeProvCodexOfficialPill', c.mode === 'official' ? '使用中' : '未使用', c.mode === 'official' ? 'ok' : '');
      setActive('#routeProvCodexOfficial', c.mode === 'official');
      setText('#routeProvCodexRelayText', c.mode === 'relay' ? c.model : (targets.relayModel || '未配置'));
      setPill('#routeProvCodexRelayPill', c.mode === 'relay' ? '使用中' : '未使用', c.mode === 'relay' ? 'relay' : '');
      setActive('#routeProvCodexRelay', c.mode === 'relay');
    } else {
      setText('#routeProvCodexOfficialText', state.codexError ? '读取失败' : '读取中…');
      setPill('#routeProvCodexOfficialPill', '—');
      setActive('#routeProvCodexOfficial', false);
      setText('#routeProvCodexRelayText', state.codexError ? '读取失败' : '读取中…');
      setPill('#routeProvCodexRelayPill', '—');
      setActive('#routeProvCodexRelay', false);
    }

    setText('#routeStatConv', String((d.conversations && d.conversations.count) || 0));
    let mcpTools = '—';
    if (state.mcp) {
      const toolCount = state.mcp.mcp && Array.isArray(state.mcp.mcp.tools) ? state.mcp.mcp.tools.length : 0;
      const expected = state.mcp.plugin && state.mcp.plugin.installed && Array.isArray(state.mcp.expectedTools) ? state.mcp.expectedTools.length : 0;
      mcpTools = toolCount || expected || 0;
    }
    setText('#routeStatMcp', String(mcpTools));
    const runs = state.mcp && state.mcp.bridge && Array.isArray(state.mcp.bridge.runs) ? state.mcp.bridge.runs.length : '—';
    setText('#routeStatRuns', String(runs));
    setText('#routeStatGateway', state.codex ? ((state.codex.gateway && state.codex.gateway.running) ? '在线' : '离线') : '—');
    setText('#routeCoreStatus', d.runningCount > 0 ? '本地 · 运行中' : '本地 · 待命');
  }

  async function loadCodexState(opts = {}) {
    if (state.codexLoading) return;
    state.codexLoading = true;
    try {
      const data = await getCodex();
      state.codex = data;
      state.codexError = null;
      syncCodexDraft();
    } catch (err) {
      state.codexError = friendlyError(err);
      if (!opts.silent && state.data) toast(`读取 Codex 路由失败：${state.codexError}`, 'error');
    } finally {
      state.codexLoading = false;
      if (state.data) {
        renderStatus(state.data);
        renderCodexControl();
        renderRouteOverview();
      }
    }
  }

  function updateControls() {
    const d = state.data;
    if (!d) return;
    const running = d.runningCount > 0;
    const selected = getSelectedProfile();
    const off = d.official;
    const unsaved = off.exists && !off.saved;

    const switchBtn = $('#switchBtn');
    if (state.busy) {
      switchBtn.innerHTML = '<span class="spinner"></span><span class="btn-label">处理中…</span>';
    } else if (running) {
      switchBtn.innerHTML = `<span class="btn-icon">${iconSvg('alert')}</span><span class="btn-label">请先退出 Antigravity</span>`;
    } else if (!selected) {
      switchBtn.innerHTML = `<span class="btn-icon">${iconSvg('rocket')}</span><span class="btn-label">请选择配置</span>`;
    } else {
      const label = state.autoLaunch ? '切换并启动' : '仅切换';
      switchBtn.innerHTML = `<span class="btn-icon">${iconSvg('rocket')}</span><span class="btn-label">${label}</span>`;
    }
    switchBtn.disabled = state.busy || running || !selected;
    switchBtn.title = running ? 'Antigravity 正在运行，请先完全退出（含托盘）' : (!selected ? '先在列表里选择一个配置' : '');

    const setDisabled = (id, disabled, title = '') => {
      const el = $(id);
      if (!el) return;
      el.disabled = disabled;
      el.title = title || '';
    };
    setDisabled('#addRelayBtn', state.busy);
    setDisabled('#saveOfficialBtn', state.busy || !off.exists, off.exists ? '' : '未检测到官方登录态');
    setDisabled('#newOfficialBtn', state.busy || running || unsaved, running ? '请先退出 Antigravity' : (unsaved ? '请先保存当前官方登录态' : ''));
    setDisabled('#officialKeepBtn', state.busy || running || !off.exists, running ? '请先退出 Antigravity' : (!off.exists ? '没有官方登录态' : ''));
    setDisabled('#deleteBtn', state.busy || !selected, selected ? '' : '先选择一个配置');
    setDisabled('#backupIndexBtn', state.busy);
    setDisabled('#backupFullBtn', state.busy || running, running ? '请先退出 Antigravity' : '');
    setDisabled('#openHubBtn', state.busy);
    setDisabled('#helpBtn', state.busy);

    const icon = $('#selectedIcon');
    const name = $('#selectedName');
    const badge = $('#selectedBadge');
    const hint = $('#selectedHint');
    if (!selected) {
      icon.innerHTML = '';
      icon.style.display = 'none';
      name.textContent = '未选择配置';
      badge.classList.add('hidden');
      hint.textContent = running ? '先退出 Antigravity，再选择一个配置。' : '从上方选择一个配置，然后点击「切换并启动」。';
    } else {
      const isOfficial = selected.type === 'official';
      icon.style.display = 'inline-flex';
      icon.innerHTML = iconSvg(isOfficial ? 'google' : 'bolt');
      name.textContent = selected.label || '未命名配置';
      badge.textContent = isOfficial ? '官方' : '中转';
      badge.className = `chip ${isOfficial ? 'official' : 'relay'}`;
      if (isOfficial) {
        let text = `将恢复 ${selected.email || '该账号'} 的登录快照`;
        if (!selected.hasSnapshot) text += '（快照未保存，实际切换会失败）';
        if (unsaved) text += '；当前登录态尚未保存，切换前会先提示保存';
        hint.textContent = text;
      } else {
        let text = `通过 ${selected.url} 使用 ${selected.modelId}`;
        if (!selected.hasKey) text += '（缺少 API Key，请删除后重新添加）';
        if (!patternMatches(selected.modelId, d.brain.modelPattern)) text += `（模型 ID 与守卫规则 ${d.brain.modelPattern} 不匹配）`;
        hint.textContent = text;
      }
    }
    const auto = $('#autoLaunch');
    if (auto) auto.checked = state.autoLaunch;
    const antSel = $('#antProfileSelect');
    if (antSel) antSel.disabled = state.busy || !d.profiles.length;
    const antSeg = $('#antModeSeg');
    if (antSeg) antSeg.querySelectorAll('button').forEach((b) => { b.disabled = state.busy; });
  }

  function render() {
    if (!state.data) return;
    const d = state.data;
    $('#hubRoot').textContent = d.hubRoot || '';
    renderBanners(d);
    renderStatus(d);
    renderAntigravityControl();
    renderProfiles(d);
    renderCodexControl();
    renderMcp();
    renderRouteOverview();
    updateControls();
  }

  function setBusy(flag) {
    state.busy = flag;
    updateControls();
  }

  function hideBoot() {
    const boot = $('#boot');
    if (boot) boot.classList.add('hidden');
    const retry = $('#bootRetry');
    if (retry) retry.remove();
  }

  async function loadState(opts = {}) {
    if (state.loading) return;
    state.loading = true;
    const refresh = $('#refreshBtn');
    if (opts.spin && refresh) refresh.classList.add('spinning');
    if (opts.hint) $('#syncHint').textContent = '刷新中…';
    try {
      const data = await getState();
      state.data = data;
      chooseInitialSelection(data);
      hideBoot();
      render();
      $('#syncHint').textContent = `已同步 ${nowTime()}`;
      loadMcpState({ silent: true });
      loadCodexState({ silent: true });
    } catch (err) {
      const msg = friendlyError(err);
      if (!state.data) {
        const bootSub = $('#bootSub');
        if (bootSub) bootSub.textContent = `无法读取状态：${msg}`;
        const boot = $('#boot');
        if (boot) {
          let retry = $('#bootRetry');
          if (!retry) {
            retry = document.createElement('button');
            retry.id = 'bootRetry';
            retry.className = 'btn subtle small';
            retry.type = 'button';
            retry.textContent = '重试';
            retry.addEventListener('click', () => {
              bootSub.textContent = '正在重试…';
              loadState({ spin: true });
            });
            boot.appendChild(retry);
          }
        }
      } else if (!opts.silent) {
        toast(`刷新状态失败：${msg}`, 'error');
      }
    } finally {
      state.loading = false;
      if (refresh) refresh.classList.remove('spinning');
      if (opts.hint) $('#syncHint').textContent = '';
    }
  }

  /* ---------------- Modal infrastructure ---------------- */

  function showModal(opts) {
    const root = $('#modalRoot');
    const { title, subtitle = '', icon = 'info', iconTone = '', bodyHtml = '', footerHtml = '', wide = false, onMount = null, onClose = null } = opts;
    root.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="modal-head">
        <div class="modal-icon ${iconTone}">${iconSvg(icon)}</div>
        <div class="modal-head-copy">
          <h3>${escapeHtml(title)}</h3>
          ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}
        </div>
        <button class="modal-close" type="button" aria-label="关闭">${iconSvg('x')}</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      <div class="modal-foot">${footerHtml}</div>
    </div>`;
    root.classList.remove('hidden');
    root.setAttribute('aria-hidden', 'false');
    const el = root.querySelector('.modal');
    const modal = {
      el,
      root,
      busy: false,
      closed: false,
      close() {
        if (modal.busy || modal.closed) return;
        modal.closed = true;
        root.classList.add('hidden');
        root.innerHTML = '';
        root.setAttribute('aria-hidden', 'true');
        if (state.modal === modal) state.modal = null;
        if (onClose) onClose();
      },
      setBusy(busy) {
        modal.busy = busy;
        el.classList.toggle('is-busy', busy);
        const primary = el.querySelector('[data-primary]');
        if (primary) {
          if (busy) {
            primary.dataset.origHtml = primary.innerHTML;
            primary.innerHTML = '<span class="spinner"></span><span>处理中…</span>';
          } else if (primary.dataset.origHtml) {
            primary.innerHTML = primary.dataset.origHtml;
            delete primary.dataset.origHtml;
          }
        }
        el.querySelectorAll('button, input, textarea, select').forEach((node) => {
          if (busy) {
            node.dataset.wasDisabled = node.disabled ? '1' : '0';
            node.disabled = true;
          } else {
            node.disabled = node.dataset.wasDisabled === '1';
            delete node.dataset.wasDisabled;
          }
        });
      },
      setError(message) {
        const box = el.querySelector('.form-error');
        if (!box) return;
        box.textContent = message || '';
        box.classList.toggle('show', Boolean(message));
        if (message) box.scrollIntoView({ block: 'nearest' });
      },
      focus() {
        const target = el.querySelector('[data-autofocus]') || el.querySelector('input, textarea, select, button');
        if (target) {
          try { target.focus(); } catch {}
        }
      },
    };
    el.querySelector('.modal-close').addEventListener('click', () => modal.close());
    state.modal = modal;
    if (onMount) onMount(modal);
    setTimeout(() => modal.focus(), 30);
    return modal;
  }

  function confirmModal({ title, message, confirmText = '继续', cancelText = '取消', tone = 'primary', icon = 'alert', iconTone = '' }) {
    return new Promise((resolve) => {
      let settled = false;
      const modal = showModal({
        title,
        icon,
        iconTone,
        bodyHtml: `<p class="modal-text">${escapeHtml(message)}</p>`,
        footerHtml: `<button class="btn ghost" type="button" data-cancel>${escapeHtml(cancelText)}</button>
          <button class="btn ${tone}" type="button" data-confirm><span>${escapeHtml(confirmText)}</span></button>`,
        onMount(m) {
          m.el.querySelector('[data-cancel]').addEventListener('click', () => m.close());
          m.el.querySelector('[data-confirm]').addEventListener('click', () => {
            settled = true;
            m.close();
            resolve(true);
          });
        },
        onClose() { if (!settled) resolve(false); },
      });
      void modal;
    });
  }

  function alertModal({ title, message, icon = 'info', iconTone = '', buttonText = '知道了' }) {
    return new Promise((resolve) => {
      let settled = false;
      showModal({
        title,
        icon,
        iconTone,
        bodyHtml: `<p class="modal-text">${escapeHtml(message)}</p>`,
        footerHtml: `<button class="btn primary" type="button" data-ok><span>${escapeHtml(buttonText)}</span></button>`,
        onMount(m) {
          m.el.querySelector('[data-ok]').addEventListener('click', () => {
            settled = true;
            m.close();
            resolve(true);
          });
        },
        onClose() { if (!settled) resolve(false); },
      });
    });
  }

  /* ---------------- Specific modals ---------------- */

  function openRelayModal() {
    if (state.busy) return;
    let wire = 'openai';
    const body = `<form id="relayForm" class="form-grid" novalidate autocomplete="off">
      <div class="field">
        <label for="relayLabel">名称 <small>用于列表显示</small></label>
        <input class="input" id="relayLabel" data-autofocus maxlength="60" placeholder="例如：中转站 / 备用中转">
      </div>
      <div class="field">
        <label for="relayUrl">Base URL <small>必须是完整地址，不能只填 https://</small></label>
        <input class="input" id="relayUrl" inputmode="url" spellcheck="false" placeholder="https://relay.example/api">
      </div>
      <div class="field">
        <label>协议</label>
        <div class="segmented" role="group" aria-label="协议">
          <button type="button" class="active" data-wire="openai">OpenAI 兼容</button>
          <button type="button" data-wire="genai">Gemini 原生</button>
        </div>
      </div>
      <div class="field">
        <label for="relayModel">精确模型 ID <small>从中转后台复制，必须完全一致</small></label>
        <input class="input" id="relayModel" spellcheck="false" placeholder="例如：gemini-4-carbon-high">
      </div>
      <div class="field">
        <label for="relayDisplay">选择器显示名 <small>可留空</small></label>
        <input class="input" id="relayDisplay" maxlength="80" placeholder="例如：Gemini 4 Carbon">
      </div>
      <div class="field">
        <label for="relayKey">API Key <small>只写入 Windows 凭据管理器</small></label>
        <div class="key-wrap">
          <input class="input" id="relayKey" type="password" autocomplete="new-password" spellcheck="false" placeholder="粘贴中转 API Key">
          <button class="key-toggle" type="button" data-eye aria-label="显示或隐藏 API Key">${iconSvg('eye')}</button>
        </div>
      </div>
      <details class="advanced">
        <summary>高级：自定义请求头 JSON（可选）</summary>
        <div class="field">
          <label for="relayHeaders">请求头 <small>含密钥时同样存凭据管理器</small></label>
          <textarea class="input" id="relayHeaders" spellcheck="false" placeholder='{"x-goog-api-key":"..."}'></textarea>
        </div>
      </details>
      <div class="form-error" role="alert"></div>
      <div class="modal-note">Antigravity 的 OpenAI 兼容网关会请求 <span class="help-code">Base URL + /v1/chat/completions</span>，所以 Base URL 不要以 <span class="help-code">/v1</span> 结尾。保存后回到主界面选中它，再点击切换。</div>
    </form>`;
    const footer = `<button class="btn ghost" type="button" data-cancel>取消</button>
      <button class="btn primary" type="submit" form="relayForm" data-primary><span class="btn-icon">${iconSvg('plus')}</span><span>保存中转</span></button>`;
    const modal = showModal({
      title: '添加中转 / 网关',
      subtitle: '保存不会立刻切换；Key 只保存在 Windows 凭据管理器，不写入 profiles.json。',
      icon: 'bolt',
      bodyHtml: body,
      footerHtml: footer,
      wide: true,
      onMount(m) {
        const seg = m.el.querySelector('.segmented');
        seg.addEventListener('click', (event) => {
          const btn = event.target.closest('[data-wire]');
          if (!btn) return;
          wire = btn.dataset.wire;
          seg.querySelectorAll('[data-wire]').forEach((b) => b.classList.toggle('active', b === btn));
        });
        const key = m.el.querySelector('#relayKey');
        m.el.querySelector('[data-eye]').addEventListener('click', (event) => {
          const btn = event.currentTarget;
          const show = key.type === 'password';
          key.type = show ? 'text' : 'password';
          btn.innerHTML = iconSvg(show ? 'eyeOff' : 'eye');
        });
        m.el.querySelector('[data-cancel]').addEventListener('click', () => m.close());
        const form = m.el.querySelector('#relayForm');
        const urlInput = m.el.querySelector('#relayUrl');
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          m.setError('');
          urlInput.classList.remove('invalid');
          const label = m.el.querySelector('#relayLabel').value.trim();
          const url = urlInput.value.trim();
          const modelId = m.el.querySelector('#relayModel').value.trim();
          const displayName = m.el.querySelector('#relayDisplay').value.trim();
          const apiKey = key.value;
          const headersJson = m.el.querySelector('#relayHeaders').value.trim();
          if (!label) { m.setError('名称不能为空。'); return; }
          if (!url) { urlInput.classList.add('invalid'); m.setError('Base URL 不能为空，例如 https://relay.example/api。'); urlInput.focus(); return; }
          if (!/^https?:\/\/[^\s/]+/i.test(url)) { urlInput.classList.add('invalid'); m.setError('Base URL 必须是完整地址（包含主机名），不能只填 https://。'); urlInput.focus(); return; }
          if (!modelId) { m.setError('模型 ID 不能为空。'); return; }
          if (!apiKey) { m.setError('API Key 不能为空。'); key.focus(); return; }
          if (headersJson) {
            try {
              const parsed = JSON.parse(headersJson);
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('必须是 JSON 对象');
            } catch (err) {
              m.setError(`自定义请求头不是合法 JSON 对象：${err.message}`);
              return;
            }
          }
          m.setBusy(true);
          try {
            const res = await api('addRelay', {
              label, url, wireProtocol: wire, modelId, displayName, apiKey, headersJson,
            });
            m.setBusy(false);
            m.close();
            if (res.profile && res.profile.id) state.selectedId = res.profile.id;
            await loadState({ silent: true });
            toast(`已添加中转：${res.profile ? res.profile.label : label}`, 'success');
            if (res.profile && !patternMatches(res.profile.modelId, state.data.brain.modelPattern)) {
              toast(`提醒：模型 ID「${res.profile.modelId}」不匹配 brain.model_pattern（${state.data.brain.modelPattern}），桥接模型守卫可能拒绝委派。`, 'warn', 8000);
            }
          } catch (err) {
            m.setBusy(false);
            m.setError(err.message);
          }
        });
      },
    });
    void modal;
  }

  function openSaveModal({ thenSwitch = false } = {}) {
    const data = state.data;
    if (!data || !data.official.exists) {
      alertModal({ title: '没有官方登录态', message: '未检测到官方登录态。请先在 Antigravity 登录 Google 账号，再回来保存。', icon: 'alert', iconTone: 'warn' });
      return Promise.resolve(false);
    }
    const defaultLabel = data.official.email ? `官方 ${data.official.email}` : '官方账号';
    const warn = data.gateway.enabled
      ? '<div class="modal-note warn">当前是中转模式，keyring 里的官方登录态可能是上次官方账号的旧快照。仍会保存当前 keyring 快照。</div>'
      : '';
    return new Promise((resolve) => {
      let settled = false;
      const modal = showModal({
        title: '保存当前官方账号',
        subtitle: '把当前 keyring 登录态保存为快照，之后可随时切回。',
        icon: 'save',
        bodyHtml: `<form id="saveForm" class="form-grid" novalidate autocomplete="off">
          <div class="field">
            <label for="saveLabel">账号名称 <small>用于在列表中显示</small></label>
            <input class="input" id="saveLabel" data-autofocus value="${escapeHtml(defaultLabel)}" maxlength="60" placeholder="例如：官方账号-A">
          </div>
          ${warn}
          <div class="form-error" role="alert"></div>
        </form>`,
        footerHtml: `<button class="btn ghost" type="button" data-cancel>取消</button>
          <button class="btn primary" type="submit" form="saveForm" data-primary><span class="btn-icon">${iconSvg('save')}</span><span>保存快照</span></button>`,
        onMount(m) {
          m.el.querySelector('[data-cancel]').addEventListener('click', () => m.close());
          const form = m.el.querySelector('#saveForm');
          form.addEventListener('submit', async (event) => {
            event.preventDefault();
            m.setError('');
            const label = m.el.querySelector('#saveLabel').value.trim();
            if (!label) { m.setError('账号名称不能为空。'); return; }
            m.setBusy(true);
            try {
              const res = await api('captureOfficial', { label });
              settled = true;
              m.setBusy(false);
              m.close();
              if (res.profile && res.profile.id) state.selectedId = res.profile.id;
              await loadState({ silent: true });
              toast(`已保存官方账号：${res.profile ? res.profile.label : label}`, 'success');
              if (thenSwitch) await activateSelected();
              resolve(true);
            } catch (err) {
              m.setBusy(false);
              m.setError(err.message);
            }
          });
        },
        onClose() { if (!settled) resolve(false); },
      });
      void modal;
    });
  }

  function openHelpModal() {
    const body = `
      <div class="help-section-title">日常使用</div>
      <ol class="help-steps">
        <li><span class="help-num">1</span><span>在「启动配置」里选一个官方账号或中转；「总览」里会显示已选对象。</span></li>
        <li><span class="help-num">2</span><span>先完全退出 Antigravity（含托盘），再点击「切换并启动」。</span></li>
        <li><span class="help-num">3</span><span>登录了新的 Google 账号后，点「保存当前官方账号」起名保存；运行中也可以保存。</span></li>
        <li><span class="help-num">4</span><span>中转在「添加中转」里填写：完整 Base URL、协议、精确模型 ID、API Key；保存后选中再切换。</span></li>
        <li><span class="help-num">5</span><span>想回官方但保留当前登录，点「回官方（保留登录）」；它只关闭网关。</span></li>
        <li><span class="help-num">6</span><span>「总览」里可以直接切 Antigravity（官方账号 / 中转网关）和 Codex（官方额度 / 中转）。Codex 路由会改 Codex 配置里的 model，经 Codex++ 网关按 <span class="help-code">供应商/模型</span> 前缀路由。</span></li>
        <li><span class="help-num">7</span><span>长任务让 Brain 用 <span class="help-code">background:true</span>；收到 <span class="help-code">[AGENT_BRIDGE_STARTED]</span> 后结束本轮，不要循环调用 <span class="help-code">bridge_wait</span>（每次轮询都会重新消耗 Carbon 额度）。Stop hook 默认会在后台 run 完成后自动唤醒 Brain 一次，期间该轮会显示“运行中”。</span></li>
        <li><span class="help-num">8</span><span>「MCP · 桥接」右上角的开关可一键关闭/开启 AgentHub MCP 功能；关闭会停用插件（MCP + hooks + rules），有运行中任务时会拒绝操作。</span></li>
      </ol>
      <div class="help-section-title">常见问题</div>
      <ul class="help-list">
        <li><b>配了中转还要求登录：</b>Base URL 必须是完整地址，不能只填 <span class="help-code">https://</span>。中转站 填 <span class="help-code">https://relay.example/api</span>，模型 ID 用 <span class="help-code">gemini-4-carbon-high</span>，协议选 OpenAI 兼容。</li>
        <li><b>点切换后 Antigravity 闪退/没窗口：</b>通常是从 DSH/终端继承了 <span class="help-code">ELECTRON_RUN_AS_NODE=1</span>；启动器现在会在启动前自动移除。</li>
        <li><b>能进界面但聊天超时/报错：</b>是中转站或模型本身的问题；Antigravity 需要中转支持 OpenAI 兼容的流式输出和 tools。中转站 晚间曾出现超时/524。</li>
        <li><b>官方账号被清空：</b>快照仍在凭据管理器里，选中保存过的官方配置重新切换即可；不要点「添加新官方账号」除非确实要登录另一个。</li>
        <li><b>对话同步：</b>所有配置共用 <span class="help-code">~/.gemini/antigravity</span> 的同一份本地对话库；切换只换登录态与网关，不移动对话。</li>
        <li><b>Codex 路由：</b>需要 Codex++ 网关运行中才能获取供应商/模型列表；应用后新开的 Codex 会话和 AgentHub 委派生效，已打开的 Codex 实例可能需要重启。若 Codex++ 后续重写了 Codex 配置，重新点一次「应用 Codex 路由」即可。</li>
        <li><b>Codex 跑着反重力还掉额度：</b>Brain 每次 <span class="help-code">bridge_wait</span> / <span class="help-code">bridge_status</span> 都是一次新的 Brain 推理（重发整段上下文）。长任务用 <span class="help-code">background:true</span>，收到 STARTED 后结束本轮、不要轮询；Stop hook 默认会在后台完成后自动唤醒一次（<span class="help-code">stop_wait</span>，可在 config.json 关闭或调 max_seconds）。纯执行任务可以直接开 Codex++/CLI，不必开反重力。</li>
        <li><b>大脑模型：</b>Carbon 和 NEON 都可以做 Brain；守卫允许 <span class="help-code">carbon|neon</span>（在 config.json 的 <span class="help-code">brain.model_pattern</span> 调整）。</li>
        <li><b>NEON High 反复暂停 / EOF：</b>实测 <span class="help-code">gemini-4-neon-high</span> 会偶发 Google API EOF 并触发 <span class="help-code">api_error</span> 暂停；<span class="help-code">gemini-4-neon-medium</span> 和 <span class="help-code">gemini-4-carbon-medium</span> 正常。请在 Antigravity 模型选择器切到 Medium；暂停可用「恢复暂停」或 <span class="help-code">/bridge-resume</span> 清除。</li>
        <li><b>生图/视频报 503 后 AgentHub 暂停：</b>这是 image/video 工具错误（如 <span class="help-code">gemini-nano-banana-3</span> 无容量），不是大脑模型故障；现已不会触发 AgentHub 暂停，错误会留在 Antigravity 里由正常流程处理。</li>
        <li><b>MCP / 页面显示 Failed to fetch：</b>旧版启动器后台会在窗口隐藏/最小化 3 分钟后自动退出；现已改为后台常驻 + 心跳。若仍失败，重新双击桌面「AgentHub 启动器」即可恢复，Antigravity 和正在跑的 Codex 不受影响。</li>
      </ul>
      <div class="modal-note info">详细文档：<span class="help-code">AgentHub\\launcher\\README.md</span></div>`;
    showModal({
      title: '帮助',
      subtitle: 'AgentHub 启动台使用说明与排障',
      icon: 'help',
      bodyHtml: body,
      footerHtml: '<button class="btn primary" type="button" data-ok><span>知道了</span></button>',
      wide: true,
      onMount(m) {
        m.el.querySelector('[data-ok]').addEventListener('click', () => m.close());
      },
    });
  }

  /* ---------------- Actions ---------------- */

  async function activateSelected() {
    if (state.busy) return;
    const profile = getSelectedProfile();
    if (!profile) { toast('请先选择一个配置。', 'warn'); return; }
    if (state.data.runningCount > 0) { toast('Antigravity 正在运行，请先完全退出（含托盘）。', 'warn'); return; }
    if (profile.type === 'relay' && !profile.hasKey) {
      toast('该中转缺少 API Key，请删除后重新添加。', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await api('activate', { id: profile.id, launch: state.autoLaunch });
      await loadState({ silent: true });
      toast(state.autoLaunch ? `已切换到「${profile.label}」，Antigravity 已启动。` : `已切换到「${profile.label}」（未启动 Antigravity）。`, 'success');
      void res;
    } catch (err) {
      await loadState({ silent: true });
      await alertModal({ title: '切换失败', message: err.message, icon: 'alert', iconTone: 'danger' });
    } finally {
      setBusy(false);
    }
  }

  async function handleSwitch() {
    if (state.busy || !state.data) return;
    const profile = getSelectedProfile();
    if (!profile) { toast('请先选择一个配置。', 'warn'); return; }
    const data = state.data;
    if (data.runningCount > 0) { toast('Antigravity 正在运行，请先完全退出（含托盘）。', 'warn'); return; }
    if (profile.type === 'official' && data.official.exists && !data.official.saved) {
      const ok = await confirmModal({
        title: '当前官方登录态尚未保存',
        message: '切换到这个官方配置会替换当前 keyring 里的登录态。先把当前登录态保存为配置，再继续切换吗？',
        confirmText: '保存并继续',
        icon: 'save',
      });
      if (!ok) return;
      await openSaveModal({ thenSwitch: true });
      return;
    }
    await activateSelected();
  }

  async function handleNewOfficial() {
    if (state.busy || !state.data) return;
    const d = state.data;
    if (d.runningCount > 0) { toast('Antigravity 正在运行，请先完全退出（含托盘）。', 'warn'); return; }
    if (d.official.exists && !d.official.saved) {
      toast('当前官方登录态尚未保存，请先点「保存当前官方账号」。', 'warn');
      return;
    }
    const ok = await confirmModal({
      title: '添加新官方账号',
      message: '这会清空当前 keyring 官方登录态并启动 Antigravity，让你登录新的 Google 账号。\n\n对话数据会保留；旧账号请确保已经保存为配置。',
      confirmText: '清空并启动',
      icon: 'userPlus',
      iconTone: 'warn',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api('newOfficial');
      await loadState({ silent: true });
      toast('已启动 Antigravity，请登录新的 Google 账号。', 'success');
    } catch (err) {
      await loadState({ silent: true });
      setBusy(false);
      await alertModal({ title: '添加新账号失败', message: err.message, icon: 'alert', iconTone: 'danger' });
      return;
    }
    setBusy(false);
    await alertModal({
      title: '请登录新的 Google 账号',
      message: 'Antigravity 已启动并清空旧登录态。\n\n请在 Antigravity 中登录新的 Google 账号；完成后回到本窗口，点击「保存当前官方账号」。对话数据保留。',
      icon: 'userPlus',
      buttonText: '好的',
    });
  }

  async function handleOfficialKeep() {
    if (state.busy || !state.data) return;
    const d = state.data;
    if (d.runningCount > 0) { toast('Antigravity 正在运行，请先完全退出（含托盘）。', 'warn'); return; }
    if (!d.official.exists) { toast('当前没有官方登录态，请使用「添加新官方账号」。', 'warn'); return; }
    const ok = await confirmModal({
      title: '回官方（保留登录）',
      message: '将关闭 gateway 中转配置，保留当前 keyring 官方登录态，然后启动 Antigravity。',
      confirmText: '关闭网关并启动',
      icon: 'shield',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api('officialKeep');
      await loadState({ silent: true });
      toast('已关闭网关，按当前官方登录态启动。', 'success');
    } catch (err) {
      await loadState({ silent: true });
      setBusy(false);
      await alertModal({ title: '回官方失败', message: err.message, icon: 'alert', iconTone: 'danger' });
      return;
    }
    setBusy(false);
  }

  async function handleDelete() {
    if (state.busy || !state.data) return;
    const profile = getSelectedProfile();
    if (!profile) { toast('请先选择一个配置。', 'warn'); return; }
    const ok = await confirmModal({
      title: '删除选中配置',
      message: `删除配置「${profile.label}」？\n\n只删除配置和凭据快照，不会删除任何对话。${profile.type === 'official' ? '\n如果这是当前登录账号，live 登录态会保留到下次切换。' : ''}`,
      confirmText: '删除配置',
      tone: 'primary danger',
      icon: 'trash',
      iconTone: 'danger',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api('deleteProfile', { id: profile.id });
      state.selectedId = null;
      await loadState({ silent: true });
      toast(`已删除配置：${profile.label}（对话未删除）。`, 'success');
    } catch (err) {
      await loadState({ silent: true });
      setBusy(false);
      await alertModal({ title: '删除失败', message: err.message, icon: 'alert', iconTone: 'danger' });
      return;
    }
    setBusy(false);
  }

  async function handleBackupIndex() {
    if (state.busy) return;
    setBusy(true);
    try {
      const res = await api('backupIndex');
      await loadState({ silent: true });
      toast(`已备份对话索引：${basename(res.path)}`, 'success');
    } catch (err) {
      await alertModal({ title: '备份对话索引失败', message: err.message, icon: 'alert', iconTone: 'danger' });
    } finally {
      setBusy(false);
    }
  }

  async function handleBackupFull() {
    if (state.busy || !state.data) return;
    if (state.data.runningCount > 0) { toast('全量镜像要求 Antigravity 已完全退出。', 'warn'); return; }
    const ok = await confirmModal({
      title: '全量镜像对话',
      message: '将 conversations + brain 增量镜像到 shared\\conversation-mirror。\n\n首次可能约 3–4 GB、耗时较长；建议在 Antigravity 完全退出时执行。继续吗？',
      confirmText: '开始镜像',
      icon: 'database',
    });
    if (!ok) return;
    setBusy(true);
    $('#syncHint').textContent = '正在镜像对话，请稍候…';
    try {
      const res = await api('backupFull');
      await loadState({ silent: true });
      setBusy(false);
      await alertModal({ title: '镜像完成', message: `已增量镜像到：\n${res.path}`, icon: 'database', buttonText: '好的' });
    } catch (err) {
      setBusy(false);
      await loadState({ silent: true });
      await alertModal({ title: '全量镜像失败', message: err.message, icon: 'alert', iconTone: 'danger' });
    }
  }

  async function handleOpenHub() {
    if (state.busy) return;
    try {
      const res = await api('openHub');
      if (res.ok) toast('已打开 Hub 目录。', 'info', 2200);
    } catch (err) {
      toast(`打开 Hub 目录失败：${err.message}`, 'error');
    }
  }

  async function handleQuit() {
    const ok = await confirmModal({
      title: '退出启动器',
      message: '退出 AgentHub 启动台后台服务（不会关闭 Antigravity）。\n\n之后可从桌面快捷方式重新打开。',
      confirmText: '退出启动器',
      icon: 'power',
      iconTone: 'warn',
    });
    if (!ok) return;
    try {
      await fetch('/api/shutdown', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
    } catch {}
    setTimeout(() => {
      try { window.close(); } catch {}
    }, 120);
    setTimeout(() => {
      if (document.visibilityState !== 'hidden') {
        alertModal({
          title: '后台服务已退出',
          message: '启动器后台服务已经停止。如果窗口没有自动关闭，直接关闭此窗口即可；需要时从桌面快捷方式重新打开。',
          icon: 'power',
          buttonText: '关闭提示',
        });
      }
    }, 600);
  }

  /* ---------------- MCP / bridge actions ---------------- */

  async function runMcpAction(kind) {
    if (state.mcpBusy) return null;
    state.mcpBusy = true;
    state.mcpBusyKind = kind;
    renderMcp();
    try {
      return await apiMcp(kind);
    } catch (err) {
      await alertModal({
        title: 'MCP 操作失败',
        message: friendlyError(err),
        icon: 'alert',
        iconTone: 'danger',
      });
      return null;
    } finally {
      state.mcpBusy = false;
      state.mcpBusyKind = '';
      renderMcp();
    }
  }

  function showDoctorModal(res) {
    const doc = (res && res.doctor) || {};
    const checks = Array.isArray(doc.checks) ? doc.checks : [];
    const failed = checks.filter((c) => !c.ok).length;
    const rows = checks.map((c) => {
      const ok = Boolean(c.ok);
      const hint = !ok && c.hint ? `<em>${escapeHtml(c.hint)}</em>` : '';
      return `<div class="doctor-row ${ok ? 'ok' : 'bad'}">
        <span class="doctor-icon">${iconSvg(ok ? 'check' : 'x')}</span>
        <div><b>${escapeHtml(c.name || '')}</b><small>${escapeHtml(c.detail || '')}</small>${hint}</div>
      </div>`;
    }).join('');
    const body = `<div class="doctor-summary ${doc.ok ? 'ok' : 'bad'}">
        <span>${doc.ok ? '全部通过' : `发现 ${failed} 项问题`}</span>
        <small>${escapeHtml(doc.generated_at || '')}</small>
      </div>
      <div class="doctor-list">${rows || '<div class="mcp-empty">没有检查项</div>'}</div>`;
    showModal({
      title: '桥接诊断',
      subtitle: 'Agent Bridge 自检结果（只读）',
      icon: 'activity',
      bodyHtml: body,
      footerHtml: '<button class="btn primary" type="button" data-ok><span>知道了</span></button>',
      wide: true,
      onMount(m) {
        m.el.querySelector('[data-ok]').addEventListener('click', () => m.close());
      },
    });
  }

  async function handleMcpRefresh() {
    const res = await runMcpAction('refresh');
    if (!res) return;
    if (res.mcp) state.mcp = res.mcp;
    else state.mcp = res;
    renderMcp();
    await loadMcpState({ silent: true });
    const st = state.mcp && state.mcp.mcp ? state.mcp.mcp.state : '';
    if (st === 'ready') toast('MCP 已重新连接。', 'success');
    else if (st === 'error') toast('MCP 仍为异常，请查看错误信息。', 'warn', 6000);
    else if (st === 'offline') toast('Antigravity 未运行，无法重连 MCP。', 'warn');
    else toast('已发送 MCP 重连请求。', 'info');
  }

  async function handleMcpSync() {
    if (state.mcpBusy) return;
    const ok = await confirmModal({
      title: '同步 MCP 插件',
      message: '将把 Agent Bridge 插件文件重新同步到 Antigravity，并尝试重新连接 MCP。\n\n不会修改登录态或对话数据；如有旧插件，会先备份再做原地同步。',
      confirmText: '同步并重连',
      icon: 'plug',
    });
    if (!ok) return;
    const res = await runMcpAction('sync');
    if (!res) return;
    if (res.mcp) state.mcp = res.mcp;
    await loadMcpState({ silent: true });
    const actions = res.setup && Array.isArray(res.setup.actions) ? res.setup.actions : [];
    const lines = actions.slice(0, 10).map((a) => String(a));
    let message = lines.length ? lines.join('\n') : '插件文件已同步。';
    if (res.refreshError) message += `\n\n重新连接失败：${res.refreshError}`;
    await alertModal({
      title: 'MCP 插件已同步',
      message,
      icon: 'plug',
      buttonText: '好的',
    });
  }

  async function handleMcpDoctor() {
    const res = await runMcpAction('doctor');
    if (!res) return;
    showDoctorModal(res);
  }

  async function handleMcpResume() {
    if (state.mcpBusy) return;
    const paused = state.mcp && state.mcp.bridge ? state.mcp.bridge.paused || [] : [];
    if (!paused.length) { toast('当前没有暂停记录。', 'info'); return; }
    const ok = await confirmModal({
      title: '恢复暂停',
      message: `将清除 ${paused.length} 条暂停记录（codex / dsh / brain）。\n\nresume 只清除暂停状态，不会自动重跑之前中断的任务；需要时请回到 Antigravity 让 Agent 继续。`,
      confirmText: '清除暂停',
      icon: 'play',
    });
    if (!ok) return;
    const res = await runMcpAction('resume');
    if (!res) return;
    if (res.mcp) state.mcp = res.mcp;
    await loadMcpState({ silent: true });
    const out = String(res.output || '').trim();
    if (out) {
      await alertModal({
        title: '已恢复暂停',
        message: `${out}\n\n注意：不会自动重跑任务。`,
        icon: 'play',
        buttonText: '好的',
      });
    } else {
      toast('已清除暂停记录；不会自动重跑任务。', 'success');
    }
  }

  async function handleMcpOpen() {
    const res = await runMcpAction('open');
    if (res && res.ok) toast('已打开 Agent Bridge 插件目录。', 'info', 2200);
  }

  async function handleMcpPowerToggle(event) {
    const toggle = event.target;
    if (state.mcpBusy) { toggle.checked = !toggle.checked; return; }
    const want = Boolean(toggle.checked);
    state.mcpBusy = true;
    renderMcp();
    renderMcpQuick();
    updateMcpControls();
    try {
      const res = await apiMcpToggle(want);
      if (res.mcp) state.mcp = res.mcp;
      else await loadMcpState({ silent: true });
      state.mcpError = null;
      renderMcp();
      if (res.refreshError) {
        toast(`已${want ? '开启' : '关闭'} MCP，但 Antigravity 重连失败：${res.refreshError}`, 'warn', 5000);
      } else {
        toast(want ? 'AgentHub MCP 已开启。' : 'AgentHub MCP 已关闭。', 'success');
      }
      if (res.needsRestart) {
        toast('插件已停用，但 Antigravity 仍加载旧 MCP；请重启 Antigravity 后生效。', 'warn', 6000);
      }
    } catch (err) {
      toggle.checked = !want;
      const msg = friendlyError(err);
      renderMcp();
      toast(`切换 MCP 失败：${msg}`, 'error', 5000);
    } finally {
      state.mcpBusy = false;
      renderMcp();
      updateMcpControls();
      if (state.data) renderRouteOverview();
    }
  }

  /* ---------------- Codex route actions ---------------- */

  async function handleCodexApply() {
    if (state.codexBusy || !state.codex || !state.codexDraft) return;
    const draft = state.codexDraft;
    if (draft.mode === 'official' && !draft.officialModel) { toast('请选择官方模型。', 'warn'); return; }
    if (draft.mode === 'relay' && (!draft.relayProvider || !draft.relayModel)) { toast('请选择中转供应商和模型。', 'warn'); return; }
    state.codexBusy = true;
    if (state.data) { renderCodexControl(); renderRouteOverview(); }
    try {
      const res = await apiCodexApply({
        mode: draft.mode,
        officialModel: draft.officialModel,
        relayProvider: draft.relayProvider,
        relayModel: draft.relayModel,
      });
      state.codex = res.status;
      state.codexError = null;
      state.codexDraftTouched = false;
      syncCodexDraft(true);
      if (state.data) {
        renderStatus(state.data);
        renderCodexControl();
        renderRouteOverview();
      }
      await alertModal({
        title: 'Codex 路由已应用',
        message: `当前 Codex 模型：\n${res.status.current.model}\n\n类型：${res.status.current.modeLabel}\nAgentHub Codex 执行器：${res.status.agenthub.synced ? '已同步' : '未同步'}\n\n备份：${res.backupDir}\n\n新启动的 Codex / AgentHub 委派会使用新路由；已打开的 Codex 实例需要重启后才会读取新配置。`,
        icon: 'check',
        buttonText: '好的',
      });
    } catch (err) {
      await alertModal({ title: '应用 Codex 路由失败', message: friendlyError(err), icon: 'alert', iconTone: 'danger' });
    } finally {
      state.codexBusy = false;
      if (state.data) {
        renderCodexControl();
        renderRouteOverview();
      }
    }
  }

  /* ---------------- Wiring ---------------- */

  function bindEvents() {
    $('#refreshBtn').addEventListener('click', () => loadState({ spin: true, hint: true }));
    $('#quitBtn').addEventListener('click', handleQuit);
    $('#addRelayBtn').addEventListener('click', openRelayModal);
    $('#saveOfficialBtn').addEventListener('click', () => { if (!state.busy) openSaveModal(); });
    $('#newOfficialBtn').addEventListener('click', handleNewOfficial);
    $('#officialKeepBtn').addEventListener('click', handleOfficialKeep);
    $('#deleteBtn').addEventListener('click', handleDelete);
    $('#backupIndexBtn').addEventListener('click', handleBackupIndex);
    $('#backupFullBtn').addEventListener('click', handleBackupFull);
    $('#openHubBtn').addEventListener('click', handleOpenHub);
    $('#helpBtn').addEventListener('click', openHelpModal);
    $('#routeRefreshBtn').addEventListener('click', () => loadState({ spin: true, hint: true }));
    $('#antModeSeg').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-ant-mode]');
      if (!btn || state.busy || !state.data) return;
      const mode = btn.dataset.antMode;
      const list = (state.data.profiles || []).filter((p) => p.type === mode);
      if (!list.length) {
        toast(mode === 'official' ? '还没有保存的官方账号，先点「保存当前官方账号」。' : '还没有中转配置，先点「添加中转」。', 'warn');
        return;
      }
      const last = state.data.lastProfile && list.find((p) => p.id === state.data.lastProfile);
      state.selectedId = (last || list[0]).id;
      render();
    });
    $('#antProfileSelect').addEventListener('change', (event) => {
      if (state.busy) return;
      state.selectedId = event.target.value || null;
      render();
    });
    $('#codexModeSeg').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-codex-mode]');
      if (!btn || state.codexBusy || !state.codex) return;
      if (!state.codexDraft) syncCodexDraft(true);
      state.codexDraft.mode = btn.dataset.codexMode;
      state.codexDraftTouched = true;
      renderCodexControl();
      renderRouteOverview();
    });
    $('#codexOfficialModel').addEventListener('change', (event) => {
      if (!state.codexDraft) return;
      state.codexDraft.officialModel = event.target.value;
      state.codexDraftTouched = true;
      renderCodexControl();
    });
    $('#codexRelayProvider').addEventListener('change', (event) => {
      if (!state.codexDraft) return;
      const provider = event.target.value;
      state.codexDraft.relayProvider = provider;
      state.codexDraft.relayModel = chooseRelayModel(provider, state.codexDraft.relayModel, state.codexDraft.officialModel);
      state.codexDraftTouched = true;
      renderCodexControl();
    });
    $('#codexRelayModel').addEventListener('change', (event) => {
      if (!state.codexDraft) return;
      state.codexDraft.relayModel = event.target.value;
      state.codexDraftTouched = true;
      renderCodexControl();
    });
    $('#codexApplyBtn').addEventListener('click', handleCodexApply);
    $('#mcpQuick').addEventListener('click', () => {
      const section = $('#mcpSection');
      if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('#mcpRefreshBtn').addEventListener('click', handleMcpRefresh);
    $('#mcpPowerToggle').addEventListener('change', handleMcpPowerToggle);
    $('#mcpSyncBtn').addEventListener('click', handleMcpSync);
    $('#mcpDoctorBtn').addEventListener('click', handleMcpDoctor);
    $('#mcpOpenBtn').addEventListener('click', handleMcpOpen);
    $('#resumeBridgeBtn').addEventListener('click', handleMcpResume);
    $('#switchBtn').addEventListener('click', handleSwitch);
    $('#autoLaunch').addEventListener('change', (event) => {
      state.autoLaunch = Boolean(event.target.checked);
      localStorage.setItem('agenthub.autoLaunch', state.autoLaunch ? '1' : '0');
      updateControls();
    });
    $('#profileGrid').addEventListener('click', (event) => {
      const card = event.target.closest('.profile-card');
      if (!card || state.busy) return;
      state.selectedId = card.dataset.id;
      render();
    });
    $('#bannerStack').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-banner-action]');
      if (!btn) return;
      if (btn.dataset.bannerAction === 'save-official') openSaveModal();
      else if (btn.dataset.bannerAction === 'refresh') loadState({ spin: true, hint: true });
    });
    $('#modalRoot').addEventListener('mousedown', (event) => {
      if (event.target === $('#modalRoot') && state.modal) state.modal.close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.modal) state.modal.close();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !state.busy && !state.loading) loadState({ silent: true });
    });
  }

  function startPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(() => {
      if (document.hidden || state.loading || state.busy || state.modal) return;
      loadState({ silent: true });
    }, 6000);
    // A lightweight heartbeat runs even while the window is hidden/minimized,
    // so state polling is not the only thing keeping the local backend aware
    // that the app window is still open.
    if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = setInterval(() => {
      fetch('/api/ping', { cache: 'no-store' }).catch(() => {});
    }, 20000);
  }

  function init() {
    const auto = $('#autoLaunch');
    if (auto) auto.checked = state.autoLaunch;
    applyIcons(document);
    bindEvents();
    loadState({ spin: true });
    startPolling();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
