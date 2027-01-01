import { useCallback, useEffect, useMemo, useState } from 'react';
import { DeviceEventEmitter } from 'react-native';
import {
  getActivityInboxRaw,
  setActivityInboxRaw,
  clearActivityInboxRaw,
  getDeviceId,
} from '../../settings';
import {
  getPendingShareNotifications,
  markShareNotificationsSeen,
} from '../../downloader';
import { getFailedUploadsSummary } from '@/utils/failedUploadsStore';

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
        route: '/feed',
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
    DeviceEventEmitter.addListener('feed_updated', (data: any) => {
      void (async () => {
        // P2P shares emit both 'p2p-share-received' and 'feed_updated' — skip duplicate here.
        if (!data || data.is_p2p) return;
        const myId = await resolveMyDeviceId();
        const sharerId = String(data.shared_by_device_id || '');
        if (myId && sharerId === myId) return;
        const groupId = String(data.group_id || data.id || `ts_${Date.now()}`);
        const sender =
          data.shared_by ||
          data.shared_by_username ||
          data.shared_by_name ||
          data.shared_by_device_name ||
          data.device_name ||
          'Someone';
        const caption = typeof data.caption === 'string' ? data.caption.trim() : '';
        await upsertActivityItem({
          id: `share:${groupId}`,
          category: 'share',
          title: `${sender} shared a post`,
          body: caption || 'Tap to view in Feed',
          createdAt: Date.now(),
          read: false,
          route: '/feed',
          serverGroupId: data.group_id ? String(data.group_id) : undefined,
        });
      })();
    }),

    DeviceEventEmitter.addListener('p2p-share-received', (data: any) => {
      const shareId = String(data?.group_id || data?.id || Date.now());
      const sender =
        data?.shared_by_username ||
        data?.shared_by_device_name ||
        data?.sender_name ||
        data?.shared_by ||
        data?.device_name ||
        'Nearby phone';
      const caption = typeof data?.caption === 'string' ? data.caption.trim() : '';
      void upsertActivityItem({
        id: `p2p_share:${shareId}`,
        category: 'share',
        title: `${sender} sent via P2P`,
        body: caption || 'Saved on your phone · tap to view in Feed',
        createdAt: Date.now(),
        read: false,
        route: '/feed',
      });
    }),

    DeviceEventEmitter.addListener('social_updated', (data: any) => {
      void (async () => {
        if (!data) return;
        const myId = await resolveMyDeviceId();
        const actorId = String(data.device_id || '');
        if (myId && actorId === myId) return;
        const mediaId = data.media_id ?? 'unknown';
        const scope = data.scope === 'reel' ? 'reel' : 'post';
        const route = scope === 'reel' ? '/reels' : '/feed';

        if (data.comment !== undefined || data.comment_id !== undefined) {
          const cid = data.comment_id ?? `${mediaId}_${Date.now()}`;
          const snippet = typeof data.comment === 'string' ? data.comment.trim() : '';
          const isReply = data.parent_comment_id != null;
          await upsertActivityItem({
            id: `comment:${cid}`,
            category: 'comment',
            title: isReply ? 'New reply on a comment' : `New comment on a ${scope}`,
            body: snippet || 'Tap to open conversation',
            createdAt: Date.now(),
            read: false,
            route,
            meta: { mediaId, scope },
          });
        } else if (data.reaction !== undefined) {
          if (data.action === 'removed') return;
          const emoji = typeof data.reaction === 'string' ? data.reaction.trim() : '';
          if (!emoji) return;
          await upsertActivityItem({
            id: `reaction:${mediaId}:${actorId || 'peer'}:${emoji}`,
            category: 'reaction',
            title: `Someone reacted ${emoji}`,
            body: `On your shared ${scope}`,
            createdAt: Date.now(),
            read: false,
            route,
            meta: { mediaId, scope, emoji },
          });
        }
      })();
    }),

    DeviceEventEmitter.addListener('ws_event', (payload: any) => {
      void (async () => {
        const eventName = String(payload?.event || '');
        const data = payload?.data || {};
        if (!eventName.startsWith('rewind_ready')) return;
        const colonIdx = eventName.indexOf(':');
        const targetSourceId = colonIdx >= 0 ? eventName.slice(colonIdx + 1) : '';
        const myId = await resolveMyDeviceId();
        if (targetSourceId && targetSourceId !== 'all' && myId && targetSourceId !== myId) {
          return;
        }
        const year = Number(data.year) || new Date().getFullYear();
        const month = data.month != null ? String(data.month) : '';
        await upsertActivityItem({
          id: `rewind:${year}-${month || 'year'}`,
          category: 'rewind',
          title: 'Your Rewind Reel is ready',
          body: month
            ? `Watch your ${year}-${month.padStart(2, '0')} highlight reel`
            : `Watch your ${year} highlight reel`,
          createdAt: Date.now(),
          read: false,
          route: `/memories?recap=1&recapYear=${year}&recapMonth=${month}`,
        });
      })();
    }),

    DeviceEventEmitter.addListener('device_pairing_approved', () => {
      void upsertActivityItem({
        id: `pairing:approved:${Math.floor(Date.now() / 60000)}`,
        category: 'pairing',
        title: 'Device paired with server',
        body: 'Your phone is approved and ready to back up.',
        createdAt: Date.now(),
        read: false,
        route: '/settings',
      });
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
      deleteItem: removeActivityItem,
    }),
    [items, unreadCount, loading, refresh],
  );
}
