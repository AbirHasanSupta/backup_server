import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from '@/components/AppIcon';
import {
  ReelVideoPlayer,
  formatReelTime,
  isExpoVideoAvailable,
  reelProgressStyles,
} from '@/components/ReelVideoPlayer';
import { GradientScrim } from '@/components/ui';
import { Colors, Radius, Spacing, TextScale } from '@/constants/theme';
import {
  hapticLight,
  hapticLongPress,
  hapticSelection,
  hapticSuccess,
} from '@/utils/haptics';
import type { PlaybackTelemetryEvent } from '@/utils/reelEngine';
import {
  buildSharePreviewUrl,
  buildShareThumbnailUrl,
  buildThumbnailUrl,
  buildVideoPreviewUrl,
  recordWatchHistory,
} from '../../downloader';

export const REEL_SEEK_DOCK_HEIGHT = 48;

export type ReelCardServerConfig = {
  ip: string;
  port: string;
  key: string;
  deviceId: string;
} | null;

export type ReelCardAuthorInfo = {
  device_id: string;
  display_name?: string | null;
  name?: string | null;
};

export type ReelCardItem = {
  reel_id: string;
  share_id?: number | string | null;
  media_id?: number | string | null;
  path?: string;
  uri?: string | null;
  thumb_uri?: string | null;
  source_type?: 'phone' | 'shared' | string;
  source_key?: string;
  caption?: string | null;
  shared_by?: string | null;
  shared_by_device_id?: string | null;
  comment_count: number;
  repost_count?: number;
  reaction_counts?: Record<string, number>;
  user_reactions?: string[];
  is_saved?: boolean;
  is_repost?: boolean;
  user_has_reposted?: boolean;
  is_custom_selection?: boolean;
  is_local_drive?: boolean;
  duration?: number;
  tokens?: string[];
  group_id?: string | null;
  original_author?: ReelCardAuthorInfo | null;
  reposted_by?: ReelCardAuthorInfo | null;
};

export type ReelCardProps<T extends ReelCardItem> = {
  item: T;
  isActive: boolean;
  isMounted?: boolean;
  cardWidth: number;
  cardHeight: number;
  serverConfig: ReelCardServerConfig;
  muted: boolean;
  autoScroll: boolean;
  baseSpeed: number;
  /** Render the full-screen modal top bar (Close + segment badge + Mute). */
  onCloseViewer?: () => void;
  segmentTitle?: string;
  segmentIndexText?: string;
  /** Dock the scrubber above the system gesture area (full-screen modal mode). */
  dockedSeekBar?: boolean;
  isLibrary?: boolean;
  isHistorySegment?: boolean;
  onPlaybackComplete: () => void;
  onOpenSettings: (item: T) => void;
  onToggleMute: () => void;
  onReact: (item: T, emoji: string) => void;
  onShowReactors?: (item: T) => void;
  onOpenComments: (item: T) => void;
  onOpenRepost?: (item: T) => void;
  onOpenShare?: (item: T) => void;
  onOpenAuthorFilter?: (authorId: string, authorName: string) => void;
  onToggleSave: (item: T) => void;
  onSaveToDeviceDirect?: (item: T) => void;
  onRemoveFromHistory?: (item: T) => void;
  onSpeedModeChange?: (reelId: string, isFastForwarding: boolean) => void;
  onPlaybackTelemetry?: (ev: PlaybackTelemetryEvent) => void;
};

