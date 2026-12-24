/**
 * extensions.js — Docker Stack Telemetry, Browser Sessions, Cleanup Audit,
 * Pairing QR Modal, and Comment Moderation for Web Admin Console.
 */

import { api } from './api.js';

function el(id) { return document.getElementById(id); }

function escHtml(str) {
  const d = document.createElement('div');
  d.textContent = str || '';
  return d.innerHTML;
}

function fmtTs(ts) {
  if (!ts) return 'Never';
  const ms = Number(ts) > 1e11 ? Number(ts) : Number(ts) * 1000;
  return new Date(ms).toLocaleString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
  });
}

function fmtRel(ts) {
  if (!ts) return 'Never';
  const ms = Number(ts) > 1e11 ? Number(ts) : Number(ts) * 1000;
  const secs = Math.floor((Date.now() - ms) / 1000);
  if (secs < 60) return 'Just now';
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  return `${Math.floor(secs / 86400)}d ago`;
}

// ── 1. Docker Stack Health & Active Transfers ─────────────────────────────────

export async function refreshSystemHealth() {
  const healthHost = el('dash-stack-health');
  const transfersHost = el('dash-active-transfers');
  if (!healthHost && !transfersHost) return;

  try {
    const data = await api.get('/api/admin/system/health');
    renderSystemHealth(data);
  } catch (e) {
    if (healthHost) {
      healthHost.innerHTML = `<div class="text-xs text-zinc-400">System telemetry unavailable: ${escHtml(e.message)}</div>`;
    }
  }
}

function renderDiskTile(title, disk) {
  if (!disk || !disk.available) {
    return `
      <div class="p-3 rounded-xl bg-zinc-900/60 border border-zinc-800/80">
        <div class="text-[11px] font-semibold text-zinc-400">${escHtml(title)}</div>
        <div class="text-xs text-zinc-500 mt-1">Unavailable</div>
      </div>`;
  }
  const pct = Math.min(100, Math.max(0, Number(disk.used_percent || 0)));
  const barColor = pct >= 90 ? 'bg-red-500' : pct >= 75 ? 'bg-amber-400' : 'bg-blue-500';
  return `
    <div class="p-3 rounded-xl bg-zinc-900/60 border border-zinc-800/80 space-y-1.5">
      <div class="flex items-center justify-between text-[11px]">
        <span class="font-semibold text-zinc-200">${escHtml(title)}</span>
        <span class="font-mono text-zinc-400">${pct}%</span>
      </div>
      <div class="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
        <div class="h-full ${barColor} rounded-full" style="width:${pct}%"></div>
      </div>
      <div class="text-[10px] text-zinc-400 font-mono truncate" title="${escHtml(disk.path)}">
        ${escHtml(disk.formatted_free)} free of ${escHtml(disk.formatted_total)}
      </div>
    </div>`;
}

