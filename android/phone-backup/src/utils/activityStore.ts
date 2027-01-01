import { useCallback, useEffect, useMemo, useState } from 'react';
import { DeviceEventEmitter } from 'react-native';
import {
  getActivityInboxRaw,
  setActivityInboxRaw,
  clearActivityInboxRaw,
  getDeviceId,
  getNotificationPrefs,
} from '../../settings';
import {
  getPendingShareNotifications,
  markShareNotificationsSeen,
} from '../../downloader';
import {
  showCommentNotification,
  showNewSharePostNotification,
  showReactionNotification,
  showRecapReadyNotification,
} from '../../notificationService';
import { getFailedUploadsSummary } from '@/utils/failedUploadsStore';

async function readPrefsSafe(): Promise<Record<string, any>> {
  try {
    return (await getNotificationPrefs()) || {};
  } catch {
    return {};
  }
}

export type ActivityCategory =
  | 'share'
  | 'comment'
  | 'reaction'
  | 'rewind'
  | 'memory'
  | 'pairing'
  | 'failed_sync';

export type ActivityItem = {
  id: string;
  category: ActivityCategory;
  title: string;
  body: string;
  createdAt: number; // epoch ms
  read: boolean;
  route: string;
  serverGroupId?: string;
  meta?: Record<string, any>;
};

const MAX_ACTIVITY_ITEMS = 100;

export function buildFeedTargetRoute(opts: {
  groupId?: string | null;
  mediaId?: number | string | null;
  openComments?: boolean;
  commentId?: number | string | null;
  parentCommentId?: number | string | null;
}): string {
  const qp: string[] = [];
  if (opts.groupId) qp.push(`groupId=${encodeURIComponent(String(opts.groupId))}`);
  if (opts.mediaId != null && opts.mediaId !== '' && opts.mediaId !== 'unknown') {
    qp.push(`mediaId=${encodeURIComponent(String(opts.mediaId))}`);
  }
  if (opts.openComments) qp.push('openComments=1');
  if (opts.commentId != null && opts.commentId !== '') {
    qp.push(`commentId=${encodeURIComponent(String(opts.commentId))}`);
  }
  if (opts.parentCommentId != null && opts.parentCommentId !== '') {
    qp.push(`parentCommentId=${encodeURIComponent(String(opts.parentCommentId))}`);
  }
  return qp.length > 0 ? `/feed?${qp.join('&')}` : '/feed';
}

export function buildReelTargetRoute(opts: {
  mediaId?: number | string | null;
  openComments?: boolean;
  commentId?: number | string | null;
}): string {
  const qp: string[] = [];
  if (opts.mediaId != null && opts.mediaId !== '' && opts.mediaId !== 'unknown') {
    qp.push(`mediaId=${encodeURIComponent(String(opts.mediaId))}`);
  }
  if (opts.openComments) qp.push('openComments=1');
  if (opts.commentId != null && opts.commentId !== '') {
    qp.push(`commentId=${encodeURIComponent(String(opts.commentId))}`);
  }
  return qp.length > 0 ? `/reels?${qp.join('&')}` : '/reels';
}

export function buildMemoryTargetRoute(
  mode: 'today' | 'flashback',
  item?: Record<string, any> | null,
): string {
  const qp: string[] = [mode === 'today' ? 'today=1' : 'flashback=1'];
  if (item && item.relative_path) {
    qp.push(`relative_path=${encodeURIComponent(String(item.relative_path))}`);
    if (item.source_type) qp.push(`source_type=${encodeURIComponent(String(item.source_type))}`);
    if (item.source_id != null && item.source_id !== '') {
      qp.push(`source_id=${encodeURIComponent(String(item.source_id))}`);
    }
    if (item.source_label) qp.push(`source_label=${encodeURIComponent(String(item.source_label))}`);
    if (item.size != null) qp.push(`size=${encodeURIComponent(String(item.size))}`);
    if (item.capture_time != null) qp.push(`capture_time=${encodeURIComponent(String(item.capture_time))}`);
    if (item.is_video != null) qp.push(`is_video=${item.is_video ? '1' : '0'}`);
    if (item.year != null) qp.push(`year=${encodeURIComponent(String(item.year))}`);
    if (item.years_ago != null) qp.push(`years_ago=${encodeURIComponent(String(item.years_ago))}`);
  }
  return `/memories?${qp.join('&')}`;
}