function ReelCardBase<T extends ReelCardItem>({
  item,
  isActive,
  isMounted = true,
  cardWidth,
  cardHeight,
  serverConfig,
  muted,
  autoScroll,
  baseSpeed,
  onCloseViewer,
  segmentTitle,
  segmentIndexText,
  dockedSeekBar = false,
  isLibrary = false,
  isHistorySegment = false,
  onPlaybackComplete,
  onOpenSettings,
  onToggleMute,
  onReact,
  onShowReactors,
  onOpenComments,
  onOpenRepost,
  onOpenShare,
  onOpenAuthorFilter,
  onToggleSave,
  onSaveToDeviceDirect,
  onRemoveFromHistory,
  onSpeedModeChange,
  onPlaybackTelemetry,
}: ReelCardProps<T>) {
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const isCustomSelection = Boolean(item.is_custom_selection);
  const showViewerTopBar = Boolean(onCloseViewer);

  const [isPlaying, setIsPlaying] = useState(true);
  const [speed, setSpeed] = useState(baseSpeed);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [hasPlaybackError, setHasPlaybackError] = useState(false);
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const [showControls, setShowControls] = useState(false);
  const [show2x, setShow2x] = useState(false);
  const [mediaAspect, setMediaAspect] = useState<number | null>(null);
  const aspectFromThumbRef = useRef(false);

  useEffect(() => {
    setMediaAspect(null);
    aspectFromThumbRef.current = false;
  }, [item.reel_id]);

  const handleThumbLoad = useCallback((e: any) => {
    const w = Number(e?.source?.width || 0);
    const h = Number(e?.source?.height || 0);
    if (w > 0 && h > 0) {
      aspectFromThumbRef.current = true;
      setMediaAspect(w / h);
    }
  }, []);

  const handleVideoSize = useCallback((w: number, h: number) => {
    // Prefer EXIF/display-rotated thumbnail aspect when available, since
    // Media3 videoTrack.size can omit container rotation on some devices.
    if (!aspectFromThumbRef.current && w > 0 && h > 0) {
      setMediaAspect(w / h);
    }
  }, []);

  const resolvedContentFit: 'contain' | 'cover' = useMemo(() => {
    if (!mediaAspect || cardWidth <= 0 || cardHeight <= 0) return 'contain';
    // Instagram Reels edge-to-edge behavior: cover the full reel viewport for
    // vertical videos whenever cropping stays modest (<=32% of either axis).
    // That removes black letterbox bars behind the status bar, caption, More
    // action, and seek/control bar so the black bar begins exactly at the
    // bottom navigation tab bar edge. Square/landscape clips stay uncropped.
    if (mediaAspect > 0.85) return 'contain';
    const viewportAspect = cardWidth / cardHeight;
    const visibleFraction = Math.min(mediaAspect / viewportAspect, viewportAspect / mediaAspect);
    return visibleFraction >= 0.68 ? 'cover' : 'contain';
  }, [mediaAspect, cardWidth, cardHeight]);

  // Double-tap heart burst (UI thread via Reanimated — zero extra re-renders)
  const heartScale = useSharedValue(0);
  const heartOpacity = useSharedValue(0);
  const heartAnimStyle = useAnimatedStyle(() => ({
    opacity: heartOpacity.value,
    transform: [{ scale: heartScale.value }],
  }));

  const controlsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef(0);
  const isLongPressingRef = useRef(false);
  const lastLongPressEndRef = useRef(0);
  const readyOnceRef = useRef(false);

  // Watch-history & HyperPulse telemetry refs (prevent premature flush on like/save re-render)
  const durationRef = useRef(0);
  const activeStartRef = useRef<number>(0);
  const totalWatchMsRef = useRef<number>(0);
  const lastCurTimeRef = useRef<number>(0);
  const loopCountRef = useRef<number>(0);
  const unmutedDuringRef = useRef<boolean>(false);
  const prevMutedRef = useRef<boolean>(muted);
  const hasRecordedWatchRef = useRef<boolean>(false);
  const itemRef = useRef(item);
  const onPlaybackTelemetryRef = useRef(onPlaybackTelemetry);
  const onSpeedModeChangeRef = useRef(onSpeedModeChange);

  useEffect(() => {
    itemRef.current = item;
  }, [item]);

  useEffect(() => {
    onPlaybackTelemetryRef.current = onPlaybackTelemetry;
  }, [onPlaybackTelemetry]);

  useEffect(() => {
    onSpeedModeChangeRef.current = onSpeedModeChange;
  }, [onSpeedModeChange]);

  useEffect(() => {
    if (!isLongPressingRef.current) setSpeed(baseSpeed);
  }, [baseSpeed]);

  const checkAndRecordWatchHistory = useCallback((currentWatchSec: number, videoDur: number) => {
    const curItem = itemRef.current;
    if (hasRecordedWatchRef.current || curItem.is_custom_selection) return;
    const dur = videoDur || durationRef.current || curItem.duration || 0;
    if (dur <= 0) return;

    // Watch history qualification rules:
    // 1. duration > 20s: requires at least 10s of play time
    // 2. duration < 5s: any play time qualifies (currentWatchSec > 0)
    // 3. otherwise (5s <= duration <= 20s): requires at least 5s of play time
    const isQualified =
      (dur > 20 && currentWatchSec >= 10) ||
      (dur < 5 && currentWatchSec > 0) ||
      (dur >= 5 && dur <= 20 && currentWatchSec >= 5);

    if (isQualified) {
      hasRecordedWatchRef.current = true;
      void recordWatchHistory({
        ...curItem,
        reel_id: curItem.reel_id,
        share_id: Number(curItem.share_id) || 0,
        media_id: curItem.media_id != null ? Number(curItem.media_id) : null,
        watch_time_sec: currentWatchSec,
        duration_sec: dur,
      });
    }
  }, []);

  const flushWatchTelemetry = useCallback((sessionMs: number) => {
    const curItem = itemRef.current;
    totalWatchMsRef.current += sessionMs;
    const watchSec = totalWatchMsRef.current / 1000;
    const dur = durationRef.current || curItem.duration || 1;
    const completion = dur > 0 ? watchSec / dur : 0;
    const isFastSkip = watchSec < 1.8 && completion < 0.25;

    checkAndRecordWatchHistory(watchSec, dur);

    if (curItem.is_custom_selection || !onPlaybackTelemetryRef.current) return;
    const authorKey =
      curItem.original_author?.device_id ||
      curItem.shared_by_device_id ||
      curItem.shared_by ||
      undefined;
    onPlaybackTelemetryRef.current({
      share_id: Number(curItem.share_id) || 0,
      reel_id: curItem.reel_id,
      media_id: curItem.media_id != null ? Number(curItem.media_id) : undefined,
      author_key: authorKey || 'unknown',
      watch_time_sec: watchSec,
      duration_sec: dur,
      completion_rate: completion,
      loops: loopCountRef.current,
      skipped: isFastSkip,
      unmuted: unmutedDuringRef.current,
      liked: Boolean(curItem.user_reactions && curItem.user_reactions.length > 0),
      saved: Boolean(curItem.is_saved),
      reposted: Boolean(curItem.user_has_reposted),
      tokens: curItem.tokens,
      group_id: curItem.group_id ?? undefined,
      timestamp: Date.now(),
      is_local_drive: curItem.is_local_drive,
    });
  }, [checkAndRecordWatchHistory]);

  // Track unmuting during active watch
  useEffect(() => {
    if (isActive && prevMutedRef.current && !muted) {
      unmutedDuringRef.current = true;
    }
    prevMutedRef.current = muted;
  }, [isActive, muted]);

  // Draggable seek state
  const playerRef = useRef<any>(null);
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekProgress, setSeekProgress] = useState(0);
  const isSeekingRef = useRef(false);
  const seekProgressRef = useRef(0);
  const wasPlayingBeforeSeekRef = useRef(false);
  const lastSeekWriteRef = useRef(0);
  const seekBarWidthRef = useRef(cardWidth);
  const isPlayingRef = useRef(isPlaying);

  useEffect(() => {
    durationRef.current = duration;
  }, [duration]);

  useEffect(() => {
    seekBarWidthRef.current = cardWidth;
  }, [cardWidth]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  const baseSpeedRef = useRef(baseSpeed);
  useEffect(() => {
    baseSpeedRef.current = baseSpeed;
  }, [baseSpeed]);

  // Track active transitions to record watch session and reset player chrome
  useEffect(() => {
    if (isActive) {
      activeStartRef.current = Date.now();
      totalWatchMsRef.current = 0;
      loopCountRef.current = 0;
      lastCurTimeRef.current = 0;
      unmutedDuringRef.current = false;
      hasRecordedWatchRef.current = false;
      setIsPlaying(true);
      setProgress(0);
      setCurrentTime(0);
      setDuration(0);
      setIsSeeking(false);
      isSeekingRef.current = false;
      seekProgressRef.current = 0;
      if (!readyOnceRef.current) setIsLoading(true);
    } else {
      if (activeStartRef.current > 0) {
        const sessionMs = Date.now() - activeStartRef.current;
        activeStartRef.current = 0;
        flushWatchTelemetry(sessionMs);
      }
      setIsPlaying(false);
      setShow2x(false);
      setSpeed(baseSpeedRef.current);
      onSpeedModeChangeRef.current?.(itemRef.current.reel_id, false);
      setIsSeeking(false);
      isSeekingRef.current = false;
      seekProgressRef.current = 0;
      if (controlsTimer.current) clearTimeout(controlsTimer.current);
      setShowControls(false);
    }
  }, [isActive, flushWatchTelemetry]);

  // Real unmount cleanup ONLY (stable refs prevent false telemetry on like/save updates)
  useEffect(() => {
    const reelId = itemRef.current.reel_id;
    return () => {
      if (controlsTimer.current) clearTimeout(controlsTimer.current);
      if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
      onSpeedModeChangeRef.current?.(reelId, false);
      if (activeStartRef.current > 0) {
        const sessionMs = Date.now() - activeStartRef.current;
        activeStartRef.current = 0;
        flushWatchTelemetry(sessionMs);
      }
    };
  }, [flushWatchTelemetry]);

  const videoUrl = item.uri
    ? item.uri
    : item.is_custom_selection && serverConfig
      ? buildVideoPreviewUrl(serverConfig, item.path, item.source_type || 'phone', item.source_key)
      : serverConfig
        ? buildSharePreviewUrl(serverConfig, item.share_id)
        : '';

  const thumbUrl = item.thumb_uri
    ? item.thumb_uri
    : item.uri
      ? item.uri
      : item.is_custom_selection && serverConfig
        ? buildThumbnailUrl(serverConfig, item.path, item.source_type || 'phone', item.source_key)
        : serverConfig
          ? buildShareThumbnailUrl(serverConfig, item.share_id)
          : '';

  const totalReactions = Object.values(item.reaction_counts || {}).reduce((a, b) => a + b, 0);
  const isLiked = Boolean(item.user_reactions?.[0]);
  const initial = (item.shared_by || '').trim().charAt(0).toUpperCase();

  const flashControls = useCallback(() => {
    setShowControls(true);
    if (controlsTimer.current) clearTimeout(controlsTimer.current);
    controlsTimer.current = setTimeout(() => setShowControls(false), 2200);
  }, []);

  const triggerHeartBurst = useCallback(() => {
    if (reducedMotion) {
      heartScale.value = 1;
      heartOpacity.value = withSequence(
        withTiming(1, { duration: 100 }),
        withDelay(450, withTiming(0, { duration: 180 })),
      );
      return;
    }
    heartScale.value = 0.2;
    heartOpacity.value = 1;
    heartScale.value = withSequence(
      withSpring(1.08, { damping: 9, stiffness: 260, mass: 0.7 }),
      withTiming(1, { duration: 120 }),
      withDelay(300, withTiming(0.85, { duration: 180, easing: Easing.out(Easing.quad) })),
    );
    heartOpacity.value = withDelay(420, withTiming(0, { duration: 200 }));
  }, [heartOpacity, heartScale, reducedMotion]);

  const handlePress = useCallback(() => {
    // Suppress accidental tap right after releasing long-press 2x fast-forward
    if (isLongPressingRef.current || Date.now() - lastLongPressEndRef.current < 400) {
      return;
    }
    const now = Date.now();
    const isDouble = now - lastTapRef.current < 300;
    lastTapRef.current = now;
    if (isDouble) {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      if (!isCustomSelection && !item.is_local_drive) {
        if (!item.user_reactions?.includes('❤️')) {
          onReact(item, '❤️');
        }
        triggerHeartBurst();
      }
      hapticSuccess();
    } else {
      singleTapTimerRef.current = setTimeout(() => {
        setIsPlaying((prev) => {
          const next = !prev;
          const pl = playerRef.current;
          if (pl) {
            try {
              if (next) {
                activeStartRef.current = Date.now();
                pl.play();
              } else {
                if (activeStartRef.current > 0) {
                  totalWatchMsRef.current += Date.now() - activeStartRef.current;
                  activeStartRef.current = 0;
                }
                pl.pause();
              }
            } catch {}
          }
          return next;
        });
        flashControls();
      }, 300);
    }
  }, [item, onReact, flashControls, isCustomSelection, triggerHeartBurst]);

  const handleLongPress = useCallback(() => {
    if (singleTapTimerRef.current) {
      clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }
    isLongPressingRef.current = true;
    hapticLongPress();
    setShowControls(false);
    setSpeed(2.0);
    setShow2x(true);
    onSpeedModeChangeRef.current?.(item.reel_id, true);
  }, [item.reel_id]);

  const handlePressOut = useCallback(() => {
    if (isLongPressingRef.current) {
      isLongPressingRef.current = false;
      lastLongPressEndRef.current = Date.now();
    }
    setSpeed(baseSpeed);
    setShow2x(false);
    onSpeedModeChangeRef.current?.(item.reel_id, false);
  }, [item.reel_id, baseSpeed]);

  const handleProgress = useCallback((cur: number, dur: number) => {
    if (!isSeekingRef.current) {
      durationRef.current = dur;
      setCurrentTime(cur);
      setDuration(dur);
      setProgress(dur > 0 ? Math.min(1, Math.max(0, cur / dur)) : 0);

      // Loop detection: wrapped around from near end to start
      if (dur > 2.0 && lastCurTimeRef.current > dur * 0.75 && cur < dur * 0.25) {
        loopCountRef.current += 1;
      }
      lastCurTimeRef.current = cur;

      const curSession =
        isPlayingRef.current && activeStartRef.current > 0
          ? Date.now() - activeStartRef.current
          : 0;
      checkAndRecordWatchHistory((totalWatchMsRef.current + curSession) / 1000, dur);
    }
  }, [checkAndRecordWatchHistory]);

  const handleReady = useCallback(() => {
    readyOnceRef.current = true;
    setIsLoading(false);
    setHasPlaybackError(false);
  }, []);

  const handlePlaybackError = useCallback(() => {
    readyOnceRef.current = true;
    setIsLoading(false);
    setHasPlaybackError(true);
  }, []);

  const handleRetryPlayback = useCallback(() => {
    readyOnceRef.current = false;
    setHasPlaybackError(false);
    setIsLoading(true);
    setRetryToken((t) => t + 1);
  }, []);

  const toggleHeartLike = useCallback(() => {
    hapticLight();
    onReact(item, '❤️');
  }, [item, onReact]);

  const getSeekRatioFromX = useCallback((x: number) => {
    const pad = dockedSeekBar ? 12 : 0;
    const width = Math.max(1, seekBarWidthRef.current || 1);
    const trackWidth = Math.max(1, width - pad * 2);
    return Math.max(0, Math.min(1, (x - pad) / trackWidth));
  }, [dockedSeekBar]);

  const getActiveDuration = useCallback(() => {
    const p = playerRef.current;
    let playerDur = 0;
    try {
      playerDur = Number(p?.duration) || 0;
    } catch {}
    const dur = durationRef.current > 0 ? durationRef.current : playerDur;
    if (dur > 0 && durationRef.current <= 0) {
      durationRef.current = dur;
      setDuration(dur);
    }
    return dur;
  }, []);

  const didBeginSeekRef = useRef(false);
  const handleSeekBegin = useCallback((x: number) => {
    didBeginSeekRef.current = true;
    isSeekingRef.current = true;
    setIsSeeking(true);
    hapticLight();
    const p = playerRef.current;
    if (p) {
      try {
        wasPlayingBeforeSeekRef.current = Boolean(isPlayingRef.current || p.playing);
        p.pause();
      } catch {
        wasPlayingBeforeSeekRef.current = isPlayingRef.current;
      }
    } else {
      wasPlayingBeforeSeekRef.current = isPlayingRef.current;
    }
    const ratio = getSeekRatioFromX(x);
    seekProgressRef.current = ratio;
    setSeekProgress(ratio);
    const dur = getActiveDuration();
    if (p && dur > 0) {
      lastSeekWriteRef.current = Date.now();
      try { p.currentTime = ratio * dur; } catch {}
    }
  }, [getActiveDuration, getSeekRatioFromX]);

  const handleSeekUpdate = useCallback((x: number) => {
    if (!didBeginSeekRef.current) return;
    const ratio = getSeekRatioFromX(x);
    seekProgressRef.current = ratio;
    setSeekProgress(ratio);
    // Throttle native seek writes during drag so Android Media3/ExoPlayer
    // stays responsive; exact final position is always applied on finalize.
    const now = Date.now();
    if (now - lastSeekWriteRef.current < 120) return;
    lastSeekWriteRef.current = now;
    const p = playerRef.current;
    const dur = getActiveDuration();
    if (p && dur > 0) {
      try { p.currentTime = ratio * dur; } catch {}
    }
  }, [getActiveDuration, getSeekRatioFromX]);

  const handleSeekEnd = useCallback(() => {
    if (!didBeginSeekRef.current) return;
    didBeginSeekRef.current = false;
    const finalRatio = seekProgressRef.current;
    const p = playerRef.current;
    const dur = getActiveDuration();
    if (p && dur > 0) {
      try { p.currentTime = finalRatio * dur; } catch {}
    }
    isSeekingRef.current = false;
    setIsSeeking(false);
    setProgress(finalRatio);
    setCurrentTime(finalRatio * dur);
    lastCurTimeRef.current = finalRatio * dur;
    hapticSelection();
    if (wasPlayingBeforeSeekRef.current && p) {
      try { p.play(); } catch {}
    }
  }, [getActiveDuration]);

  const seekGesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .shouldCancelWhenOutside(false)
        .hitSlop({ top: 10, bottom: 4 })
        .onBegin((e) => {
          'worklet';
          runOnJS(handleSeekBegin)(e.x);
        })
        .onUpdate((e) => {
          'worklet';
          runOnJS(handleSeekUpdate)(e.x);
        })
        .onFinalize(() => {
          'worklet';
          runOnJS(handleSeekEnd)();
        }),
    [handleSeekBegin, handleSeekEnd, handleSeekUpdate],
  );

  const activeProgress = isSeeking ? seekProgress : progress;
  const displaySeekTime = isSeeking ? seekProgress * (duration || 0) : currentTime;
  const scrubberBottom = dockedSeekBar ? Math.max(insets.bottom, Spacing.two) + Spacing.two : 0;
  const lowerContentBottom = dockedSeekBar
    ? scrubberBottom + REEL_SEEK_DOCK_HEIGHT + Spacing.two
    : 20;
  const showFlushThumb = isSeeking || (!dockedSeekBar && !isPlaying && duration > 0);
  const flushTrackLift = !dockedSeekBar ? (isSeeking ? 6 : !isPlaying ? 4 : 0) : 0;

  const displayAuthorName = item.is_repost
    ? item.original_author?.display_name || item.original_author?.name || 'Original creator'
    : item.shared_by || 'Unknown';

  const repostAuthorName = item.reposted_by?.display_name || item.reposted_by?.name || item.shared_by || '';

  return (
    <View style={[styles.reel, { width: cardWidth, height: cardHeight }]}>
      {/* Full-bleed thumbnail placeholder until video is ready */}
      {(!isExpoVideoAvailable || !videoUrl || !isMounted || isLoading) && thumbUrl ? (
        <Image
          source={{ uri: thumbUrl }}
          style={StyleSheet.absoluteFill}
          contentFit={resolvedContentFit}
          transition={0}
          cachePolicy="memory-disk"
          onLoad={handleThumbLoad}
        />
      ) : null}

      {/* Video Player */}
      {isExpoVideoAvailable && videoUrl && isMounted && !hasPlaybackError ? (
        <ReelVideoPlayer
          key={`${item.reel_id}:${retryToken}`}
          uri={videoUrl}
          isActive={isActive}
          isPlaying={isPlaying && isActive}
          speed={speed}
          muted={muted}
          autoScroll={autoScroll}
          contentFit={resolvedContentFit}
          onPlaybackComplete={onPlaybackComplete}
          onProgress={handleProgress}
          onReady={handleReady}
          onError={handlePlaybackError}
          onVideoSize={handleVideoSize}
          playerRef={playerRef}
        />
      ) : null}

      {/* Top & bottom gradient scrims for readability over bright video */}
      <GradientScrim
        direction="top"
        height={showViewerTopBar ? insets.top + 84 : insets.top + 82}
        maxOpacity={0.58}
      />
      <GradientScrim direction="bottom" height={240} maxOpacity={0.82} />

      {/* Full transparent touch receiver overlay */}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={handlePress}
        onLongPress={handleLongPress}
        onPressOut={handlePressOut}
        delayLongPress={350}
      />

      {/* Full-screen modal top bar (used by Saved Reels viewer) */}
      {showViewerTopBar && !show2x && (
        <View style={[styles.viewerTopBar, { top: insets.top + Spacing.two }]} pointerEvents="box-none">
          <TouchableOpacity
            style={styles.viewerIconBtn}
            onPress={onCloseViewer}
            hitSlop={14}
            accessibilityRole="button"
            accessibilityLabel="Close viewer"
          >
            <AppIcon androidName="close" iosName="xmark" color={Colors.onMedia} size={20} />
          </TouchableOpacity>

          {segmentTitle ? (
            <View style={styles.viewerSegmentBadge}>
              <Text style={styles.viewerSegmentText}>{segmentTitle}</Text>
              {segmentIndexText ? (
                <Text style={styles.viewerIndexText}>{segmentIndexText}</Text>
              ) : null}
            </View>
          ) : null}

          <TouchableOpacity
            style={styles.viewerIconBtn}
            onPress={() => {
              hapticSelection();
              onToggleMute();
            }}
            hitSlop={14}
            accessibilityRole="button"
            accessibilityLabel={muted ? 'Unmute video' : 'Mute video'}
          >
            <AppIcon
              androidName={muted ? 'volume_off' : 'volume_up'}
              iosName={muted ? 'speaker.slash.fill' : 'speaker.wave.2.fill'}
              color={Colors.onMedia}
              size={19}
            />
          </TouchableOpacity>
        </View>
      )}

      {/* 2x speed indicator */}
      {show2x && (
        <View
          style={[
            styles.speedBadge,
            { bottom: dockedSeekBar ? scrubberBottom + Spacing.three : 12 },
          ]}
          pointerEvents="none"
        >
          <Text style={styles.speedText}>2x speed</Text>
        </View>
      )}

      {/* Play/Pause flash indicator */}
      {!show2x && showControls && (
        <View style={styles.playPauseBadge} pointerEvents="none">
          <AppIcon
            androidName={isPlaying ? 'pause' : 'play_arrow'}
            iosName={isPlaying ? 'pause.fill' : 'play.fill'}
            color="rgba(255,255,255,0.95)"
            size={42}
          />
        </View>
      )}

      {/* Double-tap heart burst (UI thread) */}
      {!show2x && (
        <Animated.View
          pointerEvents="none"
          style={[styles.heartOverlay, heartAnimStyle]}
        >
          <AppIcon androidName="favorite" iosName="heart.fill" color={Colors.heartPink} size={88} />
        </Animated.View>
      )}

      {/* Loading / mid-playback network buffering indicator */}
      {!show2x && isLoading && !hasPlaybackError && isActive && isMounted && (
        <View style={styles.loadingOverlay} pointerEvents="none">
          <ActivityIndicator color={Colors.onMedia} size="large" />
          {currentTime > 0.25 && (
            <Text style={{ color: Colors.onMedia, fontSize: TextScale.xs, fontWeight: '700', marginTop: Spacing.two }}>
              Buffering…
            </Text>
          )}
        </View>
      )}

      {/* Playback error recovery overlay */}
      {hasPlaybackError && isActive && (
        <View style={styles.errorOverlay}>
          <AppIcon
            androidName="error_outline"
            iosName="exclamationmark.triangle"
            color={Colors.onMedia}
            size={38}
          />
          <Text style={styles.errorOverlayText}>Couldn&apos;t play this video</Text>
          <TouchableOpacity
            style={styles.retryBtn}
            onPress={handleRetryPlayback}
            accessibilityRole="button"
            accessibilityLabel="Retry video playback"
          >
            <Text style={styles.retryText}>Retry</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Right Action Bar */}
      <View
        style={[
          styles.rightActions,
          { bottom: lowerContentBottom },
          show2x && styles.fastForwardHidden,
        ]}
        pointerEvents={show2x ? 'none' : 'box-none'}
        importantForAccessibility={show2x ? 'no-hide-descendants' : 'auto'}
      >
        {!isCustomSelection && !item.is_local_drive && (
          <TouchableOpacity
            style={styles.actionBtn}
            onPress={toggleHeartLike}
            onLongPress={() => {
              if (totalReactions > 0 && onShowReactors) {
                hapticLight();
                onShowReactors(item);
              }
            }}
            delayLongPress={350}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityState={{ selected: isLiked }}
            accessibilityLabel={isLiked ? `Unlike reel, ${totalReactions} likes` : 'Like reel'}
          >
            <View style={styles.actionIconWrap}>
              <AppIcon
                androidName={isLiked ? 'favorite' : 'favorite_border'}
                iosName={isLiked ? 'heart.fill' : 'heart'}
                color={isLiked ? Colors.heartPink : Colors.white}
                size={24}
              />
            </View>
            <Text style={styles.actionCount}>
              {totalReactions > 0 ? totalReactions : 'Like'}
            </Text>
          </TouchableOpacity>
        )}

        {!isCustomSelection && !item.is_local_drive && (
          <TouchableOpacity
            style={styles.actionBtn}
            onPress={() => {
              hapticLight();
              onOpenComments(item);
            }}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel={
              item.comment_count > 0 ? `Open ${item.comment_count} comments` : 'Add a comment'
            }
          >
            <View style={styles.actionIconWrap}>
              <AppIcon
                androidName="chat_bubble_outline"
                iosName="bubble.right.fill"
                color={Colors.onMedia}
                size={23}
              />
            </View>
            <Text style={styles.actionCount}>
              {item.comment_count > 0 ? item.comment_count : 'Comment'}
            </Text>
          </TouchableOpacity>
        )}

        {!item.is_local_drive &&
          (isLibrary || isCustomSelection ? (
            <TouchableOpacity
              style={styles.actionBtn}
              onPress={() => {
                hapticLight();
                onOpenShare?.(item);
              }}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel="Share reel"
            >
              <View style={styles.actionIconWrap}>
                <AppIcon
                  androidName="share"
                  iosName="square.and.arrow.up"
                  color={Colors.onMedia}
                  size={23}
                />
              </View>
              <Text style={styles.actionCount}>Share</Text>
            </TouchableOpacity>
          ) : (
            onOpenRepost && (
              <TouchableOpacity
                style={styles.actionBtn}
                onPress={() => {
                  hapticLight();
                  onOpenRepost(item);
                }}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(item.user_has_reposted) }}
                accessibilityLabel={item.user_has_reposted ? 'Remove repost' : 'Repost reel'}
              >
                <View style={styles.actionIconWrap}>
                  <AppIcon
                    androidName="repeat"
                    iosName="arrow.2.squarepath"
                    color={item.user_has_reposted ? Colors.accentCyan : Colors.white}
                    size={23}
                  />
                </View>
                <Text style={styles.actionCount}>
                  {(item.repost_count || 0) > 0 ? item.repost_count : 'Repost'}
                </Text>
              </TouchableOpacity>
            )
          ))}

        {!isCustomSelection && !item.is_local_drive && (
          <TouchableOpacity
            style={styles.actionBtn}
            onPress={() => onToggleSave(item)}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityState={{ selected: Boolean(item.is_saved) }}
            accessibilityLabel={item.is_saved ? 'Remove from saved reels' : 'Save reel'}
          >
            <View style={styles.actionIconWrap}>
              <AppIcon
                androidName={item.is_saved ? 'bookmark' : 'bookmark_border'}
                iosName={item.is_saved ? 'bookmark.fill' : 'bookmark'}
                color={item.is_saved ? Colors.accentAmber : Colors.white}
                size={23}
              />
            </View>
            <Text style={styles.actionCount}>
              {item.is_saved ? 'Saved' : 'Save'}
            </Text>
          </TouchableOpacity>
        )}

        {isCustomSelection && (
          <TouchableOpacity
            style={styles.actionBtn}
            onPress={() => {
              hapticLight();
              if (onSaveToDeviceDirect) onSaveToDeviceDirect(item);
              else onOpenSettings(item);
            }}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel="Save video to device gallery"
          >
            <View style={styles.actionIconWrap}>
              <AppIcon
                androidName="file_download"
                iosName="arrow.down.to.line"
                color={Colors.onMedia}
                size={23}
              />
            </View>
            <Text style={styles.actionCount}>Save</Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={styles.actionBtn}
          onPress={() => {
            hapticLight();
            onOpenSettings(item);
          }}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityLabel="More reel options"
        >
          <View style={styles.actionIconWrap}>
            <AppIcon
              androidName="more_vert"
              iosName="ellipsis"
              color={Colors.onMedia}
              size={22}
            />
          </View>
          <Text style={styles.actionCount}>More</Text>
        </TouchableOpacity>

        {Boolean(isHistorySegment && onRemoveFromHistory) && (
          <TouchableOpacity
            style={styles.actionBtn}
            onPress={() => {
              hapticLight();
              onRemoveFromHistory?.(item);
            }}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel="Remove from watch history"
          >
            <View style={[styles.actionIconWrap, styles.removeIconWrap]}>
              <AppIcon
                androidName="delete_outline"
                iosName="trash"
                color={Colors.error}
                size={22}
              />
            </View>
            <Text style={[styles.actionCount, styles.removeLabel]}>Remove</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Author & Caption Info (Bottom Left) */}
      <View
        style={[
          styles.authorInfo,
          { bottom: lowerContentBottom },
          show2x && styles.fastForwardHidden,
        ]}
        pointerEvents={show2x ? 'none' : 'box-none'}
        importantForAccessibility={show2x ? 'no-hide-descendants' : 'auto'}
      >
        {item.is_repost && (
          <TouchableOpacity
            style={styles.repostBadge}
            activeOpacity={onOpenAuthorFilter ? 0.8 : 1}
            disabled={!onOpenAuthorFilter}
            accessibilityRole={onOpenAuthorFilter ? 'button' : 'text'}
            accessibilityLabel={`Reposted by ${repostAuthorName}`}
            onPress={() => {
              const repId = item.reposted_by?.device_id || item.shared_by_device_id;
              if (repId && onOpenAuthorFilter) {
                hapticLight();
                onOpenAuthorFilter(repId, repostAuthorName);
              }
            }}
          >
            <AppIcon androidName="repeat" iosName="arrow.2.squarepath" color={Colors.onMedia} size={13} />
            <Text style={styles.repostBadgeText} numberOfLines={1}>
              Reposted by {repostAuthorName}
            </Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={styles.authorRow}
          activeOpacity={onOpenAuthorFilter ? 0.8 : 1}
          disabled={!onOpenAuthorFilter}
          accessibilityRole={onOpenAuthorFilter ? 'button' : 'text'}
          accessibilityLabel={
            onOpenAuthorFilter ? `View reels from ${displayAuthorName}` : displayAuthorName
          }
          onPress={() => {
            const authorId =
              item.original_author?.device_id || item.shared_by_device_id || item.source_key;
            if (authorId && onOpenAuthorFilter) {
              hapticLight();
              onOpenAuthorFilter(authorId, displayAuthorName);
            }
          }}
        >
          <View style={styles.avatar}>
            {initial ? (
              <Text style={styles.avatarInitial}>{initial}</Text>
            ) : (
              <AppIcon androidName="person" iosName="person.fill" color={Colors.onMedia} size={14} />
            )}
          </View>
          <Text style={styles.authorName} numberOfLines={1}>
            {displayAuthorName}
          </Text>
        </TouchableOpacity>

        {!!item.caption && (
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => setCaptionExpanded((v) => !v)}
            accessibilityRole="button"
            accessibilityLabel={captionExpanded ? 'Collapse caption' : 'Expand caption'}
          >
            <Text style={styles.caption} numberOfLines={captionExpanded ? undefined : 3}>
              {item.caption}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Draggable Progress / Seek Bar */}
      <GestureDetector gesture={seekGesture}>
      <View
        style={[
          dockedSeekBar ? styles.progressDock : styles.progressWrap,
          dockedSeekBar ? { bottom: scrubberBottom } : { paddingBottom: flushTrackLift },
          show2x && styles.fastForwardHidden,
        ]}
        pointerEvents={show2x ? 'none' : 'auto'}
        importantForAccessibility={show2x ? 'no-hide-descendants' : 'auto'}
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          if (w > 0) seekBarWidthRef.current = w;
        }}
      >
        {isSeeking && (
          <View
            style={[
              styles.seekTimeBubble,
              { bottom: dockedSeekBar ? REEL_SEEK_DOCK_HEIGHT - Spacing.two : 28 },
            ]}
            pointerEvents="none"
          >
            <Text style={styles.seekTimeText}>
              {formatReelTime(displaySeekTime)} / {formatReelTime(duration)}
            </Text>
          </View>
        )}

        <View
          style={[
            reelProgressStyles.track,
            !dockedSeekBar && styles.flushTrack,
            isSeeking && (dockedSeekBar ? reelProgressStyles.trackActive : styles.flushTrackActive),
          ]}
        >
          <View
            style={[
              reelProgressStyles.fill,
              !dockedSeekBar && styles.flushFill,
              isSeeking && (dockedSeekBar ? reelProgressStyles.fillActive : styles.flushFillActive),
              { width: `${Math.min(100, Math.max(0, activeProgress * 100))}%` },
            ]}
          />
          {(dockedSeekBar ? (duration > 0 || isSeeking) : showFlushThumb) && (
            <View
              style={[
                reelProgressStyles.thumb,
                !dockedSeekBar && styles.flushThumb,
                isSeeking && reelProgressStyles.thumbActive,
                { left: `${Math.min(100, Math.max(0, activeProgress * 100))}%` },
              ]}
            />
          )}
        </View>
      </View>
      </GestureDetector>
    </View>
  );
}

export const ReelCard = React.memo(ReelCardBase) as <T extends ReelCardItem>(
  props: ReelCardProps<T>,
) => React.ReactElement;

const styles = StyleSheet.create({
  reel: {
    backgroundColor: Colors.mediaBg,
    overflow: 'hidden',
    justifyContent: 'center',
    alignItems: 'center',
  },
  fastForwardHidden: {
    opacity: 0,
  },
  viewerTopBar: {
    position: 'absolute',
    left: Spacing.four,
    right: Spacing.four,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    zIndex: 45,
    elevation: 45,
  },
  viewerIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  viewerSegmentBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  viewerSegmentText: {
    color: Colors.onMedia,
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  viewerIndexText: {
    color: 'rgba(255, 255, 255, 0.6)',
    fontSize: 11,
    fontWeight: '600',
  },
  progressWrap: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 34,
    paddingHorizontal: 0,
    paddingBottom: 0,
    justifyContent: 'flex-end',
    zIndex: 45,
    elevation: 45,
  },
  flushTrack: {
    height: 2.5,
    borderRadius: 0,
    backgroundColor: 'rgba(255, 255, 255, 0.24)',
  },
  flushTrackActive: {
    height: 4.5,
    borderRadius: 0,
    backgroundColor: 'rgba(255, 255, 255, 0.38)',
  },
  flushFill: {
    borderRadius: 0,
    backgroundColor: 'rgba(255, 255, 255, 0.92)',
  },
  flushFillActive: {
    borderRadius: 0,
    backgroundColor: Colors.white,
  },
  flushThumb: {
    width: 10,
    height: 10,
    borderRadius: 5,
    marginTop: -5,
    marginLeft: -5,
  },
  progressDock: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: REEL_SEEK_DOCK_HEIGHT,
    paddingHorizontal: 12,
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.28)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255, 255, 255, 0.18)',
    zIndex: 45,
    elevation: 45,
  },
  seekTimeBubble: {
    position: 'absolute',
    alignSelf: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.8)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
    shadowColor: Colors.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.5,
    shadowRadius: 4,
    elevation: 5,
    zIndex: 35,
  },
  seekTimeText: {
    color: Colors.onMedia,
    fontSize: TextScale.xs,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  speedBadge: {
    position: 'absolute',
    alignSelf: 'center',
    zIndex: 16,
  },
  speedText: {
    color: 'rgba(255,255,255,0.92)',
    fontSize: TextScale.sm,
    fontWeight: '500',
    letterSpacing: 0.2,
    textShadowColor: 'rgba(0,0,0,0.75)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  playPauseBadge: {
    position: 'absolute',
    alignSelf: 'center',
    top: '50%',
    marginTop: -32,
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 12,
  },
  heartOverlay: {
    position: 'absolute',
    alignSelf: 'center',
    top: '50%',
    marginTop: -44,
    zIndex: 14,
    shadowColor: Colors.heartPink,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.8,
    shadowRadius: 16,
    elevation: 10,
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'transparent',
    zIndex: 11,
  },
  errorOverlay: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    alignItems: 'center',
    gap: Spacing.two,
    backgroundColor: 'rgba(0,0,0,0.55)',
    zIndex: 15,
  },
  errorOverlayText: {
    color: Colors.onMedia,
    fontSize: TextScale.sm,
    fontWeight: '700',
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
  rightActions: {
    position: 'absolute',
    right: Spacing.three,
    alignItems: 'center',
    gap: 10,
    zIndex: 40,
    elevation: 40,
  },
  actionBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  actionIconWrap: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: Colors.black,
    shadowOffset: { width: 0, height: 1.5 },
    shadowOpacity: 0.8,
    shadowRadius: 3,
    elevation: 4,
  },
  removeIconWrap: {
    backgroundColor: 'rgba(239, 68, 68, 0.25)',
  },
  removeLabel: {
    color: Colors.error,
  },
  actionCount: {
    color: Colors.onMedia,
    fontSize: 11,
    fontWeight: '700',
    textShadowColor: 'rgba(0, 0, 0, 0.9)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  authorInfo: {
    position: 'absolute',
    left: Spacing.four,
    right: 80,
    zIndex: 12,
  },
  repostBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 3,
    borderRadius: Radius.full,
    alignSelf: 'flex-start',
    marginBottom: 6,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  repostBadgeText: {
    color: Colors.onMedia,
    fontSize: TextScale.xs,
    fontWeight: '700',
    textShadowColor: 'rgba(0, 0, 0, 0.8)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  authorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    marginBottom: 6,
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: Colors.white,
    shadowColor: Colors.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.5,
    shadowRadius: 3,
  },
  avatarInitial: {
    color: Colors.onMedia,
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
  authorName: {
    color: Colors.onMedia,
    fontSize: TextScale.sm,
    fontWeight: '800',
    flex: 1,
    textShadowColor: 'rgba(0, 0, 0, 0.9)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  caption: {
    color: 'rgba(255, 255, 255, 0.95)',
    fontSize: TextScale.sm,
    lineHeight: 18,
    fontWeight: '500',
    textShadowColor: 'rgba(0, 0, 0, 0.9)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
});