function renderSystemHealth(data) {
  const healthHost = el('dash-stack-health');
  if (healthHost) {
    const db = data.database || {};
    const redis = data.redis || {};
    const celery = data.celery || {};
    const storage = data.storage || {};
    const workers = celery.workers || [];
    const queues = redis.queue_lengths || {};
    const queuedTotal = Object.values(queues).reduce((s, v) => s + Number(v || 0), 0);

    healthHost.innerHTML = `
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="p-3 rounded-xl bg-zinc-900/60 border border-zinc-800/80 space-y-1">
          <div class="flex items-center justify-between text-[11px]">
            <span class="font-semibold text-zinc-200">Database (${escHtml((db.backend || 'sqlite').toUpperCase())})</span>
            <span class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${db.ok ? 'bg-emerald-500/20 text-emerald-400' : 'bg-red-500/20 text-red-400'}">${db.ok ? 'Healthy' : 'Error'}</span>
          </div>
          <div class="text-sm font-bold text-zinc-100 font-mono">${escHtml(db.formatted_size || '—')}</div>
          <div class="text-[10px] text-zinc-500">Catalog size</div>
        </div>

        <div class="p-3 rounded-xl bg-zinc-900/60 border border-zinc-800/80 space-y-1">
          <div class="flex items-center justify-between text-[11px]">
            <span class="font-semibold text-zinc-200">Redis &amp; Queues</span>
            <span class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${redis.ok ? 'bg-emerald-500/20 text-emerald-400' : 'bg-zinc-800 text-zinc-400'}">${redis.ok ? `${redis.latency_ms} ms` : (redis.enabled ? 'Offline' : 'Disabled')}</span>
          </div>
          <div class="text-sm font-bold text-zinc-100 font-mono">${escHtml(redis.used_memory_human || '—')}</div>
          <div class="text-[10px] text-zinc-500">${redis.ok ? `${redis.connected_clients || 0} clients · ${queuedTotal} queued` : 'In-memory mode'}</div>
        </div>

        <div class="p-3 rounded-xl bg-zinc-900/60 border border-zinc-800/80 space-y-1">
          <div class="flex items-center justify-between text-[11px]">
            <span class="font-semibold text-zinc-200">Celery Workers</span>
            <span class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${workers.length ? 'bg-emerald-500/20 text-emerald-400' : 'bg-zinc-800 text-zinc-400'}">${celery.enabled ? `${workers.length} online` : 'Disabled'}</span>
          </div>
          <div class="text-sm font-bold text-zinc-100 font-mono">${Number(celery.active_tasks || 0)} active</div>
          <div class="text-[10px] text-zinc-500 truncate">${workers.length ? workers.map(w => escHtml(w.name.split('@')[0])).join(', ') : 'Video / Rewind / Indexing'}</div>
        </div>

        ${renderDiskTile('Backup Disk', storage.backup_root)}
      </div>
      ${storage.app_data?.available || storage.upload_chunks?.sessions ? `
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
        ${renderDiskTile('App Data & Caches Disk', storage.app_data)}
        <div class="p-3 rounded-xl bg-zinc-900/60 border border-zinc-800/80 flex items-center justify-between gap-3">
          <div>
            <div class="text-[11px] font-semibold text-zinc-200">Resumable Upload Staging</div>
            <div class="text-xs text-zinc-400 mt-0.5 font-mono">${Number(storage.upload_chunks?.sessions || 0)} session(s) · ${escHtml(storage.upload_chunks?.formatted_bytes || '0 B')}</div>
          </div>
          <button type="button" data-action="clean-upload-chunks" class="btn-secondary text-[11px] py-1 px-2.5">Clean Stale</button>
        </div>
      </div>` : ''}`;
  }

  const transfersHost = el('dash-active-transfers');
  if (transfersHost) {
    const active = data.active_transfers || [];
    if (!active.length) {
      transfersHost.innerHTML = '<div class="text-xs text-zinc-500 py-4 text-center">No active uploads right now.</div>';
    } else {
      transfersHost.innerHTML = active.map(item => `
        <div class="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/25 text-xs">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-2 h-2 rounded-full bg-blue-400 animate-pulse shrink-0"></span>
            <div class="min-w-0">
              <div class="font-semibold text-zinc-100 truncate">${escHtml(item.device_name || item.device_id || 'Device')}</div>
              <div class="text-[11px] text-zinc-400 truncate">${escHtml(item.message || 'Transferring…')}</div>
            </div>
          </div>
          <span class="text-[10px] font-mono text-zinc-400 shrink-0">${fmtRel(item.time)}</span>
        </div>`).join('');
    }
  }
}

// ── 2. Pairing QR Modal ───────────────────────────────────────────────────────

export async function openPairingQrModal(preferredUrl = '') {
  window.openModal?.('pairing-qr-modal');
  const body = el('pairing-qr-body');
  if (!body) return;
  body.innerHTML = '<div class="text-xs text-zinc-400 py-8 text-center">Generating pairing QR…</div>';
  try {
    const res = await api.get('/api/admin/pairing-qr', preferredUrl ? { url: preferredUrl } : undefined);
    body.innerHTML = `
      <div class="flex flex-col items-center text-center space-y-4">
        <div class="p-3 bg-white rounded-2xl shadow-md w-48 h-48 flex items-center justify-center">
          ${String(res.qr_svg || '').startsWith('<svg') ? res.qr_svg : '<span class="text-xs text-zinc-500">QR unavailable</span>'}
        </div>
        <div class="w-full">
          <div class="text-[11px] text-zinc-400 mb-1">Server Endpoint URL</div>
          <div class="flex items-center gap-2">
            <input id="pairing-qr-url-input" class="input text-xs font-mono flex-1" value="${escHtml(res.url || '')}" readonly>
            <button type="button" data-action="copy-url" data-url="${escHtml(res.url || '')}" class="btn-primary text-xs">Copy</button>
          </div>
        </div>
        <p class="text-[11px] text-zinc-400">Open the Phone Backup Android app, tap Scan or Enter Server URL, and enter your API key when prompted.</p>
      </div>`;
  } catch (e) {
    body.innerHTML = `<div class="text-xs text-red-400 py-6 text-center">${escHtml(e.message)}</div>`;
  }
}