/**
 * Resolve the exact navigation route for an ActivityItem, upgrading legacy
 * entries that were stored before deep-link query parameters were added, and
 * attaching a fresh `focusTs` so repeat taps re-trigger the target screen.
 */
export function resolveActivityRoute(item: ActivityItem): string {
  let route = item.route || '/feed';
  const hasQuery = route.includes('?');
  if (!hasQuery) {
    if (item.category === 'share' && item.serverGroupId) {
      route = buildFeedTargetRoute({ groupId: item.serverGroupId });
    } else if (item.category === 'comment' && item.meta) {
      route = item.meta.scope === 'reel'
        ? buildReelTargetRoute({
            mediaId: item.meta.mediaId,
            openComments: true,
            commentId: item.meta.commentId,
          })
        : buildFeedTargetRoute({
            groupId: item.serverGroupId || item.meta.groupId,
            mediaId: item.meta.mediaId,
            openComments: true,
            commentId: item.meta.commentId,
            parentCommentId: item.meta.parentCommentId,
          });
    } else if (item.category === 'reaction' && item.meta) {
      route = item.meta.scope === 'reel'
        ? buildReelTargetRoute({ mediaId: item.meta.mediaId })
        : buildFeedTargetRoute({
            groupId: item.serverGroupId || item.meta.groupId,
            mediaId: item.meta.mediaId,
          });
    }
  }
  const sep = route.includes('?') ? '&' : '?';
  if (!/[?&]focusTs=/.test(route) && (route.startsWith('/feed') || route.startsWith('/reels') || route.startsWith('/memories'))) {
    route = `${route}${sep}focusTs=${Date.now()}`;
  }
  return route;
}

export async function recordMemoryActivity(count: number, firstItem?: Record<string, any> | null): Promise<void> {
  const prefs = await readPrefsSafe();
  if (prefs.activityInboxEnabled === false || prefs.memories === false) return;
  const now = new Date();
  const dayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  await upsertActivityItem({
    id: `memory:today:${dayKey}`,
    category: 'memory',
    title: 'On This Day',
    body: count > 1
      ? `You have ${count} memories from past years.`
      : 'You have a memory from a past year.',
    createdAt: Date.now(),
    read: false,
    route: buildMemoryTargetRoute('today', firstItem),
    meta: firstItem ? { relativePath: firstItem.relative_path } : undefined,
  });
}

export async function recordFlashbackActivity(item: Record<string, any>): Promise<void> {
  const prefs = await readPrefsSafe();
  if (prefs.activityInboxEnabled === false || prefs.flashback === false) return;
  const yearsAgo = Number(item?.years_ago) || 0;
  const relPath = String(item?.relative_path || '');
  await upsertActivityItem({
    id: `memory:flashback:${relPath || Date.now()}`,
    category: 'memory',
    title: 'Remember this?',
    body: yearsAgo === 1
      ? 'A memory from a year ago this week.'
      : yearsAgo > 1
        ? `A memory from ${yearsAgo} years ago this week.`
        : 'A surprise memory from your library.',
    createdAt: Date.now(),
    read: false,
    route: buildMemoryTargetRoute('flashback', item),
    meta: relPath ? { relativePath: relPath } : undefined,
  });
}

export async function recordRecapActivity(year: number, month?: number | null): Promise<void> {
  const prefs = await readPrefsSafe();
  if (prefs.activityInboxEnabled === false || prefs.recap === false) return;
  const m = month != null ? String(month) : '';
  await upsertActivityItem({
    id: `rewind:${year}-${m || 'year'}`,
    category: 'rewind',
    title: 'Your Rewind Reel is ready',
    body: m
      ? `Watch your ${year}-${m.padStart(2, '0')} highlight reel`
      : `Watch your ${year} highlight reel`,
    createdAt: Date.now(),
    read: false,
    route: `/memories?recap=1&recapYear=${encodeURIComponent(String(year))}&recapMonth=${encodeURIComponent(m)}`,
  });
}

