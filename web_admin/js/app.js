/**
 * app.js — Phone Backup Server Web Admin & Console Engine.
 * Complete 1:1 parity with desktop_app.py UI and features.
 *
 * IMPORTANT: All dynamic data (paths, captions, device IDs, URLs) is stored in
 * `data-*` attributes and looked up from in-memory arrays. NEVER interpolate
 * raw strings directly into onclick="..." attributes — Windows paths contain
 * backslashes, device names contain apostrophes, captions contain newlines,
 * all of which break HTML attribute parsing and cause silent JS errors.
 */

import { api, getApiKey, setApiKey, clearApiKey } from './api.js';
import { wsConnect, wsDisconnect, wsIsConnected } from './ws.js';
import {
  refreshSystemHealth,
  openPairingQrModal,
  loadBrowserSessions,
  revokeBrowserSession,
  loadCleanupAudit,
  cleanupPrevPage,
  cleanupNextPage,
  openPostCommentsModModal,
  deleteAdminComment,
} from './extensions.js';

// ── Utility Formatting & Helpers ───────────────────────────────────────────────

export function fmtBytes(n) {
  n = Math.max(0, n || 0);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

export function fmtTs(ts) {
  if (!ts) return 'Never';
  const ms = ts > 1e11 ? Number(ts) : Number(ts) * 1000;
  return new Date(ms).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function fmtRel(ts) {
  if (!ts) return 'Never';
  const ms = ts > 1e11 ? Number(ts) : Number(ts) * 1000;
  const secs = Math.floor((Date.now() - ms) / 1000);
  if (secs < 0) return 'Just now';
  if (secs < 60) return 'Just now';
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  if (secs < 86400 * 7) return `${Math.floor(secs / 86400)}d ago`;
  return new Date(ms).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatDuration(secs) {
  if (!secs && secs !== 0) return '—';
  secs = Math.round(secs);
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
}

export function escHtml(str) {
  const d = document.createElement('div');
  d.textContent = str || '';
  return d.innerHTML;
}

export function el(id) { return document.getElementById(id); }
export function qs(sel, ctx = document) { return ctx.querySelector(sel); }
export function qsa(sel, ctx = document) { return [...ctx.querySelectorAll(sel)]; }

window.el = el;
window.fmtBytes = fmtBytes;

// ── Theme Management ───────────────────────────────────────────────────────────

function initTheme() {
  const saved = localStorage.getItem('pb_theme') || 'dark';
  applyTheme(saved);
  window.addEventListener('storage', event => {
    if (event.key === 'pb_theme' && event.newValue) applyTheme(event.newValue);
  });
  window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => {
    if (localStorage.getItem('pb_theme') === 'system') applyTheme('system');
  });
}

const themeIconMarkup = type => type === 'moon'
  ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.2 15.3A8.4 8.4 0 0 1 8.7 3.8 8.5 8.5 0 1 0 20.2 15.3Z"/><path d="M16 3v3m-1.5-1.5h3"/></svg>'
  : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg>';

function applyTheme(theme) {
  const html = document.documentElement;
  const preference = ['light', 'dark', 'system'].includes(theme) ? theme : 'dark';
  const selected = preference === 'system'
    ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : preference;
  html.style.colorScheme = selected;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.content = selected === 'light' ? '#f3f5f8' : '#11151c';
  if (selected === 'light') {
    html.classList.remove('dark');
  } else {
    html.classList.add('dark');
  }
  const label = `Theme: ${preference}. Activate to change theme`;
  ['theme-toggle', 'login-theme-toggle'].forEach((id, index) => {
    const button = el(id);
    if (!button) return;
    const icon = el(index === 0 ? 'theme-icon' : 'login-theme-icon');
    if (icon) icon.innerHTML = themeIconMarkup(selected === 'light' ? 'moon' : 'sun');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(preference === 'light'));
  });
  const loginLabel = el('login-theme-label');
  if (loginLabel) loginLabel.textContent = `${preference === 'system' ? 'System' : selected === 'light' ? 'Dark' : 'Light'} theme`;
  const settingsTheme = el('admin-settings-theme');
  if (settingsTheme) settingsTheme.value = preference;
  localStorage.setItem('pb_theme', preference);
}

initTheme();

window.toggleTheme = function() {
  const current = localStorage.getItem('pb_theme') || 'dark';
  applyTheme(current === 'dark' ? 'light' : current === 'light' ? 'system' : 'dark');
};

// ── Uptime & Status Timer ──────────────────────────────────────────────────────

let _serverStartTime = Date.now() / 1000;
let _uptimeInterval = null;

function startUptimeTicker() {
  clearInterval(_uptimeInterval);
  _uptimeInterval = setInterval(() => {
    const elapsed = Math.floor(Date.now() / 1000 - _serverStartTime);
    const hrs = String(Math.floor(elapsed / 3600)).padStart(2, '0');
    const mins = String(Math.floor((elapsed % 3600) / 60)).padStart(2, '0');
    const secs = String(elapsed % 60).padStart(2, '0');
    const upEl = el('uptime-display');
    if (upEl) upEl.textContent = `Uptime: ${hrs}:${mins}:${secs}`;
    const topbarUptime = el('topbar-uptime');
    if (topbarUptime) topbarUptime.textContent = `Uptime · ${hrs}:${mins}:${secs}`;
  }, 1000);
}

function updateStatusBar(online, host = '0.0.0.0', port = 8000) {
  const dot = el('status-dot');
  const lbl = el('status-label');
  const ep = el('sidebar-endpoint');
  const dashStatus = el('dash-status-pill');
  const topbarDot = el('topbar-live-dot');
  const topbarState = el('topbar-server-state');
  const proto = location.protocol;
  const hostName = location.hostname || '127.0.0.1';
  const displayPort = port || location.port || 8000;
  const url = `${proto}//${hostName}:${displayPort}`;

  if (ep) ep.textContent = url;
  window._primaryServerUrl = url;

  if (online) {
    if (dot) dot.className = 'w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse';
    if (lbl) lbl.textContent = 'Server Online';
    if (dashStatus) {
      dashStatus.className = 'status-pill text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 font-semibold';
      dashStatus.textContent = 'Running';
    }
    if (topbarDot) topbarDot.classList.remove('offline');
    if (topbarState) topbarState.textContent = 'Live server';
  } else {
    if (dot) dot.className = 'w-2.5 h-2.5 rounded-full bg-red-400';
    if (lbl) lbl.textContent = 'Server Offline';
    if (dashStatus) {
      dashStatus.className = 'status-pill status-offline text-[10px] px-2 py-0.5 rounded-full bg-red-500/20 text-red-400 font-semibold';
      dashStatus.textContent = 'Offline';
    }
    if (topbarDot) topbarDot.classList.add('offline');
    if (topbarState) topbarState.textContent = 'Server offline';
  }
}

function updateWsBadge(connected) {
  const badge = el('ws-badge');
  if (!badge) return;
  badge.textContent = connected ? 'Live ●' : 'Offline ○';
  badge.className = connected
    ? 'text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 font-mono'
    : 'text-[10px] px-1.5 py-0.5 rounded-full bg-zinc-700 text-zinc-400 font-mono';
}

window.copyServerUrl = function() {
  const url = window._primaryServerUrl || location.origin;
  navigator.clipboard.writeText(url).then(() => {
    showToast(`Copied ${url} to clipboard!`);
  }).catch(() => {
    showToast(`Server URL: ${url}`);
  });
};

window.restartServer = async function() {
  try {
    await api.post('/api/admin/server/restart');
    showToast('Server configuration reloaded.');
    loadDashboard();
  } catch (e) {
    showToast(e.message, 'error');
  }
};

// ── Tab Management ──────────────────────────────────────────────────────────────

const TABS = ['dashboard', 'devices', 'post_to_devices', 'posts', 'all_posts', 'shared_folders', 'settings', 'logs', 'history', 'sessions', 'cleanup_audit'];
let _currentTab = null;

export function showTab(tabId) {
  if (!TABS.includes(tabId)) tabId = 'dashboard';
  _currentTab = tabId;
  const pageTitle = el('app-page-title');
  if (pageTitle) pageTitle.textContent = ({
    dashboard: 'Dashboard', devices: 'Devices', post_to_devices: 'Post to Devices',
    posts: 'Server Posts', all_posts: 'All Posts', shared_folders: 'Shared Folders',
    settings: 'Settings', logs: 'Live Logs', history: 'Sync History',
    sessions: 'Browser Sessions', cleanup_audit: 'Cleanup Audit',
  })[tabId];

  // Update nav pills
  qsa('[data-tab]').forEach(btn => {
    const active = btn.dataset.tab === tabId;
    btn.classList.toggle('tab-active', active);
  });

  // Show/hide panels
  qsa('[data-panel]').forEach(panel => {
    panel.classList.toggle('hidden', panel.dataset.panel !== tabId);
  });

  // Load active tab data
  loadTab(tabId);
  location.hash = tabId;
  closeMobileSidebar();
}
window.showTab = showTab;

const ADMIN_COMMAND_PAGES = TABS.map(id => ({ id, label: ({
  dashboard: 'Dashboard', devices: 'Devices', post_to_devices: 'Post to Devices',
  posts: 'Server Posts', all_posts: 'All Posts', shared_folders: 'Shared Folders',
  settings: 'Settings', logs: 'Live Logs', history: 'Sync History',
  sessions: 'Browser Sessions', cleanup_audit: 'Cleanup Audit',
})[id], group: ['dashboard', 'devices'].includes(id) ? 'Overview' : ['post_to_devices', 'posts', 'all_posts', 'shared_folders'].includes(id) ? 'Sharing & moderation' : 'System' }));
let _adminCommandIndex = 0;
let _adminCommandReturnFocus = null;

function renderAdminCommandResults() {
  const host = el('admin-command-results');
  if (!host) return;
  const query = (el('admin-command-search')?.value || '').trim().toLocaleLowerCase();
  const results = ADMIN_COMMAND_PAGES.filter(item => `${item.label} ${item.group}`.toLocaleLowerCase().includes(query));
  _adminCommandIndex = Math.min(_adminCommandIndex, Math.max(0, results.length - 1));
  host.innerHTML = results.length ? results.map((item, index) => `
    <button type="button" class="admin-command-option ${index === _adminCommandIndex ? 'is-active' : ''}" role="option" aria-selected="${index === _adminCommandIndex}" data-admin-command-tab="${item.id}">
      <span class="admin-command-option-icon" aria-hidden="true">${item.label.slice(0, 1)}</span>
      <span>${item.label}</span><small>${item.group}</small><kbd>↵</kbd>
    </button>`).join('') : '<p class="admin-command-empty">No matching admin pages.</p>';
}

function openAdminCommandPalette() {
  const palette = el('admin-command-palette');
  if (!palette || !_authenticated) return;
  _adminCommandReturnFocus = document.activeElement;
  el('app-shell')?.setAttribute('inert', '');
  palette.classList.remove('hidden');
  el('admin-command-search').value = '';
  _adminCommandIndex = 0;
  renderAdminCommandResults();
  el('admin-command-search').focus();
}

function closeAdminCommandPalette() {
  const palette = el('admin-command-palette');
  if (!palette || palette.classList.contains('hidden')) return;
  palette.classList.add('hidden');
  el('app-shell')?.removeAttribute('inert');
  if (_adminCommandReturnFocus?.isConnected) _adminCommandReturnFocus.focus();
}

function activateAdminCommand(index = _adminCommandIndex) {
  const query = (el('admin-command-search')?.value || '').trim().toLocaleLowerCase();
  const results = ADMIN_COMMAND_PAGES.filter(item => `${item.label} ${item.group}`.toLocaleLowerCase().includes(query));
  const selected = results[index];
  if (!selected) return;
  closeAdminCommandPalette();
  showTab(selected.id);
}

function closeMobileSidebar() {
  const shell = el('app-shell');
  const menuButton = el('mobile-menu-btn');
  if (!shell) return;
  shell.classList.remove('sidebar-open');
  menuButton?.setAttribute('aria-expanded', 'false');
}

function loadTab(tabId) {
  switch (tabId) {
    case 'dashboard':       loadDashboard();       break;
    case 'devices':         loadDevices();         break;
    case 'post_to_devices': loadPostForm();        break;
    case 'posts':           loadPosts();           break;
    case 'all_posts':       loadAllPosts();        break;
    case 'shared_folders':  loadSharedFolders();   break;
    case 'settings':        loadSettings();        break;
    case 'logs':            loadLogs();            break;
    case 'history':         loadHistory();         break;
    case 'sessions':        loadBrowserSessions(); break;
    case 'cleanup_audit':   populateCleanupDeviceFilter().then(() => loadCleanupAudit(true)); break;
  }
}

// ── Authentication ──────────────────────────────────────────────────────────────

let _authenticated = false;

async function tryLogin(key) {
  setApiKey(key);
  try {
    const res = await api.get('/api/admin/status');
    _authenticated = true;
    _serverStartTime = Date.now() / 1000 - (res.uptime_seconds || 0);
    startUptimeTicker();

    el('login-modal').classList.add('hidden');
    el('app-shell').classList.remove('hidden');

    wsConnect();
    initWebSocketListeners();
    initPendingConnectionPoller();

    const initialTab = location.hash.slice(1) || 'dashboard';
    showTab(initialTab);
    return true;
  } catch (e) {
    clearApiKey();
    _authenticated = false;
    el('login-error').textContent = e.status === 403 || e.status === 401
      ? 'Invalid API key. Please check your credentials.'
      : `Connection error: ${e.message}`;
    return false;
  }
}

export function logout() {
  wsDisconnect();
  clearApiKey();
  _authenticated = false;
  el('app-shell').classList.add('hidden');
  el('login-modal').classList.remove('hidden');
  el('login-key-input').value = '';
  el('login-error').textContent = '';
}
window.logout = logout;

// ── 1. DASHBOARD ────────────────────────────────────────────────────────────────

let _dashInterval = null;
let _recentActivities = [];

async function loadDashboard() {
  clearInterval(_dashInterval);
  await refreshDashboard();
  _dashInterval = setInterval(refreshDashboard, 15000);
}
window.loadDashboard = loadDashboard;

async function refreshDashboard() {
  if (_currentTab !== 'dashboard') { clearInterval(_dashInterval); return; }
  try {
    const [statusRes, devRes] = await Promise.all([
      api.get('/api/admin/status'),
      api.get('/api/admin/devices'),
    ]);

    try {
      const logRes = await api.get('/api/logs');
      mergeRecentActivities(logRes.logs || []);
    } catch (_) {}

    updateStatusBar(statusRes.status === 'online', statusRes.host, statusRes.port);
    renderDashboard(statusRes, devRes.devices || []);
    refreshSystemHealth();
  } catch (e) {
    updateStatusBar(false);
  }
}

function makeRecentActivity(entry) {
  const level = detectLogLevel(entry.message || '');
  return {
    time: Number(entry.time || Date.now() / 1000),
    badge: level.toUpperCase(),
    badgeClass: level === 'error' ? 'bg-red-500/20 text-red-400' : level === 'warn' ? 'bg-amber-500/20 text-amber-400' : 'bg-emerald-500/20 text-emerald-400',
    text: entry.message || '',
  };
}

function mergeRecentActivities(entries) {
  const merged = new Map();
  [..._recentActivities, ...entries.map(makeRecentActivity)].forEach(item => {
    merged.set(`${item.time}:${item.text}`, item);
  });
  _recentActivities = [...merged.values()].sort((a, b) => b.time - a.time).slice(0, 30);
}

function renderDashboard(status, devices) {
  el('dash-version').textContent = `v${status.server_version || '2.1.0'}`;
  el('dash-hostport').textContent = `${status.host || '0.0.0.0'}:${status.port || 8000}`;
  el('dash-device-count').textContent = devices.length;
  el('dash-active-count').textContent = `${status.active_devices || 0} active now`;

  el('dash-storage-total').textContent = status.total_storage_formatted || fmtBytes(status.total_storage_bytes || 0);
  el('dash-files-total').textContent = `${(status.total_files || 0).toLocaleString()} files backed up`;

  const bRoot = status.backup_root || '—';
  window._currentBackupRoot = status.backup_root || '';
  el('dash-backup-root').textContent = bRoot;
  el('dash-backup-root').title = bRoot;

  const envBadge = el('dash-env-badge');
  if (envBadge) {
    const env = status.environment || {};
    const dbLabel = (env.database_backend || 'sqlite').toUpperCase();
    const parts = [dbLabel];
    if (env.docker) parts.push('Docker');
    if (env.redis) parts.push('Redis');
    if (env.nginx_accel) parts.push('Nginx X-Accel');
    envBadge.textContent = parts.join(' · ');
  }
  const exploreBtn = el('dash-backup-explore-btn');
  if (exploreBtn) {
    exploreBtn.classList.toggle('hidden', Boolean(status.environment?.docker));
  }

  // Render IP Chips — use data-url attribute instead of inline onclick string
  const ipContainer = el('dash-ip-chips');
  if (ipContainer) {
    const ips = status.all_ips || [];
    const port = status.discovery_port || status.port || 8000;
    const proto = location.protocol;
    if (!ips.length) {
      ipContainer.innerHTML = '<span class="text-xs text-zinc-500">No external IP addresses detected.</span>';
    } else {
      ipContainer.innerHTML = ips.map(ip => {
        const fullUrl = `${proto}//${ip}:${port}`;
        return `
        <div class="chip cursor-pointer" data-action="copy-url" data-url="${escHtml(fullUrl)}" title="Click to copy URL">
          <span>🌐</span>
          <span class="font-mono font-medium">${escHtml(ip)}:${port}</span>
          <span class="text-[10px] text-zinc-400">📋</span>
        </div>`;
      }).join('');
    }

    const ts = status.tailscale;
    if (ts && (ts.available || (ts.ips && ts.ips.length) || ts.dns_name)) {
      const rawTarget = (ts.dns_name || (ts.ips && ts.ips[0]) || '').trim();
      if (rawTarget) {
        // Bracket bare IPv6 so copy-URL stays a valid absolute URL.
        const colonCount = (rawTarget.match(/:/g) || []).length;
        const tsTarget = (rawTarget.startsWith('[') || colonCount < 2)
          ? rawTarget
          : `[${rawTarget}]`;
        const tsUrl = `${proto}//${tsTarget}:${port}`;
        ipContainer.insertAdjacentHTML('beforeend', `
          <div class="chip border-blue-500/40 bg-blue-500/10 text-blue-300 cursor-pointer" data-action="copy-url" data-url="${escHtml(tsUrl)}" title="Tailscale MagicDNS / IP">
            <span>🔒 Tailscale:</span>
            <span class="font-mono">${escHtml(tsTarget)}:${port}</span>
          </div>`);
      }
    }
  }

  // Recent Devices List
  const listEl = el('dash-device-list');
  if (listEl) {
    if (!devices.length) {
      listEl.innerHTML = '<div class="text-xs text-zinc-500 py-6 text-center">No paired devices. Connect a phone from the mobile app.</div>';
    } else {
      listEl.innerHTML = devices.slice(0, 6).map(d => {
        const name = escHtml(d.display_name || d.device_name || 'Device');
        const model = escHtml(d.device_model || '');
        const ip = escHtml(d.device_ip || '');
        const lastSeen = d.is_online ? '<span class="text-emerald-400 font-medium">Online now</span>' : fmtRel(d.last_seen);
        return `
        <div class="flex items-center justify-between p-2.5 rounded-xl bg-zinc-800/60 hover:bg-zinc-800 transition">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-8 h-8 rounded-lg bg-blue-500/20 text-blue-400 flex items-center justify-center text-xs font-bold shrink-0">📱</div>
            <div class="min-w-0">
              <div class="text-xs font-semibold text-zinc-200 truncate">${name}</div>
              <div class="text-[11px] text-zinc-500 truncate">${model}${model && ip ? ' · ' : ''}${ip}</div>
            </div>
          </div>
          <div class="text-right shrink-0">
            <div class="text-[11px]">${lastSeen}</div>
            <div class="text-[10px] text-zinc-500">${(d.total_files || 0).toLocaleString()} files · ${d.formatted_size}</div>
          </div>
        </div>`;
      }).join('');
    }
  }

  renderDashboardActivities();
}

function renderDashboardActivities() {
  const actEl = el('dash-activity-list');
  if (!actEl) return;
  if (!_recentActivities.length) {
    actEl.innerHTML = '<div class="text-xs text-zinc-500 py-6 text-center">Server idle. Waiting for device backups or share events.</div>';
    return;
  }
  actEl.innerHTML = _recentActivities.slice(0, 8).map(a => `
    <div class="flex items-center gap-2.5 text-xs py-1.5 px-2 rounded-lg bg-zinc-800/40">
      <span class="text-zinc-500 font-mono text-[11px] shrink-0">${new Date(a.time * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true })}</span>
      <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold ${a.badgeClass}">${a.badge}</span>
      <span class="text-zinc-300 truncate">${escHtml(a.text)}</span>
    </div>
  `).join('');
}

// ── 2. DEVICES ──────────────────────────────────────────────────────────────────

let _devices = [];

async function loadDevices() {
  const con = el('devices-content');
  if (con) con.innerHTML = loadingSpinner();
  try {
    const res = await api.get('/api/admin/devices');
    _devices = res.devices || [];
    renderDevices(_devices);
  } catch (e) {
    if (con) con.innerHTML = errorBanner(e.message);
  }
}
window.loadDevices = loadDevices;

function renderDevices(devices) {
  const q = (el('devices-search')?.value || '').trim().toLowerCase();
  const filtered = q
    ? devices.filter(d =>
        (d.display_name || d.device_name || '').toLowerCase().includes(q) ||
        (d.device_model || '').toLowerCase().includes(q) ||
        (d.device_ip || '').toLowerCase().includes(q))
    : devices;

  const countBadge = el('devices-count-badge');
  if (countBadge) countBadge.textContent = `${filtered.length} device${filtered.length !== 1 ? 's' : ''}`;

  const con = el('devices-content');
  if (!con) return;

  if (!filtered.length) {
    con.innerHTML = emptyState('No devices found', q ? 'Try a different search query.' : 'Connect a mobile device from the app to begin backing up files.');
    return;
  }

  const totalPoolBytes = devices.reduce((sum, item) => sum + Number(item.total_size || 0), 0);

  // Use data-device-id attribute — NO dynamic data inside onclick strings
  con.innerHTML = filtered.map(d => {
    const name = escHtml(d.display_name || d.device_name || 'Unknown Device');
    const model = escHtml(d.device_model || 'Mobile Device');
    const ip = escHtml(d.device_ip || '—');
    const did = escHtml(d.device_id);
    const isOnline = d.is_online;
    const onlineBadge = isOnline
      ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-400">Online now</span>'
      : `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-zinc-800 text-zinc-400">${fmtRel(d.last_seen)}</span>`;

    const files = (d.total_files || 0).toLocaleString();
    const rawBytes = Number(d.total_size || 0);
    const storage = d.formatted_size || fmtBytes(rawBytes);
    const sharePct = totalPoolBytes > 0 ? Math.max(2, Math.round((rawBytes / totalPoolBytes) * 100)) : 0;

    return `
    <div class="card flex flex-col justify-between group" data-device-id="${did}">
      <div>
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-11 h-11 rounded-2xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400 shrink-0 shadow-sm">
              <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg>
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="font-bold text-sm text-zinc-100 truncate">${name}</span>
                <button data-action="rename-device" data-device-id="${did}" title="Edit username" class="text-zinc-400 hover:text-blue-400 text-xs px-1 rounded transition">✎</button>
              </div>
              <div class="text-xs text-zinc-400 mt-0.5 truncate">${model} · <span class="font-mono">${ip}</span></div>
            </div>
          </div>
          <div>${onlineBadge}</div>
        </div>

        <div class="mt-4 pt-3 border-t border-zinc-800 grid grid-cols-3 gap-2 text-center text-xs">
          <div class="bg-zinc-900/60 p-2 rounded-xl border border-zinc-800/60">
            <div class="font-bold text-zinc-100 text-sm">${files}</div>
            <div class="text-[10px] text-zinc-500 uppercase font-semibold mt-0.5">Files</div>
          </div>
          <div class="bg-zinc-900/60 p-2 rounded-xl border border-zinc-800/60">
            <div class="font-bold text-emerald-400 text-sm">${storage}</div>
            <div class="text-[10px] text-zinc-500 uppercase font-semibold mt-0.5">Storage</div>
          </div>
          <div class="bg-zinc-900/60 p-2 rounded-xl border border-zinc-800/60">
            <div class="font-bold text-zinc-200 text-sm">${fmtRel(d.last_seen)}</div>
            <div class="text-[10px] text-zinc-500 uppercase font-semibold mt-0.5">Last Seen</div>
          </div>
        </div>
        ${totalPoolBytes > 0 ? `
        <div class="mt-2.5 space-y-1">
          <div class="flex justify-between text-[10px] text-zinc-500">
            <span>Pool Share</span>
            <span class="font-mono">${sharePct}%</span>
          </div>
          <div class="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
            <div class="h-full bg-blue-500/80 rounded-full" style="width:${sharePct}%"></div>
          </div>
        </div>` : ''}
      </div>

      <div class="mt-4 pt-3 border-t border-zinc-800/60 flex items-center justify-between gap-1.5 flex-wrap">
        <div class="flex gap-1.5">
          <button data-action="browse-device-files" data-device-id="${did}" class="btn-secondary text-xs py-1.5 px-2.5">
            🔍 Browse Files
          </button>
          <button data-action="open-backup-folder" data-device-id="${did}" class="btn-secondary text-xs py-1.5 px-2.5" title="Explore backup folder on server">
            📁 Backup Folder
          </button>
          <button data-action="post-to-device" data-device-id="${did}" class="btn-secondary text-xs py-1.5 px-2.5 text-blue-400 hover:text-blue-300" title="Compose direct post to this device">
            ✉️ Send Post
          </button>
        </div>
        <button data-action="revoke-device" data-device-id="${did}" class="btn-danger text-xs py-1.5 px-2.5">
          Revoke
        </button>
      </div>
    </div>`;
  }).join('');
}

// Devices event delegation — handles all device card button clicks safely
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const deviceId = btn.dataset.deviceId;

  switch (action) {
    case 'copy-url':
      navigator.clipboard.writeText(btn.dataset.url || '').then(() => showToast(`Copied ${btn.dataset.url}`));
      break;
    case 'rename-device':
      openRenameDevice(deviceId);
      break;
    case 'browse-device-files':
      openDeviceFilesModal(deviceId);
      break;
    case 'open-backup-folder': {
      const d = _devices.find(x => x.device_id === deviceId);
      openExplorerAt(d ? (d.backup_folder || window._currentBackupRoot || '') : '');
      break;
    }
    case 'post-to-device':
      window._preselectedPostDeviceId = deviceId;
      showTab('post_to_devices');
      break;
    case 'revoke-device': {
      const d = _devices.find(x => x.device_id === deviceId);
      confirmRevokeDevice(deviceId, d ? (d.display_name || d.device_name || deviceId) : deviceId);
      break;
    }
    case 'open-shared-folder': {
      const sf = _sharedFolders.find(x => x.id === btn.dataset.folderId);
      openExplorerAt(sf ? sf.path || '' : '');
      break;
    }
    case 'manage-shared-folder-access':
      openManageSharedFolderAccess(btn.dataset.folderId);
      break;
    case 'remove-shared-folder': {
      const sf2 = _sharedFolders.find(x => x.id === btn.dataset.folderId);
      confirmRemoveSharedFolder(btn.dataset.folderId, sf2 ? (sf2.label || sf2.path || '') : '');
      break;
    }
    case 'edit-caption': {
      const gid = btn.dataset.groupId;
      const post = _postsData.find(p => p.group_id === gid);
      openEditCaptionModal(gid, post ? (post.caption || '') : '');
      break;
    }
    case 'edit-post-files':
      openEditFilesModal(btn.dataset.groupId);
      break;
    case 'manage-post-access':
      openManageAccessModal(btn.dataset.groupId);
      break;
    case 'delete-post':
      confirmDeletePost(btn.dataset.groupId);
      break;
    case 'delete-any-post':
      confirmDeleteAnyPost(btn.dataset.groupId);
      break;
    case 'bulk-delete-posts':
      confirmBulkDeleteDesktopPosts();
      break;
    case 'bulk-delete-any-posts':
      confirmBulkDeleteAnyPosts();
      break;
    case 'bulk-remove-shared':
      confirmBulkRemoveSharedFolders();
      break;
    case 'preview-media': {
      const url = btn.dataset.url;
      const cat = btn.dataset.cat || 'photos';
      if (btn.dataset.galleryIndex !== undefined && _currentGalleryItems.length) {
        _activePreviewList = _currentGalleryItems;
        _activePreviewIndex = Number(btn.dataset.galleryIndex);
      } else if (btn.dataset.previewIndex !== undefined && btn.dataset.groupId) {
        const postKind = btn.dataset.postKind || 'server';
        const list = postKind === 'all' ? _allPostsData : _postsData;
        const post = list.find(p => p.group_id === btn.dataset.groupId);
        if (post && post.items && post.items.length) {
          _activePreviewList = post.items;
          _activePreviewIndex = Number(btn.dataset.previewIndex);
        } else {
          _activePreviewList = [];
          _activePreviewIndex = -1;
        }
      } else {
        _activePreviewList = [];
        _activePreviewIndex = -1;
      }
      openMediaPreviewUrl(url, cat, false);
      updateMediaModalNavUi();
      break;
    }
    case 'gallery-prev':
      galleryNavigatePost(-1);
      break;
    case 'gallery-next':
      galleryNavigatePost(1);
      break;
    case 'media-prev':
      navigateMediaPreview(-1);
      break;
    case 'media-next':
      navigateMediaPreview(1);
      break;
    case 'show-post-files':
      openPostFilesGrid(btn.dataset.groupId, btn.dataset.postKind || 'server');
      break;
    case 'copy-file-path':
      navigator.clipboard.writeText(btn.dataset.path || '').then(() => showToast('Path copied to clipboard!'));
      break;
    case 'fs-navigate':
      fsNavigateTo(btn.dataset.path);
      break;
    case 'fs-select-folder':
      fsSelectFolder(btn.dataset.path);
      break;
    case 'fs-toggle-file':
      fsToggleFileSelection(btn.dataset.path, btn.dataset.name, parseInt(btn.dataset.size || '0', 10), parseInt(btn.dataset.mtime || '0', 10));
      break;
    case 'fs-add-folder-files':
      fsAddFolderFilesToSelection(btn.dataset.path);
      break;
    case 'move-post-file':
      movePostFile(Number(btn.dataset.index), Number(btn.dataset.dir));
      break;
    case 'remove-post-file':
      removePostFile(Number(btn.dataset.index));
      break;
    case 'move-edit-post-item':
      moveEditPostItem(Number(btn.dataset.index), Number(btn.dataset.dir));
      break;
    case 'remove-edit-post-item':
      removeEditPostItem(Number(btn.dataset.index));
      break;
    case 'open-pairing-qr':
      openPairingQrModal(btn.dataset.url || '');
      break;
    case 'clean-upload-chunks':
      api.post('/api/admin/cache/chunks/clear').then(res => {
        showToast(`Cleaned ${res.files || 0} stale chunk file(s) (${res.formatted_bytes || '0 B'})`);
        refreshSystemHealth();
      }).catch(err => showToast(err.message, 'error'));
      break;
    case 'refresh-sessions':
      loadBrowserSessions();
      break;
    case 'revoke-web-session':
      revokeBrowserSession(btn.dataset.deviceId, btn.dataset.sessionId);
      break;
    case 'refresh-cleanup-audit':
      loadCleanupAudit(true);
      break;
    case 'cleanup-prev':
      cleanupPrevPage();
      break;
    case 'cleanup-next':
      cleanupNextPage();
      break;
    case 'moderate-post-comments':
      openPostCommentsModModal(btn.dataset.groupId);
      break;
    case 'admin-delete-comment':
      deleteAdminComment(btn.dataset.commentId, btn.dataset.groupId);
      break;
  }
});

