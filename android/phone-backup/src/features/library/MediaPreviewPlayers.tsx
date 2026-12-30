import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Linking,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { AppColors, Colors, Radius, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { formatCaptureDateTime } from '@/utils/dateFormat';
import { hapticLight } from '@/utils/haptics';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

type ExpoVideoModule = typeof import('expo-video');
type VideoSource = import('expo-video').VideoSource;
type ExpoAudioModule = typeof import('expo-audio');

let expoVideoModule: ExpoVideoModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional native module
  expoVideoModule = require('expo-video') as ExpoVideoModule;
} catch {
  console.warn('[Media] ExpoVideo is unavailable; using the external-player fallback.');
}

let expoAudioModule: ExpoAudioModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional native module
  expoAudioModule = require('expo-audio') as ExpoAudioModule;
} catch {
  console.warn('[Media] ExpoAudio is unavailable; using the external-player fallback.');
}

function safeMediaCall(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.warn('[Media] Player control failed:', err);
  }
}

function formatMediaTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function formatMediaDate(ts: number | undefined): string {
  if (!ts) return '—';
  return formatCaptureDateTime(ts) || '—';
}

// ── MetaRow ──────────────────────────────────────────────────────────────────
export function MetaRow({ label, value, colors, last }: { label: string; value: string; colors: AppColors; last?: boolean }) {
  return (
    <View style={[pvStyles.metaRow, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.surfaceBorder }]}>
      <Text style={[pvStyles.metaLabel, { color: colors.textSecondary }]}>{label}</Text>
      <Text style={[pvStyles.metaValue, { color: colors.text }]}>{value}</Text>
    </View>
  );
}

// ── Video Preview Player ──────────────────────────────────────────────────────
type VideoPreviewPlayerProps = {
  previewUri: string;
  originalUri: string;
  fileSize: number;
  isActive?: boolean;
  swipePanHandlers?: Record<string, any>;
  onSeekingChange?: (seeking: boolean) => void;
};

export function VideoPreviewPlayer(props: VideoPreviewPlayerProps) {
  if (!expoVideoModule) {
    return <ExternalMediaPlayer uri={props.previewUri || props.originalUri} mediaType="video" />;
  }
  return <NativeVideoPreviewPlayer {...props} videoModule={expoVideoModule} />;
}

const FULLSCREEN_OPTIONS = { enable: true } as const;