export async function recordStreakRiskActivity(streak: number): Promise<void> {
  const prefs = await readPrefsSafe();
  if (prefs.activityInboxEnabled === false || prefs.streakRisk === false) return;
  const now = new Date();
  const dayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  await upsertActivityItem({
    id: `streak:${dayKey}`,
    category: 'failed_sync',
    title: `Keep your ${streak}-day streak alive`,
    body: 'Back up today so your streak does not reset.',
    createdAt: Date.now(),
    read: false,
    route: '/pending',
  });
}

let _cache: ActivityItem[] | null = null;
let _loadPromise: Promise<ActivityItem[]> | null = null;
let _mutationChain: Promise<unknown> = Promise.resolve();
let _collectorCleanup: (() => void) | null = null;
let _collectorRefs = 0;

function withMutationLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = _mutationChain.then(fn, fn);
  _mutationChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function countUnread(items: ActivityItem[]): number {
  let n = 0;
  for (const item of items) {
    if (!item.read) n += 1;
  }
  return n;
}

function emitUpdated(items: ActivityItem[]) {
  try {
    DeviceEventEmitter.emit('activity-inbox-updated', {
      unreadCount: countUnread(items),
      totalCount: items.length,
    });
  } catch {}
}

async function ensureLoaded(): Promise<ActivityItem[]> {
  if (_cache !== null) return _cache;
  if (_loadPromise) return _loadPromise;
  _loadPromise = (async () => {
    try {
      const raw = await getActivityInboxRaw();
      if (!raw) {
        _cache = [];
        return _cache;
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        _cache = parsed.filter(
          (e): e is ActivityItem =>
            Boolean(e && typeof e === 'object' && typeof e.id === 'string' && typeof e.route === 'string'),
        );
      } else {
        _cache = [];
      }
    } catch {
      _cache = [];
    } finally {
      _loadPromise = null;
    }
    return _cache;
  })();
  return _loadPromise;
}

async function persist(items: ActivityItem[]): Promise<ActivityItem[]> {
  const sorted = [...items].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const trimmed = sorted.length > MAX_ACTIVITY_ITEMS ? sorted.slice(0, MAX_ACTIVITY_ITEMS) : sorted;
  _cache = trimmed;
  try {
    await setActivityInboxRaw(JSON.stringify(trimmed));
  } catch (err: any) {
    console.warn('[ActivityStore] Failed to persist inbox:', err?.message);
  }
  emitUpdated(trimmed);
  return trimmed;
}

export async function getActivityItems(): Promise<ActivityItem[]> {
  const items = await ensureLoaded();
  return [...items];
}

export async function getActivityUnreadCount(): Promise<number> {
  const items = await ensureLoaded();
  return countUnread(items);
}

export async function upsertActivityItem(
  item: ActivityItem,
  options: { reopenIfBodyChanged?: boolean; shouldReopenUnread?: (prev: ActivityItem) => boolean } = {},
): Promise<ActivityItem[]> {
  return withMutationLock(async () => {
    const existing = await ensureLoaded();
    const idx = existing.findIndex((e) => e.id === item.id);
    if (idx >= 0) {
      const prev = existing[idx];
      const bodyChanged = prev.body !== item.body || prev.title !== item.title;
      const shouldReopen = options.shouldReopenUnread
        ? options.shouldReopenUnread(prev)
        : Boolean(options.reopenIfBodyChanged && bodyChanged);
      const shouldBeRead = shouldReopen ? false : prev.read;
      // Preserve newer timestamp only if content changed or incoming is newer
      const nextItem: ActivityItem = {
        ...prev,
        ...item,
        read: shouldBeRead,
        createdAt: bodyChanged ? Math.max(prev.createdAt, item.createdAt) : prev.createdAt,
      };
      if (
        prev.title === nextItem.title &&
        prev.body === nextItem.body &&
        prev.read === nextItem.read &&
        prev.route === nextItem.route &&
        JSON.stringify(prev.meta || null) === JSON.stringify(nextItem.meta || null)
      ) {
        return existing;
      }
      const next = [...existing];
      next[idx] = nextItem;
      return persist(next);
    }
    return persist([item, ...existing]);
  });
}

