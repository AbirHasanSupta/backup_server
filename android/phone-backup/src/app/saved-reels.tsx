import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Dimensions,
  TouchableOpacity,
  FlatList,
  ScrollView,
  StatusBar,
  ActivityIndicator,
  Modal,
  RefreshControl,
  BackHandler,
  DeviceEventEmitter,
} from 'react-native';
import { Image } from 'expo-image';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ColorSchemes, Colors, Spacing, Radius, TextScale, Shadows } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { ReelCard } from '@/components/ReelCard';
import { formatReelTime } from '@/components/ReelVideoPlayer';
import { CommentsSheet } from '@/components/CommentsSheet';
import { ReactorsListSheet } from '@/components/ReactorsListSheet';
import { ReelSettingsSheet } from '@/components/ReelSettingsSheet';
import { ConfirmDialog, DownloadProgressPill, GradientScrim, useToast } from '@/components/ui';
import { formatRelativeOrLocal } from '@/utils/dateFormat';
import { ShareModal } from '@/components/ShareModal';
import { useAppTheme } from '@/hooks/use-app-theme';
import {
  getSavedReels,
  getLikedReels,
  getRepostedReels,
  getConfig,
  buildShareThumbnailUrl,
  reactToMedia,
  repostReel,
  cancelRepostReel,
  toggleSaveReel,
  getWatchHistory,
  deleteWatchHistoryItem,
} from '../../downloader';
import { setUIPriorityMode } from '../../backgroundTask';
import { hapticLight, hapticSuccess, hapticError, hapticSelection } from '@/utils/haptics';


const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

// ─── Types ────────────────────────────────────────────────────────────────────

type ServerConfig = { ip: string; port: string; key: string; deviceId: string } | null;

export type ReelAuthorInfo = {
  device_id: string;
  name?: string | null;
  username?: string | null;
  display_name: string;
};

export type SavedReelItem = {
  reel_id: string;
  share_id: number;
  media_id?: number | null;
  path: string;
  shared_by: string;
  shared_by_device_id: string;
  is_repost?: boolean;
  user_has_reposted?: boolean;
  original_author?: ReelAuthorInfo | null;
  reposted_by?: ReelAuthorInfo | null;
  caption: string | null;
  created_at: number;
  saved_at?: number;
  liked_at?: number;
  liked_emoji?: string;
  reposted_at?: number;
  watched_at?: number;
  watch_time_sec?: number;
  duration_sec?: number;
  reaction_counts: Record<string, number>;
  user_reactions: string[];
  comment_count: number;
  repost_count?: number;
  is_own_post: boolean;
  is_saved?: boolean;
  group_id?: string | null;
  uri?: string | null;
  thumb_uri?: string | null;
  is_p2p?: boolean;
};

export type LibrarySegment = 'saved' | 'liked' | 'reposts' | 'history';

const SEGMENTS: { id: LibrarySegment; label: string; androidIcon: string; iosIcon: string }[] = [
  { id: 'saved', label: 'Saved', androidIcon: 'bookmark', iosIcon: 'bookmark.fill' },
  { id: 'liked', label: 'Liked', androidIcon: 'favorite', iosIcon: 'heart.fill' },
  { id: 'reposts', label: 'Reposts', androidIcon: 'repeat', iosIcon: 'arrow.2.squarepath' },
  { id: 'history', label: 'History', androidIcon: 'history', iosIcon: 'clock.arrow.circlepath' },
];

const MUTED_KEY = 'reels_muted_v1';
const AUTO_SCROLL_KEY = 'reels_auto_scroll_v1';

function formatTimeAgo(ts: number): string {
  return formatRelativeOrLocal(ts);
}

// ─── Main Reels Library Screen (Saved, Liked, Reposts) ────────────────────────