function NativeVideoPreviewPlayer({
  previewUri,
  originalUri,
  fileSize: _fileSize,
  isActive = true,
  swipePanHandlers,
  onSeekingChange,
  videoModule,
}: VideoPreviewPlayerProps & { videoModule: ExpoVideoModule }) {
  const videoViewRef = useRef<InstanceType<ExpoVideoModule['VideoView']> | null>(null);

  const enterFullscreen = useCallback(() => {
    hapticLight();
    safeMediaCall(() => { videoViewRef.current?.enterFullscreen(); });
  }, []);

  useEffect(() => {
    return () => {
      onSeekingChange?.(false);
    };
  }, [onSeekingChange]);

  const isLocal = Boolean(previewUri && (previewUri.startsWith('file://') || previewUri.startsWith('content://')));

  const source = useMemo<VideoSource>(() => ({
    uri: previewUri,
    useCaching: !isLocal,
    contentType: isLocal ? undefined : 'progressive',
  }), [previewUri, isLocal]);

  const [player, setPlayer] = useState<import('expo-video').VideoPlayer | null>(null);
  const [status, setStatus] = useState<string>('idle');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const releaseTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    let alive = true;
    let instance: import('expo-video').VideoPlayer | null = null;
    try {
      instance = videoModule.createVideoPlayer(source);
      instance.loop = true;
      // High-performance streaming configuration for low-latency, zero-pulse playback over LAN.
      instance.bufferOptions = {
        preferredForwardBufferDuration: 15,
        minBufferForPlayback: 1.0,
        prioritizeTimeOverSizeThreshold: true,
      };
    } catch {
      if (instance) {
        try { instance.release(); } catch {}
      }
      if (alive) {
        initialLoadDoneRef.current = true;
        setShowBuffering(false);
      }
      return;
    }

    const active = instance;
    const statusSub = (active as any)?.addListener?.('statusChange', (p: { status?: string }) => {
      if (alive && p?.status) setStatus(p.status);
    });
    const playingSub = (active as any)?.addListener?.('playingChange', (p: { isPlaying?: boolean }) => {
      if (alive && typeof p?.isPlaying === 'boolean') setIsPlaying(p.isPlaying);
    });
    const mutedSub = (active as any)?.addListener?.('mutedChange', (p: { muted?: boolean }) => {
      if (alive && typeof p?.muted === 'boolean') setIsMuted(p.muted);
    });

    setPlayer(active);
    safeMediaCall(() => {
      setStatus(active.status ?? 'idle');
      setIsPlaying(Boolean(active.playing));
      setIsMuted(Boolean(active.muted));
    });

    return () => {
      alive = false;
      try { statusSub?.remove?.(); } catch {}
      try { playingSub?.remove?.(); } catch {}
      try { mutedSub?.remove?.(); } catch {}
      safeMediaCall(() => {
        active.muted = true;
        active.pause();
      });
      const timer = setTimeout(() => {
        try { active.release(); } catch {}
      }, 450);
      releaseTimersRef.current.push(timer);
    };
  }, [source, videoModule]);

  useEffect(() => () => {
    releaseTimersRef.current = [];
  }, []);
  const initialLoadDoneRef = useRef(false);
  const isUpgradingRef = useRef(false);
  const previewFallbackAttemptedRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const [showBuffering, setShowBuffering] = useState(true);

  const prevPreviewUriRef = useRef(previewUri);
  useEffect(() => {
    if (prevPreviewUriRef.current === previewUri) return;
    prevPreviewUriRef.current = previewUri;
    initialLoadDoneRef.current = false;
    isUpgradingRef.current = false;
    previewFallbackAttemptedRef.current = false;
    pendingSeekRef.current = null;
    setShowBuffering(true);
  }, [previewUri]);

  // Keep a ref so the statusChange effect always reads the latest isActive
  // without needing isActive in its deps (adding it would restart the effect
  // on every gallery swipe and re-trigger the play path at the wrong time).
  const isActiveRef = useRef(isActive);
  useEffect(() => { isActiveRef.current = isActive; }, [isActive]);

  // Only show buffering on the first load for this source.
  // Re-buffers and silent quality upgrades must not flash the overlay.
  // Also, defer the initial play() call until readyToPlay so the native
  // decoder never starts rendering before the buffer gate is satisfied —
  // that race is what causes the one-second play-then-stall splash.
  useEffect(() => {
    if (!player) return;
    if (status === 'readyToPlay') {
      if (pendingSeekRef.current != null) {
        const seekTo = pendingSeekRef.current;
        pendingSeekRef.current = null;
        safeMediaCall(() => { player.currentTime = seekTo; });
      }
      if (!isUpgradingRef.current) {
        initialLoadDoneRef.current = true;
        setShowBuffering(false);
        // Honour the isActive intent now that the buffer gate is satisfied.
        // Use the ref — NOT the closure-captured isActive prop — so we see
        // the current value even if the gallery was scrolled while loading.
        if (isActiveRef.current) {
          safeMediaCall(() => player.play());
        }
      }
      return;
    }
    if (status === 'error') {
      if (
        !previewFallbackAttemptedRef.current
        && previewUri !== originalUri
      ) {
        previewFallbackAttemptedRef.current = true;
        isUpgradingRef.current = true;
        const isOrigLocal = Boolean(originalUri && (originalUri.startsWith('file://') || originalUri.startsWith('content://')));
        void player.replaceAsync({
          uri: originalUri,
          useCaching: !isOrigLocal,
          contentType: isOrigLocal ? undefined : 'progressive',
        }).catch(() => {
          initialLoadDoneRef.current = true;
          setShowBuffering(false);
        }).finally(() => {
          isUpgradingRef.current = false;
        });
        return;
      }
      // Unrecoverable error: hide the spinner.
      initialLoadDoneRef.current = true;
      setShowBuffering(false);
      return;
    }
    // Any non-ready, non-error status (loading, buffering):
    // show the overlay only on the very first load, not on rebuffer mid-play.
    if (!initialLoadDoneRef.current) {
      setShowBuffering(true);
    }
  }, [status, previewUri, originalUri, player]);

  const insets = useSafeAreaInsets();
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  // Seeking state — while the user drags the bar we freeze the position display
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekProgress, setSeekProgress] = useState(0);
  // Ref mirror of seekProgress so onPanResponderRelease can read it without stale closures
  const seekProgressRef = useRef(0);
  // Layout width of the seekbar track, measured on layout
  const seekBarWidthRef = useRef(1);
  const wasPlayingBeforeSeekRef = useRef(false);
  const didBeginSeekRef = useRef(false);

  useEffect(() => {
    if (!player || isSeeking || !isPlaying || !isActive) return;
    const interval = setInterval(() => {
      safeMediaCall(() => {
        const nextPos = player.currentTime || 0;
        const nextDur = player.duration || 0;
        setPositionSec((prev) => (Math.abs(prev - nextPos) > 0.05 ? nextPos : prev));
        setDurationSec((prev) => (Math.abs(prev - nextDur) > 0.05 ? nextDur : prev));
      });
    }, 250);
    return () => clearInterval(interval);
  }, [player, isPlaying, isSeeking, isActive]);

  const togglePlay = useCallback(() => {
    if (!player) return;
    hapticLight();
    safeMediaCall(() => {
      if (player.playing) {
        player.pause();
      } else {
        player.play();
      }
    });
  }, [player]);

  const toggleMute = useCallback(() => {
    if (!player) return;
    hapticLight();
    safeMediaCall(() => {
      player.muted = !player.muted;
    });
  }, [player]);

  const skipBackward = useCallback(() => {
    if (!player) return;
    hapticLight();
    safeMediaCall(() => {
      const next = Math.max(0, (player.currentTime || 0) - 10);
      player.currentTime = next;
      setPositionSec(next);
    });
  }, [player]);

  const skipForward = useCallback(() => {
    if (!player) return;
    hapticLight();
    safeMediaCall(() => {
      const dur = player.duration || 0;
      if (dur <= 0) return;
      const next = Math.min(dur, (player.currentTime || 0) + 10);
      player.currentTime = next;
      setPositionSec(next);
    });
  }, [player]);

  const handleSeekBegin = useCallback((x: number) => {
    didBeginSeekRef.current = true;
    onSeekingChange?.(true);
    let wasPlaying = false;
    if (player) {
      safeMediaCall(() => {
        wasPlaying = Boolean(player.playing);
        player.pause();
      });
    }
    wasPlayingBeforeSeekRef.current = wasPlaying;
    setIsSeeking(true);
    const width = Math.max(1, seekBarWidthRef.current);
    const ratio = Math.max(0, Math.min(1, x / width));
    seekProgressRef.current = ratio;
    setSeekProgress(ratio);
  }, [onSeekingChange, player]);

  const handleSeekUpdate = useCallback((x: number) => {
    if (!didBeginSeekRef.current) return;
    const width = Math.max(1, seekBarWidthRef.current);
    const ratio = Math.max(0, Math.min(1, x / width));
    seekProgressRef.current = ratio;
    setSeekProgress(ratio);
  }, []);

  const handleSeekEnd = useCallback(() => {
    if (!didBeginSeekRef.current) return;
    didBeginSeekRef.current = false;
    const finalRatio = seekProgressRef.current;
    if (player) {
      let dur = 0;
      safeMediaCall(() => { dur = Number(player.duration || 0); });
      if (dur > 0) {
        const newTime = finalRatio * dur;
        safeMediaCall(() => { player.currentTime = newTime; });
        setPositionSec(newTime);
      }
    }
    setIsSeeking(false);
    onSeekingChange?.(false);
    if (wasPlayingBeforeSeekRef.current && player) {
      safeMediaCall(() => player.play());
    }
  }, [onSeekingChange, player]);

  const seekGesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .shouldCancelWhenOutside(false)
        .hitSlop({ top: 8, bottom: 4 })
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

  useEffect(() => {
    if (!player) return;
    if (isActive) {
      if (initialLoadDoneRef.current) {
        safeMediaCall(() => player.play());
      }
      // else: the statusChange effect will call play() once readyToPlay fires.
    } else {
      // Always pause when deactivated — even while buffering or upgrading.
      // This guarantees the video never plays in the background after the user
      // swipes to another file.
      safeMediaCall(() => player.pause());
    }
  }, [isActive, player]);

  // Displayed position/progress: while dragging show the seek thumb position
  const displayProgress = isSeeking ? seekProgress : (durationSec > 0 ? positionSec / durationSec : 0);
  // While seeking, use the freshest duration (player.duration falls back if state hasn't ticked yet)
  let playerDuration = 0;
  if (player && durationSec <= 0) {
    safeMediaCall(() => { playerDuration = Number(player.duration || 0); });
  }
  const liveDuration = durationSec > 0 ? durationSec : playerDuration;
  const displayPosition = isSeeking ? seekProgress * liveDuration : positionSec;
  const remaining = Math.max(0, liveDuration - displayPosition);

  return (
    <View style={pvStyles.videoContainer} collapsable={false}>
      {player ? (
        <videoModule.VideoView
          ref={videoViewRef}
          player={player}
          style={pvStyles.videoFull}
          contentFit="contain"
          nativeControls={false}
          surfaceType="textureView"
          fullscreenOptions={FULLSCREEN_OPTIONS}
        />
      ) : null}
      {showBuffering && isActive && (
        <View style={pvStyles.imgLoadingOverlay} pointerEvents="none">
          <ActivityIndicator size="large" color={Colors.onMedia} />
          <Text style={pvStyles.videoLoadingText}>Buffering video…</Text>
        </View>
      )}

      {/* Transparent swipe-gesture catcher — sits above the native VideoView
          (which otherwise swallows touches before RN's JS responder system
          on the ancestor contentArea ever sees them) and below the controls
          panel, so swipe-to-change-file works anywhere on the video, while
          the controls panel (rendered after it, on top) keeps first claim
          over its own bounds for seeking/buttons. */}
      {swipePanHandlers && (
        <View style={StyleSheet.absoluteFill} {...swipePanHandlers} />
      )}

      {/* ── Full video controls panel ── */}
      <View
        style={[pvStyles.videoControlsPanel, { bottom: insets.bottom + Spacing.two }]}
        pointerEvents="box-none"
      >
        {/* Seekbar row */}
        <View style={pvStyles.videoSeekRow} pointerEvents="box-none">
          <Text style={pvStyles.videoTimeLabel}>{formatMediaTime(displayPosition)}</Text>
          {/* Seekbar track — touchable for tap+drag seeking */}
          <GestureDetector gesture={seekGesture}>
          <View
            style={pvStyles.videoSeekTrackWrap}
            onLayout={e => { seekBarWidthRef.current = e.nativeEvent.layout.width || 1; }}
          >
            {/* Background track */}
            <View style={pvStyles.videoSeekTrackBg} />
            {/* Filled portion */}
            <View
              style={[pvStyles.videoSeekTrackFill, { width: `${Math.min(displayProgress * 100, 100)}%` }]}
            />
            {/* Thumb */}
            <View
              style={[
                pvStyles.videoSeekThumb,
                { left: `${Math.min(displayProgress * 100, 100)}%` },
                isSeeking && pvStyles.videoSeekThumbActive,
              ]}
            />
          </View>
          </GestureDetector>
          <Text style={pvStyles.videoTimeLabel}>-{formatMediaTime(remaining)}</Text>
        </View>

        {/* Buttons row */}
        <View style={pvStyles.videoButtonRow} pointerEvents="box-none">
          {/* Mute / Volume */}
          <TouchableOpacity
            onPress={toggleMute}
            style={pvStyles.videoCtrlBtn}
            activeOpacity={0.7}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={isMuted ? 'Unmute' : 'Mute'}
          >
            <AppIcon
              androidName={isMuted ? 'volume_off' : 'volume_up'}
              iosName={isMuted ? 'speaker.slash.fill' : 'speaker.wave.2.fill'}
              color={Colors.onMedia}
              size={20}
            />
          </TouchableOpacity>

          {/* −10 s rewind */}
          <TouchableOpacity
            onPress={skipBackward}
            style={pvStyles.videoCtrlBtn}
            activeOpacity={0.7}
            hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel="Rewind 10 seconds"
          >
            <AppIcon
              androidName="replay_10"
              iosName="gobackward.10"
              color={Colors.onMedia}
              size={22}
              fallback="↺"
            />
          </TouchableOpacity>

          {/* Play / Pause (centre, larger) */}
          <TouchableOpacity
            onPress={togglePlay}
            style={pvStyles.videoPlayBtnLarge}
            activeOpacity={0.7}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
          >
            <AppIcon
              androidName={isPlaying ? 'pause' : 'play_arrow'}
              iosName={isPlaying ? 'pause.fill' : 'play.fill'}
              color={Colors.onMedia}
              size={26}
            />
          </TouchableOpacity>

          {/* +10 s forward */}
          <TouchableOpacity
            onPress={skipForward}
            style={pvStyles.videoCtrlBtn}
            activeOpacity={0.7}
            hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel="Skip forward 10 seconds"
          >
            <AppIcon
              androidName="forward_10"
              iosName="goforward.10"
              color={Colors.onMedia}
              size={22}
              fallback="↻"
            />
          </TouchableOpacity>

          {/* Duration / total time */}
          <View style={pvStyles.videoCtrlBtn}>
            <Text style={pvStyles.videoDurationText}>{formatMediaTime(durationSec)}</Text>
          </View>

          <TouchableOpacity
            onPress={enterFullscreen}
            style={pvStyles.videoCtrlBtn}
            activeOpacity={0.7}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel="Play fullscreen"
          >
            <AppIcon androidName="fullscreen" iosName="arrow.up.left.and.arrow.down.right" color={Colors.onMedia} size={20} />
          </TouchableOpacity>

        </View>
      </View>
    </View>
  );
}