export async function removeActivityItem(id: string): Promise<ActivityItem[]> {
  return withMutationLock(async () => {
    const existing = await ensureLoaded();
    const next = existing.filter((e) => e.id !== id);
    if (next.length === existing.length) return existing;
    return persist(next);
  });
}

export async function markActivityRead(id: string): Promise<ActivityItem[]> {
  let groupIdToSync: string | null = null;
  const updated = await withMutationLock(async () => {
    const existing = await ensureLoaded();
    const idx = existing.findIndex((e) => e.id === id);
    if (idx < 0 || existing[idx].read) return existing;
    groupIdToSync = existing[idx].serverGroupId || null;
    const next = [...existing];
    next[idx] = { ...next[idx], read: true };
    return persist(next);
  });

  if (groupIdToSync) {
    markShareNotificationsSeen([groupIdToSync]).catch(() => {});
  }
  return updated;
}

export async function markAllActivityRead(): Promise<ActivityItem[]> {
  let groupIdsToSync: string[] = [];
  const updated = await withMutationLock(async () => {
    const existing = await ensureLoaded();
    const unreadGroups = new Set<string>();
    let changed = false;
    const next = existing.map((e) => {
      if (!e.read) {
        changed = true;
        if (e.serverGroupId) unreadGroups.add(e.serverGroupId);
        return { ...e, read: true };
      }
      return e;
    });
    if (!changed) return existing;
    groupIdsToSync = Array.from(unreadGroups);
    return persist(next);
  });

  if (groupIdsToSync.length > 0) {
    markShareNotificationsSeen(groupIdsToSync).catch(() => {});
  }
  return updated;
}

export async function clearReadActivity(): Promise<ActivityItem[]> {
  return withMutationLock(async () => {
    const existing = await ensureLoaded();
    const next = existing.filter((e) => !e.read);
    if (next.length === existing.length) return existing;
    return persist(next);
  });
}

export async function clearAllActivity(): Promise<ActivityItem[]> {
  return withMutationLock(async () => {
    _cache = [];
    await clearActivityInboxRaw().catch(() => {});
    emitUpdated([]);
    return [];
  });
}

/** Sync unseen server share notifications into the local Activity Inbox. */
export async function syncPendingServerSharesToInbox(): Promise<void> {
  try {
    const prefs = await readPrefsSafe();
    if (prefs.activityInboxEnabled === false || prefs.newShares === false) return;
    const [res, myDeviceId] = await Promise.all([
      getPendingShareNotifications(),
      getDeviceId().catch(() => ''),
    ]);
    const posts = Array.isArray(res?.posts) ? res.posts : [];
    for (const post of posts) {
      const p = post as Record<string, any>;
      const groupId = String(post?.group_id || p?.id || '').trim();
      if (!groupId) continue;
      if (myDeviceId && p?.shared_by_device_id === myDeviceId) continue;
      const sender = post?.shared_by || p?.shared_by_name || p?.device_name || 'Someone';
      const itemCount = Number(post?.item_count || (Array.isArray(p?.items) ? p.items.length : 0));
      const rawCaption = typeof post?.caption === 'string' ? post.caption.trim() : '';
      const createdAtMs =
        typeof post?.created_at === 'number' && post.created_at > 0
          ? post.created_at < 1e12
            ? post.created_at * 1000
            : post.created_at
          : Date.now();
      await upsertActivityItem({
        id: `share:${groupId}`,
        category: 'share',
        title: `${sender} shared a post`,
        body: rawCaption || (itemCount > 1 ? `${itemCount} items added to your feed` : 'Tap to view in Feed'),
        createdAt: createdAtMs,
        read: false,
        route: buildFeedTargetRoute({ groupId }),
        serverGroupId: groupId,
      });
    }
  } catch {
    // Offline or unreachable — leave existing inbox intact.
  }
}

