import React from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { Colors, AppColors } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';

export type GridTileProps = {
  name: string;
  isFolder: boolean;
  fileCount: number;
  showFolderCount?: boolean;
  fileSizeText: string;
  category: 'image' | 'video' | 'audio' | 'other';
  categoryIcon: string;
  categoryIosIcon: string;
  isMissingOnDisk: boolean;
  thumbUrl: string;
  selectionMode: boolean;
  isSelected: boolean;
  isPartial: boolean;
  isLoadingSelection: boolean;
  onPress: () => void;
  onPressIn?: () => void;
  onLongPress: () => void;
  styles: Record<string, any>;
  colors: AppColors;
};

export const GridTile = React.memo(function GridTile({
  name,
  isFolder,
  fileCount,
  showFolderCount = true,
  fileSizeText,
  category,
  categoryIcon,
  categoryIosIcon,
  isMissingOnDisk,
  thumbUrl,
  selectionMode,
  isSelected,
  isPartial,
  isLoadingSelection,
  onPress,
  onPressIn,
  onLongPress,
  styles,
  colors,
}: GridTileProps) {
  return (
    <Pressable
      style={[
        styles.gridTile,
        {
          backgroundColor: colors.surface,
          borderColor: isSelected || isPartial ? colors.primary : colors.surfaceBorder,
        },
      ]}
      onPress={onPress}
      onPressIn={onPressIn}
      onLongPress={onLongPress}
      delayLongPress={400}
      android_ripple={{ color: colors.primarySoft }}
      accessibilityRole="button"
      accessibilityState={selectionMode ? { selected: isSelected, busy: isLoadingSelection } : undefined}
      accessibilityLabel={
        isFolder
          ? selectionMode
            ? `Toggle folder ${name}`
            : `Open folder ${name}`
          : `Preview ${name}`
      }
    >
      <View
        style={[
          styles.gridTileMedia,
          { backgroundColor: isMissingOnDisk ? colors.warningSoft : colors.surfaceSoft },
        ]}
      >
        {thumbUrl ? (
          <Image
            source={{ uri: thumbUrl }}
            style={styles.gridTileImage}
            contentFit="cover"
            transition={0}
            cachePolicy="memory-disk"
          />
        ) : (
          <AppIcon
            androidName={isFolder ? 'folder' : isMissingOnDisk ? 'cloud_off' : categoryIcon}
            iosName={isFolder ? 'folder.fill' : isMissingOnDisk ? 'icloud.slash' : categoryIosIcon}
            color={isFolder ? colors.primary : isMissingOnDisk ? colors.warning : colors.textMuted}
            size={isFolder ? 36 : 30}
          />
        )}
        {isMissingOnDisk && (
          <View
            style={[
              styles.gridMissingBadge,
              { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder },
            ]}
          >
            <Text style={[styles.gridMissingBadgeText, { color: colors.warning }]}>Missing</Text>
          </View>
        )}
        {!isFolder && category === 'video' && (
          <View style={styles.gridVideoBadge}>
            <AppIcon androidName="play_arrow" iosName="play.fill" color={Colors.white} size={17} />
          </View>
        )}
        {selectionMode && (
          <View
            style={[
              styles.gridSelectBadge,
              isSelected && { backgroundColor: colors.primary, borderColor: colors.primary },
              isPartial && { backgroundColor: colors.primarySoft, borderColor: colors.primary },
            ]}
          >
            {isLoadingSelection ? (
              <ActivityIndicator
                size="small"
                color={isPartial ? colors.primary : colors.white}
                style={styles.gridSelectSpinner}
              />
            ) : isSelected ? (
              <AppIcon androidName="check" iosName="checkmark" color={Colors.white} size={13} />
            ) : isPartial ? (
              <View style={styles.gridPartialDash} />
            ) : null}
          </View>
        )}
      </View>
      <Text style={[styles.gridTileName, { color: colors.text }]} numberOfLines={2}>
        {name}
      </Text>
      {(!isFolder || showFolderCount) && (
        <Text style={[styles.gridTileMeta, { color: colors.textMuted }]} numberOfLines={1}>
          {isFolder ? `${fileCount} ${fileCount === 1 ? 'file' : 'files'}` : fileSizeText}
        </Text>
      )}
    </Pressable>
  );
});
