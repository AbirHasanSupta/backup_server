import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Dimensions,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { useSharedValue, withTiming } from 'react-native-reanimated';
import { AppColors, Colors, Radius, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { EmptyState } from '@/components/ui';
import { hapticSelection } from '@/utils/haptics';
import { DateScrubber } from './DateScrubber';
import {
  TIMELINE_COLUMNS,
  TIMELINE_GAP,
  TIMELINE_HEADER_HEIGHT,
  TimelineFileLike,
  TimelineMonthAnchor,
  TimelineRow,
  buildTimelineRows,
} from './timelineUtils';

const { width: SCREEN_W } = Dimensions.get('window');

function formatDurationShort(sec?: number | null): string {
  const s = Number(sec);
  if (!Number.isFinite(s) || s <= 0) return '';
  const total = Math.floor(s);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

type TimelineTileProps = {
  thumbUrl: string;
  category: 'image' | 'video' | 'audio' | 'other';
  categoryIcon: string;
  categoryIosIcon: string;
  isMissingOnDisk: boolean;
  durationSec?: number | null;
  tileSize: number;
  selectionMode: boolean;
  isSelected: boolean;
  onPress: () => void;
  onPressIn?: () => void;
  onLongPress: () => void;
  colors: AppColors;
};

const TimelineTile = React.memo(function TimelineTile({
  thumbUrl,
  category,
  categoryIcon,
  categoryIosIcon,
  isMissingOnDisk,
  durationSec,
  tileSize,
  selectionMode,
  isSelected,
  onPress,
  onPressIn,
  onLongPress,
  colors,
}: TimelineTileProps) {
  const durLabel = category === 'video' ? formatDurationShort(durationSec) : '';
  return (
    <Pressable
      onPress={onPress}
      onPressIn={onPressIn}
      onLongPress={onLongPress}
      delayLongPress={320}
      style={[
        styles.tile,
        {
          width: tileSize,
          height: tileSize,
          backgroundColor: isMissingOnDisk ? colors.warningSoft : colors.surfaceSoft,
        },
      ]}
      accessibilityRole="button"
      accessibilityLabel={
        selectionMode
          ? `${isSelected ? 'Deselect' : 'Select'} item`
          : category === 'video'
            ? 'Preview video'
            : 'Preview file'
      }
      accessibilityState={selectionMode ? { selected: isSelected } : undefined}
    >
      {thumbUrl ? (
        <Image
          source={{ uri: thumbUrl }}
          style={[styles.tileImg, isSelected && styles.tileImgSelected]}
          contentFit="cover"
          transition={0}
          cachePolicy="memory-disk"
        />
      ) : (
        <AppIcon
          androidName={isMissingOnDisk ? 'cloud_off' : categoryIcon}
          iosName={isMissingOnDisk ? 'icloud.slash' : categoryIosIcon}
          color={isMissingOnDisk ? colors.warning : colors.textMuted}
          size={24}
        />
      )}

      {category === 'video' && !isMissingOnDisk && (
        <View style={styles.videoBadge}>
          <AppIcon androidName="play_arrow" iosName="play.fill" color={Colors.white} size={11} />
          {durLabel ? <Text style={styles.videoDur}>{durLabel}</Text> : null}
        </View>
      )}

      {isMissingOnDisk && (
        <View style={[styles.missingDot, { backgroundColor: colors.warning }]} />
      )}

      {selectionMode && (
        <View
          style={[
            styles.selectCheck,
            {
              backgroundColor: isSelected ? colors.primary : 'rgba(0,0,0,0.35)',
              borderColor: isSelected ? colors.primary : Colors.white,
            },
          ]}
        >
          {isSelected && <AppIcon androidName="check" iosName="checkmark" color={Colors.white} size={13} />}
        </View>
      )}
    </Pressable>
  );
});

export type TimelineViewProps<T extends TimelineFileLike> = {
  files: T[];
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  paddingTop: number;
  paddingBottom: number;
  getCategory: (path: string) => 'image' | 'video' | 'audio' | 'other';
  getCategoryMeta: (category: 'image' | 'video' | 'audio' | 'other') => { icon: string; iosIcon: string };
  getThumbUrl: (file: T, category: 'image' | 'video' | 'audio' | 'other') => string;
  selectedPaths: Set<string>;
  selectionMode: boolean;
  onPressFile: (file: T, timelineFiles: T[]) => void;
  onWarmFile?: (file: T) => void;
  onLongPressFile: (file: T) => void;
  onToggleMonthPaths: (paths: string[]) => void;
  onScroll?: (event: any) => void;
  onScrollEndDrag?: (event: any) => void;
  onMomentumScrollEnd?: (event: any) => void;
  colors: AppColors;
  emptyTitle?: string;
  emptySubtitle?: string;
};

export function TimelineView<T extends TimelineFileLike>({
  files,
  loading,
  refreshing,
  onRefresh,
  paddingTop,
  paddingBottom,
  getCategory,
  getCategoryMeta,
  getThumbUrl,
  selectedPaths,
  selectionMode,
  onPressFile,
  onWarmFile,
  onLongPressFile,
  onToggleMonthPaths,
  onScroll,
  onScrollEndDrag,
  onMomentumScrollEnd,
  colors,
  emptyTitle = 'No files yet',
  emptySubtitle = 'Pull down to refresh your backup timeline.',
}: TimelineViewProps<T>) {
  const listRef = useRef<FlatList<TimelineRow<T>>>(null);
  const [containerHeight, setContainerHeight] = useState(600);
  const [containerWidth, setContainerWidth] = useState(SCREEN_W);
  const scrollRatioSV = useSharedValue(0);
  const scrubberVisibleSV = useSharedValue(0);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDraggingScrubberRef = useRef(false);

  const tileSize = useMemo(
    () => Math.floor((containerWidth - TIMELINE_GAP * (TIMELINE_COLUMNS - 1)) / TIMELINE_COLUMNS),
    [containerWidth],
  );

  const timeline = useMemo(
    () => buildTimelineRows(files, TIMELINE_COLUMNS, tileSize),
    [files, tileSize],
  );

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, []);

  const scheduleHideScrubber = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      if (!isDraggingScrubberRef.current) {
        scrubberVisibleSV.value = withTiming(0, { duration: 280 });
      }
    }, 1400);
  }, [scrubberVisibleSV]);

  const handleListScroll = useCallback(
    (e: any) => {
      onScroll?.(e);
      if (isDraggingScrubberRef.current) return;
      const offsetY = e?.nativeEvent?.contentOffset?.y ?? 0;
      const contentH = e?.nativeEvent?.contentSize?.height ?? timeline.totalHeight;
      const layoutH = e?.nativeEvent?.layoutMeasurement?.height ?? containerHeight;
      const maxScroll = Math.max(1, contentH - layoutH);
      scrollRatioSV.value = Math.min(1, Math.max(0, offsetY / maxScroll));
      scrubberVisibleSV.value = withTiming(1, { duration: 140 });
      scheduleHideScrubber();
    },
    [onScroll, timeline.totalHeight, containerHeight, scrollRatioSV, scrubberVisibleSV, scheduleHideScrubber],
  );

  const handleScrubToOffset = useCallback(
    (offsetY: number, _anchor: TimelineMonthAnchor) => {
      const maxOffset = Math.max(0, timeline.totalHeight + paddingTop + paddingBottom - containerHeight);
      listRef.current?.scrollToOffset({
        offset: Math.min(maxOffset, Math.max(0, offsetY)),
        animated: false,
      });
    },
    [timeline.totalHeight, paddingTop, paddingBottom, containerHeight],
  );

  const handleDragStateChange = useCallback(
    (dragging: boolean) => {
      isDraggingScrubberRef.current = dragging;
      if (dragging) {
        if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      } else {
        scheduleHideScrubber();
      }
    },
    [scheduleHideScrubber],
  );

  const getItemLayout = useCallback(
    (_data: ArrayLike<TimelineRow<T>> | null | undefined, index: number) => ({
      length: timeline.rowHeights[index] ?? 0,
      offset: (timeline.rowOffsets[index] ?? 0) + paddingTop,
      index,
    }),
    [timeline.rowHeights, timeline.rowOffsets, paddingTop],
  );

  const renderRow = useCallback(
    ({ item }: { item: TimelineRow<T> }) => {
      if (item.type === 'header') {
        const allSelected =
          selectionMode && item.paths.length > 0 && item.paths.every((p) => selectedPaths.has(p));
        return (
          <TouchableOpacity
            disabled={!selectionMode}
            onPress={() => {
              hapticSelection();
              onToggleMonthPaths(item.paths);
            }}
            activeOpacity={0.7}
            style={[
              styles.headerRow,
              {
                height: TIMELINE_HEADER_HEIGHT,
                backgroundColor: colors.bg,
              },
            ]}
            accessibilityRole={selectionMode ? 'button' : 'header'}
            accessibilityLabel={
              selectionMode
                ? `${allSelected ? 'Deselect' : 'Select'} all ${item.count} items in ${item.label}`
                : `${item.label}, ${item.count} items`
            }
          >
            <Text style={[styles.headerTitle, { color: colors.text }]} numberOfLines={1}>
              {item.label}
            </Text>
            <View style={styles.headerMeta}>
              <Text style={[styles.headerCount, { color: colors.textMuted }]}>
                {item.count.toLocaleString()}
              </Text>
              {selectionMode && (
                <View
                  style={[
                    styles.headerCheck,
                    {
                      backgroundColor: allSelected ? colors.primary : 'transparent',
                      borderColor: allSelected ? colors.primary : colors.textMuted,
                    },
                  ]}
                >
                  {allSelected && (
                    <AppIcon androidName="check" iosName="checkmark" color={Colors.white} size={11} />
                  )}
                </View>
              )}
            </View>
          </TouchableOpacity>
        );
      }

      return (
        <View style={styles.tilesRow}>
          {item.items.map((file) => {
            const cat = getCategory(file.path);
            const meta = getCategoryMeta(cat);
            const isMissing = Boolean(file.missing_on_disk);
            const thumb = isMissing ? '' : getThumbUrl(file, cat);
            const isSel = selectedPaths.has(file.path);
            return (
              <TimelineTile
                key={file.path}
                thumbUrl={thumb}
                category={cat}
                categoryIcon={meta.icon}
                categoryIosIcon={meta.iosIcon}
                isMissingOnDisk={isMissing}
                durationSec={file.duration_sec ?? file.duration}
                tileSize={tileSize}
                selectionMode={selectionMode}
                isSelected={isSel}
                onPress={() => onPressFile(file, timeline.flatFiles)}
                onPressIn={onWarmFile ? () => onWarmFile(file) : undefined}
                onLongPress={() => onLongPressFile(file)}
                colors={colors}
              />
            );
          })}
        </View>
      );
    },
    [
      selectionMode,
      selectedPaths,
      onToggleMonthPaths,
      colors,
      getCategory,
      getCategoryMeta,
      getThumbUrl,
      tileSize,
      onPressFile,
      onWarmFile,
      onLongPressFile,
      timeline.flatFiles,
    ],
  );

  if (loading && !timeline.rows.length) {
    return (
      <View style={[styles.center, { paddingTop }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.loadingText, { color: colors.textMuted }]}>Loading timeline…</Text>
      </View>
    );
  }

  return (
    <View
      style={styles.root}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        if (width > 0) setContainerWidth(width);
        if (height > 0) setContainerHeight(height);
      }}
    >
      <FlatList
        ref={listRef}
        data={timeline.rows}
        keyExtractor={(row) => row.key}
        renderItem={renderRow}
        getItemLayout={getItemLayout}
        stickyHeaderIndices={timeline.rows.length > 0 ? timeline.stickyHeaderIndices : undefined}
        contentContainerStyle={{
          paddingTop,
          paddingBottom,
        }}
        showsVerticalScrollIndicator={false}
        onScroll={handleListScroll}
        onScrollEndDrag={onScrollEndDrag}
        onMomentumScrollEnd={onMomentumScrollEnd}
        scrollEventThrottle={16}
        // Keep false on Android so stickyHeaderIndices never flicker or disappear on fast scrub.
        removeClippedSubviews={false}
        initialNumToRender={14}
        maxToRenderPerBatch={10}
        windowSize={9}
        extraData={[selectedPaths, selectionMode]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressViewOffset={paddingTop}
          />
        }
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <EmptyState
              icon="photo_library"
              iosIcon="photo.on.rectangle"
              title={emptyTitle}
              subtitle={emptySubtitle}
              tone="muted"
            />
          </View>
        }
      />

      <DateScrubber
        anchors={timeline.monthAnchors}
        trackTop={paddingTop + Spacing.two}
        trackBottom={paddingBottom + Spacing.two}
        containerHeight={containerHeight}
        scrollRatioSV={scrollRatioSV}
        visibleSV={scrubberVisibleSV}
        onScrubToOffset={handleScrubToOffset}
        onDragStateChange={handleDragStateChange}
        colors={colors}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
  },
  loadingText: {
    fontSize: TextScale.sm,
    fontWeight: '600',
  },
  emptyWrap: {
    paddingVertical: 48,
    paddingHorizontal: Spacing.four,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.four,
  },
  headerTitle: {
    fontSize: TextScale.sm,
    fontWeight: '800',
    flex: 1,
  },
  headerMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  headerCount: {
    fontSize: TextScale.xs,
    fontWeight: '600',
  },
  headerCheck: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tilesRow: {
    flexDirection: 'row',
    gap: TIMELINE_GAP,
    marginBottom: TIMELINE_GAP,
  },
  tile: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  tileImg: {
    width: '100%',
    height: '100%',
  },
  tileImgSelected: {
    opacity: 0.72,
    transform: [{ scale: 0.94 }],
  },
  videoBadge: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(0,0,0,0.62)',
  },
  videoDur: {
    color: Colors.white,
    fontSize: 10,
    fontWeight: '700',
  },
  missingDot: {
    position: 'absolute',
    top: 5,
    left: 5,
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  selectCheck: {
    position: 'absolute',
    top: 5,
    right: 5,
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