async function syncFailedUploadsSummaryToInbox(summary?: { count?: number } | null) {
  try {
    const resolved = summary ?? (await getFailedUploadsSummary());
    const count = Number(resolved?.count) || 0;
    if (count <= 0) {
      await removeActivityItem('failed_sync:active');
      return;
    }
    const prefs = await readPrefsSafe();
    if (prefs.activityInboxEnabled === false || prefs.syncAlerts === false) return;
    await upsertActivityItem(
      {
        id: 'failed_sync:active',
        category: 'failed_sync',
        title: `${count} failed upload${count === 1 ? '' : 's'}`,
        body: 'Tap to inspect reasons and retry your backups.',
        createdAt: Date.now(),
        read: false,
        route: '/pending?tab=failed',
        meta: { count },
      },
      {
        // Only re-badge unread when NEW failures arrive (count increased).
        shouldReopenUnread: (prev) => count > (Number(prev.meta?.count) || 0),
      },
    );
  } catch {}
}

/**
 * Idempotent app-wide listener collecting real-time WS, P2P, and backup
 * failure events into the persistent Activity Inbox.
 */
export function initActivityCollector(): () => void {
  _collectorRefs += 1;
  if (_collectorCleanup) {
    return () => {
      _collectorRefs = Math.max(0, _collectorRefs - 1);
      if (_collectorRefs === 0 && _collectorCleanup) {
        const fn = _collectorCleanup;
        _collectorCleanup = null;
        fn();
      }
    };
  }

  let myDeviceId = '';
  const resolveMyDeviceId = async (): Promise<string> => {
    if (myDeviceId) return myDeviceId;
    try {
      const id = await getDeviceId();
      if (id) myDeviceId = id;
    } catch {}
    return myDeviceId;
  };
  void resolveMyDeviceId();

  const subs = [
    DeviceEventEmitter.addListener('server-share-notified', (post: any) => {
      void (async () => {
        if (!post) return;
        const prefs = await readPrefsSafe();
        if (prefs.activityInboxEnabled === false || prefs.newShares === false) return;
        const myId = await resolveMyDeviceId();
        if (myId && String(post.shared_by_device_id || '') === myId) return;
        const groupId = String(post.group_id || post.id || '').trim();
        if (!groupId) return;
        const sender =
          post.shared_by ||
          post.shared_by_username ||
          post.shared_by_name ||
          post.shared_by_device_name ||
          post.device_name ||
          'Someone';
        const itemCount = Number(post.item_count || (Array.isArray(post.items) ? post.items.length : 0));
        const rawCaption = typeof post.caption === 'string' ? post.caption.trim() : '';
        const createdAtMs =
          typeof post.created_at === 'number' && post.created_at > 0
            ? post.created_at < 1e12
              ? post.created_at * 1000
              : post.created_at
            : Date.now();
        await upsertActivityItem({
          id: `share:${groupId}`,
          category: 'share',
          title: `${sender} shared a post`,
          body: rawCaption || (itemCount > 1 ? `${itemCount} items added to your feed` : 'Tap to view in Feed'),
          createdAt: createdAtMs,
          read: false,
          route: buildFeedTargetRoute({ groupId }),
          serverGroupId: groupId,
        });
      })();
    }),

    DeviceEventEmitter.addListener('ws_new_share', (data: any) => {
      void (async () => {
        // Listen strictly to targeted server share events so local feed UI refreshes
        // (deletes, hides, P2P reactions) and non-target posts never create inbox alerts.
        if (!data || data.is_p2p) return;
        const prefs = await readPrefsSafe();
        if (prefs.newShares === false) return;
        const myId = await resolveMyDeviceId();
        const sharerId = String(data.shared_by_device_id || '');
        if (myId && sharerId === myId) return;
        if (Array.isArray(data.target_device_ids)) {
          const targets = data.target_device_ids.map((id: any) => String(id));
          if (!myId || !targets.includes(myId)) return;
        }
        const groupId = String(data.group_id || data.id || '').trim();
        if (!groupId) return;
        const sender =
          data.shared_by ||
          data.shared_by_username ||
          data.shared_by_name ||
          data.shared_by_device_name ||
          data.device_name ||
          'Someone';
        const caption = typeof data.caption === 'string' ? data.caption.trim() : '';
        if (prefs.activityInboxEnabled !== false) {
          await upsertActivityItem({
            id: `share:${groupId}`,
            category: 'share',
            title: `${sender} shared a post`,
            body: caption || 'Tap to view in Feed',
            createdAt: Date.now(),
            read: false,
            route: buildFeedTargetRoute({ groupId }),
            serverGroupId: groupId,
          });
        }
        showNewSharePostNotification({
          group_id: groupId,
          shared_by: sender,
          caption: caption || null,
          post_kind: data.post_kind || null,
        }).catch(() => {});
      })();
    }),

    DeviceEventEmitter.addListener('p2p-share-received', (data: any) => {
      void (async () => {
        const prefs = await readPrefsSafe();
        if (prefs.activityInboxEnabled === false || prefs.newShares === false) return;
        const shareId = String(data?.group_id || data?.id || Date.now());
        const sender =
          data?.shared_by_username ||
          data?.shared_by_device_name ||
          data?.sender_name ||
          data?.shared_by ||
          data?.device_name ||
          'Nearby phone';
        const caption = typeof data?.caption === 'string' ? data.caption.trim() : '';
        await upsertActivityItem({
          id: `p2p_share:${shareId}`,
          category: 'share',
          title: `${sender} sent via P2P`,
          body: caption || 'Saved on your phone · tap to view in Feed',
          createdAt: Date.now(),
          read: false,
          route: buildFeedTargetRoute({ groupId: shareId }),
          meta: { groupId: shareId, isP2P: true },
        });
      })();
    }),

    DeviceEventEmitter.addListener('p2p-comment-received', (data: any) => {
      void (async () => {
        if (!data) return;
        const prefs = await readPrefsSafe();
        if (prefs.activityInboxEnabled === false || prefs.comments === false) return;
        const groupId = String(data.group_id || '');
        const mediaId = data.media_id ?? groupId;
        const commentId = data.comment_id ?? `${mediaId}_${Date.now()}`;
        const author = String(data.author_name || 'Nearby peer');
        const text = typeof data.text === 'string' ? data.text.trim() : '';
        const isReplyToMe = Boolean(data.is_reply_to_me);
        await upsertActivityItem({
          id: `p2p_comment:${commentId}`,
          category: 'comment',
          title: isReplyToMe ? `${author} replied to your comment` : `${author} commented on your post`,
          body: text || 'Tap to open conversation',
          createdAt: Date.now(),
          read: false,
          route: buildFeedTargetRoute({
            groupId: groupId || null,
            mediaId,
            openComments: true,
            commentId: data.comment_id ?? null,
            parentCommentId: data.parent_comment_id ?? null,
          }),
          meta: {
            mediaId,
            groupId: groupId || undefined,
            scope: 'post',
            commentId: data.comment_id ?? undefined,
            isP2P: true,
          },
        });
      })();
    }),

    DeviceEventEmitter.addListener('p2p-reaction-received', (data: any) => {
      void (async () => {
        if (!data) return;
        const prefs = await readPrefsSafe();
        if (prefs.activityInboxEnabled === false || prefs.reactions === false) return;
        const groupId = String(data.group_id || '');
        const mediaId = data.media_id ?? groupId;
        const actorId = String(data.actor_id || 'peer');
        const actorName = String(data.actor_name || 'Someone');
        const emoji = String(data.emoji || '❤️');
        await upsertActivityItem({
          id: `p2p_reaction:${mediaId}:${actorId}:${emoji}`,
          category: 'reaction',
          title: `${actorName} reacted ${emoji}`,
          body: 'On your post',
          createdAt: Date.now(),
          read: false,
          route: buildFeedTargetRoute({ groupId: groupId || null, mediaId }),
          meta: { mediaId, groupId: groupId || undefined, scope: 'post', emoji, isP2P: true },
        });
      })();
    }),

    DeviceEventEmitter.addListener('social_updated', (data: any) => {
      void (async () => {
        if (!data) return;
        const prefs = await readPrefsSafe();
        const myId = await resolveMyDeviceId();
        const actorId = String(data.device_id || '');
        if (!myId || actorId === myId) return;
        const ownerIds: string[] = Array.isArray(data.owner_device_ids)
          ? data.owner_device_ids.map((id: any) => String(id))
          : [];
        const isOwner = ownerIds.includes(myId);
        const mediaId = data.media_id ?? 'unknown';
        const groupId = data.group_id ? String(data.group_id) : '';
        const scope = data.scope === 'reel' ? 'reel' : 'post';

        const actorName = String(data.actor_name || data.username || data.device_name || '').trim();
        if (data.comment !== undefined || data.comment_id !== undefined) {
          if (prefs.comments === false) return;
          const isReply = data.parent_comment_id != null;
          const parentAuthorId = String(data.parent_comment_author_id || '');
          const isReplyToMe = Boolean(isReply && parentAuthorId && parentAuthorId === myId);
          // Notify only the post/media owner, or the author of the comment being replied to.
          if (!isOwner && !isReplyToMe) return;
          const cid = data.comment_id ?? `${mediaId}_${Date.now()}`;
          const snippet = typeof data.comment === 'string' ? data.comment.trim() : '';
          const route = scope === 'reel'
            ? buildReelTargetRoute({
                mediaId,
                openComments: true,
                commentId: data.comment_id ?? null,
              })
            : buildFeedTargetRoute({
                groupId: groupId || null,
                mediaId,
                openComments: true,
                commentId: data.comment_id ?? null,
                parentCommentId: data.parent_comment_id ?? null,
              });
          if (prefs.activityInboxEnabled !== false) {
            await upsertActivityItem({
              id: `comment:${cid}`,
              category: 'comment',
              title: isReplyToMe
                ? actorName ? `${actorName} replied to your comment` : 'New reply to your comment'
                : isReply
                  ? actorName ? `${actorName} replied on your ${scope}` : `New reply on your ${scope}`
                  : actorName ? `${actorName} commented on your ${scope}` : `New comment on your ${scope}`,
              body: snippet || 'Tap to open conversation',
              createdAt: Date.now(),
              read: false,
              route,
              meta: {
                mediaId,
                groupId: groupId || undefined,
                scope,
                commentId: data.comment_id ?? undefined,
                parentCommentId: data.parent_comment_id ?? undefined,
              },
            });
          }
          showCommentNotification({
            mediaId,
            groupId: groupId || null,
            scope,
            commentId: data.comment_id ?? null,
            parentCommentId: data.parent_comment_id ?? null,
            authorName: actorName,
            text: snippet,
            isReplyToMe,
          }).catch(() => {});
        } else if (data.reaction !== undefined) {
          if (data.action === 'removed') return;
          if (prefs.reactions === false) return;
          // Reactions only notify the post/media owner.
          if (!isOwner) return;
          const emoji = typeof data.reaction === 'string' ? data.reaction.trim() : '';
          if (!emoji) return;
          const route = scope === 'reel'
            ? buildReelTargetRoute({ mediaId })
            : buildFeedTargetRoute({ groupId: groupId || null, mediaId });
          if (prefs.activityInboxEnabled !== false) {
            await upsertActivityItem({
              id: `reaction:${mediaId}:${actorId || 'peer'}:${emoji}`,
              category: 'reaction',
              title: actorName ? `${actorName} reacted ${emoji}` : `Someone reacted ${emoji}`,
              body: `On your ${scope}`,
              createdAt: Date.now(),
              read: false,
              route,
              meta: { mediaId, groupId: groupId || undefined, scope, emoji },
            });
          }
          showReactionNotification({
            mediaId,
            groupId: groupId || null,
            scope,
            actorId: actorId || null,
            actorName,
            emoji,
          }).catch(() => {});
        }
      })();
    }),

    DeviceEventEmitter.addListener('ws_event', (payload: any) => {
      void (async () => {
        const eventName = String(payload?.event || '');
        const data = payload?.data || {};
        if (!eventName.startsWith('rewind_ready')) return;
        const prefs = await readPrefsSafe();
        if (prefs.recap === false) return;
        const colonIdx = eventName.indexOf(':');
        const targetSourceId = colonIdx >= 0 ? eventName.slice(colonIdx + 1) : '';
        const myId = await resolveMyDeviceId();
        if (targetSourceId && targetSourceId !== 'all' && myId && targetSourceId !== myId) {
          return;
        }
        const year = Number(data.year) || new Date().getFullYear();
        const monthNum = data.month != null && data.month !== '' ? Number(data.month) : null;
        const month = monthNum != null && Number.isFinite(monthNum) ? String(monthNum) : '';
        if (prefs.activityInboxEnabled !== false) {
          await upsertActivityItem({
            id: `rewind:${year}-${month || 'year'}`,
            category: 'rewind',
            title: 'Your Rewind Reel is ready',
            body: month
              ? `Watch your ${year}-${month.padStart(2, '0')} highlight reel`
              : `Watch your ${year} highlight reel`,
            createdAt: Date.now(),
            read: false,
            route: `/memories?recap=1&recapYear=${encodeURIComponent(String(year))}&recapMonth=${encodeURIComponent(month)}`,
          });
        }
        showRecapReadyNotification(year, monthNum).catch(() => {});
      })();
    }),

    DeviceEventEmitter.addListener('device_pairing_approved', () => {
      void (async () => {
        const prefs = await readPrefsSafe();
        if (prefs.activityInboxEnabled === false || prefs.syncAlerts === false) return;
        await upsertActivityItem({
          id: `pairing:approved:${Math.floor(Date.now() / 60000)}`,
          category: 'pairing',
          title: 'Device paired with server',
          body: 'Your phone is approved and ready to back up.',
          createdAt: Date.now(),
          read: false,
          route: '/settings',
        });
      })();
    }),

    DeviceEventEmitter.addListener('failed-uploads-updated', (summary: any) => {
      void syncFailedUploadsSummaryToInbox(summary);
    }),
  ];

  // Seed existing failed uploads & unseen server shares on startup
  void syncFailedUploadsSummaryToInbox();
  void syncPendingServerSharesToInbox();

  _collectorCleanup = () => {
    subs.forEach((s) => s.remove());
  };

  return () => {
    _collectorRefs = Math.max(0, _collectorRefs - 1);
    if (_collectorRefs === 0 && _collectorCleanup) {
      const fn = _collectorCleanup;
      _collectorCleanup = null;
      fn();
    }
  };
}

