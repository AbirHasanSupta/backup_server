import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Modal,
  Alert,
  StatusBar,
  ScrollView,
  AppState,
  RefreshControl,
  BackHandler,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library/legacy';
import * as Sharing from 'expo-sharing';

import { Colors, AppColors, Spacing, Radius, TextScale, BottomTabInset } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { AppBottomSheet, DownloadProgressPill, GradientScrim, Skeleton, useToast } from '@/components/ui';
import {
  startDownloadProgress,
  updateDownloadProgress,
  finishDownloadProgress,
} from '@/utils/downloadProgressStore';
import { useAppTheme } from '@/hooks/use-app-theme';
import { sanitizeErrorMessage } from '@/utils/errorUtils';
import { hapticLight, hapticMedium, hapticSelection, hapticSuccess, hapticError } from '@/utils/haptics';
import { todayStr as localTodayStr } from '../../streak';
import { ShareModal } from '@/components/ShareModal';
import {
  getRecentMemories,
  getCachedRecentMemories,
  invalidateMemoriesCache,
  getConfig,
  buildPreviewUrl,
  buildVideoPreviewUrl,
  buildThumbnailUrl,
  downloadFile,
  downloadSharedFile,
  getRandomFlashback,
  generateRewindReel,
  getRewindReelStatus,
  buildRewindReelStreamUrl,
  downloadRewindReel,
  createDeviceShare,
} from '../../downloader';
import { setUIPriorityMode } from '../../backgroundTask';
import { consumePendingFlashbackItem } from '../../notificationService';
import { formatCaptureDateTime } from '@/utils/dateFormat';

const DAY_CARD_W = 132;
const DAY_CARD_H = 208;
const DAY_CARD_GAP = 14;


type ExpoVideoModule = typeof import('expo-video');
type VideoSource = import('expo-video').VideoSource;

let expoVideoModule: ExpoVideoModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  expoVideoModule = require('expo-video') as ExpoVideoModule;
} catch {
  console.warn('[Memories] ExpoVideo module is unavailable.');
}

interface MemoryItem {
  source_type: string;
  source_id: string;
  source_label: string;
  relative_path: string;
  size: number;
  capture_time: number | null;
  is_video: boolean;
}

interface StoryItem extends MemoryItem {
  year: number;
  years_ago: number;
}

interface YearGroup {
  year: number;
  years_ago: number;
  items: MemoryItem[];
}

interface DayMemory {
  date: { month: number; day: number; year: number };
  days_ago: number;
  is_today: boolean;
  groups: YearGroup[];
}

interface MemoriesResponse {
  days: DayMemory[];
}

interface ServerConfig {
  ip: string;
  port: string;
  key: string;
  deviceId: string;
}

interface FlashbackItem extends MemoryItem {
  year: number;
  years_ago: number;
}

type RewindStatus = 'idle' | 'checking' | 'generating' | 'ready' | 'none' | 'error';
const REWIND_POLL_MAX_ATTEMPTS = 45;
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function dayItemCount(day: DayMemory): number {
  return day.groups.reduce((sum, g) => sum + g.items.length, 0);
}

/**
 * Format a Unix epoch timestamp into a human-readable date string.
 * Returns something like "Aug 14, 2022 · 3:41 PM" when a valid timestamp
 * is provided, or an empty string when capture_time is null/undefined.
 */
function formatCaptureDate(captureTime: number | null | undefined): string {
  return formatCaptureDateTime(captureTime);
}

function flattenGroupItems(group: YearGroup): StoryItem[] {
  return group.items.map(it => ({ ...it, year: group.year, years_ago: group.years_ago }));
}

function flattenDayItems(day: DayMemory): StoryItem[] {
  const flat: StoryItem[] = [];
  for (const g of day.groups) {
    for (const it of g.items) {
      flat.push({ ...it, year: g.year, years_ago: g.years_ago });
    }
  }
  return flat;
}

function formatDayLabel(day: DayMemory): string {
  if (day.days_ago === 0) return 'Today';
  if (day.days_ago === 1) return 'Yesterday';
  const d = new Date(day.date.year, day.date.month - 1, day.date.day);
  return d.toLocaleDateString('en-US', { weekday: 'long' });
}