export default function SavedReelsScreen() {
  const { colors, isDark } = useAppTheme();
  const { showToast } = useToast();
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [reactorsTarget, setReactorsTarget] = useState<SavedReelItem | null>(null);
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const [activeSegment, setActiveSegment] = useState<LibrarySegment>('saved');
  const activeSegmentRef = useRef<LibrarySegment>('saved');
  useEffect(() => {
    activeSegmentRef.current = activeSegment;
  }, [activeSegment]);
  const bulkSelectSupported = activeSegment === 'saved' || activeSegment === 'history';
  const selectionMode = bulkSelectSupported && selectedIds.size > 0;

  useEffect(() => {
    setSelectedIds(new Set());
  }, [activeSegment]);

  const [savedReels, setSavedReels] = useState<SavedReelItem[]>([]);
  const [likedReels, setLikedReels] = useState<SavedReelItem[]>([]);
  const [repostedReels, setRepostedReels] = useState<SavedReelItem[]>([]);
  const [historyReels, setHistoryReels] = useState<SavedReelItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverConfig, setServerConfig] = useState<ServerConfig>(null);

  // Full-screen viewer modal state
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [activeViewerIndex, setActiveViewerIndex] = useState(0);
  const [commentsTarget, setCommentsTarget] = useState<SavedReelItem | null>(null);
  const [repostTarget, setRepostTarget] = useState<SavedReelItem | null>(null);
  const [settingsTarget, setSettingsTarget] = useState<SavedReelItem | null>(null);
  const [muted, setMuted] = useState(false);
  const [autoScroll, setAutoScroll] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);

  const viewerListRef = useRef<FlatList<SavedReelItem>>(null);

  const isNotOwnReel = useCallback((r: SavedReelItem, deviceId?: string) => {
    if (!r) return false;
    if (r.is_own_post) return false;
    if (deviceId) {
      if (r.shared_by_device_id === deviceId && !r.is_repost) return false;
      if (r.original_author?.device_id === deviceId) return false;
    }
    return true;
  }, []);

  const loadData = useCallback(async (targetSegment?: LibrarySegment) => {
    try {
      setError(null);
      const config = await getConfig();
      setServerConfig(config);

      const [savedRes, likedRes, repostedRes, historyRes] = await Promise.allSettled([
        getSavedReels(0, 100),
        getLikedReels(0, 100),
        getRepostedReels(0, 100),
        getWatchHistory(0, 100),
      ]);

      if (savedRes.status === 'fulfilled') {
        const list = Array.isArray(savedRes.value?.reels) ? savedRes.value.reels : [];
        setSavedReels(list.filter(r => isNotOwnReel(r, config?.deviceId)));
      }
      if (likedRes.status === 'fulfilled') {
        const list = Array.isArray(likedRes.value?.reels) ? likedRes.value.reels : [];
        const notOwn = list.filter(r => isNotOwnReel(r, config?.deviceId));
        const seen = new Set<string>();
        const deduped: SavedReelItem[] = [];
        for (const r of notOwn) {
          const key = r.reel_id || String(r.share_id) || String(r.media_id);
          if (!seen.has(key)) {
            seen.add(key);
            deduped.push(r);
          }
        }
        setLikedReels(deduped);
      }
      if (repostedRes.status === 'fulfilled') {
        const list = Array.isArray(repostedRes.value?.reels) ? repostedRes.value.reels : [];
        setRepostedReels(list.filter(r => isNotOwnReel(r, config?.deviceId) && Boolean(r.is_repost)));
      }
      if (historyRes.status === 'fulfilled') {
        const list = Array.isArray(historyRes.value?.reels) ? historyRes.value.reels : [];
        const seen = new Set<string>();
        const deduped: SavedReelItem[] = [];
        for (const r of list) {
          const key = r.reel_id || String(r.share_id);
          if (!seen.has(key)) {
            seen.add(key);
            deduped.push(r);
          }
        }
        setHistoryReels(deduped);
      }

      const seg = targetSegment || activeSegmentRef.current;
      const currentRes =
        seg === 'saved'
          ? savedRes
          : seg === 'liked'
          ? likedRes
          : seg === 'reposts'
          ? repostedRes
          : historyRes;
      if (currentRes.status === 'rejected') {
        setError(currentRes.reason?.message || 'Failed to load reels');
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to load reels');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isNotOwnReel]);

  useEffect(() => {
    setUIPriorityMode(true);
    void loadData();
    return () => {
      setUIPriorityMode(false);
    };
  }, [loadData]);


  useEffect(() => {
    AsyncStorage.getItem(MUTED_KEY).then(v => { if (v != null) setMuted(v === '1'); }).catch(() => {});
    AsyncStorage.getItem(AUTO_SCROLL_KEY).then(v => { if (v != null) setAutoScroll(v === '1'); }).catch(() => {});
  }, [viewerIndex]);

  // Sync state changes across screens (e.g. actions done on the main reels feed)
  useEffect(() => {
    const saveSub = DeviceEventEmitter.addListener('reel-save-changed', (data: { reelId: string; shareId?: number; isSaved: boolean }) => {
      setSavedReels(prev => {
        if (!data.isSaved) {
          return prev.filter(r => r.reel_id !== data.reelId && r.share_id !== data.shareId);
        }
        return prev.map(r =>
          (r.reel_id === data.reelId || (data.shareId != null && r.share_id === data.shareId))
            ? { ...r, is_saved: true }
            : r
        );
      });
      setLikedReels(prev => prev.map(r =>
        (r.reel_id === data.reelId || (data.shareId != null && r.share_id === data.shareId))
          ? { ...r, is_saved: data.isSaved }
          : r
      ));
      setRepostedReels(prev => prev.map(r =>
        (r.reel_id === data.reelId || (data.shareId != null && r.share_id === data.shareId))
          ? { ...r, is_saved: data.isSaved }
          : r
      ));
      setHistoryReels(prev => prev.map(r =>
        (r.reel_id === data.reelId || (data.shareId != null && r.share_id === data.shareId))
          ? { ...r, is_saved: data.isSaved }
          : r
      ));
    });

    const reactionSub = DeviceEventEmitter.addListener('reel-reaction-changed', (data: { mediaId?: number | null; reelId?: string; counts?: Record<string, number>; userReactions?: string[] }) => {
      const isNowReacted = (data.userReactions?.length ?? 0) > 0;
      const updater = (prev: SavedReelItem[]) => prev.map(r =>
        (r.reel_id === data.reelId || (data.mediaId != null && r.media_id === data.mediaId))
          ? {
              ...r,
              reaction_counts: data.counts ?? r.reaction_counts,
              user_reactions: data.userReactions ?? r.user_reactions,
            }
          : r
      );
      setSavedReels(updater);
      setRepostedReels(updater);
      setHistoryReels(updater);
      setLikedReels(prev => {
        if (!isNowReacted) {
          return prev.filter(r => r.reel_id !== data.reelId && (data.mediaId == null || r.media_id !== data.mediaId));
        }
        return updater(prev);
      });
    });

    const repostSub = DeviceEventEmitter.addListener('reel-repost-changed', (data: { shareId: number; reelId?: string; mediaId?: number | null; userHasReposted: boolean; repostCount?: number }) => {
      const updater = (prev: SavedReelItem[]) => prev.map(r =>
        (r.share_id === data.shareId || r.reel_id === data.reelId || (data.mediaId != null && r.media_id === data.mediaId))
          ? {
              ...r,
              user_has_reposted: data.userHasReposted,
              repost_count: data.repostCount !== undefined
                ? data.repostCount
                : Math.max(0, (r.repost_count || 0) + (data.userHasReposted ? 1 : -1)),
            }
          : r
      );
      setSavedReels(updater);
      setLikedReels(updater);
      setHistoryReels(updater);
      setRepostedReels(prev => {
        if (!data.userHasReposted) {
          return prev.filter(r => r.share_id !== data.shareId && r.reel_id !== data.reelId && (data.mediaId == null || r.media_id !== data.mediaId));
        }
        return updater(prev);
      });
    });

    const commentSub = DeviceEventEmitter.addListener('reel-comment-changed', (data: { reelId?: string; mediaId?: number | null; count?: number; delta?: number }) => {
      const updater = (prev: SavedReelItem[]) => prev.map(r => {
        const isMatch = (data.reelId && r.reel_id === data.reelId) || (data.mediaId != null && r.media_id === data.mediaId);
        if (!isMatch) return r;
        const nextCount = data.count !== undefined
          ? data.count
          : Math.max(0, r.comment_count + (data.delta || 0));
        return { ...r, comment_count: nextCount };
      });
      setSavedReels(updater);
      setLikedReels(updater);
      setRepostedReels(updater);
      setHistoryReels(updater);
    });

    const modeSub = DeviceEventEmitter.addListener('app_mode_changed', () => {
      void loadData();
    });
    const p2pFeedSub = DeviceEventEmitter.addListener('p2p-feed-updated', () => {
      void loadData();
    });

    return () => {
      saveSub.remove();
      reactionSub.remove();
      repostSub.remove();
      commentSub.remove();
      modeSub.remove();
      p2pFeedSub.remove();
    };
  }, [loadData]);

  const handleToggleMute = useCallback(() => {
    setMuted(prev => {
      const next = !prev;
      AsyncStorage.setItem(MUTED_KEY, next ? '1' : '0').catch(() => {});
      return next;
    });
  }, []);

  const handleToggleAutoScroll = useCallback((val: boolean) => {
    setAutoScroll(val);
    AsyncStorage.setItem(AUTO_SCROLL_KEY, val ? '1' : '0').catch(() => {});
  }, []);

  const currentReels = useMemo(() => {
    if (activeSegment === 'saved') return savedReels;
    if (activeSegment === 'liked') return likedReels;
    if (activeSegment === 'reposts') return repostedReels;
    return historyReels;
  }, [activeSegment, savedReels, likedReels, repostedReels, historyReels]);

  const handlePlaybackComplete = useCallback((itemIndex: number) => {
    if (!autoScroll) return;
    const nextIndex = itemIndex + 1;
    if (nextIndex < currentReels.length) {
      viewerListRef.current?.scrollToIndex({
        index: nextIndex,
        animated: true,
      });
    }
  }, [autoScroll, currentReels.length]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void loadData();
  }, [loadData]);

  const handleRemoveFromHistory = useCallback(async (item: SavedReelItem) => {
    if (!item) return;
    hapticLight();
    const reelId = item.reel_id || String(item.share_id);
    const shareId = item.share_id;
    setHistoryReels(prev => prev.filter(r => r.reel_id !== reelId && r.share_id !== shareId));
    try {
      await deleteWatchHistoryItem(shareId, reelId);
    } catch (e) {
      console.warn('[SavedReels] Failed to remove from watch history:', e);
    }
  }, []);

  const handleViewerRemoveFromHistory = useCallback(async (item: SavedReelItem) => {
    await handleRemoveFromHistory(item);
    if (activeSegment === 'history') {
      setViewerIndex(null);
    }
  }, [handleRemoveFromHistory, activeSegment]);

  const handleClearHistory = useCallback(() => {
    if (historyReels.length === 0) return;
    setConfirmClearHistory(true);
  }, [historyReels.length]);

  const executeClearHistory = useCallback(async () => {
    setConfirmClearHistory(false);
    const snapshot = historyReels;
    setHistoryReels([]);
    setSelectedIds(new Set());
    hapticLight();
    await Promise.allSettled(
      snapshot.map((it) => deleteWatchHistoryItem(it.share_id, it.reel_id || String(it.share_id))),
    );
    showToast({ type: 'info', message: 'Watch history cleared' });
  }, [historyReels, showToast]);

  const toggleSelectItem = useCallback((item: SavedReelItem) => {
    const key = `${item.reel_id}_${item.share_id}`;
    hapticSelection();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const executeBulkAction = useCallback(async () => {
    setConfirmBulkDelete(false);
    const source = activeSegment === 'saved' ? savedReels : historyReels;
    const targets = source.filter((it) => selectedIds.has(`${it.reel_id}_${it.share_id}`));
    setSelectedIds(new Set());
    if (targets.length === 0) return;

    hapticLight();
    if (activeSegment === 'history') {
      const targetKeys = new Set(targets.map((it) => `${it.reel_id}_${it.share_id}`));
      setHistoryReels((prev) => prev.filter((it) => !targetKeys.has(`${it.reel_id}_${it.share_id}`)));
      await Promise.allSettled(
        targets.map((it) => deleteWatchHistoryItem(it.share_id, it.reel_id || String(it.share_id))),
      );
      showToast({
        type: 'info',
        message: `Removed ${targets.length} item${targets.length === 1 ? '' : 's'} from history`,
      });
    } else if (activeSegment === 'saved') {
      const targetKeys = new Set(targets.map((it) => `${it.reel_id}_${it.share_id}`));
      setSavedReels((prev) => prev.filter((it) => !targetKeys.has(`${it.reel_id}_${it.share_id}`)));
      await Promise.allSettled(
        targets.map((it) => toggleSaveReel(it.reel_id, it.share_id, it.media_id ?? undefined)),
      );
      showToast({
        type: 'info',
        message: `Unsaved ${targets.length} reel${targets.length === 1 ? '' : 's'}`,
      });
    }
  }, [activeSegment, savedReels, historyReels, selectedIds, showToast]);

  const handleToggleSave = useCallback(async (item: SavedReelItem) => {
    hapticSelection();
    const willBeSaved = !item.is_saved;

    // Update across all lists
    setSavedReels(prev => {
      if (willBeSaved) {
        return [{ ...item, is_saved: true }, ...prev];
      }
      const next = prev.filter(r => r.reel_id !== item.reel_id && r.share_id !== item.share_id);
      if (activeSegment === 'saved' && next.length === 0) {
        setViewerIndex(null);
      }
      return next;
    });

    setLikedReels(prev => prev.map(r =>
      (r.reel_id === item.reel_id || r.share_id === item.share_id) ? { ...r, is_saved: willBeSaved } : r
    ));

    setRepostedReels(prev => prev.map(r =>
      (r.reel_id === item.reel_id || r.share_id === item.share_id) ? { ...r, is_saved: willBeSaved } : r
    ));

    setHistoryReels(prev => prev.map(r =>
      (r.reel_id === item.reel_id || r.share_id === item.share_id) ? { ...r, is_saved: willBeSaved } : r
    ));

    DeviceEventEmitter.emit('reel-save-changed', {
      reelId: item.reel_id,
      shareId: item.share_id,
      isSaved: willBeSaved,
    });

    try {
      await toggleSaveReel(item.reel_id, item.share_id, item.media_id ?? undefined);
    } catch {
      // Rollback on failure
      setSavedReels(prev => {
        if (willBeSaved) {
          return prev.filter(r => r.reel_id !== item.reel_id && r.share_id !== item.share_id);
        }
        return [{ ...item, is_saved: true }, ...prev];
      });
      DeviceEventEmitter.emit('reel-save-changed', {
        reelId: item.reel_id,
        shareId: item.share_id,
        isSaved: !willBeSaved,
      });
      hapticError();
    }
  }, [activeSegment]);

  const handleCommentAdded = useCallback((reelId: string, count?: number) => {
    const targetItem = [...savedReels, ...likedReels, ...repostedReels, ...historyReels].find(r => r.reel_id === reelId);
    const nextCount = count !== undefined ? count : (targetItem ? targetItem.comment_count + 1 : 1);
    const updater = (prev: SavedReelItem[]) => prev.map(r =>
      (r.reel_id === reelId || (targetItem?.media_id != null && r.media_id === targetItem.media_id))
        ? { ...r, comment_count: nextCount }
        : r
    );
    setSavedReels(updater);
    setLikedReels(updater);
    setRepostedReels(updater);
    setHistoryReels(updater);
    DeviceEventEmitter.emit('reel-comment-changed', {
      reelId,
      mediaId: targetItem?.media_id,
      count: nextCount,
    });
  }, [savedReels, likedReels, repostedReels, historyReels]);

  const handleCommentDeleted = useCallback((reelId: string, count?: number) => {
    const targetItem = [...savedReels, ...likedReels, ...repostedReels, ...historyReels].find(r => r.reel_id === reelId);
    const nextCount = count !== undefined ? count : Math.max(0, (targetItem ? targetItem.comment_count - 1 : 0));
    const updater = (prev: SavedReelItem[]) => prev.map(r =>
      (r.reel_id === reelId || (targetItem?.media_id != null && r.media_id === targetItem.media_id))
        ? { ...r, comment_count: nextCount }
        : r
    );
    setSavedReels(updater);
    setLikedReels(updater);
    setRepostedReels(updater);
    setHistoryReels(updater);
    DeviceEventEmitter.emit('reel-comment-changed', {
      reelId,
      mediaId: targetItem?.media_id,
      count: nextCount,
    });
  }, [savedReels, likedReels, repostedReels, historyReels]);

  const handleReact = useCallback(async (item: SavedReelItem, emoji: string) => {
    const targetMediaId = item.media_id ?? item.share_id ?? item.reel_id;
    if (targetMediaId == null) return;
    try {
      const res = await reactToMedia(targetMediaId, emoji, 'reel');
      const isNowReacted = (res.user_reactions?.length ?? 0) > 0;
      const nextCounts = res.counts ?? item.reaction_counts;
      const nextUserReactions = res.user_reactions ?? item.user_reactions;

      const updater = (prev: SavedReelItem[]) => prev.map(r =>
        (r.reel_id === item.reel_id || r.media_id === item.media_id)
          ? { ...r, reaction_counts: nextCounts, user_reactions: nextUserReactions }
          : r
      );

      setSavedReels(updater);
      setRepostedReels(updater);
      setHistoryReels(updater);

      setLikedReels(prev => {
        if (!isNowReacted) {
          const filtered = prev.filter(r => r.reel_id !== item.reel_id && (item.media_id == null || r.media_id !== item.media_id));
          if (activeSegment === 'liked' && filtered.length === 0) setViewerIndex(null);
          return filtered;
        }
        const exists = prev.some(r => r.reel_id === item.reel_id || (item.media_id != null && r.media_id === item.media_id));
        if (!exists) {
          return [{ ...item, reaction_counts: nextCounts, user_reactions: nextUserReactions }, ...prev];
        }
        return updater(prev);
      });

      DeviceEventEmitter.emit('reel-reaction-changed', {
        mediaId: item.media_id,
        reelId: item.reel_id,
        counts: nextCounts,
        userReactions: nextUserReactions,
      });
    } catch {
      hapticError();
    }
  }, [activeSegment]);

  const handleOpenRepost = useCallback(async (item: SavedReelItem) => {
    if (item.user_has_reposted) {
      hapticLight();
      const prevSaved = savedReels;
      const prevLiked = likedReels;
      const prevReposted = repostedReels;
      const prevHistory = historyReels;
      const nextCount = Math.max(0, (item.repost_count || 1) - 1);

      const updater = (prev: SavedReelItem[]) => prev.map(r =>
        r.reel_id === item.reel_id || r.share_id === item.share_id
          ? {
              ...r,
              user_has_reposted: false,
              repost_count: nextCount,
            }
          : r
      );
      setSavedReels(updater);
      setLikedReels(updater);
      setHistoryReels(updater);

      setRepostedReels(prev => {
        const filtered = prev.filter(r => r.reel_id !== item.reel_id && r.share_id !== item.share_id);
        if (activeSegment === 'reposts' && filtered.length === 0) {
          setViewerIndex(null);
        }
        return filtered;
      });

      DeviceEventEmitter.emit('reel-repost-changed', {
        shareId: item.share_id,
        reelId: item.reel_id,
        mediaId: item.media_id,
        userHasReposted: false,
        repostCount: nextCount,
      });

      try {
        await cancelRepostReel(item.share_id);
        hapticSuccess();
      } catch (err: any) {
        setSavedReels(prevSaved);
        setLikedReels(prevLiked);
        setRepostedReels(prevReposted);
        setHistoryReels(prevHistory);
        DeviceEventEmitter.emit('reel-repost-changed', {
          shareId: item.share_id,
          reelId: item.reel_id,
          mediaId: item.media_id,
          userHasReposted: true,
          repostCount: item.repost_count,
        });
        hapticError();
        showToast({ type: 'error', message: err?.message || 'Could not cancel repost.' });
      }
    } else {
      setRepostTarget(item);
    }
  }, [activeSegment, savedReels, likedReels, repostedReels, historyReels, showToast]);

  const handleRepostSubmit = useCallback(async (targetDeviceIds: string[], caption: string) => {
    if (!repostTarget) return;
    const nextCount = (repostTarget.repost_count || 0) + 1;
    try {
      await repostReel(repostTarget.share_id ?? (repostTarget as any)?.reel_id, targetDeviceIds, caption);
      const updater = (prev: SavedReelItem[]) => prev.map(r =>
        r.reel_id === repostTarget.reel_id || r.share_id === repostTarget.share_id
          ? {
              ...r,
              user_has_reposted: true,
              repost_count: nextCount,
            }
          : r
      );
      setSavedReels(updater);
      setLikedReels(updater);
      setHistoryReels(updater);
      setRepostedReels(prev => [{ ...repostTarget, user_has_reposted: true, is_repost: true, repost_count: nextCount }, ...prev]);
      DeviceEventEmitter.emit('reel-repost-changed', {
        shareId: repostTarget.share_id,
        reelId: repostTarget.reel_id,
        mediaId: repostTarget.media_id,
        userHasReposted: true,
        repostCount: nextCount,
      });
      hapticSuccess();
      showToast({ type: 'success', message: 'Reel reposted' });
      setRepostTarget(null);
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: err?.message || 'Could not repost reel.' });
    }
  }, [repostTarget, showToast]);

  const handleGoBack = useCallback(() => {
    if (viewerIndex != null) {
      setViewerIndex(null);
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace('/reels');
  }, [viewerIndex, router]);

  // Handle hardware back press on Android (and back gesture): returns to normal Reels tab
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (viewerIndex != null) {
        setViewerIndex(null);
        return true;
      }
      if (router.canGoBack()) router.back();
      else router.replace('/reels');
      return true;
    });
    return () => sub.remove();
  }, [viewerIndex, router]);

  const openViewerAt = useCallback((index: number) => {
    hapticLight();
    setActiveViewerIndex(index);
    setViewerIndex(index);
  }, []);

  const onViewerItemsChanged = useMemo(() => ({ viewableItems }: { viewableItems: { index: number | null }[] }) => {
    if (viewableItems.length > 0 && viewableItems[0].index != null) {
      setActiveViewerIndex(viewableItems[0].index);
    }
  }, []);

  const renderGridItem = useCallback(({ item, index }: { item: SavedReelItem; index: number }) => {
    const thumbUrl = item.thumb_uri ? item.thumb_uri : item.uri ? item.uri : serverConfig ? buildShareThumbnailUrl(serverConfig, item.share_id) : '';
    const authorName = item.is_repost
      ? (item.original_author?.display_name || item.shared_by)
      : item.shared_by;
    const initial = (authorName || '').trim().charAt(0).toUpperCase();
    const itemKey = `${item.reel_id}_${item.share_id}`;
    const isSelected = selectedIds.has(itemKey);
    const durationSec = Number(item.duration_sec || 0);

    return (
      <TouchableOpacity
        style={[
          s.gridCard,
          isSelected && { borderWidth: 2, borderColor: colors.primary },
        ]}
        onPress={() => (selectionMode ? toggleSelectItem(item) : openViewerAt(index))}
        onLongPress={bulkSelectSupported ? () => toggleSelectItem(item) : undefined}
        delayLongPress={320}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityState={selectionMode ? { selected: isSelected } : undefined}
        accessibilityLabel={`${authorName || 'Reel'}${durationSec > 0 ? `, ${formatReelTime(durationSec)}` : ''}`}
      >
        {thumbUrl ? (
          <Image source={{ uri: thumbUrl }} style={StyleSheet.absoluteFill} contentFit="cover" />
        ) : (
          <View style={s.gridPlaceholder}>
            <AppIcon androidName="movie" iosName="play.rectangle.fill" color="rgba(255,255,255,0.4)" size={32} />
          </View>
        )}

        {/* Top Badges per active segment */}
        <View style={s.gridTopRow} pointerEvents="box-none">
          {selectionMode ? (
            <View
              style={[
                s.gridSelectCircle,
                isSelected
                  ? { backgroundColor: colors.primary, borderColor: colors.primary }
                  : { backgroundColor: 'rgba(0,0,0,0.45)', borderColor: Colors.white },
              ]}
            >
              {isSelected ? (
                <AppIcon androidName="check" iosName="checkmark" color={Colors.onMedia} size={13} />
              ) : null}
            </View>
          ) : item.is_repost ? (
            <View style={s.gridPillBadge}>
              <AppIcon androidName="repeat" iosName="arrow.2.squarepath" color={Colors.accentCyan} size={12} />
            </View>
          ) : activeSegment === 'history' ? (
            <View style={s.gridHistoryBadge}>
              <AppIcon androidName="history" iosName="clock.arrow.circlepath" color={Colors.accentPurple} size={13} />
            </View>
          ) : <View />}

          {!selectionMode && activeSegment === 'saved' ? (
            <View style={s.gridSavedBadge}>
              <AppIcon androidName="bookmark" iosName="bookmark.fill" color={Colors.accentAmber} size={13} />
            </View>
          ) : !selectionMode && activeSegment === 'liked' ? (
            <View style={s.gridLikedBadge}>
              <AppIcon androidName="favorite" iosName="heart.fill" color={Colors.heartPink} size={13} />
            </View>
          ) : !selectionMode && activeSegment === 'reposts' ? (
            <View style={s.gridRepostBadge}>
              <AppIcon androidName="repeat" iosName="arrow.2.squarepath" color={Colors.accentCyan} size={13} />
            </View>
          ) : !selectionMode ? (
            <TouchableOpacity
              style={s.gridRemoveBtn}
              onPress={(e) => {
                e?.stopPropagation?.();
                handleRemoveFromHistory(item);
              }}
              hitSlop={8}
              accessibilityLabel="Remove from watch history"
            >
              <AppIcon androidName="close" iosName="xmark" color={Colors.onMedia} size={13} />
            </TouchableOpacity>
          ) : null}
        </View>

        {durationSec > 0 && (
          <View style={s.gridDurationPill} pointerEvents="none">
            <Text style={s.gridDurationText}>{formatReelTime(durationSec)}</Text>
          </View>
        )}

        {/* Bottom Card Overlay with smooth gradient scrim */}
        <GradientScrim direction="bottom" height={90} maxOpacity={0.82} />
        <View style={s.gridBottomOverlay} pointerEvents="none">
          <View style={s.gridAuthorRow}>
            <View style={s.gridAvatar}>
              {initial ? (
                <Text style={s.gridAvatarText}>{initial}</Text>
              ) : (
                <AppIcon androidName="person" iosName="person.fill" color={Colors.onMedia} size={10} />
              )}
            </View>
            <Text style={s.gridAuthorName} numberOfLines={1}>
              {authorName}
            </Text>
          </View>
          {activeSegment === 'history' && item.watched_at ? (
            <Text style={s.gridWatchedAt} numberOfLines={1}>
              Watched {formatTimeAgo(item.watched_at)}
            </Text>
          ) : !!item.caption ? (
            <Text style={s.gridCaption} numberOfLines={1}>{item.caption}</Text>
          ) : null}
        </View>
      </TouchableOpacity>
    );
  }, [
    serverConfig,
    activeSegment,
    openViewerAt,
    handleRemoveFromHistory,
    selectedIds,
    selectionMode,
    bulkSelectSupported,
    toggleSelectItem,
    colors.primary,
  ]);

  const segmentTitle = useMemo(() => {
    if (activeSegment === 'saved') return 'Saved Reels';
    if (activeSegment === 'liked') return 'Liked Reels';
    if (activeSegment === 'reposts') return 'Reposted Reels';
    return 'Watch History';
  }, [activeSegment]);

  return (
    <View style={[s.screen, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <StatusBar
        barStyle={viewerIndex != null || isDark ? 'light-content' : 'dark-content'}
        translucent
        backgroundColor="transparent"
      />

      {/* Header Bar */}
      <View style={[s.headerBar, { borderBottomColor: colors.surfaceBorder }]}>
        <TouchableOpacity
          style={s.headerBackBtn}
          onPress={handleGoBack}
          hitSlop={14}
          accessibilityLabel="Go back to reels"
        >
          <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} />
        </TouchableOpacity>

        <View style={s.headerTitleWrap}>
          <Text style={[s.headerTitle, { color: colors.text }]}>Reels Library</Text>
          {currentReels.length > 0 && (
            <View style={[s.countBadge, { backgroundColor: colors.primarySoft }]}>
              <Text style={[s.countBadgeText, { color: colors.primary }]}>{currentReels.length}</Text>
            </View>
          )}
        </View>

        {selectionMode ? (
          <TouchableOpacity
            onPress={() => setSelectedIds(new Set())}
            hitSlop={10}
            style={[s.clearHistoryBtn, { backgroundColor: colors.surfaceSoft }]}
            accessibilityRole="button"
            accessibilityLabel="Cancel selection"
          >
            <Text style={[s.clearHistoryText, { color: colors.textSecondary }]}>Cancel</Text>
          </TouchableOpacity>
        ) : activeSegment === 'history' && historyReels.length > 0 ? (
          <TouchableOpacity
            onPress={handleClearHistory}
            hitSlop={10}
            style={[s.clearHistoryBtn, { backgroundColor: colors.errorSoft }]}
            accessibilityRole="button"
            accessibilityLabel="Clear all watch history"
          >
            <Text style={[s.clearHistoryText, { color: colors.error }]}>Clear</Text>
          </TouchableOpacity>
        ) : (
          <View style={{ width: 36 }} />
        )}
      </View>

      {/* Scrollable 4-Segment Pill Bar (prevents wrapping on 360dp phones) */}
      <View style={[s.segmentBarWrap, { backgroundColor: colors.bg }]}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.segmentScrollContent}
        >
          {SEGMENTS.map(seg => {
            const isActive = seg.id === activeSegment;
            const count =
              seg.id === 'saved'
                ? savedReels.length
                : seg.id === 'liked'
                ? likedReels.length
                : seg.id === 'reposts'
                ? repostedReels.length
                : historyReels.length;

            return (
              <TouchableOpacity
                key={seg.id}
                style={[
                  s.segmentTab,
                  {
                    backgroundColor: isActive ? colors.primary : colors.surfaceElevated,
                    borderColor: isActive ? colors.primary : colors.surfaceBorder,
                  },
                  isActive && s.segmentTabActive,
                ]}
                onPress={() => {
                  hapticSelection();
                  setActiveSegment(seg.id);
                  setViewerIndex(null);
                }}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityState={{ selected: isActive }}
                accessibilityLabel={`${seg.label} tab, ${count} items`}
              >
                <AppIcon
                  androidName={seg.androidIcon}
                  iosName={seg.iosIcon}
                  color={isActive ? Colors.white : colors.textSecondary}
                  size={15}
                />
                <Text
                  style={[
                    s.segmentTabText,
                    { color: isActive ? Colors.white : colors.textSecondary },
                    isActive && s.segmentTabTextActive,
                  ]}
                  numberOfLines={1}
                >
                  {seg.label}
                </Text>
                {count > 0 && (
                  <View
                    style={[
                      s.segmentCountBadge,
                      {
                        backgroundColor: isActive
                          ? 'rgba(255, 255, 255, 0.25)'
                          : colors.primarySoft,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        s.segmentCountText,
                        { color: isActive ? Colors.white : colors.primary },
                      ]}
                    >
                      {count}
                    </Text>
                  </View>
                )}
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* Body Content */}
      {loading ? (
        <View style={s.center}>
          <ActivityIndicator color={colors.primary} size="large" />
          <Text style={[s.loadingText, { color: colors.textSecondary }]}>Loading {segmentTitle.toLowerCase()}…</Text>
        </View>
      ) : error ? (
        <View style={s.center}>
          <AppIcon androidName="error_outline" iosName="exclamationmark.circle" color={colors.error} size={48} />
          <Text style={[s.emptyTitle, { color: colors.text }]}>Could not load {segmentTitle.toLowerCase()}</Text>
          <Text style={[s.emptyBody, { color: colors.textSecondary }]}>{error}</Text>
          <TouchableOpacity style={[s.retryBtn, { backgroundColor: colors.primary }]} onPress={() => loadData()}>
            <Text style={s.retryText}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : currentReels.length === 0 ? (
        <View style={s.center}>
          <View style={[s.emptyIconWrap, { backgroundColor: colors.surfaceSoft }]}>
            {activeSegment === 'saved' ? (
              <AppIcon androidName="bookmark_border" iosName="bookmark" color={colors.textMuted} size={52} />
            ) : activeSegment === 'liked' ? (
              <AppIcon androidName="favorite_border" iosName="heart" color={colors.textMuted} size={52} />
            ) : activeSegment === 'reposts' ? (
              <AppIcon androidName="repeat" iosName="arrow.2.squarepath" color={colors.textMuted} size={52} />
            ) : (
              <AppIcon androidName="history" iosName="clock.arrow.circlepath" color={colors.textMuted} size={52} />
            )}
          </View>
          <Text style={[s.emptyTitle, { color: colors.text }]}>
            {activeSegment === 'saved'
              ? 'No Saved Reels Yet'
              : activeSegment === 'liked'
              ? 'No Liked Reels Yet'
              : activeSegment === 'reposts'
              ? 'No Reposts Yet'
              : 'No Watch History Yet'}
          </Text>
          <Text style={[s.emptyBody, { color: colors.textSecondary }]}>
            {activeSegment === 'saved'
              ? 'Tap the bookmark icon on any reel in the Reels tab to save it here for easy access.'
              : activeSegment === 'liked'
              ? 'Double tap or tap the heart icon on any reel in the Reels tab to add it to your likes.'
              : activeSegment === 'reposts'
              ? 'Share reels to other devices on your network to feature them in your reposts.'
              : 'Reels you watch for a few seconds will automatically show up here so you can revisit them anytime.'}
          </Text>
          <TouchableOpacity
            style={[s.exploreBtn, { backgroundColor: colors.primary }]}
            onPress={() => router.replace('/reels')}
          >
            <Text style={s.exploreBtnText}>Browse Reels</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={currentReels}
          keyExtractor={item => `${activeSegment}_${item.reel_id}_${item.share_id}`}
          numColumns={2}
          contentContainerStyle={[s.gridListContent, { paddingBottom: Math.max(insets.bottom, Spacing.four) + Spacing.four }]}
          columnWrapperStyle={s.gridRow}
          renderItem={renderGridItem}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={colors.primary}
              colors={[colors.primary]}
            />
          }
        />
      )}

      {/* Full-Screen Video Viewer Modal */}
      {viewerIndex != null && (
        <Modal
          visible={viewerIndex != null}
          animationType="fade"
          transparent={false}
          onRequestClose={() => setViewerIndex(null)}
        >
          <GestureHandlerRootView unstable_forceActive style={s.modalContainer}>
            <FlatList
              ref={viewerListRef}
              data={currentReels}
              keyExtractor={item => `${activeSegment}_viewer_${item.reel_id}_${item.share_id}`}
              initialScrollIndex={viewerIndex != null && viewerIndex < currentReels.length ? viewerIndex : 0}
              getItemLayout={(_, index) => ({ length: SCREEN_H, offset: SCREEN_H * index, index })}
              pagingEnabled
              showsVerticalScrollIndicator={false}
              windowSize={3}
              initialNumToRender={2}
              maxToRenderPerBatch={2}
              onViewableItemsChanged={onViewerItemsChanged}
              viewabilityConfig={{ itemVisiblePercentThreshold: 60 }}
              extraData={{ activeViewerIndex, muted, autoScroll, playbackSpeed }}
              onScrollToIndexFailed={info => {
                setTimeout(() => {
                  viewerListRef.current?.scrollToIndex({ index: Math.min(info.index, currentReels.length - 1), animated: false });
                }, 50);
              }}
              renderItem={({ item, index }) => (
                <ReelCard
                  key={`${activeSegment}_card_${item.reel_id}`}
                  item={item}
                  isActive={index === activeViewerIndex}
                  isMounted={Math.abs(index - activeViewerIndex) <= 1}
                  cardWidth={SCREEN_W}
                  cardHeight={SCREEN_H}
                  dockedSeekBar
                  serverConfig={serverConfig}
                  muted={muted}
                  autoScroll={autoScroll}
                  baseSpeed={playbackSpeed}
                  onPlaybackComplete={() => handlePlaybackComplete(index)}
                  onOpenSettings={setSettingsTarget}
                  onToggleMute={handleToggleMute}
                  segmentTitle={segmentTitle}
                  segmentIndexText={`${index + 1} / ${currentReels.length}`}
                  onReact={handleReact}
                  onShowReactors={setReactorsTarget}
                  onOpenComments={setCommentsTarget}
                  onOpenRepost={handleOpenRepost}
                  onToggleSave={handleToggleSave}
                  isHistorySegment={activeSegment === 'history'}
                  onRemoveFromHistory={handleViewerRemoveFromHistory}
                  onCloseViewer={() => setViewerIndex(null)}
                />
              )}
            />
            <DownloadProgressPill topOffset={insets.top + 60} onMedia />
          </GestureHandlerRootView>
        </Modal>
      )}

      {/* Comments Sheet (shared CommentsSheet) */}
      <CommentsSheet
        visible={commentsTarget != null}
        mediaId={commentsTarget?.media_id ?? (commentsTarget as any)?.share_id ?? commentsTarget?.reel_id}
        scope="reel"
        isOwner={commentsTarget?.is_own_post === true}
        confirmDelete={false}
        onClose={() => setCommentsTarget(null)}
        onCountChange={(count, delta) => {
          if (!commentsTarget) return;
          if (delta > 0) handleCommentAdded(commentsTarget.reel_id, count);
          else handleCommentDeleted(commentsTarget.reel_id, count);
        }}
      />

      {/* Repost Modal */}
      <ShareModal
        visible={repostTarget != null}
        count={1}
        colors={colors}
        excludeDeviceIds={
          repostTarget
            ? [
                repostTarget.original_author?.device_id,
                repostTarget.shared_by_device_id,
                serverConfig?.deviceId,
              ].filter(Boolean) as string[]
            : []
        }
        onClose={() => setRepostTarget(null)}
        onSubmit={handleRepostSubmit}
      />

      {/* Reels Settings Modal (shared ReelSettingsSheet) */}
      <ReelSettingsSheet
        visible={settingsTarget != null}
        item={settingsTarget}
        isHistorySegment={activeSegment === 'history'}
        onRemoveFromHistory={
          settingsTarget ? () => { void handleViewerRemoveFromHistory(settingsTarget); } : undefined
        }
        autoScroll={autoScroll}
        onToggleAutoScroll={handleToggleAutoScroll}
        muted={muted}
        onToggleMute={handleToggleMute}
        playbackSpeed={playbackSpeed}
        onPlaybackSpeedChange={setPlaybackSpeed}
        colors={colors}
        onClose={() => setSettingsTarget(null)}
      />
      <ConfirmDialog
        visible={confirmClearHistory}
        title="Clear watch history?"
        message={`Remove all ${historyReels.length} reel${historyReels.length === 1 ? '' : 's'} from your watch history?`}
        confirmLabel="Clear all"
        tone="danger"
        icon="delete_sweep"
        iosIcon="trash.fill"
        onCancel={() => setConfirmClearHistory(false)}
        onConfirm={() => { void executeClearHistory(); }}
      />

      <ConfirmDialog
        visible={confirmBulkDelete}
        title={activeSegment === 'history' ? `Remove ${selectedIds.size} from history?` : `Unsave ${selectedIds.size} reel${selectedIds.size === 1 ? '' : 's'}?`}
        message={
          activeSegment === 'history'
            ? 'Selected reels will be removed from your local watch history.'
            : 'Selected reels will be removed from your Saved collection.'
        }
        confirmLabel={activeSegment === 'history' ? 'Remove' : 'Unsave'}
        tone="danger"
        icon={activeSegment === 'history' ? 'delete_sweep' : 'bookmark_remove'}
        iosIcon={activeSegment === 'history' ? 'trash.fill' : 'bookmark.slash'}
        onCancel={() => setConfirmBulkDelete(false)}
        onConfirm={() => { void executeBulkAction(); }}
      />

      {selectionMode && (
        <View
          style={[
            s.bulkBar,
            {
              backgroundColor: colors.surface,
              borderTopColor: colors.surfaceBorder,
              paddingBottom: Math.max(insets.bottom, Spacing.three),
            },
          ]}
        >
          <TouchableOpacity
            onPress={() => {
              hapticSelection();
              if (selectedIds.size === currentReels.length) {
                setSelectedIds(new Set());
              } else {
                setSelectedIds(new Set(currentReels.map((it) => `${it.reel_id}_${it.share_id}`)));
              }
            }}
            style={[s.bulkSecondaryBtn, { backgroundColor: colors.surfaceSoft }]}
            accessibilityRole="button"
            accessibilityLabel={selectedIds.size === currentReels.length ? 'Clear all selected' : 'Select all reels'}
          >
            <Text style={[s.bulkSecondaryText, { color: colors.text }]}>
              {selectedIds.size === currentReels.length ? 'Clear' : 'Select all'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setConfirmBulkDelete(true)}
            style={[s.bulkPrimaryBtn, { backgroundColor: colors.error }]}
            accessibilityRole="button"
            accessibilityLabel={
              activeSegment === 'history'
                ? `Remove ${selectedIds.size} selected from history`
                : `Unsave ${selectedIds.size} selected reels`
            }
          >
            <AppIcon
              androidName={activeSegment === 'history' ? 'delete_outline' : 'bookmark_remove'}
              iosName={activeSegment === 'history' ? 'trash' : 'bookmark.slash'}
              color={Colors.onMedia}
              size={17}
            />
            <Text style={s.bulkPrimaryText}>
              {activeSegment === 'history'
                ? `Remove (${selectedIds.size})`
                : `Unsave (${selectedIds.size})`}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      <ReactorsListSheet
        visible={reactorsTarget != null}
        mediaId={reactorsTarget?.media_id ?? reactorsTarget?.share_id ?? reactorsTarget?.reel_id}
        scope="reel"
        colors={colors}
        onClose={() => setReactorsTarget(null)}
      />
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  screen: {
    flex: 1,
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.two + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerBackBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  headerTitle: {
    fontSize: TextScale.lg,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  countBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: Radius.full,
  },
  countBadgeText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },

  clearHistoryBtn: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.full,
    minHeight: 32,
    justifyContent: 'center',
  },
  clearHistoryText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  // ─── Segment Switcher ───
  segmentBarWrap: {
    paddingVertical: Spacing.two + 2,
  },
  segmentScrollContent: {
    paddingHorizontal: Spacing.three,
    gap: Spacing.two,
    alignItems: 'center',
  },
  segmentTab: {
    minHeight: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: Spacing.three + 2,
    borderRadius: Radius.full,
    borderWidth: 1,
    gap: 5,
  },
  segmentTabActive: {
    ...Shadows.card,
  },
  segmentTabText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  segmentTabTextActive: {
    fontWeight: '800',
  },
  segmentCountBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: Radius.full,
    marginLeft: 1,
  },
  segmentCountText: {
    fontSize: 9,
    fontWeight: '800',
  },

  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.six,
    gap: Spacing.three,
  },
  loadingText: {
    fontSize: TextScale.sm,
    fontWeight: '600',
  },
  emptyIconWrap: {
    width: 90,
    height: 90,
    borderRadius: 45,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.two,
  },
  emptyTitle: {
    fontSize: TextScale.lg,
    fontWeight: '800',
    textAlign: 'center',
  },
  emptyBody: {
    fontSize: TextScale.sm,
    textAlign: 'center',
    lineHeight: 20,
    paddingHorizontal: Spacing.four,
  },
  exploreBtn: {
    marginTop: Spacing.two,
    paddingHorizontal: Spacing.six,
    paddingVertical: Spacing.three,
    borderRadius: Radius.full,
    ...Shadows.card,
  },
  exploreBtnText: {
    color: Colors.onMedia,
    fontWeight: '800',
    fontSize: TextScale.sm,
  },
  retryBtn: {
    marginTop: Spacing.two,
    paddingHorizontal: Spacing.five,
    paddingVertical: Spacing.two + 2,
    borderRadius: Radius.full,
  },
  retryText: {
    color: Colors.onMedia,
    fontWeight: '700',
    fontSize: TextScale.sm,
  },

  // ─── Grid ───
  gridListContent: {
    padding: Spacing.three,
    gap: Spacing.three,
  },
  gridRow: {
    gap: Spacing.three,
  },
  gridCard: {
    flex: 1,
    height: (SCREEN_W / 2 - Spacing.three * 1.5) * 1.55,
    borderRadius: Radius.lg,
    backgroundColor: ColorSchemes.dark.surfaceElevated,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  gridPlaceholder: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.mediaBg,
  },
  gridTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    padding: Spacing.two,
    zIndex: 5,
  },
  gridPillBadge: {
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: Radius.full,
  },
  gridSavedBadge: {
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: Radius.full,
  },
  gridLikedBadge: {
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: Radius.full,
  },
  gridRepostBadge: {
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: Radius.full,
  },
  gridHistoryBadge: {
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: Radius.full,
  },
  gridRemoveBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.3)',
  },
  gridWatchedAt: {
    color: 'rgba(255, 255, 255, 0.75)',
    fontSize: 10,
    fontWeight: '500',
    marginTop: 2,
  },
  gridBottomOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    padding: Spacing.two,
    gap: 2,
  },
  gridAuthorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  gridAvatar: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.3)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridAvatarText: {
    color: Colors.onMedia,
    fontSize: 10,
    fontWeight: '800',
  },
  gridAuthorName: {
    color: Colors.onMedia,
    fontSize: TextScale.xs,
    fontWeight: '700',
    flex: 1,
  },
  gridCaption: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: 11,
  },

  // ─── Full-screen viewer modal ───
  modalContainer: {
    flex: 1,
    backgroundColor: Colors.mediaBg,
  },
  gridSelectCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridDurationPill: {
    position: 'absolute',
    right: Spacing.two,
    bottom: 52,
    backgroundColor: 'rgba(0,0,0,0.72)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: Radius.sm,
    zIndex: 6,
  },
  gridDurationText: {
    color: Colors.onMedia,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  bulkBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  bulkSecondaryBtn: {
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
    borderRadius: Radius.full,
  },
  bulkSecondaryText: {
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  bulkPrimaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.three,
    borderRadius: Radius.full,
  },
  bulkPrimaryText: {
    color: Colors.onMedia,
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
});