document.addEventListener('change', e => {
  const input = e.target.closest('[data-action]');
  if (!input) return;
  const action = input.dataset.action;

  if (action === 'select-post-item') {
    input.checked ? _selectedPostGroups.add(input.dataset.groupId) : _selectedPostGroups.delete(input.dataset.groupId);
    updatePostSelectionUi();
  } else if (action === 'select-post-page') {
    _postsData.forEach(post => input.checked
      ? _selectedPostGroups.add(post.group_id)
      : _selectedPostGroups.delete(post.group_id));
    qsa('[data-action="select-post-item"]').forEach(box => { box.checked = input.checked; });
    updatePostSelectionUi();
  } else if (action === 'select-any-post') {
    input.checked ? _selectedAnyPostGroups.add(input.dataset.groupId) : _selectedAnyPostGroups.delete(input.dataset.groupId);
    updateAllPostSelectionUi();
  } else if (action === 'select-all-posts-page') {
    _allPostsData.forEach(post => input.checked
      ? _selectedAnyPostGroups.add(post.group_id)
      : _selectedAnyPostGroups.delete(post.group_id));
    qsa('[data-action="select-any-post"]').forEach(box => { box.checked = input.checked; });
    updateAllPostSelectionUi();
  } else if (action === 'select-shared-item') {
    input.checked ? _selectedSharedFolders.add(input.dataset.folderId) : _selectedSharedFolders.delete(input.dataset.folderId);
    updateSharedSelectionUi();
  } else if (action === 'select-shared-page') {
    _sharedFolders.forEach(folder => input.checked
      ? _selectedSharedFolders.add(folder.id)
      : _selectedSharedFolders.delete(folder.id));
    qsa('[data-action="select-shared-item"]').forEach(box => { box.checked = input.checked; });
    updateSharedSelectionUi();
  }
});

