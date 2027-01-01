import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Dimensions,
  TouchableOpacity,
  FlatList,
  StatusBar,
  ActivityIndicator,
  Platform,
  LayoutChangeEvent,
  RefreshControl,
  BackHandler,
  DeviceEventEmitter,
  AppState,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation, useRouter, useLocalSearchParams } from 'expo-router';
import { getCustomReelsSession, clearCustomReelsSession } from '@/utils/customReelsQueue';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ColorSchemes, Colors, Spacing, Radius, ReelsTabBarBaseHeight, TextScale, Shadows } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { ReelCard } from '@/components/ReelCard';
import { CommentsSheet } from '@/components/CommentsSheet';
import { ReactorsListSheet } from '@/components/ReactorsListSheet';
import { ReelSettingsSheet } from '@/components/ReelSettingsSheet';
import { AppBottomSheet, useToast } from '@/components/ui';
import { ShareModal } from '@/components/ShareModal';
import { useAppTheme } from '@/hooks/use-app-theme';
import {
  getReelsFeed,
  getCachedReelsFeed,
  getLibraryReels,
  sendReelTelemetry,
  getConfig,
  reactToMedia,
  repostReel,
  cancelRepostReel,
  createDeviceShare,
  toggleSaveReel,
  saveReelToDevice,
  markShareNotificationsSeen,
} from '../../../downloader';
import { setUIPriorityMode } from '../../../backgroundTask';
import {
  ReelItem,
  ReelAuthorInfo,
  HyperPulseState,
  PlaybackTelemetryEvent,
  loadHyperPulseState,
  persistHyperPulseState,
  processPlaybackTelemetry,
  buildDiverseReelSlate,
  createDefaultState,
} from '@/utils/reelEngine';
import { hapticLight, hapticSuccess, hapticError, hapticSelection } from '@/utils/haptics';
import {
  startDownloadProgress,
  updateDownloadProgress,
  finishDownloadProgress,
} from '@/utils/downloadProgressStore';

export type { ReelItem, ReelAuthorInfo };

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

// Tab bar height matching _layout.tsx docked Instagram-style Reels bar

// ─── Types ────────────────────────────────────────────────────────────────────

type ServerConfig = { ip: string; port: string; key: string; deviceId: string } | null;
type ReelSection = 'for-you' | 'backups' | 'shared';

function isLibrarySection(section: ReelSection): section is 'backups' | 'shared' {
  return section === 'backups' || section === 'shared';
}

function reelEngineScope(section: ReelSection): 'default' | 'backups' | 'shared' {
  return section === 'for-you' ? 'default' : section;
}

function reelSectionTitle(section: ReelSection): string {
  if (section === 'backups') return 'Backup Folders';
  if (section === 'shared') return 'Shared Folders';
  return 'Reels';
}

function expectedLibrarySource(section: 'backups' | 'shared'): 'reel_backup' | 'reel_shared' {
  return section === 'backups' ? 'reel_backup' : 'reel_shared';
}

function matchesLibrarySource(r: ReelItem, target: 'reel_backup' | 'reel_shared'): boolean {
  if (r.library_source === target) return true;
  if (target === 'reel_shared') {
    return (
      r.library_source === 'reel_shared' ||
      (r as any).source_type === 'shared' ||
      (typeof r.reel_id === 'string' && r.reel_id.startsWith('library:reel_shared:'))
    );
  }
  if (target === 'reel_backup') {
    return (
      r.library_source === 'reel_backup' ||
      (r as any).source_type === 'phone' ||
      (typeof r.reel_id === 'string' && r.reel_id.startsWith('library:reel_backup:'))
    );
  }
  return false;
}

const MUTED_KEY = 'reels_muted_v1';
const AUTO_SCROLL_KEY = 'reels_auto_scroll_v1';


// ─── Main screen ─────────────────────────────────────────────────────────────

