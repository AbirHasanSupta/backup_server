import React, { useMemo } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from '@/components/AppIcon';
import { AnimatedListItem } from '@/components/AnimatedListItem';
import { Colors, Radius, Spacing, TextScale } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';
import { hapticLight } from '@/utils/haptics';

export type AlbumMediaFilter = 'all' | 'photos' | 'videos';

export type AlbumDetailItem = {
  id?: number;
  source_type: string;
  source_id: string;
  relative_path: string;
  is_video: boolean;
};

export type AlbumDetailModalProps = {
  visible: boolean;
  title: string;
  subtitleMeta?: string;
  shareAccessibilityLabel: string;
  items: AlbumDetailItem[];
  loading: boolean;
  mediaFilter: AlbumMediaFilter;
  onMediaFilterChange: (next: AlbumMediaFilter) => void;
  onClose: () => void;
  onShare: () => void;
  onOpenItem: (filteredIndex: number) => void;
  getThumbUrl: (item: AlbumDetailItem) => string | undefined;
  emptyLabel?: string;
  headerContent?: React.ReactNode;
  keyPrefix?: string;
};

/**
 * Unified detail modal for both Place clusters and Trip albums.
 * Eliminates duplication between PlaceDetailModal and TripDetailModal while
 * supporting an optional map card header for Trips.
 */
