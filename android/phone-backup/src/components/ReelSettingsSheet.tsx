import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet, useToast } from '@/components/ui';
import { Colors, AppColors, Radius, Spacing, TextScale } from '@/constants/theme';
import { hapticError, hapticSelection, hapticSuccess } from '@/utils/haptics';
import {
  startDownloadProgress,
  updateDownloadProgress,
  finishDownloadProgress,
} from '@/utils/downloadProgressStore';
import {
  buildShareDownloadUrl,
  downloadDriveFileById,
  extractDriveFileId,
  getConfig,
  isGoogleDriveUrl,
  saveReelToDevice,
} from '../../downloader';

export type ReelSettingsTarget = {
  share_id: number;
  path: string;
  download_url?: string | null;
  uri?: string | null;
  is_local_drive?: boolean;
  source_key?: string | null;
};

const SPEED_OPTIONS = [0.75, 1.0, 1.25, 1.5, 2.0] as const;

export type ReelSettingsSheetProps = {
  visible: boolean;
  item: ReelSettingsTarget | null;
  autoScroll: boolean;
  onToggleAutoScroll: (val: boolean) => void;
  muted: boolean;
  onToggleMute: () => void;
  playbackSpeed?: number;
  onPlaybackSpeedChange?: (speed: number) => void;
  colors: AppColors;
  isHistorySegment?: boolean;
  onRemoveFromHistory?: () => void;
  onClose: () => void;
};

/**
 * Shared Reels options bottom sheet used by both Reels and Saved Reels.
 * Supports Save to device, Playback speed selector, Auto-scroll, Sound mute,
 * and optional Remove from watch history.
 */
