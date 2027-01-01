import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import * as FileSystem from 'expo-file-system/legacy';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors, Radius, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { VideoTrimScrubber } from '@/components/VideoTrimScrubber';
import { useToast } from '@/components/ui';
import { hapticLight, hapticSelection, hapticSuccess } from '@/utils/haptics';

type CropPreset = 'original' | '1:1' | '4:5' | '16:9' | '9:16';

export type EditedMediaMeta = {
  originalUri: string;
  editedUri?: string;
  editedSize?: number;
  rotationDeg?: number;
  flippedH?: boolean;
  cropPreset?: CropPreset;
  trimStart?: number;
  trimEnd?: number;
  videoDuration?: number;
};

const CROP_PRESETS: { id: CropPreset; label: string; ratio: number | null }[] = [
  { id: 'original', label: 'Original', ratio: null },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '4:5', label: '4:5', ratio: 4 / 5 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '9:16', label: '9:16', ratio: 9 / 16 },
];

let ImageManipulatorModule: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ImageManipulatorModule = require('expo-image-manipulator');
} catch {
  ImageManipulatorModule = null;
}

let ExpoVideoModule: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ExpoVideoModule = require('expo-video');
} catch {
  ExpoVideoModule = null;
}

export type MediaEditModalProps = {
  visible: boolean;
  uri: string;
  fileName: string;
  isVideo: boolean;
  initialEdit?: EditedMediaMeta;
  onCancel: () => void;
  onApply: (edit: EditedMediaMeta | undefined) => void;
};

function computeCenterCrop(
  width: number,
  height: number,
  targetRatio: number,
): { originX: number; originY: number; width: number; height: number } {
  const srcRatio = width / Math.max(1, height);
  if (Math.abs(srcRatio - targetRatio) < 0.01) {
    return { originX: 0, originY: 0, width, height };
  }
  if (srcRatio > targetRatio) {
    const cropW = Math.max(1, Math.round(height * targetRatio));
    return { originX: Math.round((width - cropW) / 2), originY: 0, width: cropW, height };
  }
  const cropH = Math.max(1, Math.round(width / targetRatio));
  return { originX: 0, originY: Math.round((height - cropH) / 2), width, height: cropH };
}

export function MediaEditModal({
  visible,
  uri,
  fileName,
  isVideo,
  initialEdit,
  onCancel,
  onApply,
}: MediaEditModalProps) {
  const insets = useSafeAreaInsets();
  if (!visible || !uri) return null;

  return (
    <Modal visible transparent={false} animationType="slide" onRequestClose={onCancel} statusBarTranslucent>
      <GestureHandlerRootView style={[styles.root, { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, Spacing.three) }]}>
        <StatusBar barStyle="light-content" backgroundColor="#0B0E14" />
        {isVideo ? (
          <VideoTrimPane
            uri={uri}
            fileName={fileName}
            initialEdit={initialEdit}
            onCancel={onCancel}
            onApply={onApply}
          />
        ) : (
          <ImageEditPane
            uri={uri}
            fileName={fileName}
            initialEdit={initialEdit}
            onCancel={onCancel}
            onApply={onApply}
          />
        )}
      </GestureHandlerRootView>
    </Modal>
  );
}