export function useActivityInbox() {
  const [items, setItems] = useState<ActivityItem[]>(() => (_cache ? [..._cache] : []));
  const [loading, setLoading] = useState(_cache === null);

  const loadLocal = useCallback(async () => {
    const next = await getActivityItems();
    setItems(next);
    setLoading(false);
  }, []);

  useEffect(() => {
    let active = true;
    getActivityItems().then((next) => {
      if (!active) return;
      setItems(next);
      setLoading(false);
    });
    const sub = DeviceEventEmitter.addListener('activity-inbox-updated', () => {
      if (active) void loadLocal();
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, [loadLocal]);

  const refresh = useCallback(async () => {
    await Promise.all([
      syncPendingServerSharesToInbox(),
      syncFailedUploadsSummaryToInbox(),
    ]);
    await loadLocal();
  }, [loadLocal]);

  const unreadCount = useMemo(
    () => items.reduce((acc, item) => acc + (item.read ? 0 : 1), 0),
    [items],
  );

  return useMemo(
    () => ({
      items,
      unreadCount,
      loading,
      refresh,
      markRead: markActivityRead,
      markAllRead: markAllActivityRead,
      clearRead: clearReadActivity,
      clearAll: clearAllActivity,
      deleteItem: removeActivityItem,
    }),
    [items, unreadCount, loading, refresh],
  );
}