export function ReelSettingsSheet({
  visible,
  item,
  autoScroll,
  onToggleAutoScroll,
  muted,
  onToggleMute,
  playbackSpeed = 1.0,
  onPlaybackSpeedChange,
  colors,
  isHistorySegment = false,
  onRemoveFromHistory,
  onClose,
}: ReelSettingsSheetProps) {
  const { showToast } = useToast();
  const [saving, setSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState(0);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    if (!visible) {
      setSaving(false);
      setSaveProgress(0);
      setSaveSuccess(false);
      setSharing(false);
    }
  }, [visible]);

  const videoMimeFromExt = (ext: string): string => {
    switch (ext) {
      case 'mov':
        return 'video/quicktime';
      case 'webm':
        return 'video/webm';
      case 'mkv':
        return 'video/x-matroska';
      case '3gp':
        return 'video/3gpp';
      case 'm4v':
        return 'video/x-m4v';
      default:
        return 'video/mp4';
    }
  };

  const handleShareExternal = async () => {
    if (!item || sharing) return;
    const available = await Sharing.isAvailableAsync().catch(() => false);
    if (!available) {
      showToast({ type: 'warning', message: 'External sharing is not available on this device.' });
      return;
    }
    setSharing(true);
    let tempPath = '';
    try {
      let localUri = item.uri && !item.uri.startsWith('http') ? item.uri : '';
      const ext = (item.path?.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
      if (!localUri) {
        tempPath = `${FileSystem.cacheDirectory}share_reel_${Date.now()}.${ext}`;
        let sourceUrl = item.download_url || (item.is_local_drive ? item.uri || '' : '');
        if (!sourceUrl && item.share_id != null) {
          const cfg = await getConfig();
          if (cfg) sourceUrl = buildShareDownloadUrl(cfg, item.share_id);
        }
        if (!sourceUrl) throw new Error('No downloadable source for this reel.');
        const isDriveItem = Boolean(
          item.is_local_drive ||
          String(item.source_key || '').startsWith('local_drive_') ||
          isGoogleDriveUrl(sourceUrl),
        );
        const driveFileId = isDriveItem ? extractDriveFileId(sourceUrl, item.path) : '';
        const dl = driveFileId
          ? await downloadDriveFileById(driveFileId, tempPath, undefined, sourceUrl)
          : await FileSystem.downloadAsync(sourceUrl, tempPath);
        if (!dl || dl.status < 200 || dl.status >= 300) {
          throw new Error('Could not download video for sharing.');
        }
        localUri = dl.uri;
      }
      await Sharing.shareAsync(localUri, {
        mimeType: videoMimeFromExt(ext),
        dialogTitle: 'Share reel',
      });
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: err?.message || 'Could not share this reel.' });
    } finally {
      if (tempPath) {
        FileSystem.deleteAsync(tempPath, { idempotent: true }).catch(() => {});
      }
      setSharing(false);
    }
  };

  const handleSaveToDevice = async () => {
    if (!item || saving) return;
    setSaving(true);
    setSaveProgress(0);
    setSaveSuccess(false);
    const displayName = item.path?.split(/[/\\]/).pop() || 'Reel video';
    const progressId = startDownloadProgress({
      total: 1,
      fileName: displayName,
      message: 'Saving reel…',
    });
    try {
      const sourceUrl =
        item.download_url ||
        (item.is_local_drive ? item.uri || undefined : undefined) ||
        (item.uri && !item.uri.startsWith('http') ? item.uri : undefined);
      await saveReelToDevice(item.share_id, item.path, (p) => {
        setSaveProgress(p);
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
        sourceKey: item.source_key || '',
      });
      setSaveSuccess(true);
      hapticSuccess();
      finishDownloadProgress(progressId, {
        status: 'success',
        message: 'Saved reel to your gallery',
      });
    } catch (err: any) {
      hapticError();
      finishDownloadProgress(progressId, {
        status: 'error',
        message: err?.message || 'Could not save video to device.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppBottomSheet visible={visible} onClose={onClose} title="Reel Options" maxHeightRatio={0.72}>
      <View style={styles.optionsList}>
        {/* Save to Device */}
        <TouchableOpacity
          style={[styles.optionRow, { borderBottomColor: colors.surfaceBorder }]}
          onPress={() => { void handleSaveToDevice(); }}
          disabled={saving}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Save reel to device gallery"
        >
          <View style={[styles.iconCircle, { backgroundColor: colors.surfaceSoft }]}>
            {saving ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : saveSuccess ? (
              <AppIcon androidName="check" iosName="checkmark" color={colors.success} size={20} />
            ) : (
              <AppIcon androidName="file_download" iosName="arrow.down.to.line" color={colors.text} size={20} />
            )}
          </View>
          <View style={styles.optionTextWrap}>
            <Text style={[styles.optionTitle, { color: colors.text }]}>Save to device</Text>
            <Text style={[styles.optionSubtitle, { color: colors.textMuted }]}>
              {saving
                ? `Downloading… ${Math.round(saveProgress * 100)}%`
                : saveSuccess
                  ? 'Saved to gallery'
                  : 'Download reel to device gallery'}
            </Text>
          </View>
          {!saving && !saveSuccess && (
            <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.textMuted} size={18} />
          )}
        </TouchableOpacity>

        {/* Share to another app */}
        <TouchableOpacity
          style={[styles.optionRow, { borderBottomColor: colors.surfaceBorder }]}
          onPress={() => { void handleShareExternal(); }}
          disabled={sharing}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Share reel to another app"
        >
          <View style={[styles.iconCircle, { backgroundColor: colors.surfaceSoft }]}>
            {sharing ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <AppIcon androidName="ios_share" iosName="square.and.arrow.up" color={colors.text} size={19} />
            )}
          </View>
          <View style={styles.optionTextWrap}>
            <Text style={[styles.optionTitle, { color: colors.text }]}>Share to app</Text>
            <Text style={[styles.optionSubtitle, { color: colors.textMuted }]}>
              {sharing ? 'Preparing video…' : 'Send via WhatsApp, Telegram, or system sheet'}
            </Text>
          </View>
          {!sharing && (
            <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.textMuted} size={18} />
          )}
        </TouchableOpacity>

        {/* Playback Speed */}
        {onPlaybackSpeedChange ? (
          <View style={[styles.speedSection, { borderBottomColor: colors.surfaceBorder }]}>
            <View style={styles.speedHeader}>
              <View style={[styles.iconCircle, { backgroundColor: colors.surfaceSoft }]}>
                <AppIcon androidName="speed" iosName="gauge.with.dots.needle.67percent" color={colors.text} size={20} />
              </View>
              <View style={styles.optionTextWrap}>
                <Text style={[styles.optionTitle, { color: colors.text }]}>Playback speed</Text>
                <Text style={[styles.optionSubtitle, { color: colors.textMuted }]}>
                  Hold anywhere on a reel for instant 2×
                </Text>
              </View>
            </View>
            <View style={styles.speedRow}>
              {SPEED_OPTIONS.map((spd) => {
                const active = Math.abs(playbackSpeed - spd) < 0.01;
                return (
                  <TouchableOpacity
                    key={spd}
                    onPress={() => {
                      hapticSelection();
                      onPlaybackSpeedChange(spd);
                    }}
                    style={[
                      styles.speedChip,
                      {
                        backgroundColor: active ? colors.primarySoft : colors.surfaceSoft,
                        borderColor: active ? colors.primary : colors.surfaceBorder,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={`Set playback speed to ${spd}x`}
                  >
                    <Text style={[styles.speedChipText, { color: active ? colors.primary : colors.textSecondary }]}>
                      {spd}×
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* Auto Scroll */}
        <View style={[styles.optionRow, { borderBottomColor: colors.surfaceBorder }]}>
          <View style={[styles.iconCircle, { backgroundColor: colors.surfaceSoft }]}>
            <AppIcon androidName="swipe_vertical" iosName="arrow.up.and.down" color={colors.text} size={20} />
          </View>
          <View style={styles.optionTextWrap}>
            <Text style={[styles.optionTitle, { color: colors.text }]}>Auto-scroll</Text>
            <Text style={[styles.optionSubtitle, { color: colors.textMuted }]}>
              Play next reel when finished
            </Text>
          </View>
          <Switch
            value={autoScroll}
            onValueChange={(val) => {
              hapticSelection();
              onToggleAutoScroll(val);
            }}
            trackColor={{ false: colors.surfaceBorder, true: colors.primary }}
            thumbColor={Colors.white}
            accessibilityLabel="Toggle auto-scroll"
          />
        </View>

        {/* Sound */}
        <View style={styles.optionRow}>
          <View style={[styles.iconCircle, { backgroundColor: colors.surfaceSoft }]}>
            <AppIcon
              androidName={muted ? 'volume_off' : 'volume_up'}
              iosName={muted ? 'speaker.slash.fill' : 'speaker.wave.2.fill'}
              color={colors.text}
              size={20}
            />
          </View>
          <View style={styles.optionTextWrap}>
            <Text style={[styles.optionTitle, { color: colors.text }]}>Sound</Text>
            <Text style={[styles.optionSubtitle, { color: colors.textMuted }]}>
              {muted ? 'Audio is muted' : 'Playing with sound'}
            </Text>
          </View>
          <Switch
            value={!muted}
            onValueChange={() => {
              hapticSelection();
              onToggleMute();
            }}
            trackColor={{ false: colors.surfaceBorder, true: colors.primary }}
            thumbColor={Colors.white}
            accessibilityLabel="Toggle reel sound"
          />
        </View>

        {/* Remove from Watch History */}
        {Boolean(isHistorySegment && onRemoveFromHistory) && (
          <TouchableOpacity
            style={[
              styles.optionRow,
              { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.surfaceBorder },
            ]}
            onPress={() => {
              onRemoveFromHistory?.();
              onClose();
            }}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Remove from watch history"
          >
            <View style={[styles.iconCircle, { backgroundColor: colors.errorSoft }]}>
              <AppIcon androidName="delete_outline" iosName="trash" color={colors.error} size={20} />
            </View>
            <View style={styles.optionTextWrap}>
              <Text style={[styles.optionTitle, { color: colors.error }]}>Remove from history</Text>
              <Text style={[styles.optionSubtitle, { color: colors.textMuted }]}>
                Remove this reel from your watch history
              </Text>
            </View>
          </TouchableOpacity>
        )}
      </View>
    </AppBottomSheet>
  );
}

const styles = StyleSheet.create({
  optionsList: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.one,
    paddingBottom: Spacing.two,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: Spacing.three,
  },
  speedSection: {
    paddingVertical: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: Spacing.two + 2,
  },
  speedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  speedRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  speedChip: {
    flex: 1,
    minHeight: 36,
    borderRadius: Radius.full,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  speedChipText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  iconCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionTextWrap: {
    flex: 1,
    gap: 2,
  },
  optionTitle: {
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  optionSubtitle: {
    fontSize: TextScale.xs,
  },
});