export function AlbumDetailModal({
  visible,
  title,
  subtitleMeta,
  shareAccessibilityLabel,
  items,
  loading,
  mediaFilter,
  onMediaFilterChange,
  onClose,
  onShare,
  onOpenItem,
  getThumbUrl,
  emptyLabel,
  headerContent,
  keyPrefix = 'album',
}: AlbumDetailModalProps) {
  const { colors, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const gridGap = Spacing.two;
  const cols = 3;
  const cellSize = (width - Spacing.four * 2 - gridGap * (cols - 1)) / cols;

  const { photoCount, videoCount, filteredItems } = useMemo(() => {
    let photos = 0;
    let videos = 0;
    for (const it of items) {
      if (it.is_video) videos++;
      else photos++;
    }
    const filtered =
      mediaFilter === 'photos'
        ? items.filter((it) => !it.is_video)
        : mediaFilter === 'videos'
          ? items.filter((it) => it.is_video)
          : items;
    return { photoCount: photos, videoCount: videos, filteredItems: filtered };
  }, [items, mediaFilter]);

  const countLabel = loading
    ? 'Loading…'
    : items.length === 0
      ? '0 items'
      : videoCount > 0 && photoCount > 0
        ? `${photoCount} photo${photoCount !== 1 ? 's' : ''}, ${videoCount} video${videoCount !== 1 ? 's' : ''}`
        : videoCount > 0
          ? `${videoCount} video${videoCount !== 1 ? 's' : ''}`
          : `${photoCount} photo${photoCount !== 1 ? 's' : ''}`;

  const subtitle = subtitleMeta ? `${subtitleMeta} · ${countLabel}` : countLabel;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { backgroundColor: colors.bg }]}>
        <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />
        <View style={[styles.header, { paddingTop: insets.top + Spacing.three, borderBottomColor: colors.surfaceBorder }]}>
          <TouchableOpacity
            style={[styles.iconBtn, { backgroundColor: colors.surfaceSoft }]}
            onPress={onClose}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <AppIcon androidName="close" iosName="xmark" color={colors.text} size={22} />
          </TouchableOpacity>
          <View style={styles.headerCenter}>
            <Text style={[styles.headerTitle, { color: colors.text }]} numberOfLines={1}>
              {title}
            </Text>
            <Text style={[styles.headerSubtitle, { color: colors.textSecondary }]} numberOfLines={1}>
              {subtitle}
            </Text>
          </View>
          <TouchableOpacity
            style={[
              styles.iconBtn,
              { backgroundColor: colors.surfaceSoft, opacity: items.length === 0 ? 0.4 : 1 },
            ]}
            onPress={onShare}
            disabled={items.length === 0}
            accessibilityRole="button"
            accessibilityLabel={shareAccessibilityLabel}
          >
            <AppIcon androidName="post_add" iosName="square.and.arrow.up.on.square" color={colors.text} size={20} />
          </TouchableOpacity>
        </View>

        {items.length > 0 && !loading && (
          <View style={[styles.filterBarWrap, { backgroundColor: colors.bg }]}>
            <View style={[styles.filterBar, { backgroundColor: colors.surfaceSoft }]}>
              {(
                [
                  { id: 'all', label: `All (${items.length})` },
                  { id: 'photos', label: `Photos (${photoCount})`, icon: 'photo', ios: 'photo' },
                  { id: 'videos', label: `Videos (${videoCount})`, icon: 'videocam', ios: 'video' },
                ] as { id: AlbumMediaFilter; label: string; icon?: string; ios?: string }[]
              ).map((tab) => {
                const active = mediaFilter === tab.id;
                return (
                  <TouchableOpacity
                    key={tab.id}
                    style={[
                      styles.filterBtn,
                      active && { backgroundColor: colors.primary },
                    ]}
                    onPress={() => {
                      hapticLight();
                      onMediaFilterChange(tab.id);
                    }}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={tab.label}
                  >
                    {tab.icon ? (
                      <AppIcon
                        androidName={tab.icon}
                        iosName={tab.ios}
                        color={active ? colors.white : colors.textSecondary}
                        size={13}
                      />
                    ) : null}
                    <Text
                      style={[
                        styles.filterBtnText,
                        { color: active ? colors.white : colors.textSecondary },
                      ]}
                      numberOfLines={1}
                    >
                      {tab.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        )}

        {loading ? (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : (
          <FlatList
            data={filteredItems}
            keyExtractor={(item, idx) =>
              `${keyPrefix}_${item.id ?? ''}_${item.source_type}:${item.source_id}:${item.relative_path}:${idx}`
            }
            numColumns={cols}
            contentContainerStyle={{
              padding: Spacing.four,
              paddingBottom: insets.bottom + Spacing.six,
              gap: gridGap,
            }}
            columnWrapperStyle={{ gap: gridGap }}
            ListHeaderComponent={headerContent ? <View style={{ marginBottom: Spacing.two }}>{headerContent}</View> : null}
            ListEmptyComponent={
              <View style={styles.centeredEmpty}>
                <AppIcon androidName="perm_media" iosName="photo.on.rectangle" color={colors.textMuted} size={32} />
                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                  {emptyLabel ??
                    (mediaFilter === 'videos'
                      ? 'No videos found here.'
                      : 'No photos found here.')}
                </Text>
              </View>
            }
            renderItem={({ item, index }) => (
              <AnimatedListItem index={index}>
                <TouchableOpacity
                  style={[
                    styles.cell,
                    { width: cellSize, height: cellSize, backgroundColor: colors.surfaceSoft },
                  ]}
                  onPress={() => onOpenItem(index)}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel={item.is_video ? 'Open video preview' : 'Open photo preview'}
                >
                  <Image
                    source={{ uri: getThumbUrl(item) }}
                    style={styles.cellImage}
                    contentFit="cover"
                    transition={0}
                    cachePolicy="memory-disk"
                  />
                  {item.is_video && (
                    <View style={styles.videoBadge}>
                      <AppIcon androidName="play_arrow" iosName="play.fill" color={Colors.white} size={14} />
                    </View>
                  )}
                </TouchableOpacity>
              </AnimatedListItem>
            )}
            showsVerticalScrollIndicator={false}
          />
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10,
    elevation: 10,
  },
  headerCenter: {
    flex: 1,
    minWidth: 0,
  },
  headerTitle: {
    fontSize: TextScale.md,
    fontWeight: '800',
  },
  headerSubtitle: {
    fontSize: TextScale.xs,
    fontWeight: '500',
    marginTop: 1,
  },
  filterBarWrap: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.one,
  },
  filterBar: {
    flexDirection: 'row',
    borderRadius: Radius.full,
    padding: 3,
    gap: 3,
  },
  filterBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 7,
    paddingHorizontal: Spacing.two,
    borderRadius: Radius.full,
  },
  filterBtnText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centeredEmpty: {
    paddingVertical: Spacing.nine,
    alignItems: 'center',
    gap: Spacing.two,
  },
  emptyText: {
    fontSize: TextScale.sm,
    textAlign: 'center',
  },
  cell: {
    borderRadius: Radius.md,
    overflow: 'hidden',
  },
  cellImage: {
    width: '100%',
    height: '100%',
  },
  videoBadge: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: Radius.full,
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