export function VideoPreviewPreloader({ uri }: { uri: string }) {
  if (!expoVideoModule || !uri) return null;
  return <NativeVideoPreviewPreloader uri={uri} videoModule={expoVideoModule} />;
}

function NativeVideoPreviewPreloader({ uri, videoModule }: { uri: string; videoModule: ExpoVideoModule }) {
  const source = useMemo<VideoSource | null>(() => (
    { uri, useCaching: true, contentType: 'progressive' }
  ), [uri]);

  videoModule.useVideoPlayer(source, player => {
    player.loop = true;
    player.bufferOptions = {
      preferredForwardBufferDuration: 6,
      minBufferForPlayback: 0.25,
      prioritizeTimeOverSizeThreshold: true,
    };
  });

  return null;
}

export function ExternalMediaPlayer({ uri, mediaType }: { uri: string; mediaType: 'video' | 'audio' }) {
  const [opening, setOpening] = useState(false);

  const openExternalPlayer = useCallback(async () => {
    if (!uri || opening) return;
    setOpening(true);
    try {
      await Linking.openURL(uri);
    } catch {
      Alert.alert(
        `Unable to open ${mediaType}`,
        'No installed app could open this media file. Install or update a media player, then try again.',
      );
    } finally {
      setOpening(false);
    }
  }, [mediaType, opening, uri]);

  return (
    <View style={pvStyles.externalMediaPlayer}>
      <View style={pvStyles.externalMediaIcon}>
        <AppIcon
          androidName={mediaType === 'video' ? 'videocam' : 'music_note'}
          iosName={mediaType === 'video' ? 'video' : 'music.note'}
          color={Colors.onMedia}
          size={46}
        />
      </View>
      <Text style={pvStyles.externalMediaTitle}>Open {mediaType} player</Text>
      <Text style={pvStyles.externalMediaBody}>
        Playback will continue in an installed media app.
      </Text>
      <TouchableOpacity
        style={pvStyles.externalMediaButton}
        onPress={openExternalPlayer}
        disabled={!uri || opening}
        activeOpacity={0.8}
      >
        {opening ? (
          <ActivityIndicator size="small" color={Colors.onMedia} />
        ) : (
          <AppIcon androidName="open_in_new" iosName="arrow.up.forward.app" color={Colors.onMedia} size={18} />
        )}
        <Text style={pvStyles.externalMediaButtonText}>{opening ? 'Opening…' : `Open ${mediaType}`}</Text>
      </TouchableOpacity>
    </View>
  );
}

