import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Pressable, ActivityIndicator, StatusBar, BackHandler, AppState } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Image } from 'expo-image';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library/legacy';
import * as Sharing from 'expo-sharing';

import { Colors, AppColors, Spacing, Radius, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { useToast } from '@/components/ui';
import { useAppTheme } from '@/hooks/use-app-theme';
import { sanitizeErrorMessage } from '@/utils/errorUtils';
import { hapticLight, hapticMedium, hapticSuccess, hapticError } from '@/utils/haptics';
import {
  startDownloadProgress,
  updateDownloadProgress,
  finishDownloadProgress,
} from '@/utils/downloadProgressStore';
import { ShareModal } from '@/components/ShareModal';
import { setUIPriorityMode } from '../../backgroundTask';
import { formatCaptureDateTime } from '@/utils/dateFormat';
import {
  getRouletteItem,

  getConfig,
  buildPreviewUrl,
  buildVideoPreviewUrl,
  downloadFile,
  downloadSharedFile,
  createDeviceShare,
} from '../../downloader';

type ExpoSensorsModule = typeof import('expo-sensors');
type ExpoVideoModule = typeof import('expo-video');
type VideoSource = import('expo-video').VideoSource;

let expoSensorsModule: ExpoSensorsModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional native module
  expoSensorsModule = require('expo-sensors') as ExpoSensorsModule;
} catch {
  console.warn('[Roulette] expo-sensors unavailable — shake-to-spin disabled, manual spin still works.');
}

let expoVideoModule: ExpoVideoModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional native module
  expoVideoModule = require('expo-video') as ExpoVideoModule;
} catch {
  console.warn('[Roulette] expo-video unavailable — video results will show as a static card.');
}

const SHAKE_THRESHOLD = 1.6;
const SHAKE_DEBOUNCE_MS = 3000;

/**
 * Format a Unix epoch timestamp into a readable date string like "Aug 14, 2022 · 3:41 PM".
 * Returns the source label fallback string when capture_time is absent.
 */
function formatCaptureDate(captureTime: number | null | undefined, fallback: string): string {
  return formatCaptureDateTime(captureTime) || fallback;
}

interface ServerConfig {
  ip: string;
  port: string;
  key: string;
  deviceId: string;
}

interface RouletteItem {
  source_type: string;
  source_id: string;
  source_label: string;
  relative_path: string;
  size: number;
  capture_time: number | null;
  is_video: boolean;
  year: number | null;
}

type Phase = 'idle' | 'spinning' | 'revealed' | 'empty' | 'error';

function safeCall(fn: () => void) {
  try { fn(); } catch (e) { console.warn('[Roulette] media call failed:', e); }
}