function ImageEditPane({
  uri,
  fileName,
  initialEdit,
  onCancel,
  onApply,
}: {
  uri: string;
  fileName: string;
  initialEdit?: EditedMediaMeta;
  onCancel: () => void;
  onApply: (edit: EditedMediaMeta | undefined) => void;
}) {
  const { showToast } = useToast();
  const [rotationDeg, setRotationDeg] = useState(initialEdit?.rotationDeg ?? 0);
  const [flippedH, setFlippedH] = useState(Boolean(initialEdit?.flippedH));
  const [cropPreset, setCropPreset] = useState<CropPreset>(initialEdit?.cropPreset ?? 'original');
  const [applying, setApplying] = useState(false);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  const hasChanges = rotationDeg % 360 !== 0 || flippedH || cropPreset !== 'original';

  const handleReset = useCallback(() => {
    hapticLight();
    setRotationDeg(0);
    setFlippedH(false);
    setCropPreset('original');
  }, []);

  const handleApply = useCallback(async () => {
    if (!hasChanges) {
      onApply(undefined);
      return;
    }
    if (!ImageManipulatorModule?.manipulateAsync) {
      showToast({
        type: 'error',
        message: 'Image editing requires rebuilding the Android app with expo-image-manipulator.',
      });
      return;
    }
    setApplying(true);
    try {
      const actions: any[] = [];
      const normRot = ((rotationDeg % 360) + 360) % 360;
      // Rotate and flip first so crop coordinates match the oriented preview.
      if (normRot !== 0) actions.push({ rotate: normRot });
      if (flippedH) actions.push({ flip: ImageManipulatorModule.FlipType?.Horizontal ?? 'horizontal' });

      const saveFormat = ImageManipulatorModule.SaveFormat?.JPEG ?? 'jpeg';
      const presetObj = CROP_PRESETS.find((p) => p.id === cropPreset);
      let finalResult: { uri: string };

      if (presetObj?.ratio) {
        // One pass to orient + read real pixel dimensions (works reliably on content:// URIs).
        const oriented = await ImageManipulatorModule.manipulateAsync(
          uri,
          actions,
          { compress: 1, format: saveFormat },
        );
        const crop = computeCenterCrop(oriented.width, oriented.height, presetObj.ratio);
        finalResult = await ImageManipulatorModule.manipulateAsync(
          oriented.uri,
          [{ crop }],
          { compress: 0.88, format: saveFormat },
        );
        if (oriented.uri !== uri && oriented.uri !== finalResult.uri) {
          FileSystem.deleteAsync(oriented.uri, { idempotent: true }).catch(() => {});
        }
      } else {
        // Single encode when no crop is needed.
        finalResult = await ImageManipulatorModule.manipulateAsync(
          uri,
          actions,
          { compress: 0.88, format: saveFormat },
        );
      }

      // Copy into direct_post_ prefixed cache file so previewCacheManager auto-prunes leftovers.
      const safeName = (fileName || 'image').replace(/[^a-zA-Z0-9._-]/g, '_');
      const tempDest = `${FileSystem.cacheDirectory}direct_post_edit_${Date.now()}_${safeName}.jpg`;
      await FileSystem.copyAsync({ from: finalResult.uri, to: tempDest });
      if (finalResult.uri !== uri) {
        FileSystem.deleteAsync(finalResult.uri, { idempotent: true }).catch(() => {});
      }

      const info = await FileSystem.getInfoAsync(tempDest).catch(() => null);
      hapticSuccess();
      onApply({
        originalUri: uri,
        editedUri: tempDest,
        editedSize: info && 'size' in info ? Number(info.size) || undefined : undefined,
        rotationDeg: normRot,
        flippedH,
        cropPreset,
      });
    } catch (err: any) {
      showToast({ type: 'error', message: err?.message || 'Could not edit image.' });
    } finally {
      setApplying(false);
    }
  }, [hasChanges, rotationDeg, flippedH, cropPreset, uri, fileName, onApply, showToast]);

  // RN applies transforms right-to-left: rotate first, then horizontal flip
  // so the live preview matches ImageManipulator's [rotate, flip] action order.
  const previewTransform = useMemo(
    () => [
      { scaleX: flippedH ? -1 : 1 },
      { rotate: `${rotationDeg}deg` },
    ],
    [rotationDeg, flippedH],
  );

  const selectedRatio = CROP_PRESETS.find((p) => p.id === cropPreset)?.ratio ?? null;
  const normRotMod = ((rotationDeg % 360) + 360) % 360;
  const isQuarterTurn = normRotMod === 90 || normRotMod === 270;
  const imgBoxStyle =
    isQuarterTurn && frameSize.width > 0 && frameSize.height > 0
      ? { width: frameSize.height, height: frameSize.width }
      : styles.previewImg;

  return (
    <View style={styles.pane}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onCancel} disabled={applying} hitSlop={10}>
          <Text style={styles.headerAction}>Cancel</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>Edit Photo</Text>
        <TouchableOpacity onPress={() => void handleApply()} disabled={applying} hitSlop={10}>
          {applying ? (
            <ActivityIndicator color="#60A5FA" size="small" />
          ) : (
            <Text style={[styles.headerAction, styles.headerApply]}>Apply</Text>
          )}
        </TouchableOpacity>
      </View>

      <View style={styles.previewStage}>
        <View
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            if (width > 0 && height > 0) setFrameSize({ width, height });
          }}
          style={[
            styles.cropFrame,
            styles.cropFrameCenter,
            selectedRatio ? { aspectRatio: selectedRatio, maxHeight: '92%', maxWidth: '92%' } : styles.fullFrame,
          ]}
        >
          <Image
            source={{ uri }}
            style={[imgBoxStyle, { transform: previewTransform }]}
            contentFit={selectedRatio ? 'cover' : 'contain'}
          />
        </View>
      </View>

      <View style={styles.controlsArea}>
        <View style={styles.toolRow}>
          <TouchableOpacity
            onPress={() => {
              hapticSelection();
              setRotationDeg((r) => r - 90);
            }}
            style={styles.toolBtn}
          >
            <AppIcon androidName="rotate_left" iosName="rotate.left" color={Colors.white} size={22} />
            <Text style={styles.toolLabel}>Left</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              hapticSelection();
              setRotationDeg((r) => r + 90);
            }}
            style={styles.toolBtn}
          >
            <AppIcon androidName="rotate_right" iosName="rotate.right" color={Colors.white} size={22} />
            <Text style={styles.toolLabel}>Right</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              hapticSelection();
              setFlippedH((v) => !v);
            }}
            style={[styles.toolBtn, flippedH && styles.toolBtnActive]}
          >
            <AppIcon androidName="flip" iosName="arrow.left.and.right.righttriangle.left.righttriangle.right" color={Colors.white} size={22} />
            <Text style={styles.toolLabel}>Flip</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={handleReset} style={styles.toolBtn} disabled={!hasChanges}>
            <AppIcon androidName="restart_alt" iosName="arrow.counterclockwise" color={hasChanges ? Colors.white : 'rgba(255,255,255,0.35)'} size={22} />
            <Text style={[styles.toolLabel, !hasChanges && { color: 'rgba(255,255,255,0.35)' }]}>Reset</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.presetStrip}>
          {CROP_PRESETS.map((preset) => {
            const active = cropPreset === preset.id;
            return (
              <TouchableOpacity
                key={preset.id}
                onPress={() => {
                  hapticSelection();
                  setCropPreset(preset.id);
                }}
                style={[styles.cropChip, active && styles.cropChipActive]}
              >
                <Text style={[styles.cropChipText, active && styles.cropChipTextActive]}>
                  {preset.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>
    </View>
  );
}

function VideoTrimPane({
  uri,
  initialEdit,
  onCancel,
  onApply,
}: {
  uri: string;
  fileName: string;
  initialEdit?: EditedMediaMeta;
  onCancel: () => void;
  onApply: (edit: EditedMediaMeta | undefined) => void;
}) {
  const [duration, setDuration] = useState(initialEdit?.videoDuration ?? 0);
  const [startSec, setStartSec] = useState(initialEdit?.trimStart ?? 0);
  const [endSec, setEndSec] = useState(initialEdit?.trimEnd ?? 0);
  const [currentTimeSec, setCurrentTimeSec] = useState(initialEdit?.trimStart ?? 0);
  const [player, setPlayer] = useState<any>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const initializedRef = useRef(false);

  useEffect(() => {
    if (!ExpoVideoModule?.createVideoPlayer) {
      setLoadFailed(true);
      return;
    }
    let instance: any = null;
    try {
      instance = ExpoVideoModule.createVideoPlayer({ uri });
      instance.loop = true;
      instance.timeUpdateEventInterval = 0.1;
      setPlayer(instance);
      instance.play();
    } catch {
      setLoadFailed(true);
      return;
    }

    const applyDurationIfReady = () => {
      const dur = Number(instance?.duration ?? 0);
      if (dur > 0 && !initializedRef.current) {
        initializedRef.current = true;
        setDuration(dur);
        const s = initialEdit?.trimStart ?? 0;
        const e = initialEdit?.trimEnd && initialEdit.trimEnd > s ? Math.min(dur, initialEdit.trimEnd) : dur;
        setStartSec(s);
        setEndSec(e);
      }
    };

    const sub = instance?.addListener?.('timeUpdate', (payload: any) => {
      const ct = Number(payload?.currentTime ?? 0);
      applyDurationIfReady();
      setCurrentTimeSec(ct);
    });

    const statusSub = instance?.addListener?.('statusChange', (payload: any) => {
      if (payload?.status === 'error') {
        setLoadFailed(true);
      } else if (payload?.status === 'readyToPlay') {
        applyDurationIfReady();
      }
    });

    return () => {
      try { sub?.remove?.(); } catch {}
      try { statusSub?.remove?.(); } catch {}
      try {
        instance.muted = true;
        instance.pause();
      } catch {}
      // Defer native release so Android Fabric never accesses a detached SharedObject.
      setTimeout(() => {
        try {
          instance.release();
        } catch {}
      }, 450);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri]);

  // Loop preview smoothly inside [startSec, endSec].
  useEffect(() => {
    if (!player || duration <= 0 || endSec <= startSec) return;
    if (currentTimeSec >= endSec || currentTimeSec < startSec - 0.15) {
      try {
        player.currentTime = startSec;
      } catch {}
    }
  }, [player, duration, startSec, endSec, currentTimeSec]);

  const handleSeek = useCallback(
    (sec: number) => {
      if (!player) return;
      try {
        player.currentTime = sec;
      } catch {}
    },
    [player],
  );

  const isTrimmed = duration > 0 && (startSec > 0.1 || endSec < duration - 0.1);

  const handleApply = useCallback(() => {
    hapticSuccess();
    if (!isTrimmed) {
      onApply(undefined);
      return;
    }
    onApply({
      originalUri: uri,
      trimStart: Math.round(startSec * 100) / 100,
      trimEnd: Math.round(endSec * 100) / 100,
      videoDuration: Math.round(duration * 100) / 100,
    });
  }, [isTrimmed, uri, startSec, endSec, duration, onApply]);

  const VideoView = ExpoVideoModule?.VideoView;

  return (
    <View style={styles.pane}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onCancel} hitSlop={10}>
          <Text style={styles.headerAction}>Cancel</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Trim Video</Text>
        <TouchableOpacity onPress={handleApply} hitSlop={10}>
          <Text style={[styles.headerAction, styles.headerApply]}>Apply</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.previewStage}>
        {loadFailed ? (
          <View style={styles.loadingVideo}>
            <AppIcon androidName="error_outline" iosName="exclamationmark.triangle.fill" color="rgba(255,255,255,0.75)" size={28} />
            <Text style={styles.toolLabel}>Could not load video for trimming</Text>
          </View>
        ) : player && VideoView ? (
          <VideoView player={player} style={styles.videoPreview} contentFit="contain" nativeControls={false} />
        ) : (
          <ActivityIndicator color={Colors.white} />
        )}
      </View>

      <View style={styles.controlsArea}>
        {loadFailed ? null : duration > 0 ? (
          <VideoTrimScrubber
            duration={duration}
            startSec={startSec}
            endSec={endSec}
            currentTimeSec={currentTimeSec}
            onChangeRange={(s, e) => {
              setStartSec(s);
              setEndSec(e);
            }}
            onSeek={handleSeek}
          />
        ) : (
          <View style={styles.loadingVideo}>
            <ActivityIndicator color={Colors.white} size="small" />
            <Text style={styles.toolLabel}>Loading video duration…</Text>
          </View>
        )}
        <Text style={styles.trimHint}>
          Trimming runs on your server when you publish — original file stays untouched.
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0B0E14',
  },
  pane: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
  },
  headerTitle: {
    color: Colors.white,
    fontSize: TextScale.base,
    fontWeight: '800',
  },
  headerAction: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  headerApply: {
    color: '#60A5FA',
    fontWeight: '800',
  },
  previewStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.three,
  },
  fullFrame: {
    width: '100%',
    height: '100%',
  },
  cropFrame: {
    width: '100%',
    overflow: 'hidden',
    borderRadius: Radius.md,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.65)',
  },
  cropFrameCenter: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewImg: {
    width: '100%',
    height: '100%',
  },
  videoPreview: {
    width: '100%',
    height: '100%',
  },
  controlsArea: {
    paddingVertical: Spacing.four,
    gap: Spacing.four,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.12)',
  },
  toolRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingHorizontal: Spacing.four,
  },
  toolBtn: {
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Radius.md,
  },
  toolBtnActive: {
    backgroundColor: 'rgba(96, 165, 250, 0.22)',
  },
  toolLabel: {
    color: Colors.white,
    fontSize: 11,
    fontWeight: '700',
  },
  presetStrip: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.four,
  },
  cropChip: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 7,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  cropChipActive: {
    backgroundColor: 'rgba(96, 165, 250, 0.25)',
    borderColor: '#60A5FA',
  },
  cropChipText: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  cropChipTextActive: {
    color: Colors.white,
  },
  loadingVideo: {
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.two,
  },
  trimHint: {
    color: 'rgba(255,255,255,0.52)',
    fontSize: 11,
    textAlign: 'center',
    paddingHorizontal: Spacing.five,
  },
});