function openRenameDevice(deviceId) {
  const d = _devices.find(x => x.device_id === deviceId);
  if (!d) return;
  openModal('rename-modal');
  el('rename-modal-title').textContent = `Rename: ${d.display_name || d.device_name}`;
  el('rename-input').value = d.username || d.device_name || '';
  el('rename-save-btn').onclick = async () => {
    const newName = el('rename-input').value.trim();
    try {
      await api.post(`/api/admin/devices/${deviceId}/username`, { username: newName });
      closeModal('rename-modal');
      loadDevices();
      showToast('Device username updated.');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
}
window.openRenameDevice = openRenameDevice;

function confirmRevokeDevice(deviceId, displayName) {
  openModal('confirm-modal');
  el('confirm-modal-title').textContent = 'Revoke Device Access';
  el('confirm-modal-body').textContent = `Are you sure you want to remove "${displayName}" and revoke its pairing credentials? Backed up files on disk remain safe.`;
  el('confirm-ok-btn').className = 'btn-danger';
  el('confirm-ok-btn').textContent = 'Revoke Access';
  el('confirm-ok-btn').onclick = async () => {
    try {
      await api.delete(`/api/admin/devices/${deviceId}`);
      closeModal('confirm-modal');
      loadDevices();
      showToast(`Device ${displayName} revoked.`);
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
}
window.confirmRevokeDevice = confirmRevokeDevice;

// ── 3. DEVICE BACKUP FILES EXPLORER MODAL ───────────────────────────────────────

let _currentModalDeviceId = null;
let _currentDeviceFiles = [];

async function openDeviceFilesModal(deviceId) {
  _currentModalDeviceId = deviceId;
  const d = _devices.find(x => x.device_id === deviceId) || { display_name: deviceId, backup_folder: '' };

  openModal('device-files-modal');
  el('device-files-modal-title').textContent = `Backup Files · ${d.display_name || d.device_name}`;
  el('device-files-modal-subtitle').textContent = `Search and explore backed up files for this device.`;

  el('device-files-open-folder-btn').onclick = () => {
    openExplorerAt(d.backup_folder || window._currentBackupRoot || '');
  };

  el('device-files-search').value = '';
  el('device-files-cat').value = 'all';

  await fetchDeviceFiles(deviceId, '', 'all');
}
window.openDeviceFilesModal = openDeviceFilesModal;

async function fetchDeviceFiles(deviceId, q = '', cat = 'all') {
  const listEl = el('device-files-list');
  const statusEl = el('device-files-status');
  if (statusEl) statusEl.textContent = 'Searching records…';
  if (listEl) listEl.innerHTML = loadingSpinner();

  try {
    const res = await api.get(`/api/admin/devices/${deviceId}/files`, { q, category: cat, limit: 300 });
    _currentDeviceFiles = res.files || [];
    if (statusEl) statusEl.textContent = `Found ${_currentDeviceFiles.length} item(s)`;
    el('device-files-summary').textContent = `${res.total || _currentDeviceFiles.length} total files`;
    renderDeviceFiles();
  } catch (e) {
    if (listEl) listEl.innerHTML = errorBanner(e.message);
    if (statusEl) statusEl.textContent = 'Error loading files.';
  }
}

window.renderDeviceFiles = function() {
  const listEl = el('device-files-list');
  if (!listEl) return;

  if (!_currentDeviceFiles.length) {
    listEl.innerHTML = emptyState('No backup files found', 'No files matched your search filters.');
    return;
  }

  // Use data-* attributes — paths may contain backslashes, single quotes, etc.
  listEl.innerHTML = `
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
      ${_currentDeviceFiles.map((f, idx) => {
        const name = escHtml(f.name);
        const relPath = escHtml(f.path);
        const size = f.formatted_size;
        const date = fmtTs(f.modified_time);
        const cat = f.category || 'file';
        const icon = cat === 'photos' ? '🖼️' : cat === 'videos' ? '🎥' : cat === 'audio' ? '🎵' : '📄';
        const canPreview = cat === 'photos' || cat === 'videos';

        return `
        <div class="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800 hover:border-zinc-700 transition flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-10 h-10 rounded-lg bg-zinc-800 overflow-hidden flex items-center justify-center text-lg shrink-0">
              ${f.thumbnail_url && canPreview
                ? `<img src="${escHtml(f.thumbnail_url)}" class="w-full h-full object-cover" onerror="this.parentElement.textContent='${icon}'">`
                : icon}
            </div>
            <div class="min-w-0">
              <div class="text-xs font-semibold text-zinc-100 truncate" title="${name}">${name}</div>
              <div class="text-[10px] text-zinc-500 truncate" title="${relPath}">${relPath}</div>
              <div class="text-[10px] text-zinc-400 mt-0.5">${size} · ${date}</div>
            </div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button data-action="copy-file-path" data-path="${escHtml(f.path)}" title="Copy Path" class="btn-secondary text-[11px] py-1 px-2">
              📋
            </button>
            ${canPreview ? `
            <button data-action="preview-media" data-url="${escHtml(f.preview_url || f.download_url)}" data-cat="${cat}" title="Preview Media" class="btn-secondary text-[11px] py-1 px-2">
              👁️
            </button>` : ''}
            <a href="${escHtml(f.download_url)}" download="${name}" title="Download File" class="btn-secondary text-[11px] py-1 px-2">
              ⬇
            </a>
          </div>
        </div>`;
      }).join('')}
    </div>`;
};

// ── 4. POST TO DEVICES ──────────────────────────────────────────────────────────

let _postSelectedFiles = [];
let _postDevices = [];

async function loadPostForm() {
  try {
    const res = await api.get('/api/admin/devices');
    _postDevices = (res.devices || []).filter(d => d.device_id !== 'desktop-server');
    renderPostDeviceSelector();
  } catch (e) {
    el('post-devices-list').innerHTML = errorBanner(e.message);
  }
}

function renderPostDeviceSelector() {
  const con = el('post-devices-list');
  if (!con) return;

  const preselected = window._preselectedPostDeviceId;
  window._preselectedPostDeviceId = null;

  con.innerHTML = `
    <label class="flex items-center gap-2 cursor-pointer p-2 rounded-lg hover:bg-zinc-800/60 transition bg-zinc-900/50 border border-zinc-800/80 mb-1">
      <input type="checkbox" id="post-chk-all-devices" class="rounded" onchange="toggleAllPostDevices(this)">
      <span class="text-xs font-bold text-zinc-100">All Paired Devices</span>
      <span class="text-[11px] text-zinc-500 ml-auto">${_postDevices.length} devices</span>
    </label>
    <div class="space-y-1">
      ${_postDevices.map(d => {
        const did = escHtml(d.device_id);
        const name = escHtml(d.display_name || d.device_name);
        const model = escHtml(d.device_model || '');
        const checked = preselected === d.device_id ? 'checked' : '';
        return `
        <label class="flex items-center gap-2.5 cursor-pointer px-2.5 py-1.5 rounded-lg hover:bg-zinc-800/40 transition">
          <input type="checkbox" class="rounded post-device-chk" value="${did}" ${checked} onchange="updatePostTargetsSummary()">
          <span class="text-xs text-zinc-200">${name}</span>
          <span class="text-[11px] text-zinc-500 ml-auto">${model}</span>
        </label>`;
      }).join('')}
    </div>`;

  updatePostTargetsSummary();
}

window.toggleAllPostDevices = function(cb) {
  qsa('.post-device-chk').forEach(c => c.checked = cb.checked);
  updatePostTargetsSummary();
};

window.updatePostTargetsSummary = function() {
  const totalChecked = qsa('.post-device-chk:checked').length;
  const isAll = el('post-chk-all-devices')?.checked;
  const summaryEl = el('post-targets-summary');
  if (summaryEl) {
    summaryEl.textContent = isAll ? 'All devices selected' : `${totalChecked} device${totalChecked !== 1 ? 's' : ''} selected`;
  }
};

function initDropZone() {
  const zone = el('drop-zone');
  const input = el('post-file-input');
  if (!zone || !input) return;

  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('border-blue-500', 'bg-blue-500/5'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('border-blue-500', 'bg-blue-500/5'));
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.classList.remove('border-blue-500', 'bg-blue-500/5');
    if (e.dataTransfer.files.length) handlePostFiles([...e.dataTransfer.files]);
  });
  input.addEventListener('change', e => {
    if (e.target.files.length) handlePostFiles([...e.target.files]);
    input.value = '';
  });
}

function handlePostFiles(files) {
  _postSelectedFiles = [..._postSelectedFiles, ...files];
  renderPostFileList();
}

window.addServerFilesToPost = function(files) {
  const newItems = files.map(f => ({
    name: f.name,
    size: f.size || 0,
    path: f.path,
    is_server_ref: true,
  }));
  _postSelectedFiles = [..._postSelectedFiles, ...newItems];
  renderPostFileList();
  showToast(`Added ${newItems.length} server file reference(s). Posting will be instant!`);
};

let _serverPathTarget = null;
window.promptAddServerPath = function(target = null) {
  _serverPathTarget = target;
  if (el('server-path-textarea')) el('server-path-textarea').value = '';
  openModal('server-path-modal');
};

window.confirmAddServerPaths = async function() {
  const text = (el('server-path-textarea')?.value || '').trim();
  if (!text) {
    showToast('Please enter at least one server path.', 'warn');
    return;
  }
  const lines = text.split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return;

  closeModal('server-path-modal');

  if (_serverPathTarget === 'edit_modal' && _editingPostGroupId) {
    try {
      await api.post(`/api/admin/posts/${_editingPostGroupId}/items/add-paths`, { file_paths: lines });
      showToast(`Added ${lines.length} path(s) to post!`);
      openEditFilesModal(_editingPostGroupId);
      loadPosts();
    } catch (e) {
      showToast(`Failed to add paths: ${e.message}`, 'error');
    }
    return;
  }

  const newItems = lines.map(p => {
    const name = p.replace(/\\/g, '/').split('/').pop() || p;
    return {
      name: name,
      path: p,
      size: 0,
      is_server_ref: true,
    };
  });
  _postSelectedFiles = [..._postSelectedFiles, ...newItems];
  renderPostFileList();
  showToast(`Added ${newItems.length} server path(s). Posting will be instant!`);
};

function renderPostFileList() {
  const con = el('post-file-list');
  const summary = el('post-files-summary');
  const clearBtn = el('post-clear-files-btn');
  if (!con) return;

  if (!_postSelectedFiles.length) {
    con.innerHTML = '';
    if (summary) summary.classList.add('hidden');
    if (clearBtn) clearBtn.classList.add('hidden');
    return;
  }

  if (clearBtn) clearBtn.classList.remove('hidden');
  const totalBytes = _postSelectedFiles.reduce((s, f) => s + (f.size || 0), 0);
  if (summary) {
    const refCount = _postSelectedFiles.filter(f => f.is_server_ref || f.path).length;
    const refText = refCount > 0 ? ` • ${refCount} server reference(s) (instant, zero-copy)` : '';
    summary.textContent = `${_postSelectedFiles.length} file(s) selected (${fmtBytes(totalBytes)})${refText}`;
    summary.classList.remove('hidden');
  }

  // Use data-index — File objects can't be stored as strings
  con.innerHTML = _postSelectedFiles.map((f, i) => {
    const isVid = f.type ? (f.type.startsWith('video/') || f.name.match(/\.(mp4|mov|avi|mkv)$/i)) : f.name.match(/\.(mp4|mov|avi|mkv)$/i);
    const isImg = f.type ? (f.type.startsWith('image/') || f.name.match(/\.(jpg|jpeg|png|heic|heif|webp|gif|bmp|avif|tiff?)$/i)) : f.name.match(/\.(jpg|jpeg|png|heic|heif|webp|gif|bmp|avif|tiff?)$/i);
    const isAudio = f.type ? (f.type.startsWith('audio/') || f.name.match(/\.(mp3|m4a|wav|flac|aac)$/i)) : f.name.match(/\.(mp3|m4a|wav|flac|aac)$/i);
    const icon = isVid ? '🎥' : isImg ? '🖼️' : isAudio ? '🎵' : '📄';
    const isRef = Boolean(f.is_server_ref || f.path);

    return `
    <div class="flex items-center justify-between p-2 rounded-xl bg-zinc-800/80 border border-zinc-700/60 text-xs">
      <div class="flex items-center gap-2.5 min-w-0">
        <span class="text-base">${icon}</span>
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span class="font-semibold text-zinc-100 truncate">${escHtml(f.name)}</span>
            ${isRef ? '<span class="px-1.5 py-0.2 rounded text-[10px] bg-blue-500/20 text-blue-300 font-mono shrink-0">Server Ref (Instant)</span>' : ''}
          </div>
          <div class="text-[10px] text-zinc-400 truncate">${f.path ? escHtml(f.path) + (f.size ? ' • ' + fmtBytes(f.size) : '') : fmtBytes(f.size)}</div>
        </div>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <button type="button" data-action="move-post-file" data-index="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} class="p-1 text-zinc-400 hover:text-white disabled:opacity-30">▲</button>
        <button type="button" data-action="move-post-file" data-index="${i}" data-dir="1" ${i === _postSelectedFiles.length - 1 ? 'disabled' : ''} class="p-1 text-zinc-400 hover:text-white disabled:opacity-30">▼</button>
        <button type="button" data-action="remove-post-file" data-index="${i}" class="p-1 text-zinc-400 hover:text-red-400 transition ml-1">✕</button>
      </div>
    </div>`;
  }).join('');
}

window.movePostFile = function(i, dir) {
  const target = i + dir;
  if (target < 0 || target >= _postSelectedFiles.length) return;
  const temp = _postSelectedFiles[i];
  _postSelectedFiles[i] = _postSelectedFiles[target];
  _postSelectedFiles[target] = temp;
  renderPostFileList();
};

window.removePostFile = function(i) {
  _postSelectedFiles.splice(i, 1);
  renderPostFileList();
};

window.clearPostFiles = function() {
  _postSelectedFiles = [];
  renderPostFileList();
};

window.submitDirectPost = async function() {
  if (!_postSelectedFiles.length) {
    showToast('Please select at least one file to post.', 'warn');
    return;
  }

  const allChecked = el('post-chk-all-devices')?.checked;
  const selectedDevices = allChecked
    ? _postDevices.map(d => d.device_id)
    : qsa('.post-device-chk:checked').map(c => c.value);

  if (!selectedDevices.length) {
    showToast('Please select at least one target device.', 'warn');
    return;
  }

  const caption = el('post-caption')?.value.trim() || '';
  const btn = el('post-submit-btn');
  const bar = el('post-progress');

  btn.disabled = true;
  btn.textContent = 'Posting to Devices…';
  if (bar) bar.classList.remove('hidden');

  try {
    const serverRefs = _postSelectedFiles.filter(f => f.is_server_ref || f.path);
    const uploadedFiles = _postSelectedFiles.filter(f => !f.is_server_ref && !f.path && (typeof File !== 'undefined' && f instanceof File));

    // If all items are server path references (instant zero-copy posting):
    if (serverRefs.length > 0 && uploadedFiles.length === 0) {
      const paths = serverRefs.map(f => f.path);
      await api.post('/api/admin/posts/create', {
        file_paths: paths,
        target_device_ids: selectedDevices,
        caption: caption,
        shared_by_device_id: 'desktop-server',
      });
      showToast(`Successfully posted ${paths.length} file reference(s) instantly to ${selectedDevices.length} device(s)!`);
    } else {
      const formData = new FormData();
      formData.append('shared_by_device_id', 'desktop-server');
      formData.append('target_device_ids', JSON.stringify(selectedDevices));
      formData.append('caption', caption);
      if (serverRefs.length > 0) {
        formData.append('file_paths', JSON.stringify(serverRefs.map(f => f.path)));
      }
      uploadedFiles.forEach(f => formData.append('files', f));

      await api.postForm('/api/share/direct-post/create', formData);
      showToast(`Successfully posted ${_postSelectedFiles.length} file(s) to ${selectedDevices.length} device(s)!`);
    }

    _postSelectedFiles = [];
    renderPostFileList();
    if (el('post-caption')) el('post-caption').value = '';
    if (el('post-file-input')) el('post-file-input').value = '';
    qsa('.post-device-chk').forEach(c => c.checked = false);
    if (el('post-chk-all-devices')) el('post-chk-all-devices').checked = false;
    updatePostTargetsSummary();

    showTab('posts');
  } catch (e) {
    showToast(`Post failed: ${e.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '🚀 Post to Selected Devices';
    if (bar) bar.classList.add('hidden');
  }
};

// ── 5. POSTS MANAGEMENT ─────────────────────────────────────────────────────────

let _postsPage = 0;
const POSTS_PER_PAGE = 20;
let _postsData = [];
let _postsTotal = 0;
const _selectedPostGroups = new Set();

// Keep the visible card in place when a list is rebuilt after an edit.
// Capture at render time so scrolling during the request is respected.
function renderListKeepingScroll(con, render) {
  const scroller = el('admin-scroll-content');
  if (!con || !scroller || !con.getClientRects().length) {
    render();
    return;
  }
  const viewport = scroller.getBoundingClientRect();
  const cards = [...con.querySelectorAll('[data-group-id].card, [data-shared-id].card')];
  const anchor = cards.find(card => {
    const rect = card.getBoundingClientRect();
    return rect.bottom > viewport.top && rect.top < viewport.bottom;
  });
  const key = anchor && (anchor.dataset.groupId || anchor.dataset.sharedId);
  const offset = anchor ? anchor.getBoundingClientRect().top - viewport.top : 0;
  const scrollTop = scroller.scrollTop;
  render();
  const replacement = key && [...con.querySelectorAll('[data-group-id].card, [data-shared-id].card')]
    .find(card => (card.dataset.groupId || card.dataset.sharedId) === key);
  if (replacement) {
    scroller.scrollTop += replacement.getBoundingClientRect().top - viewport.top - offset;
  } else {
    scroller.scrollTop = scrollTop;
  }
}

function beginListLoad(con) {
  if (con && !con.dataset.loaded) con.innerHTML = loadingSpinner();
}

function listLoadError(con, error) {
  if (con?.dataset.loaded) showToast(error.message, 'error');
  else if (con) con.innerHTML = errorBanner(error.message);
}

function renderPostPage(con, render, pageKey) {
  const changedPage = con?.dataset.pageKey !== undefined && con.dataset.pageKey !== pageKey;
  if (changedPage) {
    render();
    const scroller = el('admin-scroll-content');
    if (scroller && con.getClientRects().length) {
      scroller.scrollTop += con.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    }
  } else {
    renderListKeepingScroll(con, render);
  }
  if (con) con.dataset.pageKey = pageKey;
}

let _postsLoadSeq = 0;
async function loadPosts() {
  const seq = ++_postsLoadSeq;
  const con = el('posts-content');
  beginListLoad(con);

  try {
    if (!_devices.length) {
      const deviceRes = await api.get('/api/admin/devices');
      _devices = deviceRes.devices || [];
    }
    populatePostDeviceFilter();

    const q = (el('posts-search')?.value || '').trim();
    const devFilter = el('posts-device-filter')?.value || 'all';
    const page = _postsPage;

    const res = await api.get('/api/admin/posts', {
      q,
      device_filter: devFilter,
      offset: page * POSTS_PER_PAGE,
      limit: POSTS_PER_PAGE,
    });

    if (seq !== _postsLoadSeq) return;
    const lastPage = Math.max(0, Math.ceil((res.total || 0) / POSTS_PER_PAGE) - 1);
    if (page > lastPage) {
      _postsPage = lastPage;
      return loadPosts();
    }
    _postsData = res.posts || [];
    _postsTotal = res.total || 0;
    renderPostPage(con, renderPosts, JSON.stringify([page, q, devFilter]));
    if (con) con.dataset.loaded = 'true';
  } catch (e) {
    if (seq === _postsLoadSeq) listLoadError(con, e);
  }
}
window.loadPosts = loadPosts;

function populatePostDeviceFilter() {
  const sel = el('posts-device-filter');
  if (!sel || sel.children.length > 1) return;
  _devices.forEach(d => {
    const opt = document.createElement('option');
    opt.value = d.device_id;
    opt.textContent = `Recipient: ${d.display_name || d.device_name}`;
    sel.appendChild(opt);
  });
}

function renderPosts() {
  const con = el('posts-content');
  if (!con) return;

  updatePostSelectionUi();

  const totalPages = Math.max(1, Math.ceil(_postsTotal / POSTS_PER_PAGE));
  el('posts-page-lbl').textContent = `Page ${_postsPage + 1} of ${totalPages} (${_postsTotal} total)`;
  el('posts-prev-btn').disabled = _postsPage <= 0;
  el('posts-next-btn').disabled = _postsPage >= totalPages - 1;

  if (!_postsData.length) {
    con.innerHTML = emptyState('No posts found', 'Create posts from the "Post to Devices" tab to share media with paired devices.');
    return;
  }

  // All dynamic strings go in data-* attributes, NOT inside onclick="..."
  con.innerHTML = _postsData.map(p => {
    const gid = escHtml(p.group_id);
    const caption = escHtml(p.caption || '(no caption)');
    const author = escHtml(p.shared_by || 'Desktop Server');
    const date = fmtTs(p.created_at);
    const timeAgo = fmtRel(p.created_at);
    const targetNames = p.target_names && p.target_names.length ? p.target_names.join(', ') : 'All Devices';

    const items = p.items || [];
    const previewItems = items.slice(0, 6);

    return `
    <div class="card space-y-3" data-group-id="${gid}">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <label class="flex items-center gap-2 mb-2 text-[10px] text-zinc-500"><input type="checkbox" data-action="select-post-item" data-group-id="${gid}" class="rounded" ${_selectedPostGroups.has(p.group_id) ? 'checked' : ''}> Select post</label>
          <div class="font-bold text-sm text-zinc-100">${caption}</div>
          <div class="text-xs text-zinc-400 mt-0.5">
            <span>${items.length} file${items.length !== 1 ? 's' : ''}</span>
            <span class="mx-1.5">·</span>
            <span>By ${author}</span>
            <span class="mx-1.5">·</span>
            <span class="text-blue-400 font-medium">To: ${escHtml(targetNames)}</span>
          </div>
        </div>
        <div class="text-right shrink-0">
          <div class="text-xs text-zinc-400">${date}</div>
          <div class="text-[10px] text-zinc-500">${timeAgo}</div>
        </div>
      </div>

      ${previewItems.length ? `
      <div class="flex items-center gap-2 overflow-x-auto py-1">
        ${previewItems.map((it, idx) => {
          const isVid = it.name.match(/\.(mp4|mov|avi|mkv|webm|m4v)$/i);
          const cat = isVid ? 'videos' : 'photos';
          return `
          <div class="relative w-16 h-16 rounded-lg bg-zinc-800 overflow-hidden shrink-0 cursor-pointer border border-zinc-700/60 group/item"
               data-action="preview-media" data-url="${escHtml(it.preview_url || it.download_url)}" data-cat="${cat}" data-group-id="${gid}" data-preview-index="${idx}" data-post-kind="server">
            <img src="${escHtml(it.thumbnail_url)}" class="w-full h-full object-cover pointer-events-none" onerror="this.style.display='none'">
            ${isVid ? '<div class="absolute inset-0 bg-black/40 flex items-center justify-center text-white text-xs pointer-events-none">▶</div>' : ''}
          </div>`;
        }).join('')}
        ${items.length > previewItems.length ? `<button data-action="show-post-files" data-group-id="${gid}" data-post-kind="server" class="w-16 h-16 rounded-lg bg-zinc-800/80 border border-zinc-700/60 flex items-center justify-center text-xs text-zinc-300 font-semibold shrink-0 hover:bg-zinc-700">+${items.length - previewItems.length} files</button>` : ''}
      </div>` : ''}

      <div class="pt-2 border-t border-zinc-800/60 flex items-center justify-between gap-2 flex-wrap">
        <div class="flex gap-2">
          <button data-action="edit-caption" data-group-id="${gid}" class="btn-secondary text-xs py-1 px-2.5">
            ✏️ Edit Caption
          </button>
          <button data-action="edit-post-files" data-group-id="${gid}" class="btn-secondary text-xs py-1 px-2.5">
            📁 Edit Files (${items.length})
          </button>
          <button data-action="manage-post-access" data-group-id="${gid}" class="btn-secondary text-xs py-1 px-2.5">
            👥 Manage Access
          </button>
        </div>
        <button data-action="delete-post" data-group-id="${gid}" class="btn-danger text-xs py-1 px-2.5">
          Delete Post
        </button>
      </div>
    </div>`;
  }).join('');
}

let _currentGalleryGroupId = null;
let _currentGalleryPostKind = 'server';
let _currentGalleryItems = [];
let _galleryNavSeq = 0;

function getGalleryPostList() {
  return _currentGalleryPostKind === 'all' ? _allPostsData : _postsData;
}

function getGalleryCurrentIndex() {
  const list = getGalleryPostList();
  return list.findIndex(item => item.group_id === _currentGalleryGroupId);
}

function updateGalleryNavUi() {
  const list = getGalleryPostList();
  const idx = getGalleryCurrentIndex();
  const prevBtn = el('post-gallery-prev-btn');
  const nextBtn = el('post-gallery-next-btn');
  const posLbl = el('post-gallery-pos');

  if (idx !== -1 && list.length > 0) {
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx >= list.length - 1;
    if (posLbl) posLbl.textContent = `${idx + 1} / ${list.length}`;
  } else {
    if (prevBtn) prevBtn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    if (posLbl) posLbl.textContent = '';
  }
}

function galleryNavigatePost(direction) {
  const list = getGalleryPostList();
  if (!list.length) return false;
  const currIdx = getGalleryCurrentIndex();
  if (currIdx === -1) return false;
  const nextIdx = currIdx + direction;
  if (nextIdx >= 0 && nextIdx < list.length) {
    const nextPost = list[nextIdx];
    openPostFilesGrid(nextPost.group_id, _currentGalleryPostKind);
    return true;
  }
  return false;
}
window.galleryNavigatePost = galleryNavigatePost;

async function openPostFilesGrid(groupId, postKind = 'server') {
  _currentGalleryGroupId = groupId;
  _currentGalleryPostKind = postKind;
  const seq = ++_galleryNavSeq;

  const list = getGalleryPostList();
  const post = list.find(item => item.group_id === groupId);
  if (!post) return;

  openModal('post-gallery-modal');
  el('post-gallery-title').textContent = post.caption || 'Post Files';
  el('post-gallery-count').textContent = `${Number(post.item_count || 0).toLocaleString()} files`;
  updateGalleryNavUi();

  const grid = el('post-gallery-grid');
  grid.innerHTML = loadingSpinner();

  try {
    const items = postKind === 'all'
      ? (await api.get(`/api/admin/all-posts/${encodeURIComponent(groupId)}/items`)).items || []
      : post.items || [];

    if (seq !== _galleryNavSeq) return;

    _currentGalleryItems = items;
    if (!items.length) {
      grid.innerHTML = emptyState('No files in this post');
      return;
    }
    grid.innerHTML = items.map((item, idx) => {
      const isVideo = /\.(mp4|mov|avi|mkv|webm|m4v)$/i.test(item.name || '');
      const category = isVideo ? 'videos' : 'photos';
      const previewUrl = item.preview_url || item.download_url;
      return `
        <button type="button" data-action="preview-media" data-url="${escHtml(previewUrl)}" data-cat="${category}" data-gallery-index="${idx}"
                class="post-gallery-item group min-w-0 flex flex-col text-left rounded-xl overflow-hidden bg-zinc-950 border border-zinc-800 hover:border-blue-500/60 transition">
          <div class="post-gallery-item-media relative bg-zinc-900 shrink-0">
            <img src="${escHtml(item.thumbnail_url)}" alt="${escHtml(item.name)}" class="w-full h-full object-cover" onerror="this.style.display='none';this.nextElementSibling.classList.remove('hidden')">
            <div class="hidden absolute inset-0 flex items-center justify-center text-3xl text-zinc-500">${isVideo ? '🎥' : '📄'}</div>
            ${isVideo ? '<div class="absolute inset-0 bg-black/30 flex items-center justify-center text-white text-xl pointer-events-none">▶</div>' : ''}
          </div>
          <div class="post-gallery-item-caption px-2.5 text-[11px] text-zinc-300 truncate flex items-center" title="${escHtml(item.name)}">${escHtml(item.name || 'File')}</div>
        </button>`;
    }).join('');
  } catch (e) {
    if (seq !== _galleryNavSeq) return;
    grid.innerHTML = errorBanner(e.message);
  }
}

window.postsPrevPage = function() {
  if (_postsPage > 0) { _postsPage--; loadPosts(); }
};
window.postsNextPage = function() {
  _postsPage++;
  loadPosts();
};
window.filterDesktopPosts = function() {
  _postsPage = 0;
  loadPosts();
};

function updatePostSelectionUi() {
  const count = el('posts-selected-count');
  const bulkButton = qsa('[data-action="bulk-delete-posts"]')[0];
  const pageCheckbox = qsa('[data-action="select-post-page"]')[0];
  const ids = _postsData.map(post => post.group_id);
  const selectedOnPage = ids.filter(id => _selectedPostGroups.has(id)).length;
  if (count) count.textContent = `${_selectedPostGroups.size} selected`;
  if (bulkButton) bulkButton.disabled = _selectedPostGroups.size === 0;
  if (pageCheckbox) {
    pageCheckbox.checked = ids.length > 0 && selectedOnPage === ids.length;
    pageCheckbox.indeterminate = selectedOnPage > 0 && selectedOnPage < ids.length;
  }
}

// ── All Posts Moderation (every device author) ────────────────────────────────

let _allPostsPage = 0;
const ALL_POSTS_PER_PAGE = 20;
let _allPostsData = [];
let _allPostsTotal = 0;
const _selectedAnyPostGroups = new Set();

let _allPostsLoadSeq = 0;
async function loadAllPosts() {
  const seq = ++_allPostsLoadSeq;
  const con = el('all-posts-content');
  beginListLoad(con);

  try {
    const page = _allPostsPage;
    const q = (el('all-posts-search')?.value || '').trim();
    const devFilter = el('all-posts-device-filter')?.value || 'all';
    const res = await api.get('/api/admin/all-posts', {
      q,
      device_filter: devFilter,
      offset: page * ALL_POSTS_PER_PAGE,
      limit: ALL_POSTS_PER_PAGE,
    });
    if (seq !== _allPostsLoadSeq) return;
    const lastPage = Math.max(0, Math.ceil((res.total || 0) / ALL_POSTS_PER_PAGE) - 1);
    if (page > lastPage) {
      _allPostsPage = lastPage;
      return loadAllPosts();
    }
    _allPostsData = res.posts || [];
    _allPostsTotal = res.total || 0;
    populateAllPostsDeviceFilter(res.devices || []);
    renderPostPage(con, renderAllPosts, JSON.stringify([page, q, devFilter]));
    if (con) con.dataset.loaded = 'true';
  } catch (e) {
    if (seq === _allPostsLoadSeq) listLoadError(con, e);
  }
}
window.loadAllPosts = loadAllPosts;

function populateAllPostsDeviceFilter(devices) {
  const sel = el('all-posts-device-filter');
  if (!sel) return;
  const selected = sel.value || 'all';
  const allOption = sel.firstElementChild;
  sel.replaceChildren(allOption);
  devices.forEach(d => {
    const opt = document.createElement('option');
    opt.value = d.device_id;
    opt.textContent = d.display_name || d.device_id;
    sel.appendChild(opt);
  });
  if ([...sel.options].some(opt => opt.value === selected)) sel.value = selected;
}

function renderAllPosts() {
  const con = el('all-posts-content');
  if (!con) return;
  updateAllPostSelectionUi();
  const totalPages = Math.max(1, Math.ceil(_allPostsTotal / ALL_POSTS_PER_PAGE));
  el('all-posts-page-lbl').textContent = `Page ${_allPostsPage + 1} of ${totalPages} (${_allPostsTotal} total)`;
  el('all-posts-prev-btn').disabled = _allPostsPage <= 0;
  el('all-posts-next-btn').disabled = _allPostsPage >= totalPages - 1;

  if (!_allPostsData.length) {
    con.innerHTML = emptyState('No posts found', 'Posts shared by devices will appear here.');
    return;
  }

  con.innerHTML = _allPostsData.map(p => {
    const gid = escHtml(p.group_id);
    const caption = escHtml(p.caption || '(no caption)');
    const deviceName = escHtml(p.device_name || p.device_id || 'Unknown device');
    const author = escHtml(p.shared_by || 'Unknown author');
    const targetNames = p.target_names?.length ? p.target_names.join(', ') : 'All Devices';
    const items = p.items || [];
    const previewItems = items.slice(0, 6);

    return `
    <div class="card space-y-3" data-group-id="${gid}">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <label class="flex items-center gap-2 mb-2 text-[10px] text-zinc-500"><input type="checkbox" data-action="select-any-post" data-group-id="${gid}" class="rounded" ${_selectedAnyPostGroups.has(p.group_id) ? 'checked' : ''}> Select post</label>
          <div class="font-bold text-sm text-zinc-100">${caption}</div>
          <div class="text-xs text-zinc-400 mt-0.5">
            <span>${Number(p.item_count || 0).toLocaleString()} file${p.item_count !== 1 ? 's' : ''}</span>
            <span class="mx-1.5">·</span><span>By ${author}</span>
            <span class="mx-1.5">·</span><span class="text-blue-400 font-medium">From: ${deviceName}</span>
            <span class="mx-1.5">·</span><span class="text-blue-400 font-medium">To: ${escHtml(targetNames)}</span>
          </div>
        </div>
        <div class="text-right shrink-0">
          <div class="text-xs text-zinc-400">${escHtml(fmtTs(p.created_at))}</div>
          <div class="text-[10px] text-zinc-500">${escHtml(fmtRel(p.created_at))}</div>
        </div>
      </div>

      ${previewItems.length ? `
      <div class="flex items-center gap-2 overflow-x-auto py-1">
        ${previewItems.map((it, idx) => {
          const isVid = /\.(mp4|mov|avi|mkv|webm|m4v)$/i.test(it.name || '');
          return `
          <div class="relative w-16 h-16 rounded-lg bg-zinc-800 overflow-hidden shrink-0 cursor-pointer border border-zinc-700/60 group/item"
               data-action="preview-media" data-url="${escHtml(it.preview_url || it.download_url)}" data-cat="${isVid ? 'videos' : 'photos'}" data-group-id="${gid}" data-preview-index="${idx}" data-post-kind="all">
            <img src="${escHtml(it.thumbnail_url)}" class="w-full h-full object-cover pointer-events-none" onerror="this.style.display='none'">
            ${isVid ? '<div class="absolute inset-0 bg-black/40 flex items-center justify-center text-white text-xs pointer-events-none">▶</div>' : ''}
          </div>`;
        }).join('')}
        ${Number(p.item_count || 0) > items.length ? `<button data-action="show-post-files" data-group-id="${gid}" data-post-kind="all" class="w-16 h-16 rounded-lg bg-zinc-800/80 border border-zinc-700/60 flex items-center justify-center text-xs text-zinc-300 font-semibold shrink-0 hover:bg-zinc-700">+${Number(p.item_count || 0) - items.length} files</button>` : ''}
      </div>` : ''}

      <div class="pt-2 border-t border-zinc-800/60 flex items-center justify-between gap-2">
        <button data-action="moderate-post-comments" data-group-id="${gid}" class="btn-secondary text-xs py-1 px-2.5">💬 Comments</button>
        <button data-action="delete-any-post" data-group-id="${gid}" class="btn-danger text-xs py-1 px-2.5">Delete Post</button>
      </div>
    </div>`;
  }).join('');
}

window.allPostsPrevPage = function() {
  if (_allPostsPage > 0) { _allPostsPage--; loadAllPosts(); }
};
window.allPostsNextPage = function() {
  _allPostsPage++;
  loadAllPosts();
};

function updateAllPostSelectionUi() {
  const count = el('all-posts-selected-count');
  const bulkButton = qsa('[data-action="bulk-delete-any-posts"]')[0];
  const pageCheckbox = qsa('[data-action="select-all-posts-page"]')[0];
  const ids = _allPostsData.map(post => post.group_id);
  const selectedOnPage = ids.filter(id => _selectedAnyPostGroups.has(id)).length;
  if (count) count.textContent = `${_selectedAnyPostGroups.size} selected`;
  if (bulkButton) bulkButton.disabled = _selectedAnyPostGroups.size === 0;
  if (pageCheckbox) {
    pageCheckbox.checked = ids.length > 0 && selectedOnPage === ids.length;
    pageCheckbox.indeterminate = selectedOnPage > 0 && selectedOnPage < ids.length;
  }
}

function confirmDeleteAnyPost(groupId) {
  openModal('confirm-modal');
  el('confirm-modal-title').textContent = 'Delete Post';
  el('confirm-modal-body').textContent = 'Delete this user post and remove it from all device feeds? This cannot be undone.';
  el('confirm-ok-btn').className = 'btn-danger';
  el('confirm-ok-btn').textContent = 'Delete Post';
  el('confirm-ok-btn').onclick = async () => {
    try {
      await api.delete(`/api/admin/all-posts/${encodeURIComponent(groupId)}`);
      closeModal('confirm-modal');
      _selectedAnyPostGroups.delete(groupId);
      if (_allPostsPage > 0 && _allPostsPage * ALL_POSTS_PER_PAGE >= _allPostsTotal - 1) _allPostsPage--;
      loadAllPosts();
      showToast('Post deleted.');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
}

function confirmBulkDeleteDesktopPosts() {
  const groupIds = [..._selectedPostGroups];
  if (!groupIds.length) return;
  openModal('confirm-modal');
  el('confirm-modal-title').textContent = 'Delete Selected Desktop Posts';
  el('confirm-modal-body').textContent = `Delete ${groupIds.length} selected desktop post(s)? This cannot be undone.`;
  el('confirm-ok-btn').className = 'btn-danger';
  el('confirm-ok-btn').textContent = `Delete ${groupIds.length} Posts`;
  el('confirm-ok-btn').onclick = async () => {
    try {
      const res = await api.post('/api/admin/posts/bulk-delete', { group_ids: groupIds });
      (res.deleted_ids || []).forEach(id => _selectedPostGroups.delete(id));
      closeModal('confirm-modal');
      loadPosts();
      showToast(`${(res.deleted_ids || []).length} post(s) deleted${res.failed_ids?.length ? `; ${res.failed_ids.length} failed` : ''}.`, res.failed_ids?.length ? 'warn' : 'success');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
}

function confirmBulkDeleteAnyPosts() {
  const groupIds = [..._selectedAnyPostGroups];
  if (!groupIds.length) return;
  openModal('confirm-modal');
  el('confirm-modal-title').textContent = 'Delete Selected Posts';
  el('confirm-modal-body').textContent = `Delete ${groupIds.length} selected post(s) from all users and remove them from device feeds? This cannot be undone.`;
  el('confirm-ok-btn').className = 'btn-danger';
  el('confirm-ok-btn').textContent = `Delete ${groupIds.length} Posts`;
  el('confirm-ok-btn').onclick = async () => {
    try {
      const res = await api.post('/api/admin/all-posts/bulk-delete', { group_ids: groupIds });
      (res.deleted_ids || []).forEach(id => _selectedAnyPostGroups.delete(id));
      closeModal('confirm-modal');
      if (_allPostsPage > 0 && _allPostsPage * ALL_POSTS_PER_PAGE >= _allPostsTotal - (res.deleted_ids || []).length) {
        _allPostsPage = Math.max(0, Math.ceil((_allPostsTotal - (res.deleted_ids || []).length) / ALL_POSTS_PER_PAGE) - 1);
      }
      loadAllPosts();
      showToast(`${(res.deleted_ids || []).length} post(s) deleted${res.failed_ids?.length ? `; ${res.failed_ids.length} failed` : ''}.`, res.failed_ids?.length ? 'warn' : 'success');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
}

// Edit Caption — receives raw strings from _postsData lookup, not from HTML
function openEditCaptionModal(groupId, currentCaption) {
  openModal('caption-modal');
  el('caption-input').value = currentCaption || '';
  el('caption-save-btn').onclick = async () => {
    const caption = el('caption-input').value.trim();
    try {
      await api.post(`/api/admin/posts/${groupId}/caption`, { caption });
      closeModal('caption-modal');
      loadPosts();
      showToast('Caption updated.');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
}
window.openEditCaptionModal = openEditCaptionModal;

// Manage Post Access
async function openManageAccessModal(groupId) {
  openModal('post-access-modal');
  const listEl = el('post-access-devices-list');
  listEl.innerHTML = loadingSpinner();

  try {
    const [targetsRes, devsRes] = await Promise.all([
      api.get(`/api/admin/posts/${groupId}/targets`),
      api.get('/api/admin/devices'),
    ]);

    const currentTargetIds = new Set((targetsRes.targets || []).map(t => t.target_device_id));
    const allDevs = (devsRes.devices || []).filter(d => d.device_id !== 'desktop-server');

    listEl.innerHTML = allDevs.map(d => {
      const checked = currentTargetIds.has(d.device_id) ? 'checked' : '';
      return `
      <label class="flex items-center gap-2.5 p-1.5 rounded-lg hover:bg-zinc-800/60 cursor-pointer">
        <input type="checkbox" class="rounded post-access-dev-chk" value="${escHtml(d.device_id)}" ${checked} onchange="updatePostAccessCount()">
        <span class="text-xs text-zinc-200">${escHtml(d.display_name || d.device_name)}</span>
        <span class="text-[11px] text-zinc-500 ml-auto">${escHtml(d.device_model || '')}</span>
      </label>`;
    }).join('');

    updatePostAccessCount();

    el('post-access-save-btn').onclick = async () => {
      const selected = qsa('.post-access-dev-chk:checked').map(c => c.value);
      try {
        await api.post(`/api/admin/posts/${groupId}/targets`, { target_device_ids: selected });
        closeModal('post-access-modal');
        loadPosts();
        showToast('Post recipient access updated.');
      } catch (e) {
        showToast(e.message, 'error');
      }
    };
  } catch (e) {
    listEl.innerHTML = errorBanner(e.message);
  }
}
window.openManageAccessModal = openManageAccessModal;

window.togglePostAccessAll = function(cb) {
  qsa('.post-access-dev-chk').forEach(c => c.checked = cb.checked);
  updatePostAccessCount();
};

window.updatePostAccessCount = function() {
  const count = qsa('.post-access-dev-chk:checked').length;
  el('post-access-count').textContent = `${count} selected`;
};

// Edit Post Files Modal
let _editingPostGroupId = null;
let _editingPostItems = [];

async function openEditFilesModal(groupId) {
  _editingPostGroupId = groupId;
  openModal('post-files-modal');
  const listEl = el('post-edit-files-list');
  listEl.innerHTML = loadingSpinner();

  try {
    const res = await api.get(`/api/admin/posts/${groupId}/items`);
    _editingPostItems = res.items || [];
    renderEditPostFilesList();

    el('post-edit-file-input').onchange = async e => {
      if (!e.target.files.length) return;
      const formData = new FormData();
      [...e.target.files].forEach(f => formData.append('files', f));
      try {
        await api.postForm(`/api/admin/posts/${groupId}/items/upload`, formData);
        showToast('Added files to post.');
        openEditFilesModal(groupId);
        loadPosts();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    el('post-edit-files-save-btn').onclick = async () => {
      try {
        await api.post(`/api/admin/posts/${groupId}/items/update`, { items: _editingPostItems });
        closeModal('post-files-modal');
        loadPosts();
        showToast('Post files updated.');
      } catch (e) {
        showToast(e.message, 'error');
      }
    };
  } catch (e) {
    listEl.innerHTML = errorBanner(e.message);
  }
}
window.openEditFilesModal = openEditFilesModal;

function renderEditPostFilesList() {
  const listEl = el('post-edit-files-list');
  if (!listEl) return;

  if (!_editingPostItems.length) {
    listEl.innerHTML = '<div class="text-xs text-zinc-500 py-8 text-center">No files in this post. Click "+ Add Files" below.</div>';
    return;
  }

  listEl.innerHTML = _editingPostItems.map((it, i) => `
    <div class="flex items-center justify-between p-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs">
      <div class="flex items-center gap-2.5 min-w-0">
        <span class="text-base">${it.name.match(/\.(mp4|mov)$/i) ? '🎥' : '🖼️'}</span>
        <div class="min-w-0">
          <div class="font-semibold text-zinc-200 truncate">${escHtml(it.name)}</div>
          <div class="text-[10px] text-zinc-500">${it.formatted_size}</div>
        </div>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <button type="button" data-action="move-edit-post-item" data-index="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} class="p-1 text-zinc-400 hover:text-white disabled:opacity-30">▲</button>
        <button type="button" data-action="move-edit-post-item" data-index="${i}" data-dir="1" ${i === _editingPostItems.length - 1 ? 'disabled' : ''} class="p-1 text-zinc-400 hover:text-white disabled:opacity-30">▼</button>
        <button type="button" data-action="remove-edit-post-item" data-index="${i}" class="p-1 text-zinc-400 hover:text-red-400 ml-1">✕</button>
      </div>
    </div>
  `).join('');
}

window.moveEditPostItem = function(i, dir) {
  const target = i + dir;
  if (target < 0 || target >= _editingPostItems.length) return;
  const temp = _editingPostItems[i];
  _editingPostItems[i] = _editingPostItems[target];
  _editingPostItems[target] = temp;
  renderEditPostFilesList();
};

window.removeEditPostItem = function(i) {
  _editingPostItems.splice(i, 1);
  renderEditPostFilesList();
};

function confirmDeletePost(groupId) {
  openModal('confirm-modal');
  el('confirm-modal-title').textContent = 'Delete Post';
  el('confirm-modal-body').textContent = 'Delete this post and remove it from all device feeds? This cannot be undone.';
  el('confirm-ok-btn').className = 'btn-danger';
  el('confirm-ok-btn').textContent = 'Delete Post';
  el('confirm-ok-btn').onclick = async () => {
    try {
      await api.delete(`/api/admin/posts/${groupId}`);
      closeModal('confirm-modal');
      _selectedPostGroups.delete(groupId);
      loadPosts();
      showToast('Post deleted.');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
}
window.confirmDeletePost = confirmDeletePost;

// ── 6. SHARED FOLDERS ───────────────────────────────────────────────────────────

let _sharedFolders = [];
const _selectedSharedFolders = new Set();
let _sharedLoadSeq = 0;
let _sharedRemovalPending = false;

async function loadSharedFolders() {
  const seq = ++_sharedLoadSeq;
  const con = el('shared-content');
  beginListLoad(con);
  try {
    const res = await api.get('/api/admin/shared-folders');
    if (seq !== _sharedLoadSeq) return;
    _sharedFolders = res.shared_dirs || [];
    const existing = new Set(_sharedFolders.map(folder => folder.id));
    for (const id of _selectedSharedFolders) if (!existing.has(id)) _selectedSharedFolders.delete(id);
    renderListKeepingScroll(con, renderSharedFolders);
    if (con) con.dataset.loaded = 'true';
  } catch (e) {
    if (seq === _sharedLoadSeq) listLoadError(con, e);
  }
}
window.loadSharedFolders = loadSharedFolders;

function renderSharedFolders() {
  const con = el('shared-content');
  if (!con) return;
  updateSharedSelectionUi();

  if (!_sharedFolders.length) {
    con.innerHTML = emptyState('No shared folders configured', 'Add a folder from your server to share its contents with paired devices.');
    return;
  }

  // Folder paths and labels go in data-* attributes only
  con.innerHTML = _sharedFolders.map(d => {
    const id = escHtml(d.id);
    const label = escHtml(d.label || d.path || 'Shared Folder');
    const path = escHtml(d.path || '');
    const tags = d.device_ids || ['all'];
    const isAll = !tags.length || tags.includes('all');
    const tagDisplay = isAll ? 'All Devices' : `${tags.length} device(s)`;
    const inReels = d.available_in_reels !== false;

    return `
    <div class="card flex flex-col justify-between" data-shared-id="${id}">
      <div class="flex items-start justify-between gap-3">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 text-lg shrink-0">📁</div>
          <div class="min-w-0">
            <label class="flex items-center gap-2 mb-2 text-[10px] text-zinc-500"><input type="checkbox" data-action="select-shared-item" data-folder-id="${id}" class="rounded" ${_selectedSharedFolders.has(d.id) ? 'checked' : ''}> Select folder</label>
            <div class="font-bold text-sm text-zinc-100 truncate">${label}</div>
            <div class="text-xs font-mono text-zinc-400 truncate mt-0.5" title="${path}">${path}</div>
          </div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <span class="text-[11px] px-2.5 py-1 rounded-full bg-zinc-800 text-zinc-300 font-medium">→ ${escHtml(tagDisplay)}</span>
          ${inReels ? '<span class="text-[10px] px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-400 font-semibold">Reels Active</span>' : ''}
        </div>
      </div>

      <div class="mt-4 pt-3 border-t border-zinc-800/60 flex items-center justify-between gap-2">
        <div class="flex gap-2">
          <button data-action="open-shared-folder" data-folder-id="${id}" class="btn-secondary text-xs py-1 px-2.5">
            📁 Browse Folder
          </button>
          <button data-action="manage-shared-folder-access" data-folder-id="${id}" class="btn-secondary text-xs py-1 px-2.5">
            👥 Manage Access
          </button>
        </div>
        <button data-action="remove-shared-folder" data-folder-id="${id}" class="btn-danger text-xs py-1 px-2.5">
          Remove
        </button>
      </div>
    </div>`;
  }).join('');
}

function updateSharedSelectionUi() {
  const count = el('shared-selected-count');
  const button = qsa('[data-action="bulk-remove-shared"]')[0];
  const checkbox = qsa('[data-action="select-shared-page"]')[0];
  const selected = _sharedFolders.filter(folder => _selectedSharedFolders.has(folder.id)).length;
  if (count) count.textContent = `${_selectedSharedFolders.size} selected`;
  if (button) button.disabled = !_selectedSharedFolders.size;
  if (checkbox) {
    checkbox.checked = _sharedFolders.length > 0 && selected === _sharedFolders.length;
    checkbox.indeterminate = selected > 0 && selected < _sharedFolders.length;
    checkbox.disabled = !_sharedFolders.length;
  }
}

function confirmBulkRemoveSharedFolders() {
  if (_sharedRemovalPending) return;
  const ids = [..._selectedSharedFolders];
  if (!ids.length) return;
  openModal('confirm-modal');
  el('confirm-modal-title').textContent = 'Remove Selected Shared Folders';
  el('confirm-modal-body').textContent = `Stop sharing ${ids.length} selected folder(s)? Files on disk are unaffected.`;
  el('confirm-ok-btn').className = 'btn-danger';
  el('confirm-ok-btn').textContent = 'Remove Selected';
  el('confirm-ok-btn').onclick = async () => {
    if (_sharedRemovalPending) return;
    _sharedRemovalPending = true;
    // Discard any refresh that started before the removals.
    ++_sharedLoadSeq;
    const button = el('confirm-ok-btn');
    button.disabled = true;
    let removed = 0;
    const removedIds = new Set();
    try {
      for (const id of ids) {
        try {
          await api.post('/api/admin/shared-folders/delete', { id });
          _selectedSharedFolders.delete(id);
          removedIds.add(id);
          removed++;
        } catch (_) {
          // Keep failed folders selected so they can be retried.
        }
      }
      _sharedFolders = _sharedFolders.filter(folder => !removedIds.has(folder.id));
      renderListKeepingScroll(el('shared-content'), renderSharedFolders);
      closeModal('confirm-modal');
      await loadSharedFolders();
      const failed = ids.length - removed;
      showToast(`${removed} shared folder(s) removed${failed ? `; ${failed} failed` : ''}.`, failed ? 'warn' : 'success');
    } finally {
      _sharedRemovalPending = false;
      button.disabled = false;
    }
  };
}

async function loadSharedDriveApiKey() {
  const input = el('shared-drive-key-input');
  const valueWhenRequested = input.value;
  try {
    const result = await api.get('/api/admin/google-drive/api-key');
    const key = String(result.api_key || '');
    input.dataset.savedValue = key;
    if (input.value === valueWhenRequested) input.value = key;
  } catch (_) {
    input.dataset.savedValue = input.value;
  }
}

window.setSharedFolderSource = function(sourceType) {
  el('shared-server-source')?.classList.toggle('hidden', sourceType !== 'server');
  el('shared-google-source')?.classList.toggle('hidden', sourceType !== 'google_drive');
};

window.openAddSharedFolderModal = async function() {
  openModal('shared-folder-modal');
  el('shared-modal-title').textContent = 'Add Shared Folder';
  el('shared-source-controls').classList.remove('hidden');
  el('shared-source-type').value = 'server';
  window.setSharedFolderSource('server');
  const pathInp = el('shared-path-input');
  pathInp.value = '';
  pathInp.readOnly = false;
  pathInp.classList.remove('opacity-75');
  el('shared-drive-link-input').value = '';

  el('shared-label-input').value = '';
  el('shared-drive-key-input').value = '';
  el('shared-drive-key-input').dataset.savedValue = '';
  void loadSharedDriveApiKey();
  el('shared-all-devices-chk').checked = true;
  el('shared-reels-chk').checked = true;
  el('shared-reels-chk').disabled = false;

  if (!_devices || !_devices.length) {
    try {
      const res = await api.get('/api/admin/devices');
      _devices = res.devices || [];
    } catch (_) {}
  }
  renderSharedFolderDevicesChecklist(['all']);

  el('shared-save-btn').onclick = async () => {
    const sourceType = el('shared-source-type').value;
    const path = sourceType === 'google_drive'
      ? el('shared-drive-link-input').value.trim()
      : el('shared-path-input').value.trim();
    const label = el('shared-label-input').value.trim();
    const driveApiKey = el('shared-drive-key-input').value.trim();
    const isAll = el('shared-all-devices-chk').checked;
    const deviceIds = isAll ? ['all'] : qsa('.shared-dev-chk:checked').map(c => c.value);
    const availableInReels = el('shared-reels-chk').checked;

    if (!path) {
      showToast(sourceType === 'google_drive' ? 'Enter a Google Drive folder link.' : 'Choose or enter a server folder path.', 'warn');
      return;
    }

    try {
      if (sourceType === 'google_drive' && driveApiKey && driveApiKey !== el('shared-drive-key-input').dataset.savedValue) {
        await api.post('/api/admin/google-drive/api-key', { api_key: driveApiKey });
        el('shared-drive-key-input').dataset.savedValue = driveApiKey;
      }
      await api.post('/api/admin/shared-folders/add', {
        path,
        source_type: sourceType,
        label,
        device_ids: deviceIds,
        available_in_reels: availableInReels,
      });
      closeModal('shared-folder-modal');
      loadSharedFolders();
      showToast('Shared folder added successfully.');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
};

async function openManageSharedFolderAccess(folderId) {
  const f = _sharedFolders.find(x => x.id === folderId);
  if (!f) return;

  if (!_devices || !_devices.length) {
    try {
      const res = await api.get('/api/admin/devices');
      _devices = res.devices || [];
    } catch (_) {}
  }

  openModal('shared-folder-modal');
  el('shared-modal-title').textContent = `Manage Folder Access: ${f.label || f.path}`;
  el('shared-source-controls').classList.add('hidden');
  const pathInp = el('shared-path-input');
  pathInp.value = f.path || '';

  el('shared-label-input').value = f.label || '';
  el('shared-drive-key-input').value = '';
  el('shared-drive-key-input').dataset.savedValue = '';
  const currentTags = f.device_ids || ['all'];
  const isAll = !currentTags.length || currentTags.includes('all');
  el('shared-all-devices-chk').checked = isAll;
  el('shared-reels-chk').checked = f.available_in_reels !== false;
  el('shared-reels-chk').disabled = false;

  renderSharedFolderDevicesChecklist(currentTags);

  el('shared-save-btn').onclick = async () => {
    const label = el('shared-label-input').value.trim();
    const isAllNow = el('shared-all-devices-chk').checked;
    const deviceIds = isAllNow ? ['all'] : qsa('.shared-dev-chk:checked').map(c => c.value);
    const availableInReels = el('shared-reels-chk').checked;

    try {
      await api.post('/api/admin/shared-folders/update', {
        id: folderId,
        label,
        device_ids: deviceIds,
        available_in_reels: availableInReels,
      });
      closeModal('shared-folder-modal');
      loadSharedFolders();
      showToast('Shared folder access updated.');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
}
window.openManageSharedFolderAccess = openManageSharedFolderAccess;

function renderSharedFolderDevicesChecklist(selected) {
  const con = el('shared-devices-checklist');
  if (!con) return;
  const isAll = !selected.length || selected.includes('all');
  const selSet = new Set(selected);

  if (!_devices || !_devices.length) {
    con.innerHTML = `<div class="text-[11px] text-zinc-500 p-2 text-center">No paired devices found. "Allow all paired devices" applies to all devices once connected.</div>`;
    return;
  }

  con.innerHTML = _devices.map(d => {
    const checked = isAll || selSet.has(d.device_id) ? 'checked' : '';
    const disabled = isAll ? 'disabled' : '';
    return `
    <label class="flex items-center gap-2 cursor-pointer text-xs p-1 rounded hover:bg-zinc-800">
      <input type="checkbox" class="rounded shared-dev-chk" value="${escHtml(d.device_id)}" ${checked} ${disabled}>
      <span class="text-zinc-200">${escHtml(d.display_name || d.device_name || d.device_id)}</span>
      <span class="text-[10px] text-zinc-500 ml-auto">${escHtml(d.device_model || '')}</span>
    </label>`;
  }).join('');
}

window.toggleSharedAllDevices = function(cb) {
  qsa('.shared-dev-chk').forEach(c => {
    c.disabled = cb.checked;
    if (cb.checked) c.checked = true;
  });
};

function confirmRemoveSharedFolder(folderId, label) {
  openModal('confirm-modal');
  el('confirm-modal-title').textContent = 'Remove Shared Folder';
  el('confirm-modal-body').textContent = `Stop sharing "${label}" with connected devices? Files on disk are not affected.`;
  el('confirm-ok-btn').className = 'btn-danger';
  el('confirm-ok-btn').textContent = 'Remove';
  el('confirm-ok-btn').onclick = async () => {
    try {
      await api.post('/api/admin/shared-folders/delete', { id: folderId });
      closeModal('confirm-modal');
      loadSharedFolders();
      showToast('Shared folder removed.');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
}
window.confirmRemoveSharedFolder = confirmRemoveSharedFolder;

// ── 7. SETTINGS & MAINTENANCE ───────────────────────────────────────────────────

let _settingsConfig = {};
let _cacheStats = {};
let _envLockedKeys = new Set();

function isEnvLocked(key) {
  return _envLockedKeys.has(key);
}

function envBadge(key) {
  return isEnvLocked(key)
    ? '<span class="ml-1.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400 text-[10px] font-medium">Env-managed in .env</span>'
    : '';
}

async function loadSettings() {
  const con = el('settings-content');
  if (con) con.innerHTML = loadingSpinner();
  try {
    const [cfgRes, cacheRes] = await Promise.all([
      api.get('/api/config'),
      api.get('/api/admin/cache/stats'),
    ]);
    _settingsConfig = cfgRes.config || {};
    _envLockedKeys = new Set(cfgRes.env_locked_keys || []);
    _cacheStats = cacheRes || {};
    renderSettings();
  } catch (e) {
    if (con) con.innerHTML = errorBanner(e.message);
  }
}

function renderSettings() {
  const c = _settingsConfig;
  const cs = _cacheStats;

  const prevCache = cs.preview_cache || {};
  const rewindCache = cs.rewind_cache || {};
  const thumbCache = cs.thumbnail_cache || {};
  const memIndex = cs.memory_index || {};

  el('settings-content').innerHTML = `
    <div class="space-y-6">

      <div class="admin-settings-tools">
        <label class="sr-only" for="admin-settings-search">Search settings</label>
        <input id="admin-settings-search" class="input" type="search" placeholder="Search settings…" autocomplete="off">
        <span id="admin-settings-match-count" class="text-xs text-zinc-400" aria-live="polite"></span>
      </div>
      <div id="admin-settings-no-results" class="admin-settings-no-results hidden" role="status">No settings sections match that search. Try another word.</div>

      <div class="card admin-settings-appearance">
        <div>
          <div class="section-header">Browser appearance</div>
          <p class="text-xs text-zinc-400">Choose a light, dark, or system-matched theme for both browser consoles.</p>
        </div>
        <label class="admin-settings-theme-control" for="admin-settings-theme">
          <span class="label">Theme</span>
          <select id="admin-settings-theme" class="input">
            <option value="system">System default</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
      </div>

      <!-- Server & Network -->
      <div class="card space-y-4">
        <div class="section-header">Server Network Configuration</div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label class="label">Host${envBadge('HOST')}</label>
            <input id="cfg-host" class="input font-mono ${isEnvLocked('HOST') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(c.HOST || '0.0.0.0')}" ${isEnvLocked('HOST') ? 'disabled' : ''}>
          </div>
          <div>
            <label class="label">Port${envBadge('PORT')}</label>
            <input id="cfg-port" type="number" min="1" max="65535" required class="input font-mono ${isEnvLocked('PORT') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(String(c.PORT || 8000))}" ${isEnvLocked('PORT') ? 'disabled' : ''}>
          </div>
          <div>
            <label class="label">Server Display Name${envBadge('DESKTOP_NAME')}</label>
            <input id="cfg-desktop-name" class="input ${isEnvLocked('DESKTOP_NAME') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(c.DESKTOP_NAME || '')}" ${isEnvLocked('DESKTOP_NAME') ? 'disabled' : ''}>
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-zinc-800/60">
          <div>
            <label class="label">Advertised LAN IPs (comma-separated)${envBadge('ADVERTISED_IPS')}</label>
            <input id="cfg-advertised-ips" class="input font-mono text-xs ${isEnvLocked('ADVERTISED_IPS') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(c.ADVERTISED_IPS || '')}" placeholder="e.g. 192.168.1.50" ${isEnvLocked('ADVERTISED_IPS') ? 'disabled' : ''}>
          </div>
          <div>
            <label class="label">Advertised Discovery Port${envBadge('ADVERTISED_PORT')}</label>
            <input id="cfg-advertised-port" type="number" min="1" max="65535" required class="input font-mono text-xs ${isEnvLocked('ADVERTISED_PORT') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(String(c.ADVERTISED_PORT || c.PORT || 8000))}" ${isEnvLocked('ADVERTISED_PORT') ? 'disabled' : ''}>
          </div>
          <div>
            <label class="label">Tailscale IPs (optional)${envBadge('TAILSCALE_IPS')}</label>
            <input id="cfg-tailscale-ips" class="input font-mono text-xs ${isEnvLocked('TAILSCALE_IPS') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(c.TAILSCALE_IPS || '')}" placeholder="e.g. 100.x.y.z" ${isEnvLocked('TAILSCALE_IPS') ? 'disabled' : ''}>
          </div>
          <div>
            <label class="label">Tailscale MagicDNS Name (optional)${envBadge('TAILSCALE_DNS_NAME')}</label>
            <input id="cfg-tailscale-dns" class="input font-mono text-xs ${isEnvLocked('TAILSCALE_DNS_NAME') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(c.TAILSCALE_DNS_NAME || '')}" placeholder="e.g. myserver.tailnet.ts.net" ${isEnvLocked('TAILSCALE_DNS_NAME') ? 'disabled' : ''}>
          </div>
        </div>
      </div>

      <!-- Backup Root Storage -->
      <div class="card space-y-3">
        <div class="section-header">Backup Storage Directory</div>
        <label class="label">Backup Root Folder${envBadge('BACKUP_ROOT')}</label>
        <div class="flex gap-2">
          <input id="cfg-backup-root" class="input font-mono flex-1 ${isEnvLocked('BACKUP_ROOT') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(c.BACKUP_ROOT || '')}" placeholder="e.g. C:\\Backups or /backup_storage" ${isEnvLocked('BACKUP_ROOT') ? 'disabled' : ''}>
          <button type="button"
            ${isEnvLocked('BACKUP_ROOT') ? 'disabled' : ''}
            onclick="openFsPickerFor('cfg-backup-root')" class="btn-secondary text-xs">📁 Browse</button>
          <button type="button" onclick="openExplorerAt(el('cfg-backup-root').value)" class="btn-secondary text-xs">Explore</button>
        </div>
        <p class="text-[11px] text-zinc-500">Destination folder where all device backups are stored.</p>
      </div>

      <!-- Cache & Index Maintenance -->
      <div class="card space-y-4">
        <div class="section-header">Preview &amp; Cache Maintenance</div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4 pb-3 border-b border-zinc-800">
          <div class="sm:col-span-2 space-y-2">
            <label class="label">Video Preview Cache Directory${envBadge('VIDEO_PREVIEW_CACHE_DIR')}</label>
            <div class="flex gap-2">
              <input id="cfg-preview-cache-dir" class="input font-mono text-xs flex-1 ${isEnvLocked('VIDEO_PREVIEW_CACHE_DIR') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(c.VIDEO_PREVIEW_CACHE_DIR || '')}" ${isEnvLocked('VIDEO_PREVIEW_CACHE_DIR') ? 'disabled' : ''}>
              <button type="button"
                ${isEnvLocked('VIDEO_PREVIEW_CACHE_DIR') ? 'disabled' : ''}
                onclick="openFsPickerFor('cfg-preview-cache-dir')" class="btn-secondary text-xs">📁 Browse</button>
              <button type="button"
                ${isEnvLocked('VIDEO_PREVIEW_CACHE_DIR') ? 'disabled' : ''}
                onclick="relocatePreviewCache()" class="btn-secondary text-xs">Relocate</button>
            </div>
          </div>
          <div>
            <label class="label">Preview Cache Limit (GB)${envBadge('VIDEO_PREVIEW_CACHE_MAX_BYTES')}</label>
            <input id="cfg-preview-max-gb" type="number" min="1" step="0.5" class="input font-mono text-xs ${isEnvLocked('VIDEO_PREVIEW_CACHE_MAX_BYTES') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(String(Math.max(1, Math.round((Number(c.VIDEO_PREVIEW_CACHE_MAX_BYTES || 0) / (1024 ** 3)) * 10) / 10)))}" ${isEnvLocked('VIDEO_PREVIEW_CACHE_MAX_BYTES') ? 'disabled' : ''}>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div class="p-3 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-between">
            <div>
              <div class="text-xs font-bold text-zinc-200">Video Preview Cache</div>
              <div class="text-[11px] text-zinc-400 mt-0.5">${prevCache.files || 0} files · ${prevCache.formatted_bytes || '0 B'}</div>
            </div>
            <button onclick="clearCache('preview')" class="btn-secondary text-xs py-1 px-2 text-red-400">Clean Cache</button>
          </div>

          <div class="p-3 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-between">
            <div>
              <div class="text-xs font-bold text-zinc-200">Rewind Reels Cache</div>
              <div class="text-[11px] text-zinc-400 mt-0.5">${rewindCache.files || 0} reels · ${rewindCache.formatted_bytes || '0 B'}</div>
            </div>
            <button onclick="clearCache('rewind')" class="btn-secondary text-xs py-1 px-2 text-red-400">Clean Cache</button>
          </div>

          <div class="p-3 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-between">
            <div>
              <div class="text-xs font-bold text-zinc-200">Thumbnail Cache</div>
              <div class="text-[11px] text-zinc-400 mt-0.5">${thumbCache.files || 0} images · ${thumbCache.formatted_bytes || '0 B'}</div>
            </div>
            <button onclick="clearCache('thumbnail')" class="btn-secondary text-xs py-1 px-2 text-red-400">Clean Cache</button>
          </div>

          <div class="p-3 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-between">
            <div>
              <div class="text-xs font-bold text-zinc-200">Memory Index</div>
              <div class="text-[11px] text-zinc-400 mt-0.5">${(memIndex.files || 0).toLocaleString()} indexed · last ${memIndex.last_indexed_text || 'never'}</div>
            </div>
            <button onclick="reindexMemoriesAction()" class="btn-secondary text-xs py-1 px-2 text-blue-400">Reindex</button>
          </div>
        </div>
      </div>

      <!-- Security & Access -->
      <div class="card space-y-4">
        <div class="section-header">Security &amp; Origins</div>
        <div>
          <label class="label">API Secret Key${envBadge('API_KEY')}</label>
          <div class="flex gap-2">
            <input id="cfg-api-key" type="password" class="input font-mono flex-1 ${isEnvLocked('API_KEY') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(c.API_KEY || '')}" ${isEnvLocked('API_KEY') ? 'disabled' : ''}>
            <button onclick="toggleApiKeyVisibility()" id="api-key-vis-btn" class="btn-secondary text-xs">Show</button>
          </div>
        </div>

        <div class="flex items-center gap-3 pt-1">
          <input type="checkbox" id="cfg-require-approval" class="rounded" ${c.REQUIRE_APPROVAL ? 'checked' : ''} ${isEnvLocked('REQUIRE_APPROVAL') ? 'disabled' : ''}>
          <label for="cfg-require-approval" class="text-xs text-zinc-200 font-medium cursor-pointer">
            Require admin approval for new device connection requests${envBadge('REQUIRE_APPROVAL')}
          </label>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="label">Allowed CORS Origins (Optional)${envBadge('CORS_ORIGINS')}</label>
            <input id="cfg-cors" class="input text-xs font-mono ${isEnvLocked('CORS_ORIGINS') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(c.CORS_ORIGINS || '')}" placeholder="e.g. https://myadmin.lan, http://localhost:3000" ${isEnvLocked('CORS_ORIGINS') ? 'disabled' : ''}>
          </div>
          <div>
            <label class="label">Google Drive API Key (Optional)${envBadge('GOOGLE_DRIVE_API_KEY')}</label>
            <input id="cfg-gdrive-key" type="password" class="input text-xs font-mono ${isEnvLocked('GOOGLE_DRIVE_API_KEY') ? 'opacity-60 cursor-not-allowed' : ''}" value="${escHtml(c.GOOGLE_DRIVE_API_KEY || '')}" placeholder="Public Drive folder browsing key" ${isEnvLocked('GOOGLE_DRIVE_API_KEY') ? 'disabled' : ''}>
          </div>
        </div>

        <div class="flex items-center gap-3">
          <input type="checkbox" id="cfg-cors-creds" class="rounded" ${c.CORS_ALLOW_CREDENTIALS ? 'checked' : ''} ${isEnvLocked('CORS_ALLOW_CREDENTIALS') ? 'disabled' : ''}>
          <label for="cfg-cors-creds" class="text-xs text-zinc-200 font-medium cursor-pointer">
            Allow CORS credentials (only when specific origins are configured)${envBadge('CORS_ALLOW_CREDENTIALS')}
          </label>
        </div>
      </div>

      <button data-settings-save onclick="saveAllSettings()" class="btn-primary w-full py-3.5 text-base font-semibold shadow-lg shadow-blue-600/20">
        💾 Save Settings &amp; Reload Configuration
      </button>
    </div>`;

  const themeSelect = el('admin-settings-theme');
  if (themeSelect) themeSelect.value = localStorage.getItem('pb_theme') || 'dark';
  const search = el('admin-settings-search');
  const updateSettingsFilter = () => {
    const query = (search?.value || '').trim().toLocaleLowerCase();
    const cards = qsa('#settings-content > .space-y-6 > .card');
    let visibleCount = 0;
    cards.forEach(card => {
      const visible = !query || card.textContent.toLocaleLowerCase().includes(query);
      card.classList.toggle('hidden', !visible);
      if (visible) visibleCount++;
    });
    const count = el('admin-settings-match-count');
    if (count) count.textContent = query ? `${visibleCount} of ${cards.length} sections` : `${cards.length} sections`;
    el('admin-settings-no-results')?.classList.toggle('hidden', !query || visibleCount > 0);
  };
  search?.addEventListener('input', updateSettingsFilter);
  updateSettingsFilter();

  const settingsRoot = el('settings-content');
  const configFields = qsa('#settings-content [id^="cfg-"]');
  const snapshot = () => JSON.stringify(configFields.map(field => [field.id, field.type === 'checkbox' ? field.checked : field.value]));
  let savedSnapshot = snapshot();
  const saveBar = document.createElement('div');
  saveBar.className = 'admin-settings-savebar hidden';
  saveBar.setAttribute('role', 'region');
  saveBar.setAttribute('aria-label', 'Unsaved settings');
  saveBar.innerHTML = '<span><strong>Unsaved changes</strong><small>Save to apply your server settings.</small></span><div><button type="button" class="btn-secondary" data-settings-discard>Discard</button><button type="button" class="btn-primary" data-settings-save>Save changes</button></div>';
  settingsRoot?.append(saveBar);
  const updateDirtyState = () => saveBar.classList.toggle('hidden', snapshot() === savedSnapshot);
  configFields.forEach(field => {
    field.addEventListener('input', updateDirtyState);
    field.addEventListener('change', updateDirtyState);
  });
  saveBar.querySelector('[data-settings-save]')?.addEventListener('click', () => window.saveAllSettings());
  saveBar.querySelector('[data-settings-discard]')?.addEventListener('click', () => {
    const values = JSON.parse(savedSnapshot);
    values.forEach(([id, value]) => {
      const field = el(id);
      if (!field) return;
      if (field.type === 'checkbox') field.checked = value;
      else field.value = value;
    });
    updateDirtyState();
  });
}

window.toggleApiKeyVisibility = function() {
  const inp = el('cfg-api-key');
  const btn = el('api-key-vis-btn');
  const isPass = inp.type === 'password';
  inp.type = isPass ? 'text' : 'password';
  btn.textContent = isPass ? 'Hide' : 'Show';
};

window.relocatePreviewCache = async function() {
  const dest = el('cfg-preview-cache-dir')?.value.trim();
  if (!dest) { showToast('Please enter a destination directory.', 'warn'); return; }
  try {
    const res = await api.post('/api/admin/cache/preview/relocate', { destination: dest });
    showToast(`Relocated ${res.moved_files} files (${res.formatted_bytes}) to ${dest}`);
    loadSettings();
  } catch (e) {
    showToast(e.message, 'error');
  }
};

window.clearCache = async function(type) {
  openModal('confirm-modal');
  el('confirm-modal-title').textContent = `Clean ${type.toUpperCase()} Cache`;
  el('confirm-modal-body').textContent = `Remove all server-generated cached ${type} data? Original backup media files are never affected.`;
  el('confirm-ok-btn').className = 'btn-danger';
  el('confirm-ok-btn').textContent = 'Clean Cache';
  el('confirm-ok-btn').onclick = async () => {
    try {
      const res = await api.post(`/api/admin/cache/${type}/clear`);
      closeModal('confirm-modal');
      showToast(`Cleaned ${res.files} cached file(s) (${res.formatted_bytes})`);
      loadSettings();
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
};

window.reindexMemoriesAction = async function() {
  openModal('confirm-modal');
  el('confirm-modal-title').textContent = 'Clean & Reindex Memory Index';
  el('confirm-modal-body').textContent = 'Reset and rebuild the memory timeline and clustering index from backup files? Backups remain safe.';
  el('confirm-ok-btn').className = 'btn-primary';
  el('confirm-ok-btn').textContent = 'Reindex Memories';
  el('confirm-ok-btn').onclick = async () => {
    try {
      await api.post('/api/admin/memories/reindex');
      closeModal('confirm-modal');
      showToast('Memory reindexing started.');
      loadSettings();
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
};

let _settingsSaveInFlight = false;
window.saveAllSettings = async function() {
  if (_settingsSaveInFlight) return;
  const portFields = [el('cfg-port'), el('cfg-advertised-port')].filter(field => field && !field.disabled);
  const invalidPort = portFields.find(field => !field.reportValidity());
  if (invalidPort) { invalidPort.focus(); return; }
  const payload = { ..._settingsConfig };
  if (!isEnvLocked('HOST')) payload.HOST = el('cfg-host')?.value.trim() || '0.0.0.0';
  if (!isEnvLocked('PORT')) payload.PORT = parseInt(el('cfg-port')?.value || '8000', 10);
  if (!isEnvLocked('DESKTOP_NAME')) payload.DESKTOP_NAME = el('cfg-desktop-name')?.value.trim() || '';
  if (!isEnvLocked('ADVERTISED_IPS')) payload.ADVERTISED_IPS = el('cfg-advertised-ips')?.value.trim() || '';
  if (!isEnvLocked('ADVERTISED_PORT')) payload.ADVERTISED_PORT = parseInt(el('cfg-advertised-port')?.value || '8000', 10);
  if (!isEnvLocked('TAILSCALE_IPS')) payload.TAILSCALE_IPS = el('cfg-tailscale-ips')?.value.trim() || '';
  if (!isEnvLocked('TAILSCALE_DNS_NAME')) payload.TAILSCALE_DNS_NAME = el('cfg-tailscale-dns')?.value.trim() || '';
  if (!isEnvLocked('BACKUP_ROOT')) payload.BACKUP_ROOT = el('cfg-backup-root')?.value.trim() || '';
  if (!isEnvLocked('VIDEO_PREVIEW_CACHE_DIR')) payload.VIDEO_PREVIEW_CACHE_DIR = el('cfg-preview-cache-dir')?.value.trim() || '';
  if (!isEnvLocked('VIDEO_PREVIEW_CACHE_MAX_BYTES')) {
    const gb = parseFloat(el('cfg-preview-max-gb')?.value || '10');
    if (Number.isFinite(gb) && gb > 0) payload.VIDEO_PREVIEW_CACHE_MAX_BYTES = Math.round(gb * (1024 ** 3));
  }
  if (!isEnvLocked('API_KEY')) payload.API_KEY = el('cfg-api-key')?.value.trim() || _settingsConfig.API_KEY;
  if (!isEnvLocked('REQUIRE_APPROVAL')) payload.REQUIRE_APPROVAL = el('cfg-require-approval')?.checked ?? true;
  if (!isEnvLocked('CORS_ORIGINS')) payload.CORS_ORIGINS = el('cfg-cors')?.value.trim() || '';
  if (!isEnvLocked('CORS_ALLOW_CREDENTIALS')) payload.CORS_ALLOW_CREDENTIALS = el('cfg-cors-creds')?.checked ?? false;
  if (!isEnvLocked('GOOGLE_DRIVE_API_KEY')) payload.GOOGLE_DRIVE_API_KEY = el('cfg-gdrive-key')?.value.trim() || '';

  const settingsRoot = el('settings-content');
  const settingsFields = qsa('#settings-content [id^="cfg-"]');
  const disabledBeforeSave = settingsFields.map(field => field.disabled);
  const saveButtons = qsa('#settings-content [data-settings-save]');
  const saveButtonLabels = saveButtons.map(button => button.textContent);
  _settingsSaveInFlight = true;
  if (settingsRoot) settingsRoot.setAttribute('aria-busy', 'true');
  settingsFields.forEach(field => { field.disabled = true; });
  saveButtons.forEach(button => { button.disabled = true; button.textContent = 'Saving…'; });
  try {
    const res = await api.post('/api/config', payload);
    const ignored = res?.ignored_locked_keys || [];
    showToast(ignored.length ? `Settings saved (env-managed skipped: ${ignored.join(', ')}).` : 'Settings saved successfully.');
    if (!isEnvLocked('API_KEY') && payload.API_KEY && payload.API_KEY !== _settingsConfig.API_KEY) {
      setApiKey(payload.API_KEY);
    }
    setTimeout(loadSettings, 800);
  } catch (e) {
    showToast(e.message, 'error');
  } finally {
    _settingsSaveInFlight = false;
    if (settingsRoot?.isConnected) settingsRoot.removeAttribute('aria-busy');
    settingsFields.forEach((field, index) => { if (field.isConnected) field.disabled = disabledBeforeSave[index]; });
    saveButtons.forEach((button, index) => {
      if (!button.isConnected) return;
      button.disabled = false;
      button.textContent = saveButtonLabels[index];
    });
  }
};

// ── 8. LIVE LOGS ────────────────────────────────────────────────────────────────

let _logLines = [];
let _logFilter = '';
let _logAutoScroll = true;

async function loadLogs() {
  try {
    const res = await api.get('/api/logs');
    _logLines = (res.logs || []).map(l => ({
      time: l.time,
      message: l.message,
      level: detectLogLevel(l.message),
    }));
    renderLogLines();
  } catch (_) {}
}

function detectLogLevel(msg) {
  if (!msg) return 'info';
  const m = msg.toLowerCase();
  if (m.includes('error') || m.includes('failed') || m.includes('exception') || m.includes('❌')) return 'error';
  if (m.includes('warn') || m.includes('⚠️') || m.includes('retry')) return 'warn';
  return 'info';
}

function updateLogCounts() {
  let info = 0, warn = 0, error = 0;
  for (const l of _logLines) {
    if (l.level === 'error') error++;
    else if (l.level === 'warn') warn++;
    else info++;
  }
  if (el('log-count-all')) el('log-count-all').textContent = String(_logLines.length);
  if (el('log-count-info')) el('log-count-info').textContent = String(info);
  if (el('log-count-warn')) el('log-count-warn').textContent = String(warn);
  if (el('log-count-error')) el('log-count-error').textContent = String(error);
}

function renderLogLines() {
  const con = el('log-output');
  updateLogCounts();
  if (!con) return;

  const filter = _logFilter.toLowerCase();
  const visible = filter
    ? _logLines.filter(l => l.message.toLowerCase().includes(filter) || l.level === filter)
    : _logLines;

  con.innerHTML = visible.map(l => {
    const t = new Date(l.time * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
    const color = l.level === 'error' ? 'text-red-400 font-semibold' : l.level === 'warn' ? 'text-amber-400' : 'text-zinc-300';
    return `<div class="flex gap-2.5 leading-relaxed"><span class="text-zinc-500 shrink-0 select-none">${t}</span><span class="${color}">${escHtml(l.message)}</span></div>`;
  }).join('');

  if (_logAutoScroll) con.scrollTop = con.scrollHeight;
}

window.setLogFilter = function(val) {
  _logFilter = val;
  qsa('.log-pill-btn').forEach(btn => {
    const txt = btn.textContent.trim().toLowerCase();
    const active = (!val && txt.startsWith('all')) || (val && txt.includes(val));
    btn.classList.toggle('ring-1', active);
    btn.classList.toggle('ring-blue-500', active);
  });
  renderLogLines();
};

window.toggleAutoScroll = function(cb) {
  _logAutoScroll = cb.checked;
};

window.copyAllLogs = function() {
  const text = _logLines.map(l => `[${new Date(l.time * 1000).toISOString()}] ${l.message}`).join('\n');
  navigator.clipboard.writeText(text).then(() => showToast('All logs copied to clipboard!'));
};

window.downloadServerLogs = function() {
  const text = _logLines.map(l => `[${new Date(l.time * 1000).toISOString()}] [${l.level.toUpperCase()}] ${l.message}`).join('\n');
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `phone-backup-logs-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
};

window.clearServerLogs = async function() {
  try {
    await api.post('/api/logs/clear');
    _logLines = [];
    renderLogLines();
    showToast('Logs cleared.');
  } catch (e) {
    showToast(e.message, 'error');
  }
};

// ── 9. SYNC HISTORY ─────────────────────────────────────────────────────────────

let _histPage = 0;
const HIST_PER_PAGE = 30;
let _histSessions = [];
let _histTotal = 0;

async function loadHistory(resetPage = false) {
  if (resetPage) _histPage = 0;
  const con = el('history-content');
  if (con) con.innerHTML = loadingSpinner();

  await populateHistDeviceFilter();

  try {
    const devId = el('hist-device-filter')?.value || '';
    const statusVal = el('hist-status-filter')?.value || '';
    const res = await api.get('/api/sync/history', {
      offset: _histPage * HIST_PER_PAGE,
      limit: HIST_PER_PAGE,
      device_id: devId,
      status: statusVal,
    });

    _histSessions = res.sessions || [];
    _histTotal = res.total ?? _histSessions.length;
    renderHistory();
  } catch (e) {
    if (con) con.innerHTML = errorBanner(e.message);
  }
}
window.loadHistory = loadHistory;

async function populateCleanupDeviceFilter() {
  const sel = el('cleanup-device-filter');
  if (!sel) return;
  if (!_devices || !_devices.length) {
    try {
      const res = await api.get('/api/admin/devices');
      _devices = res.devices || [];
    } catch (_) {}
  }
  const currentVal = sel.value;
  while (sel.children.length > 1) sel.removeChild(sel.lastChild);
  _devices.forEach(d => {
    const opt = document.createElement('option');
    opt.value = d.device_id;
    opt.textContent = `Device: ${d.display_name || d.device_name || d.device_id}`;
    sel.appendChild(opt);
  });
  if (currentVal) sel.value = currentVal;
}

async function populateHistDeviceFilter() {
  const sel = el('hist-device-filter');
  if (!sel) return;
  if (!_devices || !_devices.length) {
    try {
      const res = await api.get('/api/admin/devices');
      _devices = res.devices || [];
    } catch (_) {}
  }
  const currentVal = sel.value;
  while (sel.children.length > 1) {
    sel.removeChild(sel.lastChild);
  }
  _devices.forEach(d => {
    const opt = document.createElement('option');
    opt.value = d.device_id;
    opt.textContent = `Device: ${d.display_name || d.device_name || d.device_id}`;
    sel.appendChild(opt);
  });
  if (currentVal) sel.value = currentVal;
}

function renderHistory() {
  const con = el('history-content');
  if (!con) return;

  const totalPages = Math.max(1, Math.ceil(_histTotal / HIST_PER_PAGE));
  el('hist-page-lbl').textContent = `Page ${_histPage + 1} of ${totalPages}`;
  el('hist-prev-btn').disabled = _histPage <= 0;
  el('hist-next-btn').disabled = _histPage >= totalPages - 1;
  el('hist-total-badge').textContent = `${_histTotal} sync session(s) recorded`;

  if (!_histSessions.length) {
    con.innerHTML = emptyState('No sync history recorded', 'Sync session records will appear here after devices back up files.');
    return;
  }

  con.innerHTML = `
    <table class="w-full text-left text-xs">
      <thead class="bg-zinc-900 border-b border-zinc-800 text-zinc-400 font-semibold uppercase text-[10px] tracking-wider">
        <tr>
          <th class="p-3">Device</th>
          <th class="p-3">Files Backed Up</th>
          <th class="p-3">Total Transferred</th>
          <th class="p-3">Started At</th>
          <th class="p-3">Duration</th>
          <th class="p-3 text-right">Status</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-zinc-800/60 font-medium">
        ${_histSessions.map(s => {
          const dev = escHtml(s.device_name || s.device_id || 'Device');
          const filesCount = Number(s.files_uploaded ?? s.file_count ?? s.uploaded ?? 0) || 0;
          const files = filesCount.toLocaleString();
          const bytesCount = Number(s.bytes_uploaded ?? s.total_bytes ?? 0) || 0;
          const size = bytesCount > 0
            ? fmtBytes(bytesCount)
            : (filesCount > 0 ? '—' : '0 B');
          const start = fmtTs(s.started_at);
          const durSec = Number(s.duration_seconds ?? s.duration_sec ?? (s.duration_ms ? s.duration_ms / 1000 : 0)) || 0;
          const dur = formatDuration(durSec);
          const isError = s.status === 'failed' || s.outcome === 'failed' || (s.files_failed ?? s.errors ?? 0) > 0;
          const statusPill = isError
            ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-red-500/20 text-red-400">Failed</span>'
            : '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-400">Completed</span>';

          return `
          <tr class="hover:bg-zinc-800/30 transition">
            <td class="p-3 text-zinc-100">${dev}</td>
            <td class="p-3 text-zinc-300 font-mono">${files}</td>
            <td class="p-3 text-emerald-400 font-mono">${size}</td>
            <td class="p-3 text-zinc-400">${start}</td>
            <td class="p-3 text-zinc-400 font-mono">${dur}</td>
            <td class="p-3 text-right">${statusPill}</td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}

window.histPrevPage = function() {
  if (_histPage > 0) { _histPage--; loadHistory(); }
};
window.histNextPage = function() {
  _histPage++;
  loadHistory();
};

window.clearSyncHistoryModal = function() {
  openModal('confirm-modal');
  el('confirm-modal-title').textContent = 'Clear Sync History';
  el('confirm-modal-body').textContent = 'Remove all sync session history audit records? Backed-up files are not affected.';
  el('confirm-ok-btn').className = 'btn-danger';
  el('confirm-ok-btn').textContent = 'Clear All';
  el('confirm-ok-btn').onclick = async () => {
    try {
      await api.post('/api/sync/history/clear');
      closeModal('confirm-modal');
      _histPage = 0;
      loadHistory();
      showToast('Sync history cleared.');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };
};

// ── 10. SERVER FILESYSTEM EXPLORER MODAL ─────────────────────────────────────────

let _fsTargetInputId = null;
let _fsCurrentPath = '';
let _fsParentPath = null;
let _fsSelectedPath = '';

let _fsMode = 'folder'; // 'folder' | 'files'
const _fsSelectedFiles = new Map(); // path -> { path, name, size, modified_time, formatted_size, is_server_ref }
let _fsOnFileSelectCallback = null;
let _fsCurrentDirs = [];
let _fsCurrentFiles = [];

window.openServerFilePicker = function(callback, title = 'Select Server Files to Post') {
  _fsMode = 'files';
  _fsOnFileSelectCallback = callback;
  _fsSelectedFiles.clear();
  _fsTargetInputId = null;

  if (el('fs-modal-title')) el('fs-modal-title').textContent = title;
  if (el('fs-modal-subtitle')) el('fs-modal-subtitle').textContent = 'Select files or folders on the server. Reference paths are posted instantly without copying.';
  if (el('fs-select-btn')) el('fs-select-btn').textContent = 'Add Selected Files (0)';
  if (el('fs-select-all-btn')) el('fs-select-all-btn').classList.remove('hidden');
  if (el('fs-add-folder-btn')) el('fs-add-folder-btn').classList.remove('hidden');
  if (el('fs-new-folder-btn')) el('fs-new-folder-btn').classList.add('hidden');

  openModal('fs-explorer-modal');
  fsNavigateTo('');
};

window.openServerFilePickerForPost = function() {
  openServerFilePicker(files => {
    addServerFilesToPost(files);
  }, 'Select Server Files to Post');
};

window.openServerFilePickerForEditPost = function() {
  openServerFilePicker(async files => {
    if (!_editingPostGroupId) return;
    try {
      const paths = files.map(f => f.path);
      await api.post(`/api/admin/posts/${_editingPostGroupId}/items/add-paths`, { file_paths: paths });
      showToast(`Added ${paths.length} file reference(s) to post!`);
      openEditFilesModal(_editingPostGroupId);
      loadPosts();
    } catch (e) {
      showToast(`Failed to add files: ${e.message}`, 'error');
    }
  }, 'Add Server Files to Post');
};

window.openFsPickerFor = async function(inputId) {
  _fsMode = 'folder';
  _fsTargetInputId = inputId;
  _fsOnFileSelectCallback = null;
  _fsSelectedFiles.clear();

  if (el('fs-modal-title')) el('fs-modal-title').textContent = 'Server File & Folder Explorer';
  if (el('fs-modal-subtitle')) el('fs-modal-subtitle').textContent = 'Browse server filesystem directories.';
  if (el('fs-select-btn')) el('fs-select-btn').textContent = 'Select This Folder';
  if (el('fs-select-all-btn')) el('fs-select-all-btn').classList.add('hidden');
  if (el('fs-add-folder-btn')) el('fs-add-folder-btn').classList.add('hidden');
  if (el('fs-new-folder-btn')) el('fs-new-folder-btn').classList.remove('hidden');

  const currentVal = el(inputId)?.value.trim();
  openModal('fs-explorer-modal');
  await fsNavigateTo(currentVal || '');
};

// openExplorerAt — opens the FS explorer for browsing (not picking)
async function openExplorerAt(path) {
  _fsMode = 'folder';
  _fsTargetInputId = null;
  _fsOnFileSelectCallback = null;
  _fsSelectedFiles.clear();

  if (el('fs-modal-title')) el('fs-modal-title').textContent = 'Server File & Folder Explorer';
  if (el('fs-modal-subtitle')) el('fs-modal-subtitle').textContent = 'Browse server filesystem directories.';
  if (el('fs-select-btn')) el('fs-select-btn').textContent = 'Select This Folder';
  if (el('fs-select-all-btn')) el('fs-select-all-btn').classList.add('hidden');
  if (el('fs-add-folder-btn')) el('fs-add-folder-btn').classList.add('hidden');
  if (el('fs-new-folder-btn')) el('fs-new-folder-btn').classList.remove('hidden');

  openModal('fs-explorer-modal');
  await fsNavigateTo(path || '');
}
window.openExplorerAt = openExplorerAt;

window.fsNavigateTo = async function(path) {
  const listEl = el('fs-dir-list');
  if (listEl) listEl.innerHTML = loadingSpinner();

  try {
    const res = await api.get('/api/admin/fs/browse', { path: path || undefined });
    _fsCurrentPath = res.current_path;
    _fsParentPath = res.parent_path;
    _fsSelectedPath = res.current_path;
    _fsCurrentDirs = res.directories || [];
    _fsCurrentFiles = res.files || [];

    el('fs-path-input').value = res.current_path;
    el('fs-parent-btn').disabled = !res.parent_path;

    if (_fsMode === 'files') {
      fsUpdateFilesSelectionCount();
    } else {
      el('fs-selected-path-display').textContent = `Selected: ${res.current_path}`;
    }

    // Roots chips — use data-action="fs-navigate" data-path
    const rootsEl = el('fs-roots-chips');
    if (rootsEl && res.roots) {
      rootsEl.innerHTML = res.roots.map(r => `
        <button type="button" data-action="fs-navigate" data-path="${escHtml(r)}" class="chip text-[11px] py-0.5 px-2">
          📁 ${escHtml(r)}
        </button>`).join('');
    }

    renderFsDirectoryEntries(_fsCurrentDirs, _fsCurrentFiles);
  } catch (e) {
    if (listEl) listEl.innerHTML = errorBanner(e.message);
  }
};
const fsNavigateTo = window.fsNavigateTo;

window.fsNavigateParent = function() {
  if (_fsParentPath) fsNavigateTo(_fsParentPath);
};

function renderFsDirectoryEntries(dirs, files) {
  const listEl = el('fs-dir-list');
  if (!listEl) return;

  if (!dirs.length && !files.length) {
    listEl.innerHTML = '<div class="text-xs text-zinc-500 py-10 text-center">Empty directory.</div>';
    return;
  }

  const isFileMode = _fsMode === 'files';

  listEl.innerHTML = `
    <table class="w-full text-left text-xs">
      <thead class="bg-zinc-925 text-zinc-500 font-semibold border-b border-zinc-800 text-[10px] uppercase tracking-wider">
        <tr>
          ${isFileMode ? '<th class="p-2.5 w-10 text-center">✓</th>' : ''}
          <th class="p-2.5">Name</th>
          <th class="p-2.5">Size</th>
          <th class="p-2.5 text-right">Modified</th>
          ${isFileMode ? '<th class="p-2.5 text-right w-20">Action</th>' : ''}
        </tr>
      </thead>
      <tbody class="divide-y divide-zinc-800/40">
        ${dirs.map(d => `
        <tr class="hover:bg-blue-500/10 cursor-pointer transition select-none group">
          ${isFileMode ? '<td class="p-2.5 text-center text-zinc-600 font-mono text-[10px]">—</td>' : ''}
          <td class="p-2.5 flex items-center gap-2 font-medium text-zinc-200" data-action="fs-select-folder" data-path="${escHtml(d.path)}">
            <span class="text-base text-amber-400">📁</span>
            <span class="truncate hover:underline text-blue-300">${escHtml(d.name)}</span>
          </td>
          <td class="p-2.5 text-zinc-500 text-[11px]" data-action="fs-select-folder" data-path="${escHtml(d.path)}">Folder</td>
          <td class="p-2.5 text-right text-zinc-500 text-[11px]" data-action="fs-select-folder" data-path="${escHtml(d.path)}">${fmtTs(d.modified_time)}</td>
          ${isFileMode ? `
          <td class="p-2.5 text-right">
            <button type="button" data-action="fs-add-folder-files" data-path="${escHtml(d.path)}" class="chip text-[10px] py-0.5 px-2 hover:bg-blue-600 hover:text-white" title="Add all files in this subfolder">
              + Folder
            </button>
          </td>` : ''}
        </tr>`).join('')}
        ${files.map(f => {
          const isSelected = _fsSelectedFiles.has(f.path);
          const isVid = f.name.match(/\.(mp4|mov|avi|mkv)$/i);
          const isImg = f.name.match(/\.(jpg|jpeg|png|heic|heif|webp|gif|bmp|avif|tiff?)$/i);
          const isAudio = f.name.match(/\.(mp3|m4a|wav|flac|aac)$/i);
          const icon = isVid ? '🎥' : isImg ? '🖼️' : isAudio ? '🎵' : '📄';

          return `
          <tr class="hover:bg-blue-500/10 cursor-pointer transition select-none ${isSelected ? 'bg-blue-500/15' : 'text-zinc-400'}"
              data-action="fs-toggle-file"
              data-path="${escHtml(f.path)}"
              data-name="${escHtml(f.name)}"
              data-size="${f.size || 0}"
              data-mtime="${f.modified_time || 0}">
            ${isFileMode ? `
            <td class="p-2.5 text-center">
              <input type="checkbox" ${isSelected ? 'checked' : ''} class="pointer-events-none rounded border-zinc-700 text-blue-500 bg-zinc-800">
            </td>` : ''}
            <td class="p-2.5 flex items-center gap-2">
              <span class="text-base text-zinc-500">${icon}</span>
              <span class="truncate ${isSelected ? 'text-blue-300 font-semibold' : 'text-zinc-300'}">${escHtml(f.name)}</span>
            </td>
            <td class="p-2.5 font-mono text-[11px] text-zinc-500">${f.formatted_size}</td>
            <td class="p-2.5 text-right text-zinc-500 text-[11px]">${fmtTs(f.modified_time)}</td>
            ${isFileMode ? `
            <td class="p-2.5 text-right font-mono text-[11px]">
              <span class="${isSelected ? 'text-blue-400 font-semibold' : 'text-zinc-500'}">${isSelected ? '✓ Added' : 'Select'}</span>
            </td>` : ''}
          </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}

window.fsToggleFileSelection = function(path, name, size, mtime) {
  if (_fsSelectedFiles.has(path)) {
    _fsSelectedFiles.delete(path);
  } else {
    _fsSelectedFiles.set(path, {
      path,
      name,
      size: size || 0,
      modified_time: mtime || 0,
      is_server_ref: true,
    });
  }
  fsUpdateFilesSelectionCount();
  renderFsDirectoryEntries(_fsCurrentDirs, _fsCurrentFiles);
};

window.fsUpdateFilesSelectionCount = function() {
  const cnt = _fsSelectedFiles.size;
  if (el('fs-select-btn')) {
    el('fs-select-btn').textContent = cnt > 0 ? `Add Selected Files (${cnt})` : 'Add Selected Files';
  }
  if (el('fs-selected-path-display')) {
    let totalBytes = 0;
    _fsSelectedFiles.forEach(f => totalBytes += (f.size || 0));
    el('fs-selected-path-display').textContent = cnt > 0 ? `${cnt} file(s) selected (${fmtBytes(totalBytes)})` : `In: ${_fsCurrentPath}`;
  }
};

window.fsToggleSelectAllCurrentFiles = function() {
  if (!_fsCurrentFiles.length) return;
  const allSelected = _fsCurrentFiles.every(f => _fsSelectedFiles.has(f.path));
  if (allSelected) {
    _fsCurrentFiles.forEach(f => _fsSelectedFiles.delete(f.path));
  } else {
    _fsCurrentFiles.forEach(f => _fsSelectedFiles.set(f.path, {
      path: f.path,
      name: f.name,
      size: f.size || 0,
      modified_time: f.modified_time || 0,
      is_server_ref: true,
    }));
  }
  fsUpdateFilesSelectionCount();
  renderFsDirectoryEntries(_fsCurrentDirs, _fsCurrentFiles);
};

window.fsAddEntireCurrentFolder = function() {
  if (!_fsCurrentFiles.length) {
    showToast('No files in this folder to add.', 'warn');
    return;
  }
  _fsCurrentFiles.forEach(f => _fsSelectedFiles.set(f.path, {
    path: f.path,
    name: f.name,
    size: f.size || 0,
    modified_time: f.modified_time || 0,
    is_server_ref: true,
  }));
  fsUpdateFilesSelectionCount();
  renderFsDirectoryEntries(_fsCurrentDirs, _fsCurrentFiles);
  showToast(`Added all ${_fsCurrentFiles.length} file(s) from current folder.`);
};

window.fsAddFolderFilesToSelection = async function(folderPath) {
  try {
    const res = await api.get('/api/admin/fs/browse', { path: folderPath });
    const files = res.files || [];
    if (!files.length) {
      showToast('No files found in folder.', 'warn');
      return;
    }
    files.forEach(f => _fsSelectedFiles.set(f.path, {
      path: f.path,
      name: f.name,
      size: f.size || 0,
      modified_time: f.modified_time || 0,
      is_server_ref: true,
    }));
    fsUpdateFilesSelectionCount();
    renderFsDirectoryEntries(_fsCurrentDirs, _fsCurrentFiles);
    showToast(`Added ${files.length} file(s) from "${res.current_path.split(/[\\/]/).pop()}".`);
  } catch (e) {
    showToast(`Failed to load folder: ${e.message}`, 'error');
  }
};

function fsSelectFolder(folderPath) {
  _fsSelectedPath = folderPath;
  el('fs-selected-path-display').textContent = `Selected: ${folderPath}`;
  fsNavigateTo(folderPath);
}
window.fsSelectFolder = fsSelectFolder;

window.fsConfirmSelection = function() {
  if (_fsMode === 'files') {
    if (_fsSelectedFiles.size === 0) {
      showToast('Please select at least one file, or click "Add Whole Folder".', 'warn');
      return;
    }
    const files = Array.from(_fsSelectedFiles.values());
    if (typeof _fsOnFileSelectCallback === 'function') {
      _fsOnFileSelectCallback(files);
    }
    closeModal('fs-explorer-modal');
    return;
  }

  // Folder mode:
  if (_fsTargetInputId && el(_fsTargetInputId)) {
    const target = el(_fsTargetInputId);
    target.value = _fsSelectedPath;
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
  }
  closeModal('fs-explorer-modal');
  showToast(`Selected: ${_fsSelectedPath}`);
};

window.fsPromptNewFolder = async function() {
  const name = prompt('Enter new folder name:');
  if (!name) return;
  try {
    await api.post('/api/admin/fs/mkdir', {
      parent_path: _fsCurrentPath,
      folder_name: name,
    });
    showToast(`Created folder "${name}"`);
    fsNavigateTo(_fsCurrentPath);
  } catch (e) {
    showToast(e.message, 'error');
  }
};

// ── 11. WEBSOCKET & PAIRING APPROVALS ───────────────────────────────────────────

let _pendingPollInterval = null;

function initPendingConnectionPoller() {
  clearInterval(_pendingPollInterval);
  _pendingPollInterval = setInterval(pollPendingConnections, 3000);
}

async function pollPendingConnections() {
  try {
    const res = await api.get('/api/pending-connections');
    const pending = res.pending || [];
    if (pending.length > 0) {
      showPairingBanner(pending[0]);
    } else {
      hidePairingBanner();
    }
  } catch (_) {}
}

function showPairingBanner(req) {
  const banner = el('pairing-banner');
  if (!banner) return;
  el('pairing-device-name').textContent = req.name || req.display_name || 'Mobile Phone';
  el('pairing-device-ip').textContent = req.ip || '';
  el('pairing-approve-btn').onclick = () => resolveConnection(req.id, true);
  el('pairing-reject-btn').onclick = () => resolveConnection(req.id, false);
  banner.classList.remove('hidden');
}

function hidePairingBanner() {
  el('pairing-banner')?.classList.add('hidden');
}

async function resolveConnection(reqId, accepted) {
  try {
    await api.post('/api/pending-connections/resolve', { req_id: reqId, accepted });
    hidePairingBanner();
    if (accepted) {
      loadDevices();
      showToast('Device approved and connected successfully.');
    } else {
      showToast('Device pairing request rejected.');
    }
  } catch (e) {
    showToast(e.message, 'error');
  }
}

function initWebSocketListeners() {
  window.addEventListener('ws:connected', () => updateWsBadge(true));
  window.addEventListener('ws:disconnected', () => updateWsBadge(false));

  window.addEventListener('ws:log', e => {
    const { message, time } = e.detail;
    const level = detectLogLevel(message);
    _logLines.push({ time, message, level });
    if (_logLines.length > 600) _logLines.shift();

    if (_currentTab === 'logs') {
      const con = el('log-output');
      if (con) {
        const filter = _logFilter.toLowerCase();
        if (!filter || message.toLowerCase().includes(filter) || level === filter) {
          const t = new Date(time * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
          const color = level === 'error' ? 'text-red-400 font-semibold' : level === 'warn' ? 'text-amber-400' : 'text-zinc-300';
          con.insertAdjacentHTML('beforeend', `<div class="flex gap-2.5 leading-relaxed"><span class="text-zinc-500 shrink-0 select-none">${t}</span><span class="${color}">${escHtml(message)}</span></div>`);
          if (_logAutoScroll) con.scrollTop = con.scrollHeight;
        }
      }
    }

    mergeRecentActivities([{ time, message }]);
    if (_currentTab === 'logs') updateLogCounts();
    if (_currentTab === 'dashboard') renderDashboardActivities();
  });

  window.addEventListener('ws:pairing_request', () => {
    pollPendingConnections();
  });

  window.addEventListener('ws:pairing_resolved', () => {
    pollPendingConnections();
    if (_currentTab === 'devices') loadDevices();
    if (_currentTab === 'dashboard') refreshDashboard();
  });

  let _lastHealthRefreshTs = 0;
  window.addEventListener('ws:upload', e => {
    const { filename, done } = e.detail || {};
    if (done) {
      if (filename) showToast(`Backup received: ${filename}`);
      if (_currentTab === 'dashboard') refreshDashboard();
      if (_currentTab === 'devices') loadDevices();
    } else if (_currentTab === 'dashboard') {
      const now = Date.now();
      if (now - _lastHealthRefreshTs > 3000) {
        _lastHealthRefreshTs = now;
        refreshSystemHealth();
      }
    }
  });

  window.addEventListener('ws:new_share', e => {
    showToast(`New share group created: ${e.detail.caption || 'Shared post'}`);
    if (_currentTab === 'posts') loadPosts();
    if (_currentTab === 'all_posts') loadAllPosts();
  });
}

// ── 12. MODAL & PREVIEW SYSTEM ───────────────────────────────────────────────────

export function openModal(id) {
  el(id)?.classList.remove('hidden');
  el(id)?.classList.add('flex');
}

export function closeModal(id) {
  const modal = el(id);
  if (!modal) return;
  if (id === 'media-modal') stopMediaModalPlayback(true);
  if (id === 'post-gallery-modal') {
    _currentGalleryGroupId = null;
    _currentGalleryItems = [];
    _galleryNavSeq++;
  }
  modal.classList.remove('flex');
  modal.classList.add('hidden');
}

window.openModal = openModal;
window.closeModal = closeModal;

document.addEventListener('click', e => {
  if (e.target.classList.contains('modal-backdrop')) {
    closeModal(e.target.id);
  }
});

let _activePreviewMedia = null;
let _activePreviewList = [];
let _activePreviewIndex = -1;

function updateMediaModalNavUi() {
  const prevBtn = el('media-modal-prev-btn');
  const nextBtn = el('media-modal-next-btn');
  const counter = el('media-modal-counter');

  if (_activePreviewList.length > 1 && _activePreviewIndex >= 0) {
    prevBtn?.classList.remove('hidden');
    nextBtn?.classList.remove('hidden');
    counter?.classList.remove('hidden');

    if (prevBtn) prevBtn.disabled = _activePreviewIndex <= 0;
    if (nextBtn) nextBtn.disabled = _activePreviewIndex >= _activePreviewList.length - 1;
    if (counter) counter.textContent = `${_activePreviewIndex + 1} / ${_activePreviewList.length}`;
  } else {
    prevBtn?.classList.add('hidden');
    nextBtn?.classList.add('hidden');
    counter?.classList.add('hidden');
  }
}

function stopMediaModalPlayback(resetList = true) {
  if (resetList) {
    _activePreviewList = [];
    _activePreviewIndex = -1;
    updateMediaModalNavUi();
  }
  const content = el('media-modal-content');
  const mediaElements = new Set(content ? content.querySelectorAll('video, audio') : []);
  if (_activePreviewMedia) mediaElements.add(_activePreviewMedia);
  mediaElements.forEach(media => {
    media.autoplay = false;
    media.muted = true;
    media.volume = 0;
    media.pause();
    try { media.currentTime = 0; } catch (_) {}
    media.srcObject = null;
    media.removeAttribute('src');
    media.querySelectorAll('source').forEach(source => source.remove());
    media.load();
    media.remove();
  });
  content?.replaceChildren();
  _activePreviewMedia = null;
}

function navigateMediaPreview(direction) {
  if (!_activePreviewList.length || _activePreviewIndex < 0) return false;
  const nextIdx = _activePreviewIndex + direction;
  if (nextIdx >= 0 && nextIdx < _activePreviewList.length) {
    _activePreviewIndex = nextIdx;
    const item = _activePreviewList[nextIdx];
    const isVideo = /\.(mp4|mov|avi|mkv|webm|m4v)$/i.test(item.name || '');
    const category = isVideo ? 'videos' : 'photos';
    const previewUrl = item.preview_url || item.download_url;
    openMediaPreviewUrl(previewUrl, category, false);
    updateMediaModalNavUi();
    return true;
  }
  return false;
}
window.navigateMediaPreview = navigateMediaPreview;

function openMediaPreviewUrl(url, cat = 'photos', resetList = true) {
  openModal('media-modal');
  const cont = el('media-modal-content');
  if (!cont) return;
  stopMediaModalPlayback(resetList);

  if (cat === 'videos' || (url && url.match(/\.(mp4|mov|mkv|webm)$/i))) {
    const video = document.createElement('video');
    video.src = url;
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    video.className = 'max-h-[75vh] max-w-full rounded-xl shadow-2xl mx-auto';
    video.onerror = () => {
      cont.innerHTML = `<div class="preview-error-card p-8 text-center text-sm"><div class="text-3xl mb-2">⚠️</div><div class="font-semibold text-zinc-200">Unable to load video</div><div class="text-xs text-zinc-400 mt-1">The video stream is unavailable or cannot be decoded.</div></div>`;
    };
    _activePreviewMedia = video;
    cont.replaceChildren(video);
  } else {
    const img = document.createElement('img');
    img.src = url;
    img.className = 'max-h-[75vh] max-w-full rounded-xl object-contain shadow-2xl mx-auto';
    img.onerror = () => {
      cont.innerHTML = `<div class="preview-error-card p-8 text-center text-sm"><div class="text-3xl mb-2">⚠️</div><div class="font-semibold text-zinc-200">Unable to load image</div><div class="text-xs text-zinc-400 mt-1">The image file could not be retrieved from the server.</div></div>`;
    };
    cont.replaceChildren(img);
  }
}
window.openMediaPreviewUrl = openMediaPreviewUrl;

const mediaModal = el('media-modal');
if (mediaModal) {
  new MutationObserver(() => {
    if (mediaModal.classList.contains('hidden')) stopMediaModalPlayback(true);
  }).observe(mediaModal, { attributes: true, attributeFilter: ['class'] });
}

document.addEventListener('keydown', e => {
  const targetTag = (e.target && e.target.tagName) || '';
  if (targetTag === 'INPUT' || targetTag === 'TEXTAREA' || e.target?.isContentEditable) {
    return;
  }

  const mediaModalEl = el('media-modal');
  const isMediaOpen = mediaModalEl && !mediaModalEl.classList.contains('hidden');
  if (isMediaOpen) {
    if (e.key === 'Escape') {
      closeModal('media-modal');
      e.preventDefault();
      return;
    }
    if (e.key === 'ArrowLeft') {
      if (navigateMediaPreview(-1)) {
        e.preventDefault();
        return;
      }
    } else if (e.key === 'ArrowRight') {
      if (navigateMediaPreview(1)) {
        e.preventDefault();
        return;
      }
    }
  }

  const galleryModal = el('post-gallery-modal');
  const isGalleryOpen = galleryModal && !galleryModal.classList.contains('hidden');
  if (isGalleryOpen && !isMediaOpen) {
    if (e.key === 'Escape') {
      closeModal('post-gallery-modal');
      e.preventDefault();
      return;
    }
    if (e.key === 'ArrowLeft') {
      if (galleryNavigatePost(-1)) {
        e.preventDefault();
        return;
      }
    } else if (e.key === 'ArrowRight') {
      if (galleryNavigatePost(1)) {
        e.preventDefault();
        return;
      }
    }
  }

  if (e.key === 'Escape') {
    const openModals = document.querySelectorAll('.modal-backdrop:not(.hidden)');
    if (openModals.length > 0) {
      const topModal = openModals[openModals.length - 1];
      closeModal(topModal.id);
      e.preventDefault();
      return;
    }
  }
});

// ── 13. UI NOTIFICATIONS & PRIMITIVES ───────────────────────────────────────────

export function showToast(message, type = 'success') {
  const container = el('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  const typeClass = type === 'error' ? 'toast-error' : type === 'warn' ? 'toast-warn' : 'toast-success';
  const icon = type === 'error' ? '✕' : type === 'warn' ? '!' : '✓';
  toast.className = `admin-toast ${typeClass}`;
  toast.innerHTML = `<span class="toast-badge-icon" aria-hidden="true">${icon}</span> <span class="toast-msg">${escHtml(message)}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px) scale(0.92)';
    setTimeout(() => toast.remove(), 260);
  }, 3500);
}
window.showToast = showToast;

function loadingSpinner(extra = '') {
  return `<div class="admin-skeleton ${extra}" role="status" aria-label="Loading">
    <span class="sr-only">Loading…</span>
    <i class="admin-skeleton-line wide"></i><i class="admin-skeleton-line medium"></i>
    <div class="admin-skeleton-row"><i></i><i></i><i></i></div>
  </div>`;
}

function emptyState(title, subtitle = '') {
  return `<div class="flex flex-col items-center justify-center py-16 text-center gap-2">
    <div class="w-12 h-12 rounded-2xl bg-zinc-800/80 border border-zinc-700/60 flex items-center justify-center mb-1 text-xl">📦</div>
    <div class="text-zinc-200 font-bold text-sm">${title}</div>
    ${subtitle ? `<div class="text-xs text-zinc-500 max-w-sm">${subtitle}</div>` : ''}
  </div>`;
}

function errorBanner(msg) {
  return `<div class="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs">
    <svg class="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z"/></svg>
    <span>${escHtml(msg)}</span>
  </div>`;
}

// ── 14. BOOTSTRAP ──────────────────────────────────────────────────────────────

async function boot() {
  initTheme();

  const sidebarCollapsed = localStorage.getItem('pb_admin_sidebar_collapsed') === 'true';
  el('app-shell')?.classList.toggle('sidebar-collapsed', sidebarCollapsed);
  el('sidebar-collapse-btn')?.setAttribute('aria-label', sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar');
  el('sidebar-collapse-btn')?.setAttribute('title', sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar');
  el('sidebar-collapse-btn')?.addEventListener('click', () => {
    const collapsed = el('app-shell')?.classList.toggle('sidebar-collapsed') || false;
    localStorage.setItem('pb_admin_sidebar_collapsed', String(collapsed));
    el('sidebar-collapse-btn')?.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    el('sidebar-collapse-btn')?.setAttribute('title', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
  });

  el('admin-command-trigger')?.addEventListener('click', openAdminCommandPalette);
  el('admin-command-search')?.addEventListener('input', () => { _adminCommandIndex = 0; renderAdminCommandResults(); });
  el('admin-command-results')?.addEventListener('click', event => {
    const option = event.target.closest('[data-admin-command-tab]');
    if (!option) return;
    const index = [...event.currentTarget.querySelectorAll('[data-admin-command-tab]')].indexOf(option);
    activateAdminCommand(index);
  });
  el('admin-command-palette')?.addEventListener('click', event => {
    if (event.target === event.currentTarget) closeAdminCommandPalette();
  });
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openAdminCommandPalette();
      return;
    }
    if (el('admin-command-palette')?.classList.contains('hidden')) return;
    const options = el('admin-command-results')?.querySelectorAll('[data-admin-command-tab]') || [];
    if (event.key === 'Escape') { closeAdminCommandPalette(); event.preventDefault(); }
    else if (event.key === 'ArrowDown' && options.length) { _adminCommandIndex = (_adminCommandIndex + 1) % options.length; renderAdminCommandResults(); event.preventDefault(); }
    else if (event.key === 'ArrowUp' && options.length) { _adminCommandIndex = (_adminCommandIndex - 1 + options.length) % options.length; renderAdminCommandResults(); event.preventDefault(); }
    else if (event.key === 'Enter') { activateAdminCommand(); event.preventDefault(); }
    else if (event.key === 'Tab') {
      const focusable = [el('admin-command-search'), ...options];
      const current = focusable.indexOf(document.activeElement);
      const next = event.shiftKey ? (current <= 0 ? focusable.length - 1 : current - 1) : (current + 1) % focusable.length;
      if (focusable.length) { focusable[next]?.focus(); event.preventDefault(); }
    }
  });
  document.addEventListener('change', event => {
    if (event.target.id === 'admin-settings-theme') applyTheme(event.target.value);
  });

  el('mobile-menu-btn')?.addEventListener('click', () => {
    const shell = el('app-shell');
    const open = shell?.classList.toggle('sidebar-open') || false;
    el('mobile-menu-btn')?.setAttribute('aria-expanded', String(open));
  });
  el('sidebar-scrim')?.addEventListener('click', closeMobileSidebar);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeMobileSidebar();
  });

  // Wire nav tab clicks
  qsa('[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
  });

  // Wire login form
  el('login-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const key = el('login-key-input').value.trim();
    if (!key) { el('login-error').textContent = 'Please enter your API key.'; return; }
    el('login-btn').disabled = true;
    el('login-btn').textContent = 'Connecting…';
    await tryLogin(key);
    el('login-btn').disabled = false;
    el('login-btn').textContent = 'Connect to Server';
  });

  // Search bindings
  let devTimer;
  el('devices-search')?.addEventListener('input', () => {
    clearTimeout(devTimer);
    devTimer = setTimeout(() => renderDevices(_devices), 200);
  });

  let postTimer;
  el('posts-search')?.addEventListener('input', () => {
    clearTimeout(postTimer);
    postTimer = setTimeout(() => { _postsPage = 0; loadPosts(); }, 250);
  });

  let allPostsTimer;
  el('all-posts-search')?.addEventListener('input', () => {
    clearTimeout(allPostsTimer);
    allPostsTimer = setTimeout(() => { _allPostsPage = 0; loadAllPosts(); }, 250);
  });

  el('all-posts-device-filter')?.addEventListener('change', () => {
    _allPostsPage = 0;
    loadAllPosts();
  });

  let devFilesTimer;
  el('device-files-search')?.addEventListener('input', () => {
    clearTimeout(devFilesTimer);
    devFilesTimer = setTimeout(() => {
      const q = el('device-files-search').value.trim();
      const cat = el('device-files-cat').value;
      fetchDeviceFiles(_currentModalDeviceId, q, cat);
    }, 250);
  });

  // Init dropzone
  initDropZone();

  // Auto-login with saved key
  const storedKey = getApiKey();
  if (storedKey) {
    const ok = await tryLogin(storedKey);
    if (!ok) {
      el('login-error').textContent = 'Saved session expired. Please log in again.';
    }
  }
}

document.addEventListener('DOMContentLoaded', boot);
