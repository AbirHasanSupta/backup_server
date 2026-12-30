import React from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from '@/components/AppIcon';
import { DownloadProgressPill } from '@/components/ui/DownloadProgressPill';
import { useDownloadProgress } from '@/utils/downloadProgressStore';
import { Colors, AppColors, Radius, Spacing, TextScale } from '@/constants/theme';

export type PostGridItem = {
  path: string;
  share_id?: number | string;
  is_video?: boolean;
};

export type PostItemsModalProps<T extends PostGridItem> = {
  visible: boolean;
  items: T[];
  videoItems: T[];
  colors: AppColors;
  getThumbnail: (entry: T) => string;
  isVideoItem: (entry: T) => boolean;
  onClose: () => void;
  onOpenReels: (videos: T[]) => void;
  onDownloadPost: (items: T[]) => void;
  onPreview: (entry: T, allItems: T[]) => void;
};

export function PostItemsModal<T extends PostGridItem>({
  visible,
  items,
  videoItems,
  colors,
  getThumbnail,
  isVideoItem,
  onClose,
  onOpenReels,
  onDownloadPost,
  onPreview,
}: PostItemsModalProps<T>) {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const iconOnlyActions = windowWidth < 360 || fontScale > 1.25;
  const dlProgress = useDownloadProgress();
  const isDownloadingActive = dlProgress?.status === 'preparing' || dlProgress?.status === 'downloading';
  if (!visible) return null;

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View
        style={[
          styles.root,
          {
            backgroundColor: colors.bg,
            paddingTop: Math.max(insets.top, 12),
            paddingBottom: Math.max(insets.bottom, 12),
          },
        ]}
      >
        <View style={[styles.header, { borderBottomColor: colors.surfaceBorder }]}>
          <View style={styles.titleBlock}>
            <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>Post items</Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]} numberOfLines={1}>
              {items.length} {items.length === 1 ? 'item' : 'items'}
            </Text>
          </View>
          <View style={styles.headerActionsRow}>
            {videoItems.length > 0 && (
              <TouchableOpacity
                style={[
                  styles.actionPill,
                  iconOnlyActions && styles.actionPillIconOnly,
                  { backgroundColor: colors.primarySoft },
                ]}
                onPress={() => {
                  onClose();
                  onOpenReels(videoItems);
                }}
                activeOpacity={0.75}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={`Open ${videoItems.length} post videos in Reels`}
              >
                <AppIcon androidName="movie" iosName="play.rectangle" color={colors.primary} size={16} />
                {!iconOnlyActions && (
                  <Text style={[styles.actionPillText, { color: colors.primary }]}>Reels</Text>
                )}
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={[
                styles.actionPill,
                iconOnlyActions && styles.actionPillIconOnly,
                { backgroundColor: colors.primary, opacity: isDownloadingActive ? 0.8 : 1 },
              ]}
              onPress={() => {
                onDownloadPost(items);
              }}
              disabled={isDownloadingActive}
              activeOpacity={0.75}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`Download all ${items.length} post items`}
            >
              {isDownloadingActive ? (
                <ActivityIndicator size="small" color={colors.white} />
              ) : (
                <AppIcon androidName="download" iosName="arrow.down.circle" color={colors.white} size={16} />
              )}
              {!iconOnlyActions && (
                <Text style={[styles.actionPillText, { color: colors.white }]}>
                  {isDownloadingActive && dlProgress
                    ? (dlProgress.percent > 0 ? `${dlProgress.percent}%` : 'Saving…')
                    : 'Save all'}
                </Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              onPress={onClose}
              style={[styles.closeBtn, { backgroundColor: colors.surfaceSoft }]}
              activeOpacity={0.7}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Close post items"
            >
              <AppIcon androidName="close" iosName="xmark" color={colors.textSecondary} size={18} />
            </TouchableOpacity>
          </View>
        </View>
        <FlatList
          data={items}
          numColumns={3}
          keyExtractor={(entry, idx) =>
            entry.share_id != null ? `post-item:${entry.share_id}` : `${entry.path}:${idx}`
          }
          contentContainerStyle={styles.grid}
          columnWrapperStyle={styles.row}
          renderItem={({ item: entry }) => {
            const isVideo = isVideoItem(entry);
            const label = entry.path.split(/[/\\]/).pop() || entry.path;
            const thumbUrl = getThumbnail(entry);
            return (
              <TouchableOpacity
                style={[styles.cell, { backgroundColor: colors.surfaceSoft }]}
                onPress={() => {
                  onClose();
                  onPreview(entry, items);
                }}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={`Preview ${label}`}
              >
                {thumbUrl ? (
                  <Image
                    source={{ uri: thumbUrl }}
                    style={styles.image}
                    contentFit="cover"
                    transition={0}
                    cachePolicy="memory-disk"
                  />
                ) : (
                  <View style={styles.placeholder}>
                    <AppIcon
                      androidName={isVideo ? 'videocam' : 'image'}
                      iosName={isVideo ? 'video' : 'photo'}
                      color={colors.textMuted}
                      size={24}
                    />
                  </View>
                )}
                {isVideo && (
                  <View style={styles.videoBadge}>
                    <AppIcon androidName="play_arrow" iosName="play.fill" color={Colors.white} size={16} />
                  </View>
                )}
                <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
                  {label}
                </Text>
              </TouchableOpacity>
            );
          }}
        />
        <DownloadProgressPill topOffset={Math.max(insets.top, 12) + 56} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
  },
  headerActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    flexShrink: 0,
  },
  title: {
    fontSize: TextScale.md,
    fontWeight: '800',
  },
  subtitle: {
    fontSize: TextScale.xs,
    fontWeight: '600',
    marginTop: 1,
  },
  actionPill: {
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.full,
  },
  actionPillIconOnly: {
    width: 36,
    paddingHorizontal: 0,
  },
  actionPillText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10,
    elevation: 10,
  },
  grid: {
    padding: Spacing.three,
    gap: Spacing.two,
  },
  row: {
    gap: Spacing.two,
  },
  cell: {
    flex: 1,
    maxWidth: '32%',
    aspectRatio: 1,
    borderRadius: Radius.md,
    overflow: 'hidden',
    position: 'relative',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  placeholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 5,
    paddingVertical: 3,
    fontSize: 10,
    fontWeight: '700',
    backgroundColor: 'rgba(0,0,0,0.45)',
    color: Colors.white,
  },
});