// ── Audio Player ─────────────────────────────────────────────────────────────
export function AudioPlayer({
  uri,
  colors,
  fileName,
  isActive = true,
}: {
  uri: string;
  colors: AppColors;
  fileName: string;
  isActive?: boolean;
}) {
  if (!expoAudioModule) {
    return <ExternalMediaPlayer uri={uri} mediaType="audio" />;
  }
  return (
    <NativeAudioPlayer
      uri={uri}
      colors={colors}
      fileName={fileName}
      isActive={isActive}
      audioModule={expoAudioModule}
    />
  );
}

function NativeAudioPlayer({
  uri,
  colors,
  fileName,
  isActive = true,
  audioModule,
}: {
  uri: string;
  colors: AppColors;
  fileName: string;
  isActive?: boolean;
  audioModule: ExpoAudioModule;
}) {
  // useAudioPlayer already releases via useReleasingSharedObject on unmount.
  // Calling player.remove() here double-frees the native object and crashes
  // the app when closing or swiping away from audio — same class of bug as the
  // old video pause-on-unmount teardown.
  const player = audioModule.useAudioPlayer(uri);
  const status = audioModule.useAudioPlayerStatus(player);

  useEffect(() => {
    if (!isActive) {
      safeMediaCall(() => player.pause());
    }
  }, [isActive, player]);

  const togglePlay = () => {
    if (status.playing) {
      safeMediaCall(() => player.pause());
    } else {
      safeMediaCall(() => player.play());
    }
  };

  const positionSec = status.currentTime ?? 0;
  const durationSec = status.duration ?? 0;
  const progress = durationSec > 0 ? positionSec / durationSec : 0;

  return (
    <View style={pvStyles.audioPlayer} pointerEvents="box-none">
      <View style={[pvStyles.audioIconWrap, { backgroundColor: colors.primarySoft }]} pointerEvents="none">
        <AppIcon androidName="music_note" iosName="music.note" color={colors.primary} size={52} />
      </View>
      <Text style={pvStyles.audioFileName} numberOfLines={2} pointerEvents="none">{fileName}</Text>

      <View style={pvStyles.audioProgressBg} pointerEvents="none">
        <View style={[pvStyles.audioProgressFill, { width: `${progress * 100}%`, backgroundColor: colors.primary }]} />
      </View>
      <View style={pvStyles.audioTimings} pointerEvents="none">
        <Text style={pvStyles.audioTime}>{formatMediaTime(positionSec)}</Text>
        <Text style={pvStyles.audioTime}>{formatMediaTime(durationSec)}</Text>
      </View>

      <TouchableOpacity
        onPress={togglePlay}
        hitSlop={10}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={status.playing ? 'Pause audio' : 'Play audio'}
        style={[pvStyles.audioPlayBtn, { backgroundColor: colors.primary }]}
      >
        <AppIcon
          androidName={status.playing ? 'pause' : 'play_arrow'}
          iosName={status.playing ? 'pause.fill' : 'play.fill'}
          color={Colors.onMedia}
          size={28}
        />
      </TouchableOpacity>
    </View>
  );
}