export default function ReelsScreen() {
  const { colors } = useAppTheme();
  const { showToast } = useToast();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const router = useRouter();

  const [reels, setReels] = useState<ReelItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [screenFocused, setScreenFocused] = useState(false);
  const [serverConfig, setServerConfig] = useState<ServerConfig>(null);
  const [commentsTarget, setCommentsTarget] = useState<ReelItem | null>(null);
  const [commentsHighlightId, setCommentsHighlightId] = useState<string | null>(null);
  const [reactorsTarget, setReactorsTarget] = useState<ReelItem | null>(null);
  const [repostTarget, setRepostTarget] = useState<ReelItem | null>(null);
  const [shareTarget, setShareTarget] = useState<ReelItem | null>(null);
  const [authorFilter, setAuthorFilter] = useState<{ id: string; name: string } | null>(null);
  const [settingsTarget, setSettingsTarget] = useState<ReelItem | null>(null);
  const [muted, setMuted] = useState(false);
  const [autoScroll, setAutoScroll] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);
  const [fastForwardingReelId, setFastForwardingReelId] = useState<string | null>(null);
  const [reelSection, setReelSection] = useState<ReelSection>('for-you');
  const [sectionPickerVisible, setSectionPickerVisible] = useState(false);
  const isFastForwarding = fastForwardingReelId !== null;

  const params = useLocalSearchParams<{
    custom?: string;
    mediaId?: string;
    openComments?: string;
    commentId?: string;
    focusTs?: string;
  }>();
  const handledReelTargetRef = useRef<string | null>(null);
  const [isCustomMode, setIsCustomMode] = useState<boolean>(() => {
    const s = getCustomReelsSession();
    return Boolean(s && s.reels && s.reels.length > 0);
  });

  const exitCustomMode = useCallback(() => {
    clearCustomReelsSession();
    setIsCustomMode(false);
    try {
      (navigation as any)?.setParams?.({ custom: undefined });
    } catch {}
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/restore');
    }
  }, [router, navigation]);

  useEffect(() => {
    if (params.custom) {
      const session = getCustomReelsSession();
      if (session && session.reels && session.reels.length > 0) {
        setIsCustomMode(true);
        setReels(session.reels);
        setActiveIndex(0);
        setLoading(false);
        setError(null);
        listRef.current?.scrollToOffset({ offset: 0, animated: false });
      }
    }
  }, [params.custom]);

  // Match _layout.tsx docked full-width Reels tab bar height exactly (zero gap)
  const tabBarClearance = ReelsTabBarBaseHeight + insets.bottom;

  // Full vertical viewport extending behind the overlaid header so vertical reels
  // fill 100% phone width with zero left/right black bars.
  const defaultCardHeight = Math.round(Math.max(300, SCREEN_H - tabBarClearance));
  const [viewportHeight, setViewportHeight] = useState(defaultCardHeight);
  const [viewportWidth, setViewportWidth] = useState(Math.round(SCREEN_W));

  const listRef = useRef<FlatList<ReelItem>>(null);
  const deepLinkScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (deepLinkScrollTimerRef.current) clearTimeout(deepLinkScrollTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!params.mediaId || !screenFocused || loading || reels.length === 0) return;
    const key = `${params.mediaId}:${params.openComments || ''}:${params.commentId || ''}:${params.focusTs || ''}`;
    if (handledReelTargetRef.current === key) return;
    const idx = reels.findIndex(
      (r) => String(r.media_id ?? '') === String(params.mediaId) || String(r.share_id ?? '') === String(params.mediaId),
    );
    if (idx < 0) return;
    handledReelTargetRef.current = key;
    if (authorFilter) setAuthorFilter(null);
    setActiveIndex(idx);
    if (deepLinkScrollTimerRef.current) clearTimeout(deepLinkScrollTimerRef.current);
    deepLinkScrollTimerRef.current = setTimeout(() => {
      try {
        listRef.current?.scrollToIndex({ index: idx, animated: false });
      } catch {
        listRef.current?.scrollToOffset({ offset: idx * Math.round(viewportHeight), animated: false });
      }
    }, 80);
    if (params.openComments === '1') {
      setCommentsHighlightId(params.commentId ? String(params.commentId) : null);
      setCommentsTarget(reels[idx]);
    }
  }, [params.mediaId, params.openComments, params.commentId, params.focusTs, screenFocused, loading, reels, authorFilter, viewportHeight]);
  const engineStateRef = useRef<HyperPulseState>(createDefaultState());
  const reelSectionRef = useRef<ReelSection>('for-you');
  const reelsRef = useRef<ReelItem[]>([]);
  useEffect(() => {
    reelsRef.current = reels;
  }, [reels]);

  const openAuthorFilter = useCallback((authorId: string, authorName: string) => {
    if (!authorId && !authorName) return;
    setAuthorFilter({ id: authorId, name: authorName });
    setActiveIndex(0);
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, []);

  const closeAuthorFilter = useCallback(() => {
    setAuthorFilter(null);
    setActiveIndex(0);
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, []);

  useFocusEffect(useCallback(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (authorFilter) {
        closeAuthorFilter();
        return true;
      }
      if (isCustomMode) {
        exitCustomMode();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [authorFilter, closeAuthorFilter, isCustomMode, exitCustomMode]));

  const handleOpenShare = useCallback((item: ReelItem) => {
    setShareTarget(item);
  }, []);

  const handleShareSubmit = useCallback(async (targetDeviceIds: string[], caption: string) => {
    if (!shareTarget) return;
    const cfg = serverConfig || await getConfig().catch(() => null);
    const currentDeviceId = cfg?.deviceId || '';
    const isSharedSection = reelSectionRef.current === 'shared' || shareTarget.library_source === 'reel_shared';
    const sourceType = isSharedSection ? 'shared' : 'phone';
    let defaultSourceKey = currentDeviceId || shareTarget.shared_by_device_id || 'peer_device';
    if (isSharedSection) {
      defaultSourceKey = (shareTarget as any).source_key || shareTarget.reel_id.split(':')[2] || shareTarget.shared_by_device_id || 'peer_device';
    }
    if (!defaultSourceKey) {
      hapticError();
      showToast({ type: 'error', message: 'Could not determine source device or folder.' });
      return;
    }
    const items = [{
      source_type: sourceType,
      source_key: defaultSourceKey,
      relative_path: shareTarget.path,
      size: shareTarget.size ?? 0,
      modified_time: shareTarget.created_at ?? 0,
    }];
    if (engineStateRef.current) {
      const creatorKey = shareTarget.original_author?.device_id || shareTarget.shared_by_device_id || shareTarget.shared_by;
      processPlaybackTelemetry(engineStateRef.current, {
        share_id: shareTarget.share_id,
        reel_id: shareTarget.reel_id,
        media_id: shareTarget.media_id,
        author_key: creatorKey,
        watch_time_sec: 12.0,
        duration_sec: shareTarget.duration || 15.0,
        completion_rate: 1.0,
        loops: 1,
        skipped: false,
        tokens: shareTarget.tokens,
        group_id: shareTarget.group_id,
        timestamp: Date.now(),
      });
      persistHyperPulseState(engineStateRef.current, reelEngineScope(reelSectionRef.current)).catch(() => {});
    }
    try {
      const res = await createDeviceShare(targetDeviceIds, caption, items);
      const shared = res?.count ?? 1;
      hapticSuccess();
      setShareTarget(null);
      showToast({
        type: 'success',
        message: `Sent ${shared} ${shared === 1 ? 'reel' : 'reels'} to ${targetDeviceIds.length} ${targetDeviceIds.length === 1 ? 'device' : 'devices'}.`,
      });
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: err?.message || 'Could not share the reel.' });
    }
  }, [shareTarget, serverConfig, showToast]);

  const hasMoreRef = useRef(false);
  const offsetRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const reloadInFlightRef = useRef(false);
  const savingDirectReelRef = useRef(false);
  const loadingSectionRef = useRef<ReelSection | null>(null);
  const seedRef = useRef(0);
  const telemetryBatchRef = useRef<PlaybackTelemetryEvent[]>([]);

  const flushTelemetry = useCallback(async () => {
    const batch = telemetryBatchRef.current;
    if (batch.length === 0) return;
    telemetryBatchRef.current = [];
    try {
      await sendReelTelemetry(batch);
    } catch {}
  }, []);

  const handlePlaybackTelemetry = useCallback((ev: PlaybackTelemetryEvent) => {
    processPlaybackTelemetry(engineStateRef.current, ev);
    persistHyperPulseState(
      engineStateRef.current,
      reelEngineScope(reelSectionRef.current),
    ).catch(() => {});
    if (ev.is_local_drive) return;
    telemetryBatchRef.current.push(ev);
    if (telemetryBatchRef.current.length >= 5) {
      void flushTelemetry();
    }
  }, [flushTelemetry]);

  useEffect(() => {
    return () => {
      void flushTelemetry();
    };
  }, [flushTelemetry]);

  const handleContainerLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (height > 0) {
      setViewportHeight(Math.round(height));
      setViewportWidth(Math.round(width));
    }
  }, []);

  const loadReels = useCallback(async (
    reset = true,
    options: { skipFullScreenLoading?: boolean } = {},
    requestedSection: ReelSection = reelSectionRef.current,
  ) => {
    if (reloadInFlightRef.current && loadingSectionRef.current === requestedSection) return;
    reloadInFlightRef.current = true;
    loadingSectionRef.current = requestedSection;
    if (reset) {
      offsetRef.current = 0;
    }
    try {
      if (reset) {
        const cached = getCachedReelsFeed(requestedSection);
        if (cached && Array.isArray(cached.reels) && cached.reels.length > 0) {
          const engineScope = reelEngineScope(requestedSection);
          const [cfg, eState] = await Promise.all([getConfig(), loadHyperPulseState(engineScope)]);
          if (requestedSection === reelSectionRef.current) {
            setServerConfig(cfg);
            engineStateRef.current = eState;
            const filtered = isLibrarySection(requestedSection)
              ? (cached.reels || []).filter((r: ReelItem) => matchesLibrarySource(r, expectedLibrarySource(requestedSection)))
              : (cached.reels || []).filter((r: ReelItem) => !r.is_own_post && (!cfg?.deviceId || r.shared_by_device_id !== cfg.deviceId));
            const rankedCached = buildDiverseReelSlate(filtered, eState, Date.now());
            if (rankedCached.length > 0) {
              setReels(rankedCached);
              setLoading(false);
            }
          }
        } else if (!options.skipFullScreenLoading) {
          setLoading(true);
        }
        setActiveIndex(0);
      }
      const engineScope = reelEngineScope(requestedSection);
      const [config, engineState] = await Promise.all([getConfig(), loadHyperPulseState(engineScope)]);
      // Ignore an earlier response after the user has picked another shelf.
      if (requestedSection !== reelSectionRef.current) return;
      setServerConfig(config);
      engineStateRef.current = engineState;

      if (reset) seedRef.current = Date.now();
      const currentSeed = seedRef.current;
      const response: { reels: ReelItem[]; has_more: boolean; next_offset?: number } = isLibrarySection(requestedSection)
        ? await getLibraryReels(requestedSection, reset ? 0 : offsetRef.current, 30, currentSeed)
        : await getReelsFeed(reset ? 0 : offsetRef.current, 30, currentSeed);
      if (requestedSection !== reelSectionRef.current) return;
      const { reels: raw, has_more } = response;
      hasMoreRef.current = has_more && raw.length > 0;
      // Library shelves may scan past watched rows to fill a page.  Use the
      // server cursor so those hidden rows are not requested again.
      const nextOffset = typeof response.next_offset === 'number'
        ? response.next_offset
        : (reset ? raw.length : offsetRef.current + raw.length);
      offsetRef.current = nextOffset;
      // Keep the shelves strictly separated even if a stale server does not
      // yet honour the source query parameter.
      const filteredRaw = isLibrarySection(requestedSection)
        ? (raw || []).filter(r => matchesLibrarySource(r, expectedLibrarySource(requestedSection)))
        : (raw || []).filter(r => !r.is_own_post && (!config?.deviceId || r.shared_by_device_id !== config.deviceId));
      const ranked = buildDiverseReelSlate(filteredRaw, engineState, currentSeed);
      setReels(prev => {
        if (reset) return ranked;
        const existingIds = new Set(prev.map(r => r.reel_id));
        const uniqueRanked = ranked.filter(r => !existingIds.has(r.reel_id));
        return [...prev, ...uniqueRanked];
      });
      if (reset) listRef.current?.scrollToOffset({ offset: 0, animated: false });
      setError(null);
    } catch (e: any) {
      if (reset) setError(e?.message || 'Failed to load reels');
      else hapticError();
    } finally {
      if (loadingSectionRef.current === requestedSection) {
        reloadInFlightRef.current = false;
        loadingSectionRef.current = null;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  const selectReelSection = useCallback((nextSection: ReelSection) => {
    hapticSelection();
    setSectionPickerVisible(false);
    setAuthorFilter(null);
    if (nextSection === reelSectionRef.current) return;
    reelSectionRef.current = nextSection;
    setReelSection(nextSection);
    const cached = getCachedReelsFeed(nextSection);
    if (!cached || !Array.isArray(cached.reels) || cached.reels.length === 0) {
      setReels([]);
    }
    setError(null);
    setActiveIndex(0);
    void loadReels(true, {}, nextSection);
  }, [loadReels]);

  const onRefreshReels = useCallback(async () => {
    if (isCustomMode) {
      setRefreshing(true);
      setActiveIndex(0);
      listRef.current?.scrollToOffset({ offset: 0, animated: true });
      setRefreshing(false);
      return;
    }
    setRefreshing(true);
    try {
      await loadReels(true, { skipFullScreenLoading: true });
    } catch {
      setRefreshing(false);
    }
  }, [loadReels, isCustomMode]);

  // Tab press: when already on Reels tab, scroll to top and shuffle-refresh.
  useEffect(() => {
    // Expo Router's TypeScript types don't expose `addListener` on the navigation
    // object even though it is present at runtime for tab navigators.
    return (navigation as any)?.addListener?.('tabPress', () => {
      if (isCustomMode) {
        clearCustomReelsSession();
        setIsCustomMode(false);
        setActiveIndex(0);
        void loadReels(true);
        return;
      }
      if (!navigation.isFocused() || refreshing || loading || reloadInFlightRef.current) return;
      hapticLight();
      listRef.current?.scrollToOffset({ offset: 0, animated: true });
      void onRefreshReels();
    });
  }, [navigation, onRefreshReels, refreshing, loading, isCustomMode, loadReels]);

  useEffect(() => {
    if (params.custom && getCustomReelsSession()) return;
    if (reelsRef.current.some(r => r.is_custom_selection)) {
      setIsCustomMode(false);
    }
    void loadReels(true);
  }, [loadReels, params.custom]);

  useFocusEffect(useCallback(() => {
    setUIPriorityMode(true);
    setScreenFocused(AppState.currentState === 'active');
    AsyncStorage.getItem(MUTED_KEY).then(v => { if (v != null) setMuted(v === '1'); }).catch(() => {});
    AsyncStorage.getItem(AUTO_SCROLL_KEY).then(v => { if (v != null) setAutoScroll(v === '1'); }).catch(() => {});
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        setUIPriorityMode(false);
        setScreenFocused(false);
        setFastForwardingReelId(null);
        void flushTelemetry();
      } else {
        setUIPriorityMode(true);
        setScreenFocused(true);
      }
    });
    return () => {
      sub.remove();
      setUIPriorityMode(false);
      setScreenFocused(false);
      setFastForwardingReelId(null);
      void flushTelemetry();
    };
  }, [flushTelemetry]));

  useEffect(() => {
    AsyncStorage.getItem(MUTED_KEY).then(v => { if (v != null) setMuted(v === '1'); }).catch(() => {});
    AsyncStorage.getItem(AUTO_SCROLL_KEY).then(v => { if (v != null) setAutoScroll(v === '1'); }).catch(() => {});
  }, []);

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

  const handleLoadMore = useCallback(() => {
    if (isCustomMode || loadingMoreRef.current || !hasMoreRef.current) return;
    loadingMoreRef.current = true;
    loadReels(false).finally(() => { loadingMoreRef.current = false; });
  }, [loadReels, isCustomMode]);

  const displayedReels = useMemo(() => {
    if (!authorFilter) return reels;
    const targetId = authorFilter.id.toLowerCase();
    const targetName = authorFilter.name.toLowerCase();
    return reels.filter(r => {
      const origId = (r.original_author?.device_id || '').toLowerCase();
      const sharedId = (r.shared_by_device_id || '').toLowerCase();
      const sourceKey = ((r as any).source_key || '').toLowerCase();
      const repId = (r.reposted_by?.device_id || '').toLowerCase();
      const authorName = (r.is_repost ? (r.original_author?.display_name || '') : (r.shared_by || '')).toLowerCase();
      const sharedByName = (r.shared_by || '').toLowerCase();
      const origName = (r.original_author?.display_name || '').toLowerCase();
      const repName = (r.reposted_by?.display_name || '').toLowerCase();
      return (
        origId === targetId ||
        sharedId === targetId ||
        sourceKey === targetId ||
        repId === targetId ||
        (authorName && authorName === targetName) ||
        (sharedByName && sharedByName === targetName) ||
        (origName && origName === targetName) ||
        (repName && repName === targetName)
      );
    });
  }, [reels, authorFilter]);

  const displayedReelsRef = useRef<ReelItem[]>(displayedReels);
  useEffect(() => {
    displayedReelsRef.current = displayedReels;
  }, [displayedReels]);

  const handlePlaybackComplete = useCallback((itemIndex: number) => {
    if (!autoScroll) return;
    const nextIndex = itemIndex + 1;
    if (nextIndex < displayedReelsRef.current.length) {
      listRef.current?.scrollToIndex({
        index: nextIndex,
        animated: true,
      });
    } else if (hasMoreRef.current && !loadingMoreRef.current) {
      handleLoadMore();
    }
  }, [autoScroll, handleLoadMore]);

  const onViewableItemsChanged = useMemo(() => ({ viewableItems }: { viewableItems: { index: number | null }[] }) => {
    if (viewableItems.length === 0) return;
    const idx = viewableItems[0].index ?? 0;
    setActiveIndex(idx);
    const reel = displayedReelsRef.current[idx];
    if (reel) {
      if (reel.is_unseen && reel.group_id) {
        markShareNotificationsSeen([reel.group_id]).catch(() => {});
      }
    }
  }, []);


  const viewabilityConfig = useMemo(() => ({ itemVisiblePercentThreshold: 60, minimumViewTime: 50 }), []);

  // Global event synchronization for reel interactions (e.g. from Saved Reels screen)
  useEffect(() => {
    const saveSub = DeviceEventEmitter.addListener('reel-save-changed', (data: { reelId: string; shareId?: number; isSaved: boolean }) => {
      setReels(prev => prev.map(r =>
        (r.reel_id === data.reelId || (data.shareId != null && r.share_id === data.shareId))
          ? { ...r, is_saved: data.isSaved }
          : r
      ));
      if (data.isSaved && engineStateRef.current) {
        const item = reelsRef.current.find(r => r.reel_id === data.reelId || (data.shareId != null && r.share_id === data.shareId));
        if (item) {
          const creatorKey = item.original_author?.device_id || item.shared_by_device_id || item.shared_by;
          processPlaybackTelemetry(engineStateRef.current, {
            share_id: item.share_id,
            reel_id: item.reel_id,
            media_id: item.media_id,
            author_key: creatorKey,
            watch_time_sec: 8.0,
            duration_sec: item.duration || 15.0,
            completion_rate: 0.9,
            loops: 0,
            skipped: false,
            saved: true,
            tokens: item.tokens,
            group_id: item.group_id,
            timestamp: Date.now(),
          });
          persistHyperPulseState(engineStateRef.current, reelEngineScope(reelSectionRef.current)).catch(() => {});
        }
      }
    });

    const reactionSub = DeviceEventEmitter.addListener('reel-reaction-changed', (data: { mediaId?: number | null; reelId?: string; counts?: Record<string, number>; userReactions?: string[] }) => {
      setReels(prev => prev.map(r =>
        (r.reel_id === data.reelId || (data.mediaId != null && r.media_id === data.mediaId))
          ? {
              ...r,
              reaction_counts: data.counts ?? r.reaction_counts,
              user_reactions: data.userReactions ?? r.user_reactions,
            }
          : r
      ));
      const hasReaction = (data.userReactions?.length ?? 0) > 0;
      if (hasReaction && engineStateRef.current) {
        const item = reelsRef.current.find(r => r.reel_id === data.reelId || (data.mediaId != null && r.media_id === data.mediaId));
        if (item) {
          const creatorKey = item.original_author?.device_id || item.shared_by_device_id || item.shared_by;
          processPlaybackTelemetry(engineStateRef.current, {
            share_id: item.share_id,
            reel_id: item.reel_id,
            media_id: item.media_id,
            author_key: creatorKey,
            watch_time_sec: 4.0,
            duration_sec: item.duration || 15.0,
            completion_rate: 0.8,
            loops: 0,
            skipped: false,
            liked: true,
            tokens: item.tokens,
            group_id: item.group_id,
            timestamp: Date.now(),
          });
          persistHyperPulseState(engineStateRef.current, reelEngineScope(reelSectionRef.current)).catch(() => {});
        }
      }
    });

    const repostSub = DeviceEventEmitter.addListener('reel-repost-changed', (data: { shareId: number; reelId?: string; mediaId?: number | null; userHasReposted: boolean; repostCount?: number }) => {
      setReels(prev => prev.map(r =>
        (r.share_id === data.shareId || r.reel_id === data.reelId || (data.mediaId != null && r.media_id === data.mediaId))
          ? {
              ...r,
              user_has_reposted: data.userHasReposted,
              repost_count: data.repostCount !== undefined
                ? data.repostCount
                : Math.max(0, (r.repost_count || 0) + (data.userHasReposted ? 1 : -1)),
            }
          : r
      ));
      if (data.userHasReposted && engineStateRef.current) {
        const item = reelsRef.current.find(r => r.share_id === data.shareId || r.reel_id === data.reelId || (data.mediaId != null && r.media_id === data.mediaId));
        if (item) {
          const creatorKey = item.original_author?.device_id || item.shared_by_device_id || item.shared_by;
          processPlaybackTelemetry(engineStateRef.current, {
            share_id: item.share_id,
            reel_id: item.reel_id,
            media_id: item.media_id,
            author_key: creatorKey,
            watch_time_sec: 12.0,
            duration_sec: item.duration || 15.0,
            completion_rate: 1.0,
            loops: 1,
            skipped: false,
            reposted: true,
            tokens: item.tokens,
            group_id: item.group_id,
            timestamp: Date.now(),
          });
          persistHyperPulseState(engineStateRef.current, reelEngineScope(reelSectionRef.current)).catch(() => {});
        }
      }
    });

    const commentSub = DeviceEventEmitter.addListener('reel-comment-changed', (data: { reelId?: string; mediaId?: number | null; count?: number; delta?: number }) => {
      setReels(prev => prev.map(r => {
        const isMatch = (data.reelId && r.reel_id === data.reelId) || (data.mediaId != null && r.media_id === data.mediaId);
        if (!isMatch) return r;
        const nextCount = data.count !== undefined
          ? data.count
          : Math.max(0, r.comment_count + (data.delta || 0));
        return { ...r, comment_count: nextCount };
      }));
    });

    const p2pFeedSub = DeviceEventEmitter.addListener('p2p-feed-updated', () => {
      void loadReels(true, { skipFullScreenLoading: true });
    });
    const feedSub = DeviceEventEmitter.addListener('feed_updated', () => {
      void loadReels(true, { skipFullScreenLoading: true });
    });
    const modeSub = DeviceEventEmitter.addListener('app_mode_changed', () => {
      void loadReels(true, { skipFullScreenLoading: true });
    });

    return () => {
      saveSub.remove();
      reactionSub.remove();
      repostSub.remove();
      commentSub.remove();
      p2pFeedSub.remove();
      feedSub.remove();
      modeSub.remove();
    };
  }, [loadReels]);

  const handleSaveToDeviceDirect = useCallback(async (item: ReelItem) => {
    if (!item || savingDirectReelRef.current) return;
    savingDirectReelRef.current = true;
    const displayName = item.path?.split(/[/\\]/).pop() || 'Reel video';
    const progressId = startDownloadProgress({
      total: 1,
      fileName: displayName,
      message: 'Saving reel…',
    });
    try {
      const sourceUrl = item.download_url || (item.is_local_drive ? item.uri || undefined : undefined) || (item.uri && !item.uri.startsWith('http') ? item.uri : undefined);
      await saveReelToDevice(item.share_id, item.path, (p: number) => {
        updateDownloadProgress(progressId, {
          current: 0,
          total: 1,
          fileName: displayName,
          bytesWritten: Math.round(Math.max(0, Math.min(1, p)) * 100),
          bytesTotal: 100,
          message: 'Saving reel',
        });
      }, sourceUrl, {
        isLocalDrive: Boolean(item.is_local_drive),
        sourceKey: (item as any).source_key || '',
      });
      hapticSuccess();
      finishDownloadProgress(progressId, {
        status: 'success',
        message: 'Saved to your photo gallery',
      });
    } catch (err: any) {
      hapticError();
      finishDownloadProgress(progressId, {
        status: 'error',
        message: err?.message || 'Could not save video to device.',
      });
    } finally {
      savingDirectReelRef.current = false;
    }
  }, []);

  const handleReact = useCallback(async (item: ReelItem, emoji: string) => {
    if (item.media_id == null) return;
    const creatorKey = item.original_author?.device_id || item.shared_by_device_id || item.shared_by;
    if (engineStateRef.current) {
      processPlaybackTelemetry(engineStateRef.current, {
        share_id: item.share_id,
        reel_id: item.reel_id,
        media_id: item.media_id,
        author_key: creatorKey,
        watch_time_sec: 4.0,
        duration_sec: item.duration || 15.0,
        completion_rate: 0.8,
        loops: 0,
        skipped: false,
        liked: true,
        tokens: item.tokens,
        group_id: item.group_id,
        timestamp: Date.now(),
      });
      persistHyperPulseState(engineStateRef.current, reelEngineScope(reelSectionRef.current)).catch(() => {});
    }
    try {
      const targetMediaId = item.media_id ?? item.share_id ?? item.reel_id;
      const res = await reactToMedia(targetMediaId, emoji, 'reel');
      const nextCounts = res.counts ?? item.reaction_counts;
      const nextUserReactions = res.user_reactions ?? item.user_reactions;
      setReels(prev => prev.map(r =>
        r.reel_id === item.reel_id || (item.media_id != null && r.media_id === item.media_id) || (item.share_id != null && r.share_id === item.share_id)
          ? { ...r, reaction_counts: nextCounts, user_reactions: nextUserReactions }
          : r
      ));
      DeviceEventEmitter.emit('reel-reaction-changed', {
        mediaId: targetMediaId,
        reelId: item.reel_id,
        counts: nextCounts,
        userReactions: nextUserReactions,
      });
    } catch { hapticError(); }
  }, []);

  const handleToggleSave = useCallback(async (item: ReelItem) => {
    hapticSelection();
    const nextSaved = !item.is_saved;
    const creatorKey = item.original_author?.device_id || item.shared_by_device_id || item.shared_by;
    if (nextSaved && engineStateRef.current) {
      processPlaybackTelemetry(engineStateRef.current, {
        share_id: item.share_id,
        reel_id: item.reel_id,
        media_id: item.media_id,
        author_key: creatorKey,
        watch_time_sec: 8.0,
        duration_sec: item.duration || 15.0,
        completion_rate: 0.9,
        loops: 0,
        skipped: false,
        saved: true,
        tokens: item.tokens,
        group_id: item.group_id,
        timestamp: Date.now(),
      });
      persistHyperPulseState(engineStateRef.current, reelEngineScope(reelSectionRef.current)).catch(() => {});
    }
    setReels(prev => prev.map(r =>
      r.reel_id === item.reel_id ? { ...r, is_saved: nextSaved } : r
    ));
    DeviceEventEmitter.emit('reel-save-changed', {
      reelId: item.reel_id,
      shareId: item.share_id,
      isSaved: nextSaved,
    });
    try {
      const res = await toggleSaveReel(item.reel_id, item.share_id, item.media_id ?? undefined);
      setReels(prev => prev.map(r =>
        r.reel_id === item.reel_id ? { ...r, is_saved: res.saved } : r
      ));
      if (res.saved !== nextSaved) {
        DeviceEventEmitter.emit('reel-save-changed', {
          reelId: item.reel_id,
          shareId: item.share_id,
          isSaved: res.saved,
        });
      }
    } catch {
      setReels(prev => prev.map(r =>
        r.reel_id === item.reel_id ? { ...r, is_saved: item.is_saved } : r
      ));
      DeviceEventEmitter.emit('reel-save-changed', {
        reelId: item.reel_id,
        shareId: item.share_id,
        isSaved: Boolean(item.is_saved),
      });
      hapticError();
    }
  }, []);

  const handleOpenRepost = useCallback(async (item: ReelItem) => {
    if (item.user_has_reposted) {
      hapticLight();
      const prevReels = reelsRef.current;
      const nextCount = Math.max(0, (item.repost_count || 1) - 1);
      setReels(prev => prev.map(r =>
        r.reel_id === item.reel_id || r.share_id === item.share_id
          ? {
              ...r,
              user_has_reposted: false,
              repost_count: nextCount,
            }
          : r
      ));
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
        setReels(prevReels);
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
  }, [showToast]);

  const handleRepostSubmit = useCallback(async (targetDeviceIds: string[], caption: string) => {
    if (!repostTarget) return;
    const creatorKey = repostTarget.original_author?.device_id || repostTarget.shared_by_device_id || repostTarget.shared_by;
    if (engineStateRef.current) {
      processPlaybackTelemetry(engineStateRef.current, {
        share_id: repostTarget.share_id,
        reel_id: repostTarget.reel_id,
        media_id: repostTarget.media_id,
        author_key: creatorKey,
        watch_time_sec: 12.0,
        duration_sec: repostTarget.duration || 15.0,
        completion_rate: 1.0,
        loops: 1,
        skipped: false,
        reposted: true,
        tokens: repostTarget.tokens,
        group_id: repostTarget.group_id,
        timestamp: Date.now(),
      });
      persistHyperPulseState(engineStateRef.current, reelEngineScope(reelSectionRef.current)).catch(() => {});
    }
    const nextCount = (repostTarget.repost_count || 0) + 1;
    try {
      await repostReel(repostTarget.share_id ?? (repostTarget as any)?.reel_id, targetDeviceIds, caption);
      setReels(prev => prev.map(r =>
        r.reel_id === repostTarget.reel_id
          ? {
              ...r,
              user_has_reposted: true,
              repost_count: nextCount,
            }
          : r
      ));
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

  const handleCommentAdded = useCallback((reelId: string, count?: number) => {
    const targetItem = reelsRef.current.find(r => r.reel_id === reelId);
    if (targetItem && engineStateRef.current) {
      const creatorKey = targetItem.original_author?.device_id || targetItem.shared_by_device_id || targetItem.shared_by;
      processPlaybackTelemetry(engineStateRef.current, {
        share_id: targetItem.share_id,
        reel_id: targetItem.reel_id,
        media_id: targetItem.media_id,
        author_key: creatorKey,
        watch_time_sec: 10.0,
        duration_sec: targetItem.duration || 15.0,
        completion_rate: 0.9,
        loops: 0,
        skipped: false,
        commented: true,
        tokens: targetItem.tokens,
        group_id: targetItem.group_id,
        timestamp: Date.now(),
      });
      persistHyperPulseState(engineStateRef.current, reelEngineScope(reelSectionRef.current)).catch(() => {});
    }
    const nextCount = count !== undefined ? count : (targetItem ? targetItem.comment_count + 1 : 1);
    setReels(prev => prev.map(r =>
      (r.reel_id === reelId || (targetItem?.media_id != null && r.media_id === targetItem.media_id))
        ? { ...r, comment_count: nextCount }
        : r
    ));
    DeviceEventEmitter.emit('reel-comment-changed', {
      reelId,
      mediaId: targetItem?.media_id,
      count: nextCount,
    });
  }, []);

  const handleCommentDeleted = useCallback((reelId: string, count?: number) => {
    const targetItem = reelsRef.current.find(r => r.reel_id === reelId);
    const nextCount = count !== undefined ? count : Math.max(0, (targetItem ? targetItem.comment_count - 1 : 0));
    setReels(prev => prev.map(r =>
      (r.reel_id === reelId || (targetItem?.media_id != null && r.media_id === targetItem.media_id))
        ? { ...r, comment_count: nextCount }
        : r
    ));
    DeviceEventEmitter.emit('reel-comment-changed', {
      reelId,
      mediaId: targetItem?.media_id,
      count: nextCount,
    });
  }, []);

  const extraData = useMemo(() => ({
    activeIndex,
    screenFocused,
    muted,
    autoScroll,
    playbackSpeed,
    viewportHeight,
    viewportWidth,
    reelSection,
    authorFilter,
  }), [activeIndex, screenFocused, muted, autoScroll, playbackSpeed, viewportHeight, viewportWidth, reelSection, authorFilter]);

  const getItemLayout = useCallback((_: unknown, index: number) => {
    const h = Math.round(viewportHeight);
    return {
      length: h,
      offset: h * index,
      index,
    };
  }, [viewportHeight]);

  const handleSpeedModeChange = useCallback((reelId: string, isFastForwarding: boolean) => {
    setFastForwardingReelId(current => {
      if (isFastForwarding) return reelId;
      // A recycled/off-screen card must not clear fast-forward owned by the
      // currently pressed card.
      return current === reelId ? null : current;
    });
  }, []);

  const isLibrary = isLibrarySection(reelSection);
  const canFilterAuthor = reelSection === 'for-you' || reelSection === 'shared';

  const renderItem = useCallback(({ item, index }: { item: ReelItem; index: number }) => {
    const isNearActive = Math.abs(index - activeIndex) <= 1;
    const isCustomSelection = Boolean(item.is_custom_selection);
    return (
      <ReelCard
        key={item.reel_id}
        item={item}
        isActive={index === activeIndex && screenFocused}
        isMounted={isNearActive && screenFocused}
        cardWidth={viewportWidth}
        cardHeight={viewportHeight}
        serverConfig={serverConfig}
        muted={muted}
        autoScroll={autoScroll}
        baseSpeed={playbackSpeed}
        onPlaybackComplete={() => handlePlaybackComplete(index)}
        onOpenSettings={setSettingsTarget}
        onToggleMute={handleToggleMute}
        onReact={handleReact}
        onShowReactors={isCustomSelection ? undefined : setReactorsTarget}
        onOpenComments={setCommentsTarget}
        onOpenRepost={isLibrary || isCustomSelection ? undefined : handleOpenRepost}
        onOpenShare={isLibrary || isCustomSelection ? handleOpenShare : undefined}
        onOpenAuthorFilter={canFilterAuthor && !isCustomSelection ? openAuthorFilter : undefined}
        onToggleSave={handleToggleSave}
        onSaveToDeviceDirect={handleSaveToDeviceDirect}
        onSpeedModeChange={handleSpeedModeChange}
        onPlaybackTelemetry={handlePlaybackTelemetry}
        isLibrary={isLibrary}
      />
    );
  }, [
    activeIndex,
    screenFocused,
    viewportWidth,
    viewportHeight,
    serverConfig,
    muted,
    autoScroll,
    playbackSpeed,
    handlePlaybackComplete,
    handleToggleMute,
    handleReact,
    isLibrary,
    handleOpenRepost,
    handleOpenShare,
    canFilterAuthor,
    openAuthorFilter,
    handleToggleSave,
    handleSaveToDeviceDirect,
    handleSpeedModeChange,
    handlePlaybackTelemetry,
  ]);

  return (
    <View
      style={[
        s.screen,
        {
          paddingBottom: tabBarClearance,
        },
      ]}
    >
      <StatusBar barStyle="light-content" translucent backgroundColor="transparent" />

      {/* Top Header Bar — overlaid on the video so reels fill the full screen width
          without shortening the viewport into left/right black bars. */}
      <View
        style={[
          s.topBar,
          { top: insets.top + 6 },
          isFastForwarding && s.fastForwardHidden,
        ]}
        pointerEvents={isFastForwarding ? 'none' : 'box-none'}
        importantForAccessibility={isFastForwarding ? 'no-hide-descendants' : 'auto'}
      >
        {isCustomMode ? (
          <View style={s.headerAuthorRow}>
            <TouchableOpacity
              style={s.headerBackBtn}
              onPress={exitCustomMode}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Back to library"
            >
              <AppIcon androidName="arrow_back" iosName="chevron.left" color={Colors.onMedia} size={22} />
            </TouchableOpacity>
            <Text style={s.headerTitle} numberOfLines={1}>
              {reels.length > 0 ? `Videos (${activeIndex + 1}/${reels.length})` : 'Videos'}
            </Text>
          </View>
        ) : authorFilter ? (
          <View style={s.headerAuthorRow}>
            <TouchableOpacity
              style={s.headerBackBtn}
              onPress={closeAuthorFilter}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Back to all reels"
            >
              <AppIcon androidName="arrow_back" iosName="chevron.left" color={Colors.onMedia} size={22} />
            </TouchableOpacity>
            <Text style={s.headerTitle} numberOfLines={1}>{authorFilter.name}</Text>
          </View>
        ) : (
          <TouchableOpacity
            style={s.headerTitleButton}
            onPress={() => { hapticLight(); setSectionPickerVisible(true); }}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Choose reels section"
            accessibilityHint="Opens the Reels, Backup Folders, and Shared Folders selector"
          >
            <Text style={s.headerTitle}>{reelSectionTitle(reelSection)}</Text>
            <AppIcon androidName="arrow_drop_down" iosName="chevron.down" color={Colors.onMedia} size={20} />
          </TouchableOpacity>
        )}

        {!isCustomMode && (
          <View style={s.headerRightActions}>
          {/* Reels Library Screen Redirect (Saved, Liked, Reposts) */}
          <TouchableOpacity
            style={s.headerBtn}
            onPress={() => { hapticLight(); router.push('/saved-reels'); }}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Reels Library"
          >
            <AppIcon androidName="video_library" iosName="play.square.stack.fill" color={Colors.onMedia} size={18} />
          </TouchableOpacity>

          {/* Shuffle Reels */}
          <TouchableOpacity
            style={s.headerBtn}
            onPress={() => { hapticSelection(); loadReels(true); }}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Shuffle Reels"
          >
            <AppIcon androidName="shuffle" iosName="shuffle" color={Colors.onMedia} size={18} />
          </TouchableOpacity>
        </View>
        )}
      </View>

      {/* Main Reels Viewport Container */}
      <View style={s.listContainer} onLayout={handleContainerLayout}>
        {loading ? (
          <View style={s.center}>
            <ActivityIndicator color={Colors.onMedia} size="large" />
            <Text style={s.loadingText}>Loading Reels…</Text>
          </View>
        ) : displayedReels.length === 0 ? (
          <View style={s.center}>
            <AppIcon
              androidName={isCustomMode ? "videocam_off" : authorFilter ? "person_off" : "videocam_off"}
              iosName={isCustomMode ? "video.slash" : authorFilter ? "person.slash" : "video.slash"}
              color="rgba(255,255,255,0.55)"
              size={52}
            />
            <Text style={s.emptyTitle}>{isCustomMode ? "No Videos Available" : authorFilter ? "No Reels Found" : "No Reels Yet"}</Text>
            <Text style={s.emptyBody}>
              {isCustomMode
                ? 'No playable videos were found in your selection.'
                : authorFilter
                  ? `No reels found for ${authorFilter.name}.`
                  : error || (reelSection === 'backups'
                    ? 'Videos backed up from this device will appear here.'
                    : reelSection === 'shared'
                      ? 'Videos from desktop folders shared with this device will appear here.'
                      : 'Post a video to the feed and it will appear here as a reel.')}
            </Text>
            <TouchableOpacity
              style={s.retryBtn}
              onPress={isCustomMode ? exitCustomMode : authorFilter ? closeAuthorFilter : () => loadReels(true)}
              accessibilityRole="button"
              accessibilityLabel={isCustomMode ? "Back to Library" : authorFilter ? "Show All Reels" : "Retry loading reels"}
            >
              <Text style={s.retryText}>{isCustomMode ? "Back to Library" : authorFilter ? "Show All Reels" : "Retry"}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <FlatList
            ref={listRef}
            data={displayedReels}
            keyExtractor={item => item.reel_id}
            renderItem={renderItem}
            getItemLayout={getItemLayout}
            extraData={extraData}
            pagingEnabled={true}
            snapToInterval={Platform.OS === 'ios' ? Math.round(viewportHeight) : undefined}
            snapToAlignment="start"
            decelerationRate={Platform.OS === 'ios' ? 'fast' : 'normal'}
            disableIntervalMomentum={true}
            showsVerticalScrollIndicator={false}
            overScrollMode="never"
            bounces={false}
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={viewabilityConfig}
            onEndReached={handleLoadMore}
            onEndReachedThreshold={0.5}
            windowSize={3}
            initialNumToRender={2}
            maxToRenderPerBatch={2}
            removeClippedSubviews={false}
            scrollEventThrottle={16}
            onScrollToIndexFailed={info => {
              listRef.current?.scrollToOffset({
                offset: info.index * Math.round(viewportHeight),
                animated: true,
              });
            }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefreshReels}
                tintColor={Colors.onMedia}
                colors={[Colors.onMedia]}
              />
            }
          />
        )}
      </View>

      <CommentsSheet
        visible={commentsTarget != null}
        mediaId={commentsTarget?.media_id ?? (commentsTarget as any)?.share_id ?? commentsTarget?.reel_id}
        scope="reel"
        isOwner={commentsTarget?.is_own_post === true}
        confirmDelete={false}
        highlightCommentId={commentsHighlightId}
        onClose={() => {
          setCommentsTarget(null);
          setCommentsHighlightId(null);
        }}
        onCountChange={(count, delta) => {
          if (!commentsTarget) return;
          if (delta > 0) handleCommentAdded(commentsTarget.reel_id, count);
          else handleCommentDeleted(commentsTarget.reel_id, count);
        }}
      />

      <ShareModal
        visible={shareTarget != null}
        count={1}
        colors={colors}
        excludeDeviceIds={serverConfig?.deviceId ? [serverConfig.deviceId] : []}
        onClose={() => setShareTarget(null)}
        onSubmit={handleShareSubmit}
      />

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

      <ReelSettingsSheet
        visible={settingsTarget != null}
        item={settingsTarget}
        autoScroll={autoScroll}
        onToggleAutoScroll={handleToggleAutoScroll}
        muted={muted}
        onToggleMute={handleToggleMute}
        playbackSpeed={playbackSpeed}
        onPlaybackSpeedChange={setPlaybackSpeed}
        colors={colors}
        onClose={() => setSettingsTarget(null)}
      />

      <ReactorsListSheet
        visible={reactorsTarget != null}
        mediaId={reactorsTarget?.media_id ?? reactorsTarget?.share_id ?? reactorsTarget?.reel_id}
        scope="reel"
        colors={colors}
        onClose={() => setReactorsTarget(null)}
      />

      <AppBottomSheet
        visible={sectionPickerVisible}
        onClose={() => setSectionPickerVisible(false)}
        title="Choose reels"
        maxHeightRatio={0.6}
      >
        <View style={{ paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, gap: Spacing.two }}>
          {[
            { id: 'for-you' as ReelSection, title: 'Reels', body: 'Videos shared with you, ranked for you.', icon: 'smart_display', ios: 'sparkles' },
            { id: 'backups' as ReelSection, title: 'Backup Folders', body: 'Only videos backed up from this device.', icon: 'backup', ios: 'externaldrive.fill' },
            { id: 'shared' as ReelSection, title: 'Shared Folders', body: 'Only videos from desktop folders tagged for this device.', icon: 'folder_shared', ios: 'folder.badge.person.crop' },
          ].map((opt) => {
            const active = reelSection === opt.id;
            return (
              <TouchableOpacity
                key={opt.id}
                style={[
                  s.sectionPickerOption,
                  { backgroundColor: active ? colors.primarySoft : colors.surfaceSoft, borderColor: active ? colors.primary : colors.surfaceBorder, borderWidth: 1 },
                ]}
                onPress={() => selectReelSection(opt.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={opt.title}
              >
                <View style={[s.sectionPickerOptionIcon, { backgroundColor: active ? colors.primary : colors.surfaceElevated }]}>
                  <AppIcon androidName={opt.icon} iosName={opt.ios} color={active ? colors.white : colors.textSecondary} size={19} />
                </View>
                <View style={s.sectionPickerOptionText}>
                  <Text style={[s.sectionPickerOptionTitle, { color: active ? colors.primary : colors.text }]}>{opt.title}</Text>
                  <Text style={[s.sectionPickerOptionBody, { color: colors.textSecondary }]}>{opt.body}</Text>
                </View>
                {active && <AppIcon androidName="check" iosName="checkmark" color={colors.primary} size={18} />}
              </TouchableOpacity>
            );
          })}
        </View>
      </AppBottomSheet>
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Colors.mediaBg,
  },
  listContainer: {
    flex: 1,
    backgroundColor: Colors.mediaBg,
    overflow: 'hidden',
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: Spacing.three,
    backgroundColor: Colors.mediaBg,
  },
  loadingText: {
    color: Colors.onMediaMuted,
    fontSize: TextScale.sm,
    marginTop: Spacing.two,
    fontWeight: '600',
  },
  emptyTitle: {
    color: Colors.onMedia,
    fontSize: TextScale.lg,
    fontWeight: '800',
    marginTop: Spacing.two,
  },
  emptyBody: {
    color: 'rgba(255,255,255,0.65)',
    fontSize: TextScale.sm,
    textAlign: 'center',
    paddingHorizontal: Spacing.eight,
    lineHeight: 20,
  },
  retryBtn: {
    marginTop: Spacing.two,
    paddingHorizontal: Spacing.five,
    paddingVertical: Spacing.two + 2,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
  },
  retryText: {
    color: Colors.onMedia,
    fontWeight: '700',
    fontSize: TextScale.sm,
  },

  topBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: 4,
    zIndex: 30,
    elevation: 30,
    backgroundColor: 'transparent',
  },
  headerTitleButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    maxWidth: '68%',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(0, 0, 0, 0.36)',
  },
  headerAuthorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    maxWidth: '72%',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(0, 0, 0, 0.36)',
  },
  headerBackBtn: {
    padding: 2,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTitle: {
    color: Colors.onMedia,
    fontSize: TextScale.base,
    fontWeight: '700',
    letterSpacing: -0.2,
    textShadowColor: 'rgba(0, 0, 0, 0.65)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  sectionPickerBackdrop: {
    flex: 1,
    justifyContent: 'flex-start',
    paddingTop: Math.max(80, SCREEN_H * 0.12),
    paddingHorizontal: Spacing.four,
    backgroundColor: 'rgba(0, 0, 0, 0.52)',
  },
  sectionPickerSheet: {
    borderRadius: Radius.xl,
    padding: Spacing.three,
    backgroundColor: ColorSchemes.dark.surfaceElevated,
    borderWidth: 1,
    borderColor: Colors.mediaBorder,
    ...Shadows.card,
  },
  sectionPickerTitle: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: TextScale.xs,
    fontWeight: '800',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
    paddingHorizontal: Spacing.two,
    paddingTop: Spacing.one,
    paddingBottom: Spacing.two,
  },
  sectionPickerOption: {
    minHeight: 66,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Radius.lg,
  },
  sectionPickerOptionSelected: {
    backgroundColor: 'rgba(255,255,255,0.13)',
  },
  sectionPickerOptionIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  sectionPickerOptionText: {
    flex: 1,
    gap: 2,
  },
  sectionPickerOptionTitle: {
    color: Colors.onMedia,
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
  sectionPickerOptionBody: {
    color: 'rgba(255,255,255,0.62)',
    fontSize: TextScale.xs,
    lineHeight: 16,
  },
  headerRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  headerBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(0, 0, 0, 0.36)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  fastForwardHidden: {
    opacity: 0,
  },
});
