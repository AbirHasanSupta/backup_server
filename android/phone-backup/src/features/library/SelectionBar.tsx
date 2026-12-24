import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { AppColors, BottomTabInset, Spacing } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';

export type SelectionBarProps = {
  allSelectedMissing: boolean;
  isOffline: boolean;
  isShareDisabled: boolean;
  isDownloadDisabled: boolean;
  onRemoveMissing: () => void;
  onDeleteMissing: () => void;
  onShare: () => void;
  onDownload: () => void;
  styles: Record<string, any>;
  colors: AppColors;
};

export function SelectionBar({
  allSelectedMissing,
  isOffline,
  isShareDisabled,
  isDownloadDisabled,
  onRemoveMissing,
  onDeleteMissing,
  onShare,
  onDownload,
  styles,
  colors,
}: SelectionBarProps) {
  if (allSelectedMissing) {
    return (
      <View collapsable={false} style={[styles.fabContainer, { bottom: BottomTabInset + Spacing.four }]}>
        <TouchableOpacity
          activeOpacity={0.82}
          style={[
            styles.fabBtn,
            { backgroundColor: colors.surface, borderWidth: 1.5, borderColor: colors.warningBorder },
            isOffline && styles.disabledBtn,
          ]}
          onPress={onRemoveMissing}
          disabled={isOffline}
          accessibilityRole="button"
          accessibilityLabel="Remove selected missing files from backup list"
        >
          <AppIcon androidName="delete_sweep" iosName="minus.circle" color={colors.warning} size={18} />
          <Text style={[styles.fabShareText, { color: colors.warning }]}>Remove</Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.82}
          style={[styles.fabBtn, { backgroundColor: colors.error }, isOffline && styles.disabledBtn]}
          onPress={onDeleteMissing}
          disabled={isOffline}
          accessibilityRole="button"
          accessibilityLabel="Delete selected files from server disk and backup list"
        >
          <AppIcon androidName="delete_forever" iosName="trash.fill" color={colors.white} size={18} />
          <Text style={styles.fabDownloadText}>Delete</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View collapsable={false} style={[styles.fabContainer, { bottom: BottomTabInset + Spacing.four }]}>
      <TouchableOpacity
        activeOpacity={0.82}
        style={[styles.fabBtn, styles.fabShareBtn, isShareDisabled && styles.disabledBtn]}
        onPress={onShare}
        disabled={isShareDisabled}
        accessibilityRole="button"
        accessibilityLabel="Share selected files"
      >
        <AppIcon androidName="share" iosName="square.and.arrow.up" color={colors.primary} size={18} />
        <Text style={[styles.fabShareText, { color: colors.primary }]}>Share</Text>
      </TouchableOpacity>

      <TouchableOpacity
        activeOpacity={0.85}
        style={[styles.fabBtn, styles.fabDownloadBtn, isDownloadDisabled && styles.disabledBtn]}
        onPress={onDownload}
        accessibilityRole="button"
        accessibilityLabel="Download selected files"
      >
        <AppIcon androidName="download" iosName="arrow.down.circle" color={colors.white} size={18} />
        <Text style={styles.fabDownloadText}>Download</Text>
      </TouchableOpacity>
    </View>
  );
}