export const pvStyles = StyleSheet.create({
  root: { flex: 1, position: 'relative' },
  topBar: {
    position: 'absolute', top: 0, left: 0, right: 0,
    flexDirection: 'row', alignItems: 'center', gap: Spacing.two,
    paddingHorizontal: Spacing.four, paddingBottom: Spacing.three, zIndex: 10,
  },
  topBarCenter: { flex: 1, alignItems: 'center' },
  topBarTitle: {
    color: Colors.onMedia, fontSize: TextScale.sm, fontWeight: '600',
    textAlign: 'center',
  },
  topBarCounter: {
    color: 'rgba(255,255,255,0.5)', fontSize: TextScale.xs, textAlign: 'center', marginTop: 1,
  },
  topBarRightActions: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.one,
  },
  topBarBtn: {
    padding: Spacing.two, borderRadius: Radius.md,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  downloadBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: Spacing.three },
  downloadBtnText: { color: Colors.onMedia, fontSize: TextScale.sm, fontWeight: '600' },

  contentArea: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    justifyContent: 'center', alignItems: 'center',
  },
  transitionLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  zoomWrap: { justifyContent: 'center', alignItems: 'center' },
  imgLoadingOverlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    justifyContent: 'center', alignItems: 'center',
    gap: Spacing.three,
  },

  bottomBar: {
    position: 'absolute', bottom: 0, left: 0, right: 0, zIndex: 10,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: Spacing.five, paddingTop: Spacing.two, gap: 6,
  },
  bottomSize: { color: 'rgba(255,255,255,0.7)', fontSize: TextScale.xs },
  bottomDot: { color: 'rgba(255,255,255,0.4)', fontSize: TextScale.xs },
  bottomDate: { color: 'rgba(255,255,255,0.7)', fontSize: TextScale.xs },

  centeredBox: { alignItems: 'center', gap: Spacing.three, padding: Spacing.six },
  loadingText: { fontSize: TextScale.sm, marginTop: Spacing.two },
  errorText: { fontSize: TextScale.base, fontWeight: '700' },
  errorSub: { fontSize: TextScale.sm, textAlign: 'center' },

  imageFull: { width: SCREEN_W, height: SCREEN_H },

  videoContainer: { width: '100%', height: '100%', backgroundColor: Colors.mediaBg },
  videoFull: { width: '100%', height: '100%', backgroundColor: Colors.mediaBg },
  videoLoadingText: { color: Colors.onMedia, fontSize: TextScale.sm, fontWeight: '600' },
  // Legacy single-row bar — kept so any remaining references compile
  videoControlsBar: {
    position: 'absolute',
    left: Spacing.six,
    right: Spacing.six,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  videoPlayBtn: {
    width: 36, height: 36, borderRadius: 18,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  videoProgressBg: {
    flex: 1, height: 4,
    backgroundColor: 'rgba(255,255,255,0.25)',
    borderRadius: Radius.full,
    overflow: 'hidden',
  },
  videoProgressFill: { height: '100%', backgroundColor: Colors.white, borderRadius: Radius.full },
  videoTimeText: { color: 'rgba(255,255,255,0.85)', fontSize: TextScale.xs, fontWeight: '600' },

  // ── Full-featured controls panel ──────────────────────────────────────────
  videoControlsPanel: {
    position: 'absolute',
    left: 0,
    right: 0,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
    paddingTop: Spacing.three,
    backgroundColor: 'rgba(0,0,0,0.55)',
    gap: Spacing.two,
    zIndex: 40,
    elevation: 40,
  },

  // Seekbar row
  videoSeekRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: 2,
    zIndex: 2,
  },
  videoTimeLabel: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: TextScale.xs,
    fontWeight: '600',
    minWidth: 36,
    textAlign: 'center',
  },
  videoSeekTrackWrap: {
    flex: 1,
    height: 28,          // tall hit area; visual bar is inset via padding
    justifyContent: 'center',
    position: 'relative',
  },
  videoSeekTrackBg: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 3,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(255,255,255,0.25)',
    top: '50%',
    marginTop: -1.5,
  },
  videoSeekTrackFill: {
    position: 'absolute',
    left: 0,
    height: 3,
    borderRadius: Radius.full,
    backgroundColor: Colors.white,
    top: '50%',
    marginTop: -1.5,
  },
  videoSeekThumb: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: Colors.white,
    top: '50%',
    marginTop: -7,
    marginLeft: -7,
    shadowColor: Colors.black,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.4,
    shadowRadius: 3,
    elevation: 4,
  },
  videoSeekThumbActive: {
    width: 18,
    height: 18,
    borderRadius: 9,
    marginTop: -9,
    marginLeft: -9,
    backgroundColor: Colors.primaryLight,
  },

  // Buttons row
  videoButtonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.one,
    zIndex: 1,
  },
  videoCtrlBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoPlayBtnLarge: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.5)',
  },
  videoDurationText: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: TextScale.xs,
    fontWeight: '600',
  },
  externalMediaPlayer: {
    width: SCREEN_W,
    alignItems: 'center',
    paddingHorizontal: Spacing.seven,
    gap: Spacing.three,
  },
  externalMediaIcon: {
    width: 88,
    height: 88,
    borderRadius: Radius.xxl,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  externalMediaTitle: { color: Colors.onMedia, fontSize: TextScale.md, fontWeight: '800' },
  externalMediaBody: { color: 'rgba(255,255,255,0.7)', fontSize: TextScale.sm, textAlign: 'center' },
  externalMediaButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    marginTop: Spacing.one,
    paddingHorizontal: Spacing.five,
    paddingVertical: Spacing.three,
    borderRadius: Radius.full,
    backgroundColor: Colors.primary,
  },
  externalMediaButtonText: { color: Colors.onMedia, fontSize: TextScale.sm, fontWeight: '800' },

  audioPlayer: { alignItems: 'center', padding: Spacing.six, gap: Spacing.four, width: SCREEN_W },
  audioIconWrap: { width: 100, height: 100, borderRadius: 50, alignItems: 'center', justifyContent: 'center' },
  audioFileName: { color: Colors.onMedia, fontSize: TextScale.base, fontWeight: '600', textAlign: 'center', paddingHorizontal: Spacing.six },
  audioProgressBg: { width: SCREEN_W * 0.8, height: 4, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: Radius.full, overflow: 'hidden' },
  audioProgressFill: { height: '100%', borderRadius: Radius.full },
  audioTimings: { flexDirection: 'row', justifyContent: 'space-between', width: SCREEN_W * 0.8 },
  audioTime: { color: 'rgba(255,255,255,0.6)', fontSize: TextScale.xs },
  audioPlayBtn: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', marginTop: Spacing.two },

  metaCard: { alignItems: 'center', padding: Spacing.six, gap: Spacing.four, width: SCREEN_W * 0.9 },
  metaIconWrap: { width: 96, height: 96, borderRadius: Radius.xxl, alignItems: 'center', justifyContent: 'center' },
  metaFileName: { fontSize: TextScale.base, fontWeight: '700', textAlign: 'center', color: Colors.onMedia },
  metaTable: { width: '100%', borderRadius: Radius.lg, borderWidth: 1, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.07)' },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: Spacing.four, paddingVertical: Spacing.three },
  metaLabel: { fontSize: TextScale.sm, color: 'rgba(255,255,255,0.5)' },
  metaValue: { fontSize: TextScale.sm, fontWeight: '600', color: Colors.onMedia },
  metaNote: { fontSize: TextScale.xs, textAlign: 'center', color: 'rgba(255,255,255,0.45)', lineHeight: 18 },
});