function formatDayDate(day: DayMemory): string {
  const d = new Date(day.date.year, day.date.month - 1, day.date.day);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export default function MemoriesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: winW } = useWindowDimensions();
  const { colors, isDark } = useAppTheme();
  const { showToast } = useToast();
  const styles = useMemo(() => createStyles(colors, insets), [colors, insets]);

  const cachedData = getCachedRecentMemories(7);
  const [loading, setLoading] = useState(!cachedData);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<MemoriesResponse | null>(cachedData);
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const serverConfigRef = useRef<ServerConfig | null>(null);
  // Ignore stale responses when focus/AppState/pull-to-refresh overlap.
  const fetchGenRef = useRef(0);
  const dataRef = useRef<MemoriesResponse | null>(cachedData);
  dataRef.current = data;
  const [todayDateStr, setTodayDateStr] = useState(() =>
    new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' }),
  );
  const [calendarDayKey, setCalendarDayKey] = useState(() => localTodayStr());

  // Story Viewer state
  const [activeDayIdx, setActiveDayIdx] = useState<number | null>(null);
  const [activeGroupIdx, setActiveGroupIdx] = useState<number | null>(null);
  const [activeItemIdx, setActiveItemIdx] = useState<number>(0);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [storyMuted, setStoryMuted] = useState<boolean>(false);
  const [flashbackMuted, setFlashbackMuted] = useState<boolean>(false);
  const [savingItem, setSavingItem] = useState<boolean>(false);
  const [appActive, setAppActive] = useState<boolean>(AppState.currentState === 'active');
  const [shareVisible, setShareVisible] = useState(false);
  const [shareItem, setShareItem] = useState<MemoryItem | null>(null);
  // When sharing a full memory card (multiple files), shareItems overrides shareItem
  const [shareItems, setShareItems] = useState<MemoryItem[]>([]);
  const [shareKind, setShareKind] = useState<string | null>(null);
  const [shareTitle, setShareTitle] = useState<string | null>(null);

  const photoTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [progressRatio, setProgressRatio] = useState<number>(0);

  // Refs that mirror modal-open state so the BackHandler can read current
  // values without being listed as effect dependencies (which would cause
  // the effect to re-register on every open/close and run the cleanup
  // prematurely, instantly dismissing whatever just opened).
  const activeDayIdxRef = useRef<number | null>(null);
  const flashbackVisibleRef = useRef(false);
  const rewindVisibleRef = useRef(false);
  const rewindPickerVisibleRef = useRef(false);
  const stopAllPlaybackRef = useRef<() => void>(() => {});
  const closeFlashbackRef = useRef<() => void>(() => {});
  const closeRewindRef = useRef<() => void>(() => {});
  const routerRef = useRef(router);

  // Flashback state
  const params = useLocalSearchParams<{
    flashback?: string;
    today?: string;
    relative_path?: string;
    source_type?: string;
    source_id?: string;
    source_label?: string;
    size?: string;
    capture_time?: string;
    is_video?: string;
    year?: string;
    years_ago?: string;
    recap?: string;
    recapYear?: string;
    recapMonth?: string;
    focusTs?: string;
  }>();
  const [flashbackVisible, setFlashbackVisible] = useState(false);
  const [flashbackLoading, setFlashbackLoading] = useState(false);
  const [flashbackHistory, setFlashbackHistory] = useState<FlashbackItem[]>([]);
  const [flashbackIndex, setFlashbackIndex] = useState<number>(0);
  const [flashbackError, setFlashbackError] = useState<string | null>(null);
  const [flashbackSaving, setFlashbackSaving] = useState(false);

  const flashbackItem = flashbackHistory[flashbackIndex] || null;

  // Rewind Reel state
  const [rewindVisible, setRewindVisible] = useState(false);
  const [rewindYear, setRewindYear] = useState<number | null>(null);
  const [rewindMonth, setRewindMonth] = useState<number | null>(null);
  const [rewindStatus, setRewindStatus] = useState<RewindStatus>('idle');
  const [rewindElapsedSec, setRewindElapsedSec] = useState(0);
  const [rewindSaving, setRewindSaving] = useState(false);
  const [rewindSharing, setRewindSharing] = useState(false);
  const rewindPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (rewindStatus !== 'generating') {
      setRewindElapsedSec(0);
      return;
    }
    const start = Date.now();
    const timer = setInterval(() => {
      setRewindElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [rewindStatus]);

  // Rewind & Recap Picker state
  const [rewindPickerVisible, setRewindPickerVisible] = useState(false);
  const [pickerType, setPickerType] = useState<'monthly' | 'yearly'>('monthly');
  const initialDate = useMemo(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth() - 1, 1);
  }, []);
  const [pickerYear, setPickerYear] = useState(initialDate.getFullYear());
  const [pickerMonth, setPickerMonth] = useState(initialDate.getMonth() + 1);

  const openRewindPicker = useCallback((type?: 'monthly' | 'yearly', year?: number, month?: number) => {
    hapticMedium();
    const d = new Date();
    const prevMonthDate = new Date(d.getFullYear(), d.getMonth() - 1, 1);
    setPickerType(type || 'monthly');
    setPickerYear(year ?? (type === 'yearly' ? d.getFullYear() - 1 : prevMonthDate.getFullYear()));
    setPickerMonth(month ?? (prevMonthDate.getMonth() + 1));
    setRewindPickerVisible(true);
  }, []);

  const syncHeaderDate = useCallback(() => {
    const now = new Date();
    setTodayDateStr(now.toLocaleDateString('en-US', { month: 'long', day: 'numeric' }));
    setCalendarDayKey(localTodayStr(now));
  }, []);

  const fetchMemories = useCallback(async (opts?: { silent?: boolean; force?: boolean }) => {
    const gen = ++fetchGenRef.current;
    if (!opts?.silent) {
      setLoading(true);
      setError(null);
    }
    try {
      if (opts?.force) invalidateMemoriesCache();
      const [cfg, res] = await Promise.all([getConfig(), getRecentMemories(7)]);
      if (gen !== fetchGenRef.current) return;
      setServerConfig(cfg);
      serverConfigRef.current = cfg;
      setData(res);
      setError(null);
      syncHeaderDate();
    } catch (err: any) {
      if (gen !== fetchGenRef.current) return;
      // Surface errors whenever the list is empty so a silent focus refresh
      // that supersedes the mount load cannot leave a blank forever-spinner.
      if (!opts?.silent || !dataRef.current) {
        setError(sanitizeErrorMessage(err, 'Could not load your memories right now.'));
      }
    } finally {
      // Always clear loading for the latest generation. A silent focus/AppState
      // refresh that supersedes a non-silent mount fetch must not leave
      // loading===true forever (games cards / rewind would stay unreachable).
      if (gen === fetchGenRef.current) setLoading(false);
    }
  }, [syncHeaderDate]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await fetchMemories({ silent: true, force: true });
    } finally {
      setRefreshing(false);
    }
  }, [fetchMemories]);

  // While Memories stays focused overnight, force a rollover refresh at local midnight.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      const now = new Date();
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 2, 0);
      timer = setTimeout(() => {
        // Drop yesterday's React state immediately so we never present it as "Today".
        stopAllPlaybackRef.current();
        setData(null);
        setLoading(true);
        setError(null);
        syncHeaderDate();
        invalidateMemoriesCache();
        void fetchMemories({ force: true });
        schedule();
      }, Math.max(1000, next.getTime() - now.getTime()));
    };
    schedule();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [fetchMemories, syncHeaderDate]);

  useEffect(() => {
    let active = true;
    getConfig().then((cfg) => {
      if (active) {
        setServerConfig(cfg);
        serverConfigRef.current = cfg;
      }
    }).catch(() => {});
    fetchMemories({ silent: !!cachedData });
    return () => {
      active = false;
    };
    // Mount-only seed; focus effect handles subsequent refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional
  }, []);

  const todayDay = data?.days && data.days.length > 0 ? data.days[0] : null;
  const historyDaysAll = data?.days && data.days.length > 1 ? data.days.slice(1) : [];
  const historyDays = historyDaysAll.filter(day => dayItemCount(day) > 0);
  const totalItemsAcrossAllDays = data?.days ? data.days.reduce((sum, d) => sum + dayItemCount(d), 0) : 0;

  const activeDay = activeDayIdx !== null && data?.days ? data.days[activeDayIdx] : null;
  const activeItems = useMemo<StoryItem[]>(() => {
    if (!activeDay) return [];
    if (activeGroupIdx !== null && activeDay.groups[activeGroupIdx]) {
      return flattenGroupItems(activeDay.groups[activeGroupIdx]);
    }
    return flattenDayItems(activeDay);
  }, [activeDay, activeGroupIdx]);
  const currentItem = activeItems[activeItemIdx] ?? null;

  const openDayStory = useCallback((dayIdx: number, startOffset: number = 0) => {
    hapticMedium();
    setActiveDayIdx(dayIdx);
    setActiveGroupIdx(null);
    setActiveItemIdx(startOffset);
    setProgressRatio(0);
    setIsPaused(false);
  }, []);

  const openYearGroupStory = useCallback(
    (dayIdx: number, groupIdx: number) => {
      hapticMedium();
      setActiveDayIdx(dayIdx);
      setActiveGroupIdx(groupIdx);
      setActiveItemIdx(0);
      setProgressRatio(0);
      setIsPaused(false);
    },
    [],
  );

  const advanceItem = useCallback(() => {
    if (activeItemIdx < activeItems.length - 1) {
      setActiveItemIdx(idx => idx + 1);
      setProgressRatio(0);
      setIsPaused(false);
      holdPausedRef.current = false;
    } else {
      setActiveDayIdx(null);
      setActiveGroupIdx(null);
      setActiveItemIdx(0);
      setIsPaused(false);
      holdPausedRef.current = false;
    }
  }, [activeItemIdx, activeItems.length]);

  const prevItem = useCallback(() => {
    if (activeItemIdx > 0) {
      setActiveItemIdx(idx => idx - 1);
      setProgressRatio(0);
      setIsPaused(false);
      holdPausedRef.current = false;
    }
  }, [activeItemIdx]);

  useEffect(() => {
    if (activeDayIdx === null || !currentItem || isPaused || shareVisible || savingItem || !appActive) {
      if (photoTimerRef.current) clearInterval(photoTimerRef.current);
      return;
    }

    if (currentItem.is_video) {
      return;
    }

    let elapsed = 0;
    const duration = 4000;
    const interval = 100;

    photoTimerRef.current = setInterval(() => {
      elapsed += interval;
      const ratio = Math.min(elapsed / duration, 1);
      setProgressRatio(ratio);
      if (elapsed >= duration) {
        if (photoTimerRef.current) clearInterval(photoTimerRef.current);
        advanceItem();
      }
    }, interval);

    return () => {
      if (photoTimerRef.current) clearInterval(photoTimerRef.current);
    };
  }, [activeDayIdx, activeItemIdx, currentItem, isPaused, shareVisible, savingItem, appActive, advanceItem]);

  const openFlashback = useCallback(async (prefetched?: FlashbackItem | null) => {
    setFlashbackVisible(true);
    setFlashbackLoading(true);
    setFlashbackError(null);
    try {
      if (!serverConfigRef.current) {
        const cfg = await getConfig();
        setServerConfig(cfg);
        serverConfigRef.current = cfg;
      }
      const pending = prefetched || consumePendingFlashbackItem();
      if (pending?.relative_path) {
        const item = pending as FlashbackItem;
        setFlashbackHistory([item]);
        setFlashbackIndex(0);
        return;
      }
      const item = await getRandomFlashback();
      if (item) {
        setFlashbackHistory([item]);
        setFlashbackIndex(0);
      } else {
        setFlashbackError('No flashback available yet — keep backing up!');
      }
    } catch (err: any) {
      setFlashbackError(sanitizeErrorMessage(err, 'Could not load a flashback right now.'));
    } finally {
      setFlashbackLoading(false);
    }
  }, []);

  const handleNextSurprise = useCallback(async () => {
    if (flashbackLoading) return;
    hapticLight();
    if (flashbackIndex < flashbackHistory.length - 1) {
      setFlashbackIndex((idx) => idx + 1);
      return;
    }
    setFlashbackLoading(true);
    setFlashbackError(null);
    try {
      const item = await getRandomFlashback();
      if (item) {
        setFlashbackHistory((prev) => [...prev, item]);
        setFlashbackIndex((idx) => idx + 1);
      } else {
        setFlashbackError('No more surprise memories available right now.');
      }
    } catch (err: any) {
      setFlashbackError(sanitizeErrorMessage(err, 'Could not load next surprise.'));
    } finally {
      setFlashbackLoading(false);
    }
  }, [flashbackLoading, flashbackIndex, flashbackHistory.length]);

  const handlePrevSurprise = useCallback(() => {
    if (flashbackLoading) return;
    if (flashbackIndex > 0) {
      hapticLight();
      setFlashbackIndex((idx) => idx - 1);
    }
  }, [flashbackLoading, flashbackIndex]);

  const closeFlashback = useCallback(() => {
    setFlashbackVisible(false);
    setFlashbackHistory([]);
    setFlashbackIndex(0);
    setFlashbackError(null);
  }, []);

  const clearRewindPoll = useCallback(() => {
    if (rewindPollRef.current) {
      clearInterval(rewindPollRef.current);
      rewindPollRef.current = null;
    }
  }, []);

  const openRewind = useCallback(async (year: number, month?: number) => {
    setRewindVisible(true);
    setRewindYear(year);
    setRewindMonth(month ?? null);
    setRewindStatus('checking');
    if (!serverConfigRef.current) {
      try {
        const cfg = await getConfig();
        setServerConfig(cfg);
        serverConfigRef.current = cfg;
      } catch {}
    }
    try {
      let status = await getRewindReelStatus(year, month);
      if (status.ready) {
        setRewindStatus('ready');
        return;
      }
      if (status.status === 'none') {
        setRewindStatus('none');
        return;
      }
      // Start (or restart after a prior failure) unless already generating.
      if (status.status !== 'generating') {
        const started = await generateRewindReel(year, month);
        if (started?.status === 'none') {
          setRewindStatus('none');
          return;
        }
        if (started?.status === 'ready') {
          setRewindStatus('ready');
          return;
        }
      }
      setRewindStatus('generating');
      clearRewindPoll();
      let attempts = 0;
      rewindPollRef.current = setInterval(async () => {
        attempts += 1;
        try {
          const poll = await getRewindReelStatus(year, month);
          if (poll.ready) {
            setRewindStatus('ready');
            clearRewindPoll();
          } else if (poll.status === 'none') {
            setRewindStatus('none');
            clearRewindPoll();
          } else if (poll.status === 'failed') {
            setRewindStatus('error');
            clearRewindPoll();
          } else if (attempts >= REWIND_POLL_MAX_ATTEMPTS) {
            setRewindStatus('error');
            clearRewindPoll();
          }
          // Keep polling for generating / not_generated — job may still be starting.
        } catch {
          if (attempts >= REWIND_POLL_MAX_ATTEMPTS) {
            setRewindStatus('error');
            clearRewindPoll();
          }
        }
      }, 2000);
    } catch {
      setRewindStatus('error');
    }
  }, [clearRewindPoll]);

  const closeRewind = useCallback(() => {
    clearRewindPoll();
    setRewindVisible(false);
    setRewindYear(null);
    setRewindMonth(null);
    setRewindStatus('idle');
  }, [clearRewindPoll]);

  useEffect(() => () => clearRewindPoll(), [clearRewindPoll]);

  const widgetItemFromParams = useMemo<FlashbackItem | null>(() => {
    const rel = typeof params.relative_path === 'string' ? params.relative_path.trim() : '';
    if (!rel) return null;
    const capNum = params.capture_time != null ? Number(params.capture_time) : null;
    const yearNum = params.year != null ? Number(params.year) : 0;
    const yearsAgoNum = params.years_ago != null ? Number(params.years_ago) : 0;
    return {
      source_type: params.source_type === 'shared' ? 'shared' : 'phone',
      source_id: typeof params.source_id === 'string' ? params.source_id : '',
      source_label: typeof params.source_label === 'string' && params.source_label ? params.source_label : 'Memory',
      relative_path: rel,
      size: params.size != null ? Number(params.size) || 0 : 0,
      capture_time: capNum != null && Number.isFinite(capNum) && capNum > 0 ? capNum : null,
      is_video: params.is_video === '1' || params.is_video === 'true',
      year: Number.isFinite(yearNum) && yearNum > 0 ? yearNum : new Date().getFullYear(),
      years_ago: Number.isFinite(yearsAgoNum) && yearsAgoNum >= 0 ? yearsAgoNum : 0,
    };
  }, [
    params.relative_path,
    params.source_type,
    params.source_id,
    params.source_label,
    params.size,
    params.capture_time,
    params.is_video,
    params.year,
    params.years_ago,
  ]);

  const handledFlashbackParamRef = useRef<string | null>(null);
  useEffect(() => {
    if (params.flashback !== '1') return;
    const key = `${widgetItemFromParams?.relative_path || '__random__'}:${params.focusTs || ''}`;
    if (handledFlashbackParamRef.current === key) return;
    handledFlashbackParamRef.current = key;
    queueMicrotask(() => {
      void openFlashback(widgetItemFromParams);
    });
  }, [params.flashback, params.focusTs, widgetItemFromParams, openFlashback]);

  const handledTodayParamRef = useRef<string | null>(null);
  useEffect(() => {
    if (params.today !== '1' || !widgetItemFromParams) return;
    const relPath = widgetItemFromParams.relative_path;
    const key = `${relPath}:${params.focusTs || ''}`;
    if (handledTodayParamRef.current === key) return;

    // If today's groups are loaded and contain the exact item, open directly in the story viewer.
    const today = data?.days?.[0];
    if (today && Array.isArray(today.groups)) {
      for (let gIdx = 0; gIdx < today.groups.length; gIdx++) {
        const items = today.groups[gIdx].items || [];
        const iIdx = items.findIndex((it) => it.relative_path === relPath);
        if (iIdx >= 0) {
          handledTodayParamRef.current = key;
          queueMicrotask(() => {
            setActiveDayIdx(0);
            setActiveGroupIdx(gIdx);
            setActiveItemIdx(iIdx);
            setProgressRatio(0);
            setIsPaused(false);
          });
          return;
        }
      }
    }

    // Otherwise open the exact widget memory directly without waiting or replacing it.
    handledTodayParamRef.current = key;
    queueMicrotask(() => {
      void openFlashback(widgetItemFromParams);
    });
  }, [params.today, params.focusTs, widgetItemFromParams, data, openFlashback]);

  const handledRecapParamRef = useRef<string | null>(null);
  useEffect(() => {
    if (params.recap === '1' && params.recapYear) {
      const paramKey = `${params.recapYear}-${params.recapMonth ?? ''}:${params.focusTs || ''}`;
      if (handledRecapParamRef.current !== paramKey) {
        handledRecapParamRef.current = paramKey;
        const year = Number(params.recapYear);
        const month = params.recapMonth ? Number(params.recapMonth) : undefined;
        if (Number.isFinite(year)) {
          queueMicrotask(() => {
            openRewind(year, month);
          });
        }
      }
    }
  }, [params.recap, params.recapYear, params.recapMonth, params.focusTs, openRewind]);

  const handleSaveFlashback = async () => {
    if (!flashbackItem || flashbackSaving) return;
    setFlashbackSaving(true);
    const displayName = flashbackItem.relative_path.split(/[/\\\\]/).pop() ?? `flashback_${Date.now()}`;
    const progressId = startDownloadProgress({
      total: 1,
      fileName: displayName,
      message: 'Preparing download…',
    });
    let tmpUri = '';
    try {
      const { status } = await MediaLibrary.requestPermissionsAsync();
      if (status !== 'granted') {
        finishDownloadProgress(progressId, {
          status: 'warning',
          message: 'Storage permission is required to save photos.',
          notify: false,
        });
        Alert.alert('Permission Denied', 'Storage permission is required to save photos.');
        return;
      }

      const cacheDir = FileSystem.cacheDirectory ?? '';
      const safeName = displayName.replace(/[^a-zA-Z0-9._-]/g, '_');
      tmpUri = `${cacheDir}flashback_save_${Date.now()}_${safeName}`;
      const onProg = (written: number, totalBytes: number) => {
        updateDownloadProgress(progressId, {
          current: 0,
          total: 1,
          fileName: displayName,
          bytesWritten: written,
          bytesTotal: totalBytes,
        });
      };
      updateDownloadProgress(progressId, {
        current: 0,
        total: 1,
        fileName: displayName,
        bytesWritten: 0,
        bytesTotal: 0,
      });

      if (flashbackItem.source_type === 'shared') {
        await downloadSharedFile(flashbackItem.source_id, flashbackItem.relative_path, tmpUri, onProg);
      } else {
        await downloadFile(flashbackItem.relative_path, tmpUri, onProg);
      }

      await MediaLibrary.saveToLibraryAsync(tmpUri);
      hapticSuccess();
      finishDownloadProgress(progressId, {
        status: 'success',
        message: 'Saved to your gallery',
      });
    } catch (err: any) {
      hapticError();
      finishDownloadProgress(progressId, {
        status: 'error',
        message: sanitizeErrorMessage(err, 'Could not save file to device.'),
      });
    } finally {
      if (tmpUri) {
        await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
      }
      setFlashbackSaving(false);
    }
  };

  // Stop any story/flashback/rewind video and dismiss their modals so audio
  // never keeps playing behind another tab (e.g. navigating to Guess the
  // Year or Roulette) or behind the OS when the app is backgrounded.
  const stopAllPlayback = useCallback(() => {
    clearRewindPoll();
    setActiveDayIdx(null);
    setActiveGroupIdx(null);
    setActiveItemIdx(0);
    setIsPaused(false);
    setFlashbackVisible(false);
    setFlashbackHistory([]);
    setFlashbackIndex(0);
    setFlashbackError(null);
    setRewindVisible(false);
    setRewindYear(null);
    setRewindMonth(null);
    setRewindStatus('idle');
    setRewindPickerVisible(false);
  }, [clearRewindPoll]);

  // Keep all mutable refs in sync with React state and callbacks outside of render.
  useEffect(() => {
    activeDayIdxRef.current = activeDayIdx;
    flashbackVisibleRef.current = flashbackVisible;
    rewindVisibleRef.current = rewindVisible;
    rewindPickerVisibleRef.current = rewindPickerVisible;
    serverConfigRef.current = serverConfig;
    stopAllPlaybackRef.current = stopAllPlayback;
    closeFlashbackRef.current = closeFlashback;
    closeRewindRef.current = closeRewind;
    routerRef.current = router;
  }, [
    activeDayIdx,
    flashbackVisible,
    rewindVisible,
    rewindPickerVisible,
    serverConfig,
    stopAllPlayback,
    closeFlashback,
    closeRewind,
    router,
  ]);

  // Simple focus-blur guard: stop all playback when the screen loses focus
  // (e.g. navigating to Roulette, Quiz, etc.). Kept dependency-free so it
  // does NOT re-register — and does NOT fire its cleanup — every time a modal
  // opens or closes (which would instantly dismiss the just-opened modal).
  useFocusEffect(
    useCallback(() => {
      setUIPriorityMode(true);
      // Silent SWR refresh. Cache is date-keyed in downloader; force only on
      // pull-to-refresh / manual refresh so focus does not thrash the network.
      void fetchMemories({ silent: true });
      return () => {
        setUIPriorityMode(false);
        stopAllPlaybackRef.current();
      };
    }, [fetchMemories]),
  );

  // Hardware back-button: dismiss modals in order of priority.
  // Reads modal state via refs so this effect NEVER needs to re-register
  // (empty dep array). Without refs the handler would be stale, and with
  // state deps it would re-register on every open/close — both broken.
  useFocusEffect(
    useCallback(() => {
      const onBackPress = () => {
        if (rewindPickerVisibleRef.current) {
          setRewindPickerVisible(false);
          return true;
        }
        if (flashbackVisibleRef.current) {
          closeFlashbackRef.current();
          return true;
        }
        if (rewindVisibleRef.current) {
          closeRewindRef.current();
          return true;
        }
        if (activeDayIdxRef.current !== null) {
          setActiveDayIdx(null);
          setActiveGroupIdx(null);
          return true;
        }
        if (routerRef.current.canGoBack()) {
          routerRef.current.back();
        } else {
          routerRef.current.replace('/');
        }
        return true;
      };

      const sub = BackHandler.addEventListener('hardwareBackPress', onBackPress);
      return () => sub.remove();
    }, []),
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        // Pause playback instead of dismissing open memory/flashback/rewind modals:
        // Android permission/save dialogs and pulling down the notification shade
        // briefly move AppState to 'inactive'/'background' and must not kick the
        // user out of their current memory card (e.g. card 56 of a day story).
        // Using appActive avoids leaving the manual "Paused" pill stuck on return.
        setAppActive(false);
        return;
      }
      setAppActive(true);
      const today = localTodayStr();
      // Calendar day rolled over while backgrounded — clear stale "Today" and refetch.
      if (today !== calendarDayKey) {
        stopAllPlayback();
        setData(null);
        setLoading(true);
        setError(null);
        syncHeaderDate();
        invalidateMemoriesCache();
        void fetchMemories({ force: true });
        return;
      }
      // In-memory cache was cleared for today; refresh without blanking existing rows.
      // If we have nothing on screen, use a non-silent fetch so the list spinner shows
      // instead of a false "No Memories Yet" flash.
      if (!getCachedRecentMemories(7)) {
        if (dataRef.current) {
          void fetchMemories({ silent: true, force: true });
        } else {
          void fetchMemories({ force: true });
        }
      }
    });
    return () => sub.remove();
  }, [stopAllPlayback, fetchMemories, calendarDayKey, syncHeaderDate]);

  const handleSaveRewind = async () => {
    if (!rewindYear || rewindSaving) return;
    setRewindSaving(true);
    const displayName = `Rewind_${rewindYear}${rewindMonth ? `_${MONTH_NAMES[rewindMonth - 1]}` : ''}.mp4`;
    const progressId = startDownloadProgress({
      total: 1,
      fileName: displayName,
      message: 'Saving Rewind Reel…',
    });
    let tmpUri = '';
    try {
      const { status } = await MediaLibrary.requestPermissionsAsync();
      if (status !== 'granted') {
        finishDownloadProgress(progressId, {
          status: 'warning',
          message: 'Media library permission is required to save videos.',
          notify: false,
        });
        Alert.alert('Permission Needed', 'Media library permission is required to save videos.');
        return;
      }
      const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory || '';
      tmpUri = `${cacheDir}rewind_${rewindYear}_${rewindMonth || 'y'}_${Date.now()}.mp4`;
      await downloadRewindReel(rewindYear, rewindMonth ?? undefined, tmpUri, (written: number, totalBytes: number) => {
        updateDownloadProgress(progressId, {
          current: 0,
          total: 1,
          fileName: displayName,
          bytesWritten: written,
          bytesTotal: totalBytes,
          message: 'Saving Rewind Reel',
        });
      });
      await MediaLibrary.saveToLibraryAsync(tmpUri);
      hapticSuccess();
      finishDownloadProgress(progressId, {
        status: 'success',
        message: 'Rewind Reel saved to your gallery',
      });
    } catch (err: any) {
      hapticError();
      finishDownloadProgress(progressId, {
        status: 'error',
        message: sanitizeErrorMessage(err, 'Could not save the reel to device.'),
      });
    } finally {
      if (tmpUri) {
        await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
      }
      setRewindSaving(false);
    }
  };

  const handleShareRewind = async () => {
    if (!rewindYear || rewindSharing) return;
    setRewindSharing(true);
    try {
      const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory || '';
      const tmpUri = `${cacheDir}recap_${rewindYear}_${rewindMonth || 'y'}_${Date.now()}.mp4`;
      await downloadRewindReel(rewindYear, rewindMonth ?? undefined, tmpUri);
      const canShare = await Sharing.isAvailableAsync();
      if (!canShare) {
        showToast({ type: 'warning', message: 'Sharing is not available on this device.' });
        return;
      }
      await Sharing.shareAsync(tmpUri, {
        mimeType: 'video/mp4',
        dialogTitle: `Share Recap (${rewindMonth ? MONTH_NAMES[rewindMonth - 1] + ' ' : ''}${rewindYear})`,
      });
      await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not share the reel.') });
    } finally {
      setRewindSharing(false);
    }
  };

  // Handle saving current item to device library
  const handleSaveItem = async (item: MemoryItem) => {
    if (savingItem) return;
    setSavingItem(true);
    const displayName = item.relative_path.split(/[/\\]/).pop() ?? `memory_${Date.now()}`;
    const progressId = startDownloadProgress({
      total: 1,
      fileName: displayName,
      message: 'Preparing download…',
    });
    let tmpUri = '';
    try {
      const { status } = await MediaLibrary.requestPermissionsAsync();
      if (status !== 'granted') {
        finishDownloadProgress(progressId, {
          status: 'warning',
          message: 'Media library permission is required to save photos and videos.',
          notify: false,
        });
        Alert.alert('Permission Needed', 'Media library permission is required to save photos and videos.');
        return;
      }

      const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory || '';
      const safeName = displayName.replace(/[^a-zA-Z0-9._-]/g, '_');
      tmpUri = `${cacheDir}memory_save_${Date.now()}_${safeName}`;
      const onProg = (written: number, totalBytes: number) => {
        updateDownloadProgress(progressId, {
          current: 0,
          total: 1,
          fileName: displayName,
          bytesWritten: written,
          bytesTotal: totalBytes,
        });
      };
      updateDownloadProgress(progressId, {
        current: 0,
        total: 1,
        fileName: displayName,
        bytesWritten: 0,
        bytesTotal: 0,
      });

      if (item.source_type === 'shared') {
        await downloadSharedFile(item.source_id, item.relative_path, tmpUri, onProg);
      } else {
        await downloadFile(item.relative_path, tmpUri, onProg);
      }

      await MediaLibrary.saveToLibraryAsync(tmpUri);
      hapticSuccess();
      finishDownloadProgress(progressId, {
        status: 'success',
        message: 'Saved to your gallery',
      });
    } catch (err: any) {
      hapticError();
      finishDownloadProgress(progressId, {
        status: 'error',
        message: sanitizeErrorMessage(err, 'Could not save file to device.'),
      });
    } finally {
      if (tmpUri) {
        await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
      }
      setSavingItem(false);
    }
  };

  const handleShareSubmit = useCallback(async (targetIds: string[], caption: string) => {
    if (targetIds.length === 0) return;
    // Use all items if sharing a full memory card; fall back to single shareItem
    const itemsToShare = shareItems.length > 0 ? shareItems : (shareItem ? [shareItem] : []);
    if (itemsToShare.length === 0) return;
    const items = itemsToShare.map(i => ({
      source_type: i.source_type,
      source_key: i.source_id,
      relative_path: i.relative_path,
      size: i.size || 0,
      modified_time: i.capture_time || 0,
    }));
    try {
      await createDeviceShare(targetIds, caption, items, { postKind: shareKind, postTitle: shareTitle });
      hapticSuccess();
      showToast({ type: 'success', message: 'Shared to feed' });
      setShareVisible(false);
      setShareItem(null);
      setShareItems([]);
      setShareKind(null);
      setShareTitle(null);
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not share to feed.') });
    }
  }, [shareItem, shareItems, shareKind, shareTitle, showToast]);

  const storyDragX = useSharedValue(0);
  const storyDragY = useSharedValue(0);
  const isDismissingStory = useSharedValue(false);
  const flashbackDragY = useSharedValue(0);
  const flashbackDragX = useSharedValue(0);
  const isDismissingFlashback = useSharedValue(false);
  const holdPausedRef = useRef(false);

  const dismissStory = useCallback(() => {
    cancelAnimation(storyDragX);
    cancelAnimation(storyDragY);
    storyDragX.value = 0;
    storyDragY.value = 0;
    isDismissingStory.value = false;
    holdPausedRef.current = false;
    hapticMedium();
    setActiveDayIdx(null);
    setActiveGroupIdx(null);
  }, [storyDragX, storyDragY, isDismissingStory]);

  const dismissFlashbackGesture = useCallback(() => {
    cancelAnimation(flashbackDragY);
    cancelAnimation(flashbackDragX);
    flashbackDragY.value = 0;
    flashbackDragX.value = 0;
    isDismissingFlashback.value = false;
    hapticMedium();
    closeFlashback();
  }, [closeFlashback, flashbackDragX, flashbackDragY, isDismissingFlashback]);

  useEffect(() => {
    if (activeDayIdx !== null) {
      cancelAnimation(storyDragX);
      cancelAnimation(storyDragY);
      storyDragX.value = 0;
      storyDragY.value = 0;
      isDismissingStory.value = false;
      holdPausedRef.current = false;
    }
  }, [activeDayIdx, storyDragX, storyDragY, isDismissingStory]);

  useEffect(() => {
    if (flashbackVisible) {
      cancelAnimation(flashbackDragY);
      cancelAnimation(flashbackDragX);
      flashbackDragY.value = 0;
      flashbackDragX.value = 0;
      isDismissingFlashback.value = false;
    }
  }, [flashbackVisible, flashbackDragX, flashbackDragY, isDismissingFlashback]);

  const nextFlashbackGesture = useCallback(() => {
    if (!flashbackLoading) handleNextSurprise();
  }, [flashbackLoading, handleNextSurprise]);

  const prevFlashbackGesture = useCallback(() => {
    if (!flashbackLoading) handlePrevSurprise();
  }, [flashbackLoading, handlePrevSurprise]);

  const storyAdvanceGesture = useCallback(() => {
    hapticSelection();
    advanceItem();
  }, [advanceItem]);

  const storyPrevGesture = useCallback(() => {
    hapticSelection();
    prevItem();
  }, [prevItem]);

  const storyTogglePauseGesture = useCallback(() => {
    hapticLight();
    setIsPaused((prev) => !prev);
  }, []);

  const storyHoldPauseStart = useCallback(() => {
    holdPausedRef.current = true;
    setIsPaused(true);
  }, []);

  const storyHoldPauseEnd = useCallback(() => {
    if (holdPausedRef.current) {
      holdPausedRef.current = false;
      setIsPaused(false);
    }
  }, []);

  const handleStoryTap = useCallback(
    (x: number) => {
      const w = Math.max(1, winW);
      if (x < w * 0.3) {
        storyPrevGesture();
      } else if (x > w * 0.7) {
        storyAdvanceGesture();
      } else {
        storyTogglePauseGesture();
      }
    },
    [winW, storyPrevGesture, storyAdvanceGesture, storyTogglePauseGesture],
  );

  // Live rubber-band swipe gestures for Flashback:
  // Swipe LEFT -> next surprise, Swipe RIGHT -> previous surprise, Swipe DOWN -> dismiss
  const flashbackGesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(10)
        .onUpdate((e) => {
          'worklet';
          const absX = Math.abs(e.translationX);
          const absY = Math.abs(e.translationY);
          if (e.translationY > 0 && absY > absX) {
            flashbackDragY.value = e.translationY;
            flashbackDragX.value = 0;
          } else if (absX > absY) {
            flashbackDragX.value = e.translationX * 0.32;
            flashbackDragY.value = 0;
          }
        })
        .onEnd((e) => {
          'worklet';
          const absX = Math.abs(e.translationX);
          const absY = Math.abs(e.translationY);
          if ((e.translationY > 90 || (e.translationY > 40 && e.velocityY > 550)) && absY > absX) {
            isDismissingFlashback.value = true;
            flashbackDragY.value = withTiming(500, { duration: 170 }, (finished) => {
              if (finished) runOnJS(dismissFlashbackGesture)();
              else isDismissingFlashback.value = false;
            });
          } else if ((e.translationX < -55 || e.velocityX < -420) && absX > absY) {
            flashbackDragX.value = withSpring(0, { damping: 18, stiffness: 220 });
            runOnJS(nextFlashbackGesture)();
          } else if ((e.translationX > 55 || e.velocityX > 420) && absX > absY) {
            flashbackDragX.value = withSpring(0, { damping: 18, stiffness: 220 });
            runOnJS(prevFlashbackGesture)();
          } else {
            flashbackDragY.value = withSpring(0, { damping: 18, stiffness: 220 });
            flashbackDragX.value = withSpring(0, { damping: 18, stiffness: 220 });
          }
        })
        .onFinalize(() => {
          'worklet';
          if (!isDismissingFlashback.value && (flashbackDragX.value !== 0 || flashbackDragY.value !== 0)) {
            flashbackDragY.value = withSpring(0, { damping: 18, stiffness: 220 });
            flashbackDragX.value = withSpring(0, { damping: 18, stiffness: 220 });
          }
        }),
    [dismissFlashbackGesture, flashbackDragX, flashbackDragY, isDismissingFlashback, nextFlashbackGesture, prevFlashbackGesture],
  );

  // Unified gesture-handler controls for Story Viewer (no RN Pressable fighting GestureDetector):
  // - Swipe LEFT -> next memory, Swipe RIGHT -> previous memory, Swipe DOWN -> dismiss
  // - Tap left 30% -> prev, Tap right 30% -> next, Tap center 40% -> toggle pause
  // - Long press -> hold to pause, release to resume
  const storyGesture = useMemo(() => {
    const pan = Gesture.Pan()
      .minDistance(12)
      .onUpdate((e) => {
        'worklet';
        const absX = Math.abs(e.translationX);
        const absY = Math.abs(e.translationY);
        if (e.translationY > 0 && absY > absX) {
          storyDragY.value = e.translationY;
          storyDragX.value = 0;
        } else if (absX > absY) {
          storyDragX.value = e.translationX * 0.3;
          storyDragY.value = 0;
        }
      })
      .onEnd((e) => {
        'worklet';
        const absX = Math.abs(e.translationX);
        const absY = Math.abs(e.translationY);
        if ((e.translationY > 90 || (e.translationY > 40 && e.velocityY > 550)) && absY > absX) {
          isDismissingStory.value = true;
          storyDragY.value = withTiming(520, { duration: 170 }, (finished) => {
            if (finished) runOnJS(dismissStory)();
            else isDismissingStory.value = false;
          });
        } else if ((e.translationX < -55 || e.velocityX < -420) && absX > absY) {
          storyDragX.value = withSpring(0, { damping: 20, stiffness: 260 });
          runOnJS(storyAdvanceGesture)();
        } else if ((e.translationX > 55 || e.velocityX > 420) && absX > absY) {
          storyDragX.value = withSpring(0, { damping: 20, stiffness: 260 });
          runOnJS(storyPrevGesture)();
        } else {
          storyDragY.value = withSpring(0, { damping: 18, stiffness: 240 });
          storyDragX.value = withSpring(0, { damping: 18, stiffness: 240 });
        }
      })
      .onFinalize(() => {
        'worklet';
        if (!isDismissingStory.value && (storyDragX.value !== 0 || storyDragY.value !== 0)) {
          storyDragY.value = withSpring(0, { damping: 18, stiffness: 240 });
          storyDragX.value = withSpring(0, { damping: 18, stiffness: 240 });
        }
      });

    const longPress = Gesture.LongPress()
      .minDuration(220)
      .onStart(() => {
        'worklet';
        runOnJS(storyHoldPauseStart)();
      })
      .onFinalize(() => {
        'worklet';
        runOnJS(storyHoldPauseEnd)();
      });

    const tap = Gesture.Tap()
      .maxDuration(250)
      .maxDistance(14)
      .onEnd((e, success) => {
        'worklet';
        if (!success) return;
        runOnJS(handleStoryTap)(e.x);
      });

    return Gesture.Race(pan, longPress, tap);
  }, [
    dismissStory,
    storyDragX,
    storyDragY,
    isDismissingStory,
    storyAdvanceGesture,
    storyPrevGesture,
    storyHoldPauseStart,
    storyHoldPauseEnd,
    handleStoryTap,
  ]);

  const storyDragStyle = useAnimatedStyle(() => {
    const progress = Math.min(1, storyDragY.value / 400);
    return {
      transform: [
        { translateX: storyDragX.value },
        { translateY: storyDragY.value },
        { scale: 1 - progress * 0.1 },
      ],
      opacity: 1 - progress * 0.35,
    };
  });

  const flashbackDragStyle = useAnimatedStyle(() => {
    const progress = Math.min(1, flashbackDragY.value / 400);
    return {
      transform: [
        { translateX: flashbackDragX.value },
        { translateY: flashbackDragY.value },
        { scale: 1 - progress * 0.1 },
      ],
      opacity: 1 - progress * 0.35,
    };
  });

  const getMediaUrl = (item: MemoryItem) => {
    if (!serverConfig) return '';
    if (item.is_video) {
      return buildVideoPreviewUrl(serverConfig, item.relative_path, item.source_type, item.source_id);
    }
    return buildPreviewUrl(serverConfig, item.relative_path, item.source_type, item.source_id);
  };

  // Image components cannot render video streams — prefer a displayable photo cover,
  // otherwise fall back to a server-generated static poster frame for a video cover.
  const getCoverUrl = (items: MemoryItem[]) => {
    if (!serverConfig || !items?.length) return '';
    const photo = items.find(i => !i.is_video && /\.(jpe?g|png|webp|gif|bmp)$/i.test(i.relative_path));
    if (photo) return buildThumbnailUrl(serverConfig, photo.relative_path, photo.source_type, photo.source_id);
    const video = items.find(i => i.is_video);
    if (video) return buildThumbnailUrl(serverConfig, video.relative_path, video.source_type, video.source_id);
    return '';
  };

  return (
    <View style={styles.root}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />

      {/* Screen Header */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} />
        </TouchableOpacity>
        <View style={styles.headerTitleContainer}>
          <Text style={styles.headerTitle} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>On This Day</Text>
          <Text style={styles.headerSubtitle} numberOfLines={1}>{todayDateStr}</Text>
        </View>
        <View style={styles.headerActionsRow}>
          <TouchableOpacity
            style={styles.headerLabeledBtn}
            onPress={() => { hapticLight(); openFlashback(); }}
            accessibilityRole="button"
            accessibilityLabel="Open surprise flashback"
          >
            <View style={styles.surpriseBtn}>
              <AppIcon androidName="shuffle" iosName="shuffle" color={colors.primary} size={17} />
            </View>
            <Text style={[styles.headerActionLabel, { color: colors.textSecondary }]}>Surprise</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.headerLabeledBtn}
            onPress={() => router.push('/wrapped')}
            accessibilityRole="button"
            accessibilityLabel="Open Year Wrapped"
          >
            <View style={styles.surpriseBtn}>
              <AppIcon androidName="insights" iosName="chart.bar.fill" color={colors.primary} size={17} />
            </View>
            <Text style={[styles.headerActionLabel, { color: colors.textSecondary }]}>Wrapped</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.headerLabeledBtn}
            onPress={() => fetchMemories({ force: true })}
            disabled={loading}
            accessibilityRole="button"
            accessibilityLabel="Refresh memories"
          >
            <View style={styles.refreshBtn}>
              <AppIcon androidName="refresh" iosName="arrow.clockwise" color={colors.primary} size={18} />
            </View>
            <Text style={[styles.headerActionLabel, { color: colors.textSecondary }]}>Refresh</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Body: games always available; memories list loads independently */}
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      >
          <View style={styles.gamesRow}>
            <TouchableOpacity
              style={styles.gameCard}
              onPress={() => router.push('/roulette')}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Open Photo Roulette"
            >
              <View style={[styles.gameIconWrap, { backgroundColor: `${colors.accentAmber}22` }]}>
                <AppIcon androidName="casino" iosName="die.face.5.fill" color={colors.accentAmber} size={20} />
              </View>
              <Text style={styles.gameCardText}>Photo Roulette</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.gameCard}
              onPress={() => router.push('/quiz')}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Open Guess the Year quiz"
            >
              <View style={[styles.gameIconWrap, { backgroundColor: `${colors.accentPurple}22` }]}>
                <AppIcon androidName="psychology" iosName="brain" color={colors.accentPurple} size={20} />
              </View>
              <Text style={styles.gameCardText}>Guess the Year</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.gameCard}
              onPress={() => openRewindPicker()}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Open Rewind Reel picker"
            >
              <View style={[styles.gameIconWrap, { backgroundColor: `${colors.accentCyan}22` }]}>
                <AppIcon androidName="movie" iosName="film" color={colors.accentCyan} size={20} />
              </View>
              <Text style={styles.gameCardText}>Rewind Reel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.gameCard}
              onPress={() => router.push('/places')}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Open Places and Trips"
            >
              <View style={[styles.gameIconWrap, { backgroundColor: `${colors.accentEmerald}22` }]}>
                <AppIcon androidName="place" iosName="mappin.and.ellipse" color={colors.accentEmerald} size={20} />
              </View>
              <Text style={styles.gameCardText}>Places</Text>
            </TouchableOpacity>
          </View>

        {loading && !data ? (
          <View style={styles.listLoadingBlock}>
            <Skeleton height={210} borderRadius={Radius.xxl} style={{ width: '100%', marginBottom: Spacing.three }} />
            <View style={{ flexDirection: 'row', gap: Spacing.three, width: '100%' }}>
              <Skeleton height={120} borderRadius={Radius.xl} style={{ flex: 1 }} />
              <Skeleton height={120} borderRadius={Radius.xl} style={{ flex: 1 }} />
            </View>
            <Text style={styles.loadingText}>Finding your memories…</Text>
          </View>
        ) : error && !data ? (
          <View style={styles.listLoadingBlock}>
            <AppIcon androidName="cloud_off" iosName="wifi.slash" color={colors.error} size={48} />
            <Text style={styles.errorText}>Server Unreachable</Text>
            <Text style={styles.errorSubtext}>{error}</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={() => fetchMemories()}>
              <Text style={styles.retryBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : !data || !data.days || data.days.length === 0 || totalItemsAcrossAllDays === 0 ? (
          <View style={styles.centeredEmpty}>
            <View style={styles.emptyIconBg}>
              <AppIcon androidName="auto_awesome" iosName="sparkles" color={colors.primary} size={40} />
            </View>
            <Text style={styles.emptyTitle}>No Memories Yet</Text>
            <Text style={styles.emptySubtitle}>Check back over the next few days to relive photos and videos from past years — or try Roulette, Guess the Year, Rewind, and Places above.</Text>
          </View>
        ) : (
          <>
          {/* Today Section — highlighted and featured at the top */}
          <View style={styles.sectionHeaderRow}>
            <View style={styles.todayBadge}>
              <AppIcon androidName="auto_awesome" iosName="sparkles" color={colors.primary} size={14} />
              <Text style={styles.todayBadgeText}>TODAY</Text>
            </View>
            <Text style={styles.sectionSubtitle}>{todayDateStr}</Text>
          </View>

          {!todayDay || todayDay.groups.length === 0 ? (
            <View style={styles.todayEmptyCard}>
              <AppIcon androidName="auto_awesome" iosName="sparkles" color={colors.textMuted} size={22} />
              <Text style={styles.todayEmptyText}>No memories from past years today</Text>
            </View>
          ) : (
            <View style={styles.cardList}>
              {todayDay.groups.map((group, groupIndex) => {
                const coverUrl = getCoverUrl(group.items);
                const photoCount = group.items.filter(i => !i.is_video).length;
                const videoCount = group.items.filter(i => i.is_video).length;
                const countsStr = [
                  photoCount > 0 ? `${photoCount} photo${photoCount > 1 ? 's' : ''}` : null,
                  videoCount > 0 ? `${videoCount} video${videoCount > 1 ? 's' : ''}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <View key={group.year} style={styles.featuredCardContainer}>
                    <AnimatedPressable
                      style={StyleSheet.absoluteFill}
                      onPress={() => openYearGroupStory(0, groupIndex)}
                      scaleDown={0.97}
                    >
                      <View style={[styles.stackLayer, styles.stackLayerBack]} />
                      <View style={[styles.stackLayer, styles.stackLayerMiddle]} />

                      <View style={styles.featuredCardMain}>
                        {coverUrl ? (
                          <Image source={{ uri: coverUrl }} style={styles.cardImage} contentFit="cover" transition={200} />
                        ) : (
                          <View style={styles.cardImagePlaceholder}>
                            <AppIcon androidName="videocam" iosName="video.fill" color="rgba(255,255,255,0.55)" size={36} />
                          </View>
                        )}

                        <View style={styles.cardGradientOverlay}>
                          <View style={styles.cardBadge}>
                            <Text style={styles.cardBadgeText}>{group.year}</Text>
                          </View>
                          <View style={styles.cardTextContainer}>
                            <Text style={styles.cardYearsAgo}>
                              {group.years_ago} {group.years_ago === 1 ? 'Year' : 'Years'} Ago
                            </Text>
                            <Text style={styles.cardCountText}>{countsStr}</Text>
                          </View>
                        </View>
                      </View>
                    </AnimatedPressable>

                    {group.items.length > 0 && (
                      <TouchableOpacity
                        style={styles.rewindBtn}
                        onPress={() => {
                          hapticLight();
                          setShareItems(group.items);
                          setShareItem(null);
                          setShareKind('memory');
                          setShareTitle(`${group.years_ago} ${group.years_ago === 1 ? 'Year' : 'Years'} Ago · ${group.year}`);
                          setShareVisible(true);
                        }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <AppIcon androidName="share" iosName="square.and.arrow.up" color={Colors.onMedia} size={14} />
                        <Text style={styles.rewindBtnText}>Share</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                );
              })}
            </View>
          )}

          {/* History Section — Snapchat-style swipeable day cards */}
          {historyDays.length > 0 && (
            <>
              <View style={styles.sectionHeaderRow}>
                <Text style={styles.sectionTitle}>Past Days</Text>
                <Text style={styles.sectionSubtitle}>Swipe to explore</Text>
              </View>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                snapToInterval={DAY_CARD_W + DAY_CARD_GAP}
                decelerationRate="fast"
                contentContainerStyle={styles.historyRow}
              >
                {historyDays.map(day => {
                  const dayIdx = historyDaysAll.indexOf(day) + 1;
                  const count = dayItemCount(day);
                  const coverItems = day.groups.flatMap(g => g.items);
                  const coverUrl = getCoverUrl(coverItems);

                  return (
                    <View key={`${day.date.month}-${day.date.day}-${day.date.year}`} style={styles.dayCardContainer}>
                      <AnimatedPressable
                        style={StyleSheet.absoluteFill}
                        onPress={() => openDayStory(dayIdx, 0)}
                        scaleDown={0.95}
                      >
                        <View style={styles.dayCardMain}>
                          {coverUrl ? (
                            <Image source={{ uri: coverUrl }} style={styles.cardImage} contentFit="cover" transition={200} />
                          ) : (
                            <View style={styles.dayCardEmptyIconWrap}>
                              <AppIcon androidName="videocam" iosName="video.fill" color={colors.textMuted} size={22} />
                            </View>
                          )}

                          <View style={styles.dayCardGradientOverlay}>
                            <View style={styles.dayCardCountBadge}>
                              <Text style={styles.dayCardCountBadgeText}>{count}</Text>
                            </View>
                            <View>
                              <Text style={styles.dayCardLabel}>{formatDayLabel(day)}</Text>
                              <Text style={styles.dayCardDate}>{formatDayDate(day)}</Text>
                            </View>
                          </View>
                        </View>
                      </AnimatedPressable>
                      {coverItems.length > 0 && (
                        <TouchableOpacity
                          style={styles.dayCardShareBtn}
                          onPress={() => {
                            hapticLight();
                            setShareItems(coverItems);
                            setShareItem(null);
                            setShareKind('memory');
                            setShareTitle(formatDayLabel(day));
                            setShareVisible(true);
                          }}
                          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                        >
                          <AppIcon androidName="share" iosName="square.and.arrow.up" color={Colors.onMedia} size={15} />
                        </TouchableOpacity>
                      )}
                    </View>
                  );
                })}
              </ScrollView>
            </>
          )}
          </>
        )}
      </ScrollView>

      {/* Full-Screen Story Viewer Modal */}
      {activeDay && currentItem && (
        <Modal
          visible={activeDayIdx !== null}
          transparent={false}
          animationType="fade"
          onRequestClose={dismissStory}
        >
          <GestureHandlerRootView unstable_forceActive style={{ flex: 1, backgroundColor: Colors.mediaBg }}>
            <StatusBar barStyle="light-content" />

            {/* Untransformed GestureDetector wrapping ONLY the media layer */}
            <GestureDetector gesture={storyGesture}>
              <View style={styles.storyContainer} collapsable={false}>
                <Animated.View style={[styles.storyMediaWrap, storyDragStyle]}>
                  {currentItem.is_video ? (
                    <StoryVideoPlayer
                      uri={getMediaUrl(currentItem)}
                      isPaused={isPaused || shareVisible || savingItem || !appActive}
                      muted={storyMuted}
                      onEnded={advanceItem}
                      onProgressRatio={setProgressRatio}
                      styles={styles}
                    />
                  ) : (
                    <Image
                      source={{ uri: getMediaUrl(currentItem) }}
                      style={styles.storyMedia}
                      contentFit="contain"
                    />
                  )}
                </Animated.View>
              </View>
            </GestureDetector>

            {/* Pause visual indicator */}
            {isPaused && (
              <View style={styles.pausedPill} pointerEvents="none">
                <AppIcon androidName="pause" iosName="pause.fill" color={Colors.onMedia} size={14} />
                <Text style={styles.pausedPillText}>Paused</Text>
              </View>
            )}

            {/* Top Bar: Progress Segments + Close Button (OUTSIDE GestureDetector) */}
            <View style={[styles.storyTopBar, { paddingTop: Math.max(insets.top, 16) }]} pointerEvents="box-none">
              <GradientScrim direction="top" height={Math.max(insets.top, 16) + 112} maxOpacity={0.78} />
              <View style={styles.segmentContainer} pointerEvents="none">
                {activeItems.map((it, idx) => {
                  let fill = 0;
                  if (idx < activeItemIdx) fill = 1;
                  else if (idx === activeItemIdx) fill = progressRatio;

                  return (
                    <View key={idx} style={styles.segmentTrack}>
                      <View style={[styles.segmentFill, { width: `${fill * 100}%` }]} />
                    </View>
                  );
                })}
              </View>

              <View style={styles.storyHeaderRow} pointerEvents="box-none">
                <View style={styles.storyHeaderInfo} pointerEvents="none">
                  {!activeDay.is_today && (
                    <View style={styles.storyDayPill}>
                      <Text style={styles.storyDayPillText}>{formatDayLabel(activeDay)}</Text>
                    </View>
                  )}
                  <Text style={styles.storyYearTitle}>
                    {currentItem.years_ago} {currentItem.years_ago === 1 ? 'Year' : 'Years'} Ago ({currentItem.year})
                  </Text>
                  {currentItem.capture_time ? (
                    <Text style={styles.storyCaptureDate}>{formatCaptureDate(currentItem.capture_time)}</Text>
                  ) : null}
                  <Text style={styles.storySourceSub}>{currentItem.source_label}</Text>
                </View>
                <TouchableOpacity
                  style={styles.closeBtn}
                  onPress={() => {
                    hapticLight();
                    dismissStory();
                  }}
                  activeOpacity={0.7}
                  hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                  accessibilityRole="button"
                  accessibilityLabel="Close memory story"
                >
                  <AppIcon androidName="close" iosName="xmark" color={Colors.onMedia} size={22} />
                </TouchableOpacity>
              </View>
            </View>

            {/* Mute Button for Story Videos (OUTSIDE GestureDetector) */}
            {currentItem.is_video && (
              <TouchableOpacity
                style={styles.rewindMuteBtn}
                onPress={() => {
                  hapticLight();
                  setStoryMuted((prev) => !prev);
                }}
                activeOpacity={0.7}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                accessibilityRole="button"
                accessibilityLabel={storyMuted ? 'Unmute story video' : 'Mute story video'}
              >
                <AppIcon
                  androidName={storyMuted ? 'volume_off' : 'volume_up'}
                  iosName={storyMuted ? 'speaker.slash.fill' : 'speaker.wave.2.fill'}
                  color={Colors.onMedia}
                  size={20}
                />
              </TouchableOpacity>
            )}

            {/* Bottom Action Row: Share / Save to Device (OUTSIDE GestureDetector) */}
            <View style={[styles.storyBottomBar, { paddingBottom: Math.max(insets.bottom, 20) }]} pointerEvents="box-none">
              <GradientScrim direction="bottom" height={Math.max(insets.bottom, 20) + 96} maxOpacity={0.78} />
              <TouchableOpacity
                style={styles.saveBtn}
                onPress={() => { setShareItem(currentItem); setShareItems([]); setShareKind('memory'); setShareTitle(activeDay ? formatDayLabel(activeDay) : 'A memory'); setShareVisible(true); }}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityLabel="Share memory to feed"
              >
                <AppIcon androidName="share" iosName="square.and.arrow.up" color={Colors.onMedia} size={20} />
                <Text style={styles.saveBtnText}>Share</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.saveBtn}
                onPress={() => handleSaveItem(currentItem)}
                disabled={savingItem}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityLabel="Save memory to device gallery"
              >
                {savingItem ? (
                  <ActivityIndicator size="small" color={Colors.onMedia} />
                ) : (
                  <>
                    <AppIcon androidName="download" iosName="arrow.down.circle" color={Colors.onMedia} size={20} />
                    <Text style={styles.saveBtnText}>Save to Device</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
            <DownloadProgressPill topOffset={Math.max(insets.top, 16) + 106} onMedia />
          </GestureHandlerRootView>
        </Modal>
      )}

      {/* Flashback Modal — surprise single-item viewer, separate from the day/year story flow */}
      <Modal
        visible={flashbackVisible}
        transparent={false}
        animationType="fade"
        onRequestClose={closeFlashback}
      >
        <GestureHandlerRootView unstable_forceActive style={{ flex: 1, backgroundColor: Colors.mediaBg }}>
          <StatusBar barStyle="light-content" />

          {flashbackLoading ? (
            <View style={styles.centered}>
              <ActivityIndicator size="large" color={Colors.onMedia} />
              <Text style={[styles.loadingText, { color: Colors.onMedia }]}>Finding a surprise memory…</Text>
              <TouchableOpacity
                style={[styles.closeBtn, { marginTop: Spacing.six }]}
                onPress={closeFlashback}
                activeOpacity={0.7}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                accessibilityRole="button"
                accessibilityLabel="Close flashback"
              >
                <AppIcon androidName="close" iosName="xmark" color={Colors.onMedia} size={22} />
              </TouchableOpacity>
            </View>
          ) : flashbackError || !flashbackItem ? (
            <View style={styles.centered}>
              <AppIcon androidName="auto_awesome" iosName="sparkles" color={Colors.onMedia} size={40} />
              <Text style={[styles.errorSubtext, { color: Colors.onMedia, marginTop: Spacing.three }]}>
                {flashbackError || 'No flashback available yet.'}
              </Text>
              <TouchableOpacity
                style={[styles.closeBtn, { marginTop: Spacing.six }]}
                onPress={closeFlashback}
                activeOpacity={0.7}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                accessibilityRole="button"
                accessibilityLabel="Close flashback"
              >
                <AppIcon androidName="close" iosName="xmark" color={Colors.onMedia} size={22} />
              </TouchableOpacity>
            </View>
          ) : (
            <>
              {/* Untransformed GestureDetector wrapping ONLY the media layer */}
              <GestureDetector gesture={flashbackGesture}>
                <View style={styles.storyContainer} collapsable={false}>
                  <Animated.View style={[styles.storyMediaWrap, flashbackDragStyle]}>
                    {flashbackItem.is_video ? (
                      <StoryVideoPlayer
                        uri={getMediaUrl(flashbackItem)}
                        isPaused={shareVisible || flashbackSaving || !appActive}
                        muted={flashbackMuted}
                        onEnded={() => {}}
                        onProgressRatio={() => {}}
                        styles={styles}
                      />
                    ) : (
                      <Image
                        source={{ uri: getMediaUrl(flashbackItem) }}
                        style={styles.storyMedia}
                        contentFit="contain"
                      />
                    )}
                  </Animated.View>
                </View>
              </GestureDetector>

              {/* Top Bar (OUTSIDE GestureDetector) */}
              <View style={[styles.storyTopBar, { paddingTop: Math.max(insets.top, 16) }]} pointerEvents="box-none">
                <GradientScrim direction="top" height={Math.max(insets.top, 16) + 96} maxOpacity={0.75} />
                <View style={styles.storyHeaderRow} pointerEvents="box-none">
                  <View style={styles.storyHeaderInfo} pointerEvents="none">
                    <View style={styles.storyDayPill}>
                      <Text style={styles.storyDayPillText}>
                        {flashbackHistory.length > 1
                          ? `FLASHBACK ${flashbackIndex + 1}/${flashbackHistory.length}`
                          : 'FLASHBACK'}
                      </Text>
                    </View>
                    <Text style={styles.storyYearTitle}>
                      {flashbackItem.years_ago} {flashbackItem.years_ago === 1 ? 'Year' : 'Years'} Ago ({flashbackItem.year})
                    </Text>
                    {(() => {
                      const dateStr = formatCaptureDate(flashbackItem.capture_time);
                      return dateStr ? <Text style={styles.storyCaptureDate}>{dateStr}</Text> : null;
                    })()}
                    <Text style={styles.storySourceSub}>{flashbackItem.source_label}</Text>
                  </View>
                  <TouchableOpacity
                    style={styles.closeBtn}
                    onPress={() => {
                      hapticLight();
                      closeFlashback();
                    }}
                    activeOpacity={0.7}
                    hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                    accessibilityRole="button"
                    accessibilityLabel="Close flashback"
                  >
                    <AppIcon androidName="close" iosName="xmark" color={Colors.onMedia} size={22} />
                  </TouchableOpacity>
                </View>
              </View>

              {/* Mute Button for Flashback Videos (OUTSIDE GestureDetector) */}
              {flashbackItem.is_video && (
                <TouchableOpacity
                  style={styles.rewindMuteBtn}
                  onPress={() => {
                    hapticLight();
                    setFlashbackMuted((prev) => !prev);
                  }}
                  activeOpacity={0.7}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  accessibilityRole="button"
                  accessibilityLabel={flashbackMuted ? 'Unmute flashback video' : 'Mute flashback video'}
                >
                  <AppIcon
                    androidName={flashbackMuted ? 'volume_off' : 'volume_up'}
                    iosName={flashbackMuted ? 'speaker.slash.fill' : 'speaker.wave.2.fill'}
                    color={Colors.onMedia}
                    size={20}
                  />
                </TouchableOpacity>
              )}

              {/* Bottom Bar (OUTSIDE GestureDetector) */}
              <View style={[styles.storyBottomBar, { paddingBottom: Math.max(insets.bottom, 20) }]} pointerEvents="box-none">
                <GradientScrim direction="bottom" height={Math.max(insets.bottom, 20) + 92} maxOpacity={0.75} />
                {flashbackIndex > 0 && (
                  <TouchableOpacity
                    style={styles.flashbackIconBtn}
                    onPress={handlePrevSurprise}
                    disabled={flashbackLoading}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel="Previous"
                  >
                    <AppIcon androidName="arrow_back" iosName="arrow.left" color={Colors.onMedia} size={20} />
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={styles.flashbackIconBtn}
                  onPress={handleNextSurprise}
                  disabled={flashbackLoading}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel="Next surprise"
                >
                  <AppIcon androidName="shuffle" iosName="shuffle" color={Colors.onMedia} size={20} />
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.flashbackIconBtn}
                  onPress={() => { setShareItem(flashbackItem); setShareItems([]); setShareKind('flashback'); setShareTitle(flashbackItem?.capture_time ? formatCaptureDate(flashbackItem.capture_time) : 'A flashback'); setShareVisible(true); }}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel="Share to feed"
                >
                  <AppIcon androidName="share" iosName="square.and.arrow.up" color={Colors.onMedia} size={20} />
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.flashbackIconBtn}
                  onPress={handleSaveFlashback}
                  disabled={flashbackSaving}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel="Save to device"
                >
                  {flashbackSaving ? (
                    <ActivityIndicator size="small" color={Colors.onMedia} />
                  ) : (
                    <AppIcon androidName="download" iosName="arrow.down.circle" color={Colors.onMedia} size={20} />
                  )}
                </TouchableOpacity>
              </View>
            </>
          )}
          <DownloadProgressPill topOffset={Math.max(insets.top, 16) + 106} onMedia />
        </GestureHandlerRootView>
      </Modal>

      {/* Rewind Reel Modal — server-generated year slideshow video */}
      <Modal
        visible={rewindVisible}
        transparent={false}
        animationType="fade"
        onRequestClose={closeRewind}
      >
        <View style={styles.storyContainer}>
          <StatusBar barStyle="light-content" />

          {rewindStatus === 'ready' && serverConfig && rewindYear ? (
            <RewindVideoPlayer
              uri={buildRewindReelStreamUrl(serverConfig, rewindYear, rewindMonth ?? undefined)}
              forcePaused={shareVisible || rewindSaving || !appActive}
              styles={styles}
            />
          ) : (
            <View style={styles.centered}>
              {(rewindStatus === 'checking' || rewindStatus === 'generating') && (
                <>
                  <ActivityIndicator size="large" color={Colors.onMedia} />
                  <Text style={[styles.loadingText, { color: Colors.onMedia }]}>
                    {rewindStatus === 'checking'
                      ? 'Checking your reel…'
                      : `Building your Rewind Reel…${rewindElapsedSec > 0 ? ` ${rewindElapsedSec}s` : ''}`}
                  </Text>
                  {rewindStatus === 'generating' && (
                    <Text style={[styles.errorSubtext, { color: 'rgba(255,255,255,0.65)', marginTop: 6 }]}>
                      This usually takes 15–60 seconds
                    </Text>
                  )}
                </>
              )}
              {rewindStatus === 'none' && (
                <>
                  <AppIcon androidName="movie" iosName="film" color={Colors.onMedia} size={40} />
                  <Text style={[styles.errorSubtext, { color: Colors.onMedia, marginTop: Spacing.three }]}>
                    Not enough photos from {rewindMonth ? `${MONTH_NAMES[rewindMonth - 1]} ` : ''}{rewindYear} yet to build a reel.
                  </Text>
                </>
              )}
              {rewindStatus === 'error' && (
                <>
                  <AppIcon androidName="cloud_off" iosName="wifi.slash" color={Colors.onMedia} size={40} />
                  <Text style={[styles.errorSubtext, { color: Colors.onMedia, marginTop: Spacing.three }]}>
                    Could not build the reel right now.
                  </Text>
                  {rewindYear != null && (
                    <TouchableOpacity
                      style={[styles.retryBtn, { marginTop: Spacing.four }]}
                      onPress={() => openRewind(rewindYear, rewindMonth ?? undefined)}
                      accessibilityRole="button"
                      accessibilityLabel="Try building rewind reel again"
                    >
                      <Text style={styles.retryBtnText}>Try Again</Text>
                    </TouchableOpacity>
                  )}
                </>
              )}
            </View>
          )}

          <View style={[styles.storyTopBar, { paddingTop: Math.max(insets.top, 16) }]}>
            <GradientScrim direction="top" height={Math.max(insets.top, 16) + 96} maxOpacity={0.78} />
            <View style={styles.storyHeaderRow}>
              <View style={styles.storyHeaderInfo}>
                <View style={styles.storyDayPill}>
                  <Text style={styles.storyDayPillText}>{rewindMonth ? 'RECAP' : 'REWIND REEL'}</Text>
                </View>
                <Text style={styles.storyYearTitle}>
                  {rewindMonth ? `${MONTH_NAMES[rewindMonth - 1]} ${rewindYear}` : rewindYear}
                </Text>
              </View>
              <TouchableOpacity
                style={styles.closeBtn}
                onPress={closeRewind}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                accessibilityRole="button"
                accessibilityLabel="Close Rewind Reel"
              >
                <AppIcon androidName="close" iosName="xmark" color={Colors.onMedia} size={24} />
              </TouchableOpacity>
            </View>
          </View>

          {rewindStatus === 'ready' && (
            <View style={[styles.storyBottomBar, { paddingBottom: Math.max(insets.bottom, 20) }]}>
              <GradientScrim direction="bottom" height={Math.max(insets.bottom, 20) + 92} maxOpacity={0.78} />
              <TouchableOpacity
                style={styles.saveBtnCompact}
                onPress={handleShareRewind}
                disabled={rewindSharing}
                accessibilityRole="button"
                accessibilityLabel="Share rewind reel"
              >
                {rewindSharing ? (
                  <ActivityIndicator size="small" color={Colors.onMedia} />
                ) : (
                  <>
                    <AppIcon androidName="share" iosName="square.and.arrow.up" color={Colors.onMedia} size={18} />
                    <Text style={styles.saveBtnText}>Share</Text>
                  </>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.saveBtnCompact}
                accessibilityRole="button"
                accessibilityLabel="Post rewind reel to feed"
                onPress={() => {
                  if (!rewindYear) return;
                  setShareItems([]);
                  setShareItem({
                    source_type: 'rewind',
                    source_id: serverConfig?.deviceId || '',
                    source_label: rewindMonth ? `${MONTH_NAMES[rewindMonth - 1]} ${rewindYear} Recap` : `${rewindYear} Rewind Reel`,
                    relative_path: `${rewindYear}${rewindMonth ? '-' + rewindMonth : ''}`,
                    size: 0,
                    capture_time: null,
                    is_video: true,
                  });
                  setShareKind('rewind');
                  setShareTitle(rewindMonth ? `${MONTH_NAMES[rewindMonth - 1]} ${rewindYear} Recap` : `${rewindYear} Rewind Reel`);
                  setShareVisible(true);
                }}
              >
                <AppIcon androidName="post_add" iosName="square.and.arrow.up.on.square" color={Colors.onMedia} size={18} />
                <Text style={styles.saveBtnText}>Feed</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.saveBtnCompact}
                onPress={handleSaveRewind}
                disabled={rewindSaving}
                accessibilityRole="button"
                accessibilityLabel="Save rewind reel to device"
              >
                {rewindSaving ? (
                  <ActivityIndicator size="small" color={Colors.onMedia} />
                ) : (
                  <>
                    <AppIcon androidName="download" iosName="arrow.down.circle" color={Colors.onMedia} size={18} />
                    <Text style={styles.saveBtnText}>Save</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          )}
          <DownloadProgressPill topOffset={Math.max(insets.top, 16) + 106} onMedia />
        </View>
      </Modal>

      {/* Rewind & Recap Selector Sheet (draggable AppBottomSheet) */}
      <AppBottomSheet
        visible={rewindPickerVisible}
        onClose={() => setRewindPickerVisible(false)}
        title="Rewind & Recaps"
        subtitle="Generate a highlight reel with music from your memories"
        maxHeightRatio={0.82}
      >
        <View style={{ paddingHorizontal: Spacing.five, paddingTop: Spacing.three, paddingBottom: Spacing.two, gap: Spacing.four }}>
            {/* Segmented Type Control */}
            <View style={[styles.pickerSegmentRow, { backgroundColor: colors.surfaceSoft }]}>
              <TouchableOpacity
                style={[
                  styles.pickerSegmentBtn,
                  pickerType === 'monthly' && [styles.pickerSegmentBtnActive, { backgroundColor: colors.primary }],
                ]}
                onPress={() => { hapticLight(); setPickerType('monthly'); }}
                accessibilityRole="button"
                accessibilityState={{ selected: pickerType === 'monthly' }}
              >
                <AppIcon
                  androidName="calendar_month"
                  iosName="calendar"
                  color={pickerType === 'monthly' ? Colors.white : colors.textSecondary}
                  size={16}
                />
                <Text
                  style={[
                    styles.pickerSegmentText,
                    { color: pickerType === 'monthly' ? Colors.white : colors.textSecondary },
                  ]}
                >
                  Monthly Recap
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.pickerSegmentBtn,
                  pickerType === 'yearly' && [styles.pickerSegmentBtnActive, { backgroundColor: colors.primary }],
                ]}
                onPress={() => { hapticLight(); setPickerType('yearly'); }}
                accessibilityRole="button"
                accessibilityState={{ selected: pickerType === 'yearly' }}
              >
                <AppIcon
                  androidName="movie"
                  iosName="film"
                  color={pickerType === 'yearly' ? Colors.white : colors.textSecondary}
                  size={16}
                />
                <Text
                  style={[
                    styles.pickerSegmentText,
                    { color: pickerType === 'yearly' ? Colors.white : colors.textSecondary },
                  ]}
                >
                  Yearly Rewind
                </Text>
              </TouchableOpacity>
            </View>

            {/* Year Stepper */}
            <View style={styles.pickerYearRow}>
              <TouchableOpacity
                style={[styles.pickerArrowBtn, { backgroundColor: colors.surfaceSoft }]}
                onPress={() => setPickerYear((y) => Math.max(2000, y - 1))}
                disabled={pickerYear <= 2000}
                accessibilityRole="button"
                accessibilityLabel="Previous year"
              >
                <AppIcon androidName="chevron_left" iosName="chevron.left" color={pickerYear <= 2000 ? colors.textMuted : colors.text} size={22} />
              </TouchableOpacity>
              <Text style={[styles.pickerYearText, { color: colors.text }]}>{pickerYear}</Text>
              <TouchableOpacity
                style={[styles.pickerArrowBtn, { backgroundColor: colors.surfaceSoft }]}
                onPress={() => setPickerYear((y) => Math.min(new Date().getFullYear(), y + 1))}
                disabled={pickerYear >= new Date().getFullYear()}
                accessibilityRole="button"
                accessibilityLabel="Next year"
              >
                <AppIcon androidName="chevron_right" iosName="chevron.right" color={pickerYear >= new Date().getFullYear() ? colors.textMuted : colors.text} size={22} />
              </TouchableOpacity>
            </View>

            {/* If Monthly, Month Grid (Jan..Dec) */}
            {pickerType === 'monthly' && (
              <View style={styles.pickerMonthsGrid}>
                {MONTH_NAMES.map((name, idx) => {
                  const mNum = idx + 1;
                  const isSelected = pickerMonth === mNum;
                  const currentYear = new Date().getFullYear();
                  const currentMonth = new Date().getMonth() + 1;
                  const isFuture = pickerYear > currentYear || (pickerYear === currentYear && mNum > currentMonth);
                  const shortName = name.slice(0, 3);
                  return (
                    <TouchableOpacity
                      key={name}
                      style={[
                        styles.pickerMonthChip,
                        {
                          backgroundColor: isSelected
                            ? colors.primary
                            : colors.surfaceSoft,
                          opacity: isFuture ? 0.35 : 1,
                        },
                      ]}
                      onPress={() => {
                        if (!isFuture) {
                          hapticLight();
                          setPickerMonth(mNum);
                        }
                      }}
                      disabled={isFuture}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isSelected, disabled: isFuture }}
                      accessibilityLabel={name}
                    >
                      <Text
                        style={[
                          styles.pickerMonthChipText,
                          { color: isSelected ? Colors.white : colors.text },
                          isSelected && { fontWeight: '800' },
                        ]}
                      >
                        {shortName}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            {/* Quick Shortcuts */}
            <View style={styles.pickerShortcutsRow}>
              <TouchableOpacity
                style={[styles.pickerShortcutChip, { backgroundColor: colors.primarySoft, flexDirection: 'row', alignItems: 'center', gap: 5 }]}
                onPress={() => {
                  hapticLight();
                  const d = new Date();
                  const prevMonthDate = new Date(d.getFullYear(), d.getMonth() - 1, 1);
                  setPickerType('monthly');
                  setPickerYear(prevMonthDate.getFullYear());
                  setPickerMonth(prevMonthDate.getMonth() + 1);
                }}
                accessibilityRole="button"
                accessibilityLabel="Select last month"
              >
                <AppIcon androidName="bolt" iosName="bolt.fill" color={colors.primary} size={13} />
                <Text style={[styles.pickerShortcutText, { color: colors.primary }]}>Last Month</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.pickerShortcutChip, { backgroundColor: colors.primarySoft, flexDirection: 'row', alignItems: 'center', gap: 5 }]}
                onPress={() => {
                  hapticLight();
                  setPickerType('yearly');
                  setPickerYear(new Date().getFullYear() - 1);
                }}
                accessibilityRole="button"
                accessibilityLabel="Select last year"
              >
                <AppIcon androidName="bolt" iosName="bolt.fill" color={colors.primary} size={13} />
                <Text style={[styles.pickerShortcutText, { color: colors.primary }]}>Last Year</Text>
              </TouchableOpacity>
            </View>

            {/* Action CTA Button */}
            <TouchableOpacity
              style={[styles.pickerPlayBtn, { backgroundColor: colors.primary }]}
              onPress={() => {
                setRewindPickerVisible(false);
                openRewind(pickerYear, pickerType === 'monthly' ? pickerMonth : undefined);
              }}
              accessibilityRole="button"
            >
              <AppIcon androidName="play_arrow" iosName="play.fill" color={Colors.onMedia} size={20} />
              <Text style={styles.pickerPlayBtnText}>
                {pickerType === 'monthly'
                  ? `Play ${MONTH_NAMES[pickerMonth - 1]} ${pickerYear} Recap`
                  : `Play ${pickerYear} Rewind Reel`}
              </Text>
            </TouchableOpacity>
        </View>
      </AppBottomSheet>

      <ShareModal
        visible={shareVisible}
        count={shareItems.length > 0 ? shareItems.length : 1}
        colors={colors}
        excludeDeviceIds={serverConfig?.deviceId ? [serverConfig.deviceId] : []}
        onClose={() => { setShareVisible(false); setShareItem(null); setShareItems([]); setShareKind(null); setShareTitle(null); }}
        onSubmit={handleShareSubmit}
      />
    </View>
  );
}

function safeMediaCall(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    console.warn('[Memories] Player error:', e);
  }
}

// Subcomponent for Video Playback inside Story Modal
function StoryVideoPlayer({
  uri,
  isPaused,
  muted,
  onEnded,
  onProgressRatio,
  styles,
}: {
  uri: string;
  isPaused: boolean;
  muted: boolean;
  onEnded: () => void;
  onProgressRatio: (r: number) => void;
  styles: any;
}) {
  if (!expoVideoModule) {
    return (
      <View style={styles.videoFallbackContainer}>
        <AppIcon androidName="videocam" iosName="video" color={Colors.onMedia} size={48} />
        <Text style={styles.videoFallbackText}>Video Playback Unavailable</Text>
      </View>
    );
  }

  return (
    <NativeStoryVideoPlayer
      uri={uri}
      isPaused={isPaused}
      muted={muted}
      onEnded={onEnded}
      onProgressRatio={onProgressRatio}
      videoModule={expoVideoModule}
      styles={styles}
    />
  );
}

function NativeStoryVideoPlayer({
  uri,
  isPaused,
  muted,
  onEnded,
  onProgressRatio,
  videoModule,
  styles,
}: {
  uri: string;
  isPaused: boolean;
  muted: boolean;
  onEnded: () => void;
  onProgressRatio: (r: number) => void;
  videoModule: ExpoVideoModule;
  styles: any;
}) {
  const source = useMemo<VideoSource>(
    () => ({
      uri,
      useCaching: true,
      contentType: 'progressive',
    }),
    [uri],
  );

  const player = videoModule.useVideoPlayer(source, p => {
    p.loop = false;
    p.muted = muted;
    p.volume = 1;
    safeMediaCall(() => p.play());
  });

  useEffect(() => {
    safeMediaCall(() => {
      player.muted = muted;
    });
  }, [muted, player]);

  useEffect(() => {
    if (isPaused) {
      safeMediaCall(() => player.pause());
    } else {
      safeMediaCall(() => player.play());
    }
  }, [isPaused, player]);

  useEffect(() => {
    const sub = player.addListener('playToEnd', () => {
      onProgressRatio(1);
      onEnded();
    });
    return () => safeMediaCall(() => sub?.remove?.());
  }, [player, onEnded, onProgressRatio]);

  useEffect(() => {
    if (isPaused) return;
    const interval = setInterval(() => {
      safeMediaCall(() => {
        const dur = Number(player.duration || 0);
        if (dur > 0) {
          const ratio = Math.min(Math.max(Number(player.currentTime || 0) / dur, 0), 1);
          onProgressRatio(ratio);
        }
      });
    }, 200);
    return () => clearInterval(interval);
  }, [player, isPaused, onProgressRatio]);

  // Belt-and-suspenders: explicitly pause before the player is released so
  // audio never keeps running behind a transition (next story item, modal
  // close, or tab switch) even if unmount is delayed.
  useEffect(() => () => {
    try { player.pause(); } catch {}
  }, [player]);

  return (
    <View style={styles.videoContainer}>
      <videoModule.VideoView
        style={styles.videoFull}
        player={player}
        nativeControls={false}
        contentFit="contain"
        surfaceType="textureView"
      />
    </View>
  );
}

function RewindVideoPlayer({ uri, forcePaused = false, styles }: { uri: string; forcePaused?: boolean; styles: any }) {
  if (!expoVideoModule) {
    return (
      <View style={styles.videoFallbackContainer}>
        <AppIcon androidName="videocam" iosName="video" color={Colors.onMedia} size={48} />
        <Text style={styles.videoFallbackText}>Video Playback Unavailable</Text>
      </View>
    );
  }
  return <NativeRewindVideoPlayer uri={uri} forcePaused={forcePaused} videoModule={expoVideoModule} styles={styles} />;
}

function NativeRewindVideoPlayer({
  uri,
  forcePaused = false,
  videoModule,
  styles,
}: {
  uri: string;
  forcePaused?: boolean;
  videoModule: ExpoVideoModule;
  styles: any;
}) {
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [rewindProgress, setRewindProgress] = useState(0);
  const effectivePaused = paused || forcePaused;
  const source = useMemo<VideoSource>(() => ({ uri, useCaching: true, contentType: 'progressive' }), [uri]);
  const player = videoModule.useVideoPlayer(source, p => {
    p.loop = true;
    p.muted = false;
    p.volume = 1;
    safeMediaCall(() => p.play());
  });

  useEffect(() => {
    if (effectivePaused) {
      safeMediaCall(() => player.pause());
    } else {
      safeMediaCall(() => player.play());
    }
  }, [effectivePaused, player]);

  useEffect(() => {
    if (effectivePaused) return;
    const timer = setInterval(() => {
      try {
        const dur = Number(player.duration || 0);
        const cur = Number(player.currentTime || 0);
        if (dur > 0) setRewindProgress(Math.max(0, Math.min(1, cur / dur)));
      } catch {}
    }, 250);
    return () => clearInterval(timer);
  }, [effectivePaused, player]);

  useEffect(() => () => {
    try { player.pause(); } catch {}
  }, [player]);

  const togglePause = useCallback(() => {
    setPaused((prev) => {
      const next = !prev;
      safeMediaCall(() => (next ? player.pause() : player.play()));
      hapticLight();
      return next;
    });
  }, [player]);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      safeMediaCall(() => {
        player.muted = next;
      });
      hapticLight();
      return next;
    });
  }, [player]);

  return (
    <View style={styles.videoContainer}>
      <videoModule.VideoView
        style={styles.videoFull}
        player={player}
        nativeControls={false}
        contentFit="contain"
        surfaceType="textureView"
      />
      <TouchableOpacity
        style={StyleSheet.absoluteFill}
        activeOpacity={1}
        onPress={togglePause}
        accessibilityRole="button"
        accessibilityLabel={paused ? 'Resume reel' : 'Pause reel'}
      />
      {paused && (
        <View style={styles.pausedPill} pointerEvents="none">
          <AppIcon androidName="pause" iosName="pause.fill" color={Colors.onMedia} size={14} />
          <Text style={styles.pausedPillText}>Paused</Text>
        </View>
      )}
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: Spacing.four,
          right: Spacing.four,
          bottom: Spacing.three,
          height: 3,
          borderRadius: 2,
          backgroundColor: 'rgba(255,255,255,0.28)',
          overflow: 'hidden',
        }}
      >
        <View
          style={{
            height: '100%',
            width: `${Math.round(rewindProgress * 100)}%`,
            backgroundColor: Colors.white,
          }}
        />
      </View>
      <TouchableOpacity
        style={styles.rewindMuteBtn}
        onPress={toggleMute}
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        accessibilityRole="button"
        accessibilityLabel={muted ? 'Unmute reel' : 'Mute reel'}
      >
        <AppIcon
          androidName={muted ? 'volume_off' : 'volume_up'}
          iosName={muted ? 'speaker.slash.fill' : 'speaker.wave.2.fill'}
          color={Colors.onMedia}
          size={20}
        />
      </TouchableOpacity>
    </View>
  );
}

const createStyles = (colors: AppColors, insets: any) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: Math.max(insets.top, 12),
      paddingBottom: Spacing.three,
      paddingHorizontal: Spacing.four,
      backgroundColor: colors.bg,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.surfaceBorder,
    },
    backBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
    },
    headerTitleContainer: { flex: 1, minWidth: 0, alignItems: 'center', paddingHorizontal: Spacing.one },
    headerTitle: { fontSize: TextScale.lg, fontWeight: '800', color: colors.text },
    headerSubtitle: { fontSize: TextScale.xs, color: colors.textSecondary, fontWeight: '600' },
    headerActionsRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one + 2 },
    headerLabeledBtn: { alignItems: 'center', gap: 2 },
    headerActionLabel: { fontSize: 10, fontWeight: '700' },
    surpriseBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.primarySoft,
    },
    refreshBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.primarySoft,
    },

    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.five },
    centeredEmpty: { alignItems: 'center', justifyContent: 'center', padding: Spacing.five, paddingTop: Spacing.eight },
    listLoadingBlock: { alignItems: 'center', justifyContent: 'center', paddingVertical: Spacing.eight, paddingHorizontal: Spacing.five },
    loadingText: { marginTop: Spacing.three, fontSize: TextScale.sm, color: colors.textSecondary, fontWeight: '600' },
    errorText: { fontSize: TextScale.lg, fontWeight: '800', color: colors.error, marginTop: Spacing.two },
    errorSubtext: { fontSize: TextScale.xs, color: colors.textSecondary, textAlign: 'center', marginTop: 4 },
    retryBtn: {
      marginTop: Spacing.four,
      paddingHorizontal: Spacing.five,
      paddingVertical: Spacing.two,
      backgroundColor: colors.primary,
      borderRadius: Radius.md,
    },
    retryBtnText: { color: Colors.onMedia, fontWeight: '700', fontSize: TextScale.sm },

    emptyIconBg: {
      width: 80,
      height: 80,
      borderRadius: 40,
      backgroundColor: colors.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: Spacing.three,
    },
    emptyTitle: { fontSize: TextScale.xl, fontWeight: '800', color: colors.text },
    emptySubtitle: {
      fontSize: TextScale.sm,
      color: colors.textSecondary,
      textAlign: 'center',
      marginTop: Spacing.two,
      maxWidth: 280,
      lineHeight: 20,
    },

    scrollContent: { paddingBottom: BottomTabInset + insets.bottom + Spacing.eight },

    gamesRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.three,
      paddingHorizontal: Spacing.five,
      marginTop: Spacing.four,
    },
    gameCard: {
      flexGrow: 1,
      flexBasis: '40%',
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.two,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.surfaceBorder,
      borderRadius: Radius.lg,
      paddingVertical: Spacing.three,
      paddingHorizontal: Spacing.three,
    },
    gameIconWrap: {
      width: 34, height: 34, borderRadius: 17,
      alignItems: 'center', justifyContent: 'center',
    },
    gameCardText: { fontSize: TextScale.xs, fontWeight: '700', color: colors.text, flexShrink: 1 },

    sectionHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: Spacing.five,
      marginTop: Spacing.five,
      marginBottom: Spacing.three,
    },
    sectionTitle: { fontSize: TextScale.lg, fontWeight: '800', color: colors.text },
    sectionSubtitle: { fontSize: TextScale.xs, color: colors.textSecondary, fontWeight: '600' },
    todayBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: Spacing.three,
      paddingVertical: 6,
      borderRadius: Radius.full,
      backgroundColor: colors.primarySoft,
    },
    todayBadgeText: { color: colors.primary, fontWeight: '900', fontSize: TextScale.xs, letterSpacing: 0.6 },

    todayEmptyCard: {
      marginHorizontal: Spacing.five,
      paddingVertical: Spacing.six,
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.two,
      borderRadius: Radius.xl,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.surfaceBorder,
      borderStyle: 'dashed',
    },
    todayEmptyText: { fontSize: TextScale.sm, color: colors.textSecondary, fontWeight: '600' },

    cardList: { paddingHorizontal: Spacing.five, gap: Spacing.five },
    featuredCardContainer: { height: 240, marginVertical: Spacing.two },
    rewindBtn: {
      position: 'absolute',
      top: Spacing.three,
      right: Spacing.four + Spacing.two,
      zIndex: 10,
      elevation: 10,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: Spacing.three,
      paddingVertical: 6,
      borderRadius: Radius.full,
      backgroundColor: 'rgba(0,0,0,0.55)',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.35)',
    },
    rewindBtnText: { color: Colors.onMedia, fontWeight: '700', fontSize: TextScale.xs },
    stackLayer: {
      position: 'absolute',
      left: 12,
      right: 12,
      height: 200,
      borderRadius: Radius.xl,
      backgroundColor: colors.surface,
    },
    stackLayerBack: {
      top: -8,
      transform: [{ rotate: '-3deg' }],
      opacity: 0.4,
    },
    stackLayerMiddle: {
      top: -4,
      transform: [{ rotate: '2deg' }],
      opacity: 0.7,
    },
    featuredCardMain: {
      flex: 1,
      borderRadius: Radius.xl,
      overflow: 'hidden',
      backgroundColor: colors.surface,
      borderWidth: 2,
      borderColor: colors.primary,
      elevation: 6,
      shadowColor: colors.primary,
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.25,
      shadowRadius: 14,
    },
    cardImage: { width: '100%', height: '100%' },
    cardImagePlaceholder: {
      width: '100%', height: '100%', backgroundColor: colors.surfaceBorder,
      alignItems: 'center', justifyContent: 'center',
    },
    cardGradientOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0,0,0,0.35)',
      justifyContent: 'space-between',
      padding: Spacing.four,
    },
    cardBadge: {
      alignSelf: 'flex-start',
      paddingHorizontal: Spacing.three,
      paddingVertical: 4,
      borderRadius: Radius.sm,
      backgroundColor: 'rgba(0,0,0,0.6)',
    },
    cardBadgeText: { color: Colors.onMedia, fontWeight: '800', fontSize: TextScale.xs },
    cardTextContainer: { gap: 2 },
    cardYearsAgo: { color: Colors.onMedia, fontSize: TextScale.xl, fontWeight: '900', letterSpacing: -0.5 },
    cardCountText: { color: 'rgba(255,255,255,0.85)', fontSize: TextScale.xs, fontWeight: '600' },

    historyRow: { paddingHorizontal: Spacing.five, gap: DAY_CARD_GAP },
    dayCardContainer: { width: DAY_CARD_W, height: DAY_CARD_H },
    dayCardShareBtn: {
      position: 'absolute',
      top: 8,
      left: 8,
      backgroundColor: 'rgba(0,0,0,0.45)',
      borderRadius: Radius.full,
      padding: 6,
      zIndex: 10,
      elevation: 4,
    },
    dayCardMain: {
      flex: 1,
      borderRadius: Radius.lg,
      overflow: 'hidden',
      backgroundColor: colors.surface,
      elevation: 3,
      shadowColor: Colors.black,
      shadowOffset: { width: 0, height: 3 },
      shadowOpacity: 0.12,
      shadowRadius: 6,
    },
    dayCardMainEmpty: {
      borderWidth: 1.5,
      borderColor: colors.surfaceBorder,
      borderStyle: 'dashed',
      justifyContent: 'space-between',
    },
    dayCardEmptyIconWrap: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dayCardEmptyFooter: {
      alignItems: 'center',
      paddingBottom: Spacing.three,
    },
    dayCardLabelEmpty: { color: colors.textSecondary, fontWeight: '800', fontSize: TextScale.sm },
    dayCardDateEmpty: { color: colors.textMuted, fontWeight: '600', fontSize: TextScale.xs, marginTop: 2 },
    dayCardGradientOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0,0,0,0.3)',
      justifyContent: 'space-between',
      padding: Spacing.three,
    },
    dayCardCountBadge: {
      alignSelf: 'flex-end',
      minWidth: 22,
      height: 22,
      paddingHorizontal: 6,
      borderRadius: Radius.full,
      backgroundColor: 'rgba(0,0,0,0.6)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    dayCardCountBadgeText: { color: Colors.onMedia, fontWeight: '800', fontSize: TextScale.xs },
    dayCardLabel: { color: Colors.onMedia, fontWeight: '800', fontSize: TextScale.sm },
    dayCardDate: { color: 'rgba(255,255,255,0.85)', fontWeight: '600', fontSize: TextScale.xs, marginTop: 1 },

    /* Story Modal Styles */
    storyContainer: { flex: 1, backgroundColor: Colors.mediaBg, alignItems: 'center', justifyContent: 'center' },
    storyMediaWrap: { flex: 1, width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
    storyMedia: { flex: 1, width: '100%', height: '100%' },
    touchAreaContainer: {
      ...StyleSheet.absoluteFill,
      flexDirection: 'row',
      zIndex: 10,
    },
    touchLeft: { width: '30%', height: '100%' },
    touchCenter: { width: '40%', height: '100%' },
    touchRight: { width: '30%', height: '100%' },

    storyTopBar: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      zIndex: 40,
      elevation: 40,
      paddingHorizontal: Spacing.four,
    },
    pausedPill: {
      position: 'absolute',
      alignSelf: 'center',
      top: '50%',
      marginTop: -18,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: Spacing.three + 2,
      paddingVertical: 7,
      borderRadius: Radius.full,
      backgroundColor: 'rgba(0,0,0,0.58)',
      zIndex: 25,
    },
    pausedPillText: {
      color: Colors.onMedia,
      fontSize: TextScale.xs,
      fontWeight: '700',
    },
    segmentContainer: { flexDirection: 'row', gap: 4, marginBottom: Spacing.three },
    segmentTrack: { flex: 1, height: 3, borderRadius: 1.5, backgroundColor: 'rgba(255,255,255,0.3)', overflow: 'hidden' },
    segmentFill: { height: '100%', backgroundColor: Colors.white },

    storyHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: Spacing.three },
    storyHeaderInfo: { gap: 2 },
    storyDayPill: {
      alignSelf: 'flex-start',
      paddingHorizontal: Spacing.two,
      paddingVertical: 2,
      borderRadius: Radius.sm,
      backgroundColor: 'rgba(255,255,255,0.2)',
      marginBottom: 2,
    },
    storyDayPillText: { color: Colors.onMedia, fontWeight: '700', fontSize: TextScale.xs },
    storyYearTitle: { color: Colors.onMedia, fontWeight: '800', fontSize: TextScale.md },
    storySourceSub: { color: 'rgba(255,255,255,0.75)', fontSize: TextScale.xs, fontWeight: '500' },
    storyCaptureDate: { color: 'rgba(255,255,255,0.65)', fontSize: TextScale.xs, fontWeight: '500', marginTop: 1 },
    nextSurpriseBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.two,
      paddingHorizontal: Spacing.four,
      paddingVertical: Spacing.two,
      borderRadius: Radius.full,
      backgroundColor: 'rgba(255,255,255,0.18)',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.3)',
      alignSelf: 'center',
    },
    nextSurpriseBtnText: { color: Colors.onMedia, fontSize: TextScale.xs, fontWeight: '700' },
    flashbackIconBtn: {
      width: 48,
      height: 48,
      borderRadius: 24,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(255,255,255,0.18)',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.3)',
    },
    closeBtn: {
      width: 42,
      height: 42,
      borderRadius: 21,
      backgroundColor: 'rgba(0,0,0,0.52)',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 50,
      elevation: 50,
    },

    storyBottomBar: {
      position: 'absolute',
      bottom: 0,
      left: 0,
      right: 0,
      zIndex: 40,
      elevation: 40,
      paddingHorizontal: Spacing.five,
      paddingTop: Spacing.three,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.three,
    },
    saveBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.two,
      paddingHorizontal: Spacing.five,
      paddingVertical: Spacing.three,
      borderRadius: Radius.full,
      backgroundColor: 'rgba(255,255,255,0.25)',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.4)',
    },
    saveBtnText: { color: Colors.onMedia, fontWeight: '700', fontSize: TextScale.sm },
    saveBtnCompact: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: Spacing.three,
      paddingVertical: Spacing.three,
      borderRadius: Radius.full,
      backgroundColor: 'rgba(255,255,255,0.25)',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.4)',
      flexShrink: 1,
    },

    videoContainer: { flex: 1, width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center' },
    videoFull: { width: '100%', height: '100%' },
    rewindMuteBtn: {
      position: 'absolute',
      right: Spacing.four,
      bottom: Math.max(insets.bottom, 20) + 74,
      width: 42,
      height: 42,
      borderRadius: 21,
      backgroundColor: 'rgba(0,0,0,0.52)',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.25)',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 45,
      elevation: 45,
    },
    videoFallbackContainer: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    videoFallbackText: { color: Colors.onMedia, fontSize: TextScale.sm, marginTop: Spacing.two, fontWeight: '600' },

    /* Rewind & Recap Picker Styles */
    pickerOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.6)',
      alignItems: 'center',
      justifyContent: 'center',
      padding: Spacing.four,
    },
    pickerCard: {
      width: '100%',
      maxWidth: 380,
      borderRadius: Radius.xl,
      padding: Spacing.five,
      gap: Spacing.four,
      borderWidth: 1,
      borderColor: colors.surfaceBorder,
      elevation: 8,
      shadowColor: Colors.black,
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.25,
      shadowRadius: 12,
    },
    pickerHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    pickerTitle: {
      fontSize: TextScale.lg,
      fontWeight: '800',
    },
    pickerCloseBtn: {
      width: 32,
      height: 32,
      borderRadius: 16,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pickerSegmentRow: {
      flexDirection: 'row',
      padding: 3,
      borderRadius: Radius.lg,
      gap: 4,
    },
    pickerSegmentBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: Spacing.two,
      borderRadius: Radius.md,
    },
    pickerSegmentBtnActive: {
      elevation: 2,
    },
    pickerSegmentText: {
      fontSize: TextScale.xs,
      fontWeight: '700',
    },
    pickerYearRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.five,
    },
    pickerArrowBtn: {
      width: 40,
      height: 40,
      borderRadius: Radius.full,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pickerYearText: {
      fontSize: TextScale.xl,
      fontWeight: '900',
      minWidth: 80,
      textAlign: 'center',
    },
    pickerMonthsGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.two,
      justifyContent: 'space-between',
    },
    pickerMonthChip: {
      width: '23%',
      paddingVertical: Spacing.two,
      borderRadius: Radius.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pickerMonthChipText: {
      fontSize: TextScale.xs,
      fontWeight: '600',
    },
    pickerShortcutsRow: {
      flexDirection: 'row',
      gap: Spacing.two,
      justifyContent: 'center',
    },
    pickerShortcutChip: {
      paddingHorizontal: Spacing.three,
      paddingVertical: 6,
      borderRadius: Radius.full,
    },
    pickerShortcutText: {
      fontSize: TextScale.xs,
      fontWeight: '700',
    },
    pickerPlayBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.two,
      paddingVertical: Spacing.three,
      borderRadius: Radius.lg,
      marginTop: 2,
    },
    pickerPlayBtnText: {
      color: Colors.onMedia,
      fontSize: TextScale.sm,
      fontWeight: '800',
    },
  });