// ── 3. Browser Sessions Manager ───────────────────────────────────────────────

export async function loadBrowserSessions() {
  const con = el('sessions-content');
  if (!con) return;
  con.innerHTML = '<div class="text-xs text-zinc-400 py-8 text-center">Loading active browser sessions…</div>';
  try {
    const res = await api.get('/api/admin/sessions');
    const sessions = res.sessions || [];
    const badge = el('sessions-total-badge');
    if (badge) badge.textContent = `${sessions.length} active session${sessions.length === 1 ? '' : 's'}`;
    if (!sessions.length) {
      con.innerHTML = '<div class="text-xs text-zinc-500 py-10 text-center">No active QR-linked browser sessions.</div>';
      return;
    }
    con.innerHTML = `
      <table class="w-full text-left text-xs">
        <thead class="bg-zinc-900 border-b border-zinc-800 text-zinc-400 font-semibold uppercase text-[10px] tracking-wider">
          <tr>
            <th class="p-3">Device</th>
            <th class="p-3">Session ID</th>
            <th class="p-3">Linked At</th>
            <th class="p-3">Expires</th>
            <th class="p-3 text-right">Action</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-zinc-800/60">
          ${sessions.map(s => `
            <tr class="hover:bg-zinc-800/30 transition">
              <td class="p-3">
                <div class="font-semibold text-zinc-100">${escHtml(s.display_name || s.device_id)}</div>
                <div class="text-[10px] text-zinc-500 font-mono">${escHtml(s.device_ip || s.device_id)}</div>
              </td>
              <td class="p-3 font-mono text-zinc-400">${escHtml(s.session_id)}…</td>
              <td class="p-3 text-zinc-400">${escHtml(fmtTs(s.created_at))}</td>
              <td class="p-3 text-zinc-400">${escHtml(fmtTs(s.expires_at))}</td>
              <td class="p-3 text-right">
                <button type="button" data-action="revoke-web-session" data-device-id="${escHtml(s.device_id)}" data-session-id="${escHtml(s.session_id)}" class="btn-danger text-xs py-1 px-2.5">Revoke</button>
              </td>
            </tr>`).join('')}
        </tbody>
      </table>`;
  } catch (e) {
    con.innerHTML = `<div class="text-xs text-red-400 p-4">${escHtml(e.message)}</div>`;
  }
}

export async function revokeBrowserSession(deviceId, sessionId) {
  try {
    await api.delete(`/api/admin/sessions/${encodeURIComponent(deviceId)}/${encodeURIComponent(sessionId)}`);
    window.showToast?.('Browser session revoked.');
    await loadBrowserSessions();
  } catch (e) {
    window.showToast?.(e.message, 'error');
  }
}

// ── 4. Cleanup Audit Log ──────────────────────────────────────────────────────

let _cleanupPage = 0;
const CLEANUP_PAGE_SIZE = 50;