export default function RouletteScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    relative_path?: string;
    source_type?: string;
    source_id?: string;
    source_label?: string;
    size?: string;
    capture_time?: string;
    is_video?: string;
    year?: string;
  }>();
  const insets = useSafeAreaInsets();
  const { colors } = useAppTheme();
  const { showToast } = useToast();
  const styles = useMemo(() => createStyles(colors, insets), [colors, insets]);

  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [item, setItem] = useState<RouletteItem | null>(null);
  const [history, setHistory] = useState<RouletteItem[]>([]);
  const [mediaFilter, setMediaFilter] = useState<'all' | 'photo' | 'video'>('all');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [feedShareVisible, setFeedShareVisible] = useState(false);

  const phaseRef = useRef<Phase>('idle');
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  const itemRef = useRef<RouletteItem | null>(null);
  useEffect(() => { itemRef.current = item; }, [item]);
  const spinGenRef = useRef(0);
  const isFocusedRef = useRef(false);
  const handledWidgetPathRef = useRef<string | null>(null);

  const widgetRouletteItem = useMemo<RouletteItem | null>(() => {
    const rel = typeof params.relative_path === 'string' ? params.relative_path.trim() : '';
    if (!rel) return null;
    const capNum = params.capture_time != null ? Number(params.capture_time) : null;
    const yearNum = params.year != null ? Number(params.year) : null;
    return {
      source_type: params.source_type === 'shared' ? 'shared' : 'phone',
      source_id: typeof params.source_id === 'string' ? params.source_id : '',
      source_label: typeof params.source_label === 'string' && params.source_label ? params.source_label : 'Memory',
      relative_path: rel,
      size: params.size != null ? Number(params.size) || 0 : 0,
      capture_time: capNum != null && Number.isFinite(capNum) && capNum > 0 ? capNum : null,
      is_video: params.is_video === '1' || params.is_video === 'true',
      year: yearNum != null && Number.isFinite(yearNum) && yearNum > 0 ? yearNum : null,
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
  ]);

  const spinRotate = useSharedValue(0);
  const revealScale = useSharedValue(0.88);
  const revealOpacity = useSharedValue(0);
  const reducedMotion = useReducedMotion();

  const spinnerAnimStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${spinRotate.value * 360}deg` }],
  }));
  const revealAnimStyle = useAnimatedStyle(() => ({
    opacity: revealOpacity.value,
    transform: [{ scale: revealScale.value }],
  }));

  useEffect(() => {
    getConfig().then(setServerConfig).catch(() => {});
  }, []);

  const startSpinAnimation = useCallback(() => {
    if (reducedMotion) return;
    spinRotate.value = 0;
    spinRotate.value = withRepeat(
      withTiming(1, { duration: 680, easing: Easing.linear }),
      -1,
      false,
    );
  }, [reducedMotion, spinRotate]);

  const stopSpinAnimation = useCallback(() => {
    cancelAnimation(spinRotate);
  }, [spinRotate]);

  const spin = useCallback(async () => {
    if (phaseRef.current === 'spinning') return;
    const gen = ++spinGenRef.current;
    hapticMedium();
    setPhase('spinning');
    setErrorMsg(null);
    revealOpacity.value = 0;
    revealScale.value = reducedMotion ? 1 : 0.88;
    startSpinAnimation();

    const minSpinTime = new Promise(resolve => setTimeout(resolve, reducedMotion ? 150 : 700));
    try {
      const [result] = await Promise.all([
        getRouletteItem({ mediaType: mediaFilter }),
        minSpinTime,
      ]);
      if (gen !== spinGenRef.current || !isFocusedRef.current || AppState.currentState !== 'active') {
        stopSpinAnimation();
        return;
      }
      stopSpinAnimation();
      if (!result) {
        setPhase('empty');
        return;
      }
      if (itemRef.current) {
        const previous = itemRef.current;
        setHistory((h) => [previous, ...h].slice(0, 10));
      }
      setItem(result);
      setPhase('revealed');
      hapticSuccess();
      if (reducedMotion) {
        revealScale.value = 1;
        revealOpacity.value = 1;
      } else {
        revealScale.value = withSpring(1, { damping: 14, stiffness: 180 });
        revealOpacity.value = withTiming(1, { duration: 240, easing: Easing.out(Easing.cubic) });
      }
    } catch (err: any) {
      if (gen !== spinGenRef.current || !isFocusedRef.current) {
        stopSpinAnimation();
        return;
      }
      stopSpinAnimation();
      setErrorMsg(sanitizeErrorMessage(err, 'Could not reach the server.'));
      setPhase('error');
    }
  }, [mediaFilter, reducedMotion, revealOpacity, revealScale, startSpinAnimation, stopSpinAnimation]);

  // Shake-to-spin — only listens while this screen is mounted.
  useEffect(() => {
    if (!expoSensorsModule) return;
    let subscription: { remove: () => void } | null = null;
    let cancelled = false;

    (async () => {
      try {
        const available = await expoSensorsModule!.Accelerometer.isAvailableAsync();
        if (!available || cancelled) return;
        expoSensorsModule!.Accelerometer.setUpdateInterval(120);
        let lastShake = 0;
        subscription = expoSensorsModule!.Accelerometer.addListener(({ x, y, z }) => {
          const magnitude = Math.sqrt(x * x + y * y + z * z);
          const delta = Math.abs(magnitude - 1);
          const now = Date.now();
          if (
            isFocusedRef.current &&
            AppState.currentState === 'active' &&
            delta > SHAKE_THRESHOLD &&
            now - lastShake > SHAKE_DEBOUNCE_MS &&
            phaseRef.current !== 'spinning'
          ) {
            lastShake = now;
            spin();
          }
        });
      } catch (e) {
        console.warn('[Roulette] Accelerometer unavailable:', e);
      }
    })();

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [spin]);

  useEffect(() => () => stopSpinAnimation(), [stopSpinAnimation]);

  // Screen can stay mounted in the background (tab navigator) — stop any
  // playing video/animation and reset to a fresh state when it loses focus.
  useFocusEffect(
    useCallback(() => {
      isFocusedRef.current = true;
      setUIPriorityMode(true);
      if (widgetRouletteItem && handledWidgetPathRef.current !== widgetRouletteItem.relative_path) {
        handledWidgetPathRef.current = widgetRouletteItem.relative_path;
        stopSpinAnimation();
        setErrorMsg(null);
        setItem(widgetRouletteItem);
        setPhase('revealed');
        revealScale.value = 1;
        revealOpacity.value = 1;
      }
      return () => {
        isFocusedRef.current = false;
        spinGenRef.current += 1;
        setUIPriorityMode(false);
        stopSpinAnimation();
        setPhase('idle');
        setItem(null);
        setErrorMsg(null);
      };
    }, [stopSpinAnimation, widgetRouletteItem, revealScale, revealOpacity]),
  );


  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (router.canGoBack()) router.back();
      else router.replace('/memories');
      return true;
    });
    return () => sub.remove();
  }, [router]);

  // App backgrounded (home button / app switcher) — screen keeps focus in the
  // tab navigator so useFocusEffect's blur cleanup never fires; stop the
  // video/spin explicitly or it silently keeps playing behind the OS.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        spinGenRef.current += 1;
        stopSpinAnimation();
        setPhase('idle');
        setItem(null);
      }
    });
    return () => sub.remove();
  }, [stopSpinAnimation]);

  const handleSave = async () => {
    if (!item || saving) return;
    setSaving(true);
    let tmpUri = '';
    const displayName = item.relative_path.split(/[/\\]/).pop() ?? `roulette_${Date.now()}`;
    const progressId = startDownloadProgress({
      total: 1,
      fileName: displayName,
      message: 'Preparing download…',
    });
    try {
      const { status } = await MediaLibrary.requestPermissionsAsync();
      if (status !== 'granted') {
        finishDownloadProgress(progressId, {
          status: 'warning',
          message: 'Allow photo library permission to save memories.',
          notify: false,
        });
        return;
      }
      const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory || '';
      tmpUri = `${cacheDir}roulette_${Date.now()}_${displayName}`;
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
        message: sanitizeErrorMessage(err, 'Could not save to device.'),
      });
    } finally {
      if (tmpUri) {
        await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
      }
      setSaving(false);
    }
  };

  const handleShare = async () => {
    if (!item || sharing) return;
    setSharing(true);
    let tmpUri = '';
    try {
      const displayName = item.relative_path.split(/[/\\]/).pop() ?? `roulette_${Date.now()}`;
      const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory || '';
      tmpUri = `${cacheDir}roulette_share_${Date.now()}_${displayName}`;

      if (item.source_type === 'shared') {
        await downloadSharedFile(item.source_id, item.relative_path, tmpUri);
      } else {
        await downloadFile(item.relative_path, tmpUri);
      }

      const canShare = await Sharing.isAvailableAsync();
      if (!canShare) {
        showToast({ type: 'warning', message: 'Sharing is not available on this device.' });
        return;
      }
      await Sharing.shareAsync(tmpUri);
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not share this memory.') });
    } finally {
      if (tmpUri) {
        await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
      }
      setSharing(false);
    }
  };

  const handleFeedShareSubmit = async (targetIds: string[], caption: string) => {
    if (!item) return;
    await createDeviceShare(targetIds, caption, [{
      source_type: item.source_type,
      source_key: item.source_id,
      relative_path: item.relative_path,
      size: item.size || 0,
      modified_time: item.capture_time || 0,
    }], { postKind: 'roulette', postTitle: item.year ? String(item.year) : item.source_label });
    setFeedShareVisible(false);
  };

  const handlePreviousSpin = useCallback(() => {
    if (history.length === 0 || phase === 'spinning') return;
    hapticLight();
    const [prevItem, ...rest] = history;
    setHistory(rest);
    setItem(prevItem);
    setPhase('revealed');
    revealScale.value = 1;
    revealOpacity.value = 1;
  }, [history, phase, revealOpacity, revealScale]);

  const mediaUrl = item && serverConfig
    ? (item.is_video
      ? buildVideoPreviewUrl(serverConfig, item.relative_path, item.source_type, item.source_id)
      : buildPreviewUrl(serverConfig, item.relative_path, item.source_type, item.source_id))
    : '';

  return (
    <View style={styles.root}>
      <StatusBar barStyle="light-content" />

      <View style={styles.header}>
        <TouchableOpacity
          style={styles.closeBtn}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/memories'))}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          accessibilityRole="button"
          accessibilityLabel="Close Photo Roulette"
        >
          <AppIcon androidName="close" iosName="xmark" color={Colors.onMedia} size={22} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Photo Roulette</Text>
        {history.length > 0 ? (
          <TouchableOpacity
            style={styles.closeBtn}
            onPress={handlePreviousSpin}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel="Previous roulette memory"
          >
            <AppIcon androidName="history" iosName="clock.arrow.circlepath" color={Colors.onMedia} size={20} />
          </TouchableOpacity>
        ) : (
          <View style={{ width: 36 }} />
        )}
      </View>

      <View style={styles.filterPillsRow}>
        {([
          { id: 'all', label: 'All' },
          { id: 'photo', label: 'Photos' },
          { id: 'video', label: 'Videos' },
        ] as const).map((opt) => {
          const active = mediaFilter === opt.id;
          return (
            <TouchableOpacity
              key={opt.id}
              onPress={() => {
                hapticLight();
                setMediaFilter(opt.id);
              }}
              style={[
                styles.filterPill,
                active && { backgroundColor: colors.primary, borderColor: colors.primary },
              ]}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`Filter roulette to ${opt.label}`}
            >
              <Text style={[styles.filterPillText, active && { color: colors.white }]}>
                {opt.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <View style={styles.stage}>
        {phase === 'idle' && (
          <View style={styles.centered}>
            <View style={styles.diceIconWrap}>
              <AppIcon androidName="casino" iosName="die.face.5.fill" color={colors.primary} size={40} />
            </View>
            <Text style={styles.idleTitle}>Feeling lucky?</Text>
            <Text style={styles.idleSubtitle}>Spin to pull a random memory from your backup.{expoSensorsModule ? '\nOr just shake your phone.' : ''}</Text>
          </View>
        )}

        {phase === 'spinning' && (
          <View style={styles.centered}>
            <Animated.View style={[styles.spinnerWrap, spinnerAnimStyle]}>
              <AppIcon androidName="casino" iosName="die.face.5.fill" color={colors.primary} size={40} />
            </Animated.View>
            <Text style={styles.idleSubtitle}>Rolling…</Text>
          </View>
        )}

        {phase === 'empty' && (
          <View style={styles.centered}>
            <AppIcon androidName="image_not_supported" iosName="exclamationmark.triangle" color={Colors.onMedia} size={44} />
            <Text style={styles.idleSubtitle}>Nothing backed up yet — spin again once you have synced some photos.</Text>
          </View>
        )}

        {phase === 'error' && (
          <View style={styles.centered}>
            <AppIcon androidName="cloud_off" iosName="wifi.slash" color={Colors.onMedia} size={44} />
            <Text style={styles.idleSubtitle}>{errorMsg}</Text>
            <TouchableOpacity
              style={[styles.spinBtn, { marginTop: Spacing.four, width: 'auto', paddingHorizontal: Spacing.six }]}
              onPress={spin}
              accessibilityRole="button"
              accessibilityLabel="Retry spinning roulette"
            >
              <AppIcon androidName="refresh" iosName="arrow.clockwise" color={Colors.onMedia} size={18} />
              <Text style={styles.spinBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        )}

        {phase === 'revealed' && item && (
          <Animated.View style={[styles.revealCard, revealAnimStyle]}>
            <View style={styles.revealMediaWrap}>
              {item.is_video ? (
                <RouletteVideoPlayer uri={mediaUrl} />
              ) : (
                <Image source={{ uri: mediaUrl }} style={styles.revealMedia} contentFit="cover" transition={0} cachePolicy="memory-disk" />
              )}
            </View>
            <View style={styles.revealMetaRow}>
              <Text style={styles.revealMetaText}>
                {formatCaptureDate(item.capture_time, item.year ? String(item.year) : item.source_label)}
              </Text>
              <View style={styles.revealActions}>
                <TouchableOpacity onPress={() => setFeedShareVisible(true)} style={styles.revealSaveBtn} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityLabel="Share to feed">
                  <AppIcon androidName="dynamic_feed" iosName="person.2.fill" color={Colors.onMedia} size={20} />
                </TouchableOpacity>
                <TouchableOpacity onPress={handleShare} disabled={sharing} style={styles.revealSaveBtn} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityRole="button" accessibilityLabel="Share memory">
                  {sharing ? (
                    <ActivityIndicator size="small" color={Colors.onMedia} />
                  ) : (
                    <AppIcon androidName="share" iosName="square.and.arrow.up" color={Colors.onMedia} size={20} />
                  )}
                </TouchableOpacity>
                <TouchableOpacity onPress={handleSave} disabled={saving} style={styles.revealSaveBtn} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityRole="button" accessibilityLabel="Save memory to device">
                  {saving ? (
                    <ActivityIndicator size="small" color={Colors.onMedia} />
                  ) : (
                    <AppIcon androidName="download" iosName="arrow.down.circle" color={Colors.onMedia} size={20} />
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </Animated.View>
        )}
      </View>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 20) + Spacing.four }]}>
        <TouchableOpacity
          style={styles.spinBtn}
          onPress={spin}
          disabled={phase === 'spinning'}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={phase === 'idle' ? 'Spin for a random memory' : 'Spin again for another memory'}
        >
          <AppIcon androidName="casino" iosName="die.face.5.fill" color={Colors.onMedia} size={20} />
          <Text style={styles.spinBtnText}>{phase === 'idle' ? 'Spin' : 'Spin Again'}</Text>
        </TouchableOpacity>
      </View>

      <ShareModal
        visible={feedShareVisible}
        count={1}
        colors={colors}
        excludeDeviceIds={serverConfig?.deviceId ? [serverConfig.deviceId] : []}
        onClose={() => setFeedShareVisible(false)}
        onSubmit={handleFeedShareSubmit}
      />
    </View>
  );
}

function RouletteVideoPlayer({ uri }: { uri: string }) {
  if (!expoVideoModule || !uri) {
    return (
      <View style={styles_fallback.wrap}>
        <AppIcon androidName="videocam" iosName="video" color={Colors.onMedia} size={40} />
      </View>
    );
  }
  return <NativeRouletteVideoPlayer uri={uri} videoModule={expoVideoModule} />;
}

function NativeRouletteVideoPlayer({ uri, videoModule }: { uri: string; videoModule: ExpoVideoModule }) {
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const source = useMemo<VideoSource>(() => ({ uri, useCaching: true, contentType: 'progressive' }), [uri]);
  const player = videoModule.useVideoPlayer(source, p => {
    p.loop = true;
    p.muted = false;
    safeCall(() => p.play());
  });
  // Belt-and-suspenders: explicitly pause before the player is released so
  // audio never keeps running behind a transition even if unmount is delayed.
  useEffect(() => () => safeCall(() => player.pause()), [player]);

  const togglePlay = () => {
    hapticLight();
    setPaused(prev => {
      const next = !prev;
      safeCall(() => {
        if (next) player.pause();
        else player.play();
      });
      return next;
    });
  };

  const toggleMute = () => {
    hapticLight();
    setMuted(prev => {
      const next = !prev;
      safeCall(() => { player.muted = next; });
      return next;
    });
  };

  return (
    <View style={{ flex: 1 }}>
      <videoModule.VideoView
        style={{ width: '100%', height: '100%' }}
        player={player}
        nativeControls={false}
        contentFit="cover"
        surfaceType="textureView"
      />
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={togglePlay}
        accessibilityRole="button"
        accessibilityLabel={paused ? 'Resume video' : 'Pause video'}
      />
      {paused && (
        <View style={styles_fallback.pausedBadge} pointerEvents="none">
          <AppIcon androidName="play_arrow" iosName="play.fill" color={Colors.onMedia} size={34} />
        </View>
      )}
      <TouchableOpacity
        style={styles_fallback.muteBtn}
        onPress={toggleMute}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={muted ? 'Unmute video' : 'Mute video'}
      >
        <AppIcon
          androidName={muted ? 'volume_off' : 'volume_up'}
          iosName={muted ? 'speaker.slash.fill' : 'speaker.wave.2.fill'}
          color={Colors.onMedia}
          size={18}
        />
      </TouchableOpacity>
    </View>
  );
}

const styles_fallback = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.mediaBg },
  pausedBadge: {
    position: 'absolute',
    alignSelf: 'center',
    top: '50%',
    marginTop: -28,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  muteBtn: {
    position: 'absolute',
    right: Spacing.three,
    bottom: Spacing.three,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
});

const createStyles = (colors: AppColors, insets: any) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: Colors.mediaBg },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: Math.max(insets.top, 16),
      paddingHorizontal: Spacing.five,
      paddingBottom: Spacing.three,
    },
    closeBtn: {
      width: 40, height: 40, borderRadius: 20,
      alignItems: 'center', justifyContent: 'center',
      backgroundColor: 'rgba(255,255,255,0.12)',
    },
    headerTitle: { color: Colors.onMedia, fontSize: TextScale.lg, fontWeight: '800' },

    stage: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Spacing.six },
    centered: { alignItems: 'center', justifyContent: 'center' },

    diceIconWrap: {
      width: 88, height: 88, borderRadius: 44,
      backgroundColor: colors.primarySoft,
      alignItems: 'center', justifyContent: 'center',
      marginBottom: Spacing.four,
    },
    idleTitle: { color: Colors.onMedia, fontSize: TextScale.xl, fontWeight: '800', marginBottom: Spacing.two },
    idleSubtitle: { color: 'rgba(255,255,255,0.65)', fontSize: TextScale.sm, textAlign: 'center', lineHeight: 20 },

    spinnerWrap: {
      width: 88, height: 88, borderRadius: 44,
      backgroundColor: colors.primarySoft,
      alignItems: 'center', justifyContent: 'center',
      marginBottom: Spacing.four,
    },

    revealCard: {
      width: '100%',
      borderRadius: Radius.xxl,
      overflow: 'hidden',
      backgroundColor: Colors.mediaBg,
    },
    revealMediaWrap: { width: '100%', aspectRatio: 3 / 4, backgroundColor: Colors.mediaBg },
    revealMedia: { width: '100%', height: '100%' },
    revealMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: Spacing.five,
      paddingVertical: Spacing.three,
      backgroundColor: 'rgba(255,255,255,0.06)',
    },
    revealMetaText: { color: Colors.onMedia, fontSize: TextScale.base, fontWeight: '700' },
    revealActions: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
    revealSaveBtn: {
      width: 36, height: 36, borderRadius: 18,
      alignItems: 'center', justifyContent: 'center',
      backgroundColor: 'rgba(255,255,255,0.12)',
    },

    footer: { paddingHorizontal: Spacing.six, paddingTop: Spacing.three, alignItems: 'center' },
    filterPillsRow: {
      flexDirection: 'row',
      justifyContent: 'center',
      gap: Spacing.two,
      paddingHorizontal: Spacing.five,
      paddingBottom: Spacing.two,
    },
    filterPill: {
      paddingHorizontal: Spacing.four,
      paddingVertical: 7,
      borderRadius: Radius.full,
      backgroundColor: colors.mediaSurface,
      borderWidth: 1,
      borderColor: colors.mediaBorder,
    },
    filterPillText: {
      color: colors.onMediaMuted,
      fontSize: TextScale.xs,
      fontWeight: '700',
    },
    spinBtn: {
      flexDirection: 'row', alignItems: 'center', gap: Spacing.two,
      backgroundColor: colors.primary,
      paddingHorizontal: Spacing.eight, paddingVertical: Spacing.four,
      borderRadius: Radius.full,
      width: '100%',
      justifyContent: 'center',
    },
    spinBtnText: { color: Colors.onMedia, fontWeight: '800', fontSize: TextScale.base },
  });