export async function loadCleanupAudit(reset = false) {
  if (reset) _cleanupPage = 0;
  const con = el('cleanup-audit-content');
  if (!con) return;
  con.innerHTML = '<div class="text-xs text-zinc-400 py-8 text-center">Loading cleanup audit log…</div>';
  try {
    const devId = el('cleanup-device-filter')?.value || '';
    const res = await api.get('/api/admin/cleanup-log', {
      device_id: devId || undefined,
      offset: _cleanupPage * CLEANUP_PAGE_SIZE,
      limit: CLEANUP_PAGE_SIZE,
    });
    const entries = res.entries || [];
    const total = Number(res.total || 0);
    const totalPages = Math.max(1, Math.ceil(total / CLEANUP_PAGE_SIZE));
    const badge = el('cleanup-total-badge');
    if (badge) badge.textContent = `${total.toLocaleString()} deletion(s) · ${res.formatted_total_bytes || '0 B'} freed`;
    const lbl = el('cleanup-page-lbl');
    if (lbl) lbl.textContent = `Page ${_cleanupPage + 1} of ${totalPages}`;
    if (el('cleanup-prev-btn')) el('cleanup-prev-btn').disabled = _cleanupPage <= 0;
    if (el('cleanup-next-btn')) el('cleanup-next-btn').disabled = _cleanupPage >= totalPages - 1;

    if (!entries.length) {
      con.innerHTML = '<div class="text-xs text-zinc-500 py-10 text-center">No Free-Up-Space phone deletions recorded yet.</div>';
      return;
    }
    con.innerHTML = `
      <table class="w-full text-left text-xs">
        <thead class="bg-zinc-900 border-b border-zinc-800 text-zinc-400 font-semibold uppercase text-[10px] tracking-wider">
          <tr>
            <th class="p-3">Device</th>
            <th class="p-3">File Path</th>
            <th class="p-3">Freed Size</th>
            <th class="p-3 text-right">Deleted At</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-zinc-800/60">
          ${entries.map(r => `
            <tr class="hover:bg-zinc-800/30 transition">
              <td class="p-3 text-zinc-200 font-semibold">${escHtml(r.display_name || r.source_id)}</td>
              <td class="p-3 font-mono text-zinc-400 truncate max-w-md" title="${escHtml(r.path)}">${escHtml(r.path)}</td>
              <td class="p-3 font-mono text-emerald-400">${escHtml(r.formatted_size)}</td>
              <td class="p-3 text-right text-zinc-400">${escHtml(fmtTs(r.deleted_at))}</td>
            </tr>`).join('')}
        </tbody>
      </table>`;
  } catch (e) {
    con.innerHTML = `<div class="text-xs text-red-400 p-4">${escHtml(e.message)}</div>`;
  }
}

export function cleanupPrevPage() { if (_cleanupPage > 0) { _cleanupPage--; loadCleanupAudit(); } }
export function cleanupNextPage() { _cleanupPage++; loadCleanupAudit(); }

// ── 5. Post Comments & Reactions Moderation Modal ─────────────────────────────

export async function openPostCommentsModModal(groupId) {
  window.openModal?.('comments-mod-modal');
  const body = el('comments-mod-body');
  if (!body) return;
  body.innerHTML = '<div class="text-xs text-zinc-400 py-8 text-center">Loading comments &amp; reactions…</div>';
  try {
    const res = await api.get(`/api/admin/posts/${encodeURIComponent(groupId)}/comments`);
    const comments = res.comments || [];
    const counts = res.reactions?.counts || {};
    const rxBadges = Object.entries(counts)
      .filter(([, c]) => Number(c) > 0)
      .map(([em, c]) => `<span class="chip text-xs">${escHtml(em)} ${Number(c)}</span>`)
      .join('');

    body.innerHTML = `
      <div class="space-y-4">
        <div>
          <div class="section-header">Reactions Summary</div>
          <div class="flex flex-wrap gap-2">${rxBadges || '<span class="text-xs text-zinc-500">No reactions yet.</span>'}</div>
        </div>
        <div>
          <div class="section-header">Comments (${comments.length})</div>
          <div class="space-y-2 max-h-72 overflow-y-auto">
            ${comments.length ? comments.map(c => `
              <div class="p-3 rounded-xl bg-zinc-950 border border-zinc-800 flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <div class="text-xs font-semibold text-zinc-100">${escHtml(c.display_name || c.source_id)} <span class="text-[10px] font-normal text-zinc-500 ml-1">${escHtml(fmtTs(c.created_at))}</span></div>
                  <div class="text-xs text-zinc-300 mt-1 break-words">${escHtml(c.text)}</div>
                </div>
                <button type="button" data-action="admin-delete-comment" data-comment-id="${escHtml(String(c.id))}" data-group-id="${escHtml(groupId)}" class="btn-danger text-[11px] py-1 px-2 shrink-0">Delete</button>
              </div>`).join('') : '<div class="text-xs text-zinc-500 py-4 text-center">No comments on this post.</div>'}
          </div>
        </div>
      </div>`;
  } catch (e) {
    body.innerHTML = `<div class="text-xs text-red-400 py-6 text-center">${escHtml(e.message)}</div>`;
  }
}

export async function deleteAdminComment(commentId, groupId) {
  try {
    await api.delete(`/api/admin/comments/${encodeURIComponent(commentId)}`);
    window.showToast?.('Comment removed.');
    await openPostCommentsModModal(groupId);
  } catch (e) {
    window.showToast?.(e.message, 'error');
  }
}
