import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Dimensions,
  FlatList,
  Platform,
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
  TimelineHeaderRow,
  TimelineMonthAnchor,
  TimelineMonthCount,
  TimelineRow,
  buildTimelineRows,
  buildTimelineRowsPresorted,
  findRowIndexAtOffset,
} from './timelineUtils';

const { width: SCREEN_W } = Dimensions.get('window');
const PREFETCH_AHEAD_ROWS = 6; // 18 tiles ahead
const PREFETCH_BEHIND_ROWS = 2; // 6 tiles behind
const PREFETCH_CACHE_CAP = 500;

function formatDurationShort(sec?: number | null): string {
  const s = Number(sec);
  if (!Number.isFinite(s) || s <= 0) return '';
  const total = Math.floor(s);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

type TimelineTileProps<T extends TimelineFileLike> = {
  file: T;
  flatIndex: number;
  thumbUrl: string;
  category: 'image' | 'video' | 'audio' | 'other';
  categoryIcon: string;
  categoryIosIcon: string;
  isMissingOnDisk: boolean;
  tileSize: number;
  selectionMode: boolean;
  isSelected: boolean;
  onPressTile: (file: T, flatIndex: number) => void;
  onWarmTile?: (file: T) => void;
  onLongPressTile: (file: T) => void;
  colors: AppColors;
};

const TimelineTileInner = <T extends TimelineFileLike>({
  file,
  flatIndex,
  thumbUrl,
  category,
  categoryIcon,
  categoryIosIcon,
  isMissingOnDisk,
  tileSize,
  selectionMode,
  isSelected,
  onPressTile,
  onWarmTile,
  onLongPressTile,
  colors,
}: TimelineTileProps<T>) => {
  const durLabel = category === 'video' ? formatDurationShort(file.duration_sec ?? file.duration) : '';

  const handlePress = useCallback(() => {
    onPressTile(file, flatIndex);
  }, [onPressTile, file, flatIndex]);

  const handlePressIn = useCallback(() => {
    onWarmTile?.(file);
  }, [onWarmTile, file]);

  const handleLongPress = useCallback(() => {
    onLongPressTile(file);
  }, [onLongPressTile, file]);

  return (
    <Pressable
      onPress={handlePress}
      onPressIn={onWarmTile ? handlePressIn : undefined}
      onLongPress={handleLongPress}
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
          recyclingKey={file.path}
          style={[styles.tileImg, isSelected && styles.tileImgSelected]}
          contentFit="cover"
          transition={0}
          cachePolicy="memory-disk"
          decodeFormat="rgb"
          allowDownscaling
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
};

const TimelineTile = React.memo(TimelineTileInner) as typeof TimelineTileInner;

type TimelineHeaderViewProps = {
  item: TimelineHeaderRow;
  selectionMode: boolean;
  allSelected: boolean;
  onToggleMonthPaths: (paths: string[]) => void;
  colors: AppColors;
};

const TimelineHeaderView = React.memo(function TimelineHeaderView({
  item,
  selectionMode,
  allSelected,
  onToggleMonthPaths,
  colors,
}: TimelineHeaderViewProps) {
  const handlePress = useCallback(() => {
    hapticSelection();
    onToggleMonthPaths(item.paths);
  }, [onToggleMonthPaths, item.paths]);

  return (
    <TouchableOpacity
      disabled={!selectionMode}
      onPress={handlePress}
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
});

type TimelineTilesRowViewProps<T extends TimelineFileLike> = {
  items: T[];
  startIndex: number;
  tileSize: number;
  selectionMode: boolean;
  /** Compact bitmask (bit i = tile i selected) so toggling one tile only re-renders its own row. */
  selectionMask: number;
  getCategory: (path: string) => 'image' | 'video' | 'audio' | 'other';
  getCategoryMeta: (category: 'image' | 'video' | 'audio' | 'other') => { icon: string; iosIcon: string };
  getThumbUrl: (file: T, category: 'image' | 'video' | 'audio' | 'other') => string;
  onPressTile: (file: T, flatIndex: number) => void;
  onWarmTile?: (file: T) => void;
  onLongPressTile: (file: T) => void;
  colors: AppColors;
};

const TimelineTilesRowInner = <T extends TimelineFileLike>({
  items,
  startIndex,
  tileSize,
  selectionMode,
  selectionMask,
  getCategory,
  getCategoryMeta,
  getThumbUrl,
  onPressTile,
  onWarmTile,
  onLongPressTile,
  colors,
}: TimelineTilesRowViewProps<T>) => {
  return (
    <View style={styles.tilesRow}>
      {items.map((file, colIdx) => {
        const cat = getCategory(file.path);
        const meta = getCategoryMeta(cat);
        const isMissing = Boolean(file.missing_on_disk);
        const thumb = isMissing ? '' : getThumbUrl(file, cat);
        const isSel = (selectionMask & (1 << colIdx)) !== 0;
        return (
          <TimelineTile
            key={file.path}
            file={file}
            flatIndex={startIndex + colIdx}
            thumbUrl={thumb}
            category={cat}
            categoryIcon={meta.icon}
            categoryIosIcon={meta.iosIcon}
            isMissingOnDisk={isMissing}
            tileSize={tileSize}
            selectionMode={selectionMode}
            isSelected={isSel}
            onPressTile={onPressTile}
            onWarmTile={onWarmTile}
            onLongPressTile={onLongPressTile}
            colors={colors}
          />
        );
      })}
    </View>
  );
};

const TimelineTilesRowView = React.memo(TimelineTilesRowInner) as typeof TimelineTilesRowInner;

export type TimelineViewProps<T extends TimelineFileLike> = {
  files: T[];
  /** Set true when files are already ordered newest-first by the server (skips client sort). */
  presorted?: boolean;
  /** Optional full-library month summary from the server for instant DateScrubber anchors. */
  monthCounts?: TimelineMonthCount[];
  loading: boolean;
  loadingMore?: boolean;
  hasMore?: boolean;
  onLoadMore?: () => void;
  onJumpToMonth?: (anchor: TimelineMonthAnchor) => void;
  /** True when the user jumped via DateScrubber into an older slice away from latest. */
  isJumped?: boolean;
  /** Incremented whenever the view should reset scroll back to offset 0 (e.g. after a jump). */
  resetScrollSignal?: number;
  onBackToLatest?: () => void;
  refreshing: boolean;
  onRefresh: () => void;
  paddingTop: number;
  paddingBottom: number;
  getCategory: (path: string) => 'image' | 'video' | 'audio' | 'other';
  getCategoryMeta: (category: 'image' | 'video' | 'audio' | 'other') => { icon: string; iosIcon: string };
  getThumbUrl: (file: T, category: 'image' | 'video' | 'audio' | 'other') => string;
  selectedPaths: Set<string>;
  selectionMode: boolean;
  onPressFile: (file: T, timelineFiles: T[], flatIndex?: number) => void;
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
  presorted = false,
  monthCounts,
  loading,
  loadingMore = false,
  hasMore = false,
  onLoadMore,
  onJumpToMonth,
  isJumped = false,
  resetScrollSignal = 0,
  onBackToLatest,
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
  const scrubberVisibleRef = useRef(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDraggingScrubberRef = useRef(false);
  const lastOffsetRef = useRef(0);
  const prefetchedUrlsRef = useRef<Set<string>>(new Set());

  const [floatingMonth, setFloatingMonth] = useState<{ key: string; label: string; count: number } | null>(null);
  const floatingMonthKeyRef = useRef<string>('');

  const tileSize = useMemo(
    () => Math.floor((containerWidth - TIMELINE_GAP * (TIMELINE_COLUMNS - 1)) / TIMELINE_COLUMNS),
    [containerWidth],
  );

  const timeline = useMemo(
    () =>
      presorted
        ? buildTimelineRowsPresorted(files, TIMELINE_COLUMNS, tileSize, monthCounts)
        : buildTimelineRows(files, TIMELINE_COLUMNS, tileSize),
    [files, presorted, tileSize, monthCounts],
  );

  // Mirror flatFiles in a ref so tile press callback stays referentially stable
  // across pagination appends and never invalidates React.memo on mounted tiles.
  const flatFilesRef = useRef<T[]>(timeline.flatFiles);
  flatFilesRef.current = timeline.flatFiles;

  const onPressFileRef = useRef(onPressFile);
  onPressFileRef.current = onPressFile;

  const handlePressTile = useCallback((file: T, flatIndex: number) => {
    onPressFileRef.current(file, flatFilesRef.current, flatIndex);
  }, []);

  // Reset scroll position to top cleanly after jumping to a month slice or returning to latest
  useEffect(() => {
    if (resetScrollSignal > 0) {
      lastOffsetRef.current = 0;
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
      if (timeline.estimatedTotalHeight <= 0 || !isJumped) {
        scrollRatioSV.value = 0;
      }
    }
  }, [resetScrollSignal, isJumped, timeline.estimatedTotalHeight, scrollRatioSV]);

  // Precompute loaded paths per month key so the floating sticky header can
  // also act as an interactive select-all toggle during selectionMode.
  const monthPathsByKey = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const row of timeline.rows) {
      if (row.type === 'header') {
        const existing = map.get(row.monthKey);
        if (existing) existing.push(...row.paths);
        else map.set(row.monthKey, row.paths);
      }
    }
    return map;
  }, [timeline.rows]);

  const floatingMonthPaths = useMemo(
    () => (floatingMonth ? (monthPathsByKey.get(floatingMonth.key) ?? []) : []),
    [floatingMonth, monthPathsByKey],
  );
  const floatingAllSelected =
    selectionMode && floatingMonthPaths.length > 0 && floatingMonthPaths.every((p) => selectedPaths.has(p));

  const handleFloatingHeaderPress = useCallback(() => {
    if (!selectionMode || !floatingMonthPaths.length) return;
    hapticSelection();
    onToggleMonthPaths(floatingMonthPaths);
  }, [selectionMode, floatingMonthPaths, onToggleMonthPaths]);

  // Reset prefetch dedupe cache when the source list is replaced cleanly
  useEffect(() => {
    if (files.length === 0) {
      prefetchedUrlsRef.current.clear();
      floatingMonthKeyRef.current = '';
      setFloatingMonth(null);
    }
  }, [files.length]);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, []);

  // Keep floating header initialized once rows exist
  useEffect(() => {
    if (!timeline.rows.length) {
      floatingMonthKeyRef.current = '';
      setFloatingMonth(null);
      return;
    }
    const idx = Math.max(0, findRowIndexAtOffset(timeline.rowOffsets, Math.max(0, lastOffsetRef.current - paddingTop)));
    const key = timeline.rowMonthKeys[idx] ?? '';
    const label = timeline.rowMonthLabels[idx] ?? '';
    const count = timeline.rowMonthCounts[idx] ?? 0;
    if (key && (key !== floatingMonthKeyRef.current || !floatingMonth || floatingMonth.count !== count)) {
      floatingMonthKeyRef.current = key;
      setFloatingMonth({ key, label, count });
    }
  }, [timeline.rows.length, timeline.rowOffsets, timeline.rowMonthKeys, timeline.rowMonthLabels, timeline.rowMonthCounts, paddingTop]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateFloatingHeader = useCallback(
    (offsetY: number) => {
      const offsets = timeline.rowOffsets;
      if (!offsets.length) return;
      const contentY = Math.max(0, offsetY - paddingTop);
      const idx = findRowIndexAtOffset(offsets, contentY);
      if (idx < 0) return;
      const key = timeline.rowMonthKeys[idx];
      if (!key || key === floatingMonthKeyRef.current) return;
      floatingMonthKeyRef.current = key;
      setFloatingMonth({
        key,
        label: timeline.rowMonthLabels[idx] ?? '',
        count: timeline.rowMonthCounts[idx] ?? 0,
      });
    },
    [timeline.rowOffsets, timeline.rowMonthKeys, timeline.rowMonthLabels, timeline.rowMonthCounts, paddingTop],
  );

  const prefetchAroundOffset = useCallback(
    (offsetY: number) => {
      const offsets = timeline.rowOffsets;
      const rows = timeline.rows;
      if (!offsets.length || !rows.length) return;
      const contentY = Math.max(0, offsetY - paddingTop);
      const startRow = Math.max(0, findRowIndexAtOffset(offsets, contentY));
      const rowsPerScreen = Math.max(4, Math.ceil(containerHeight / Math.max(40, tileSize + TIMELINE_GAP)));
      const from = Math.max(0, startRow - PREFETCH_BEHIND_ROWS);
      const to = Math.min(rows.length - 1, startRow + rowsPerScreen + PREFETCH_AHEAD_ROWS);

      const batch: string[] = [];
      const seen = prefetchedUrlsRef.current;
      for (let i = from; i <= to; i++) {
        const row = rows[i];
        if (!row || row.type !== 'tiles') continue;
        for (const f of row.items) {
          if (f.missing_on_disk) continue;
          const cat = getCategory(f.path);
          if (cat !== 'image' && cat !== 'video') continue;
          const url = getThumbUrl(f, cat);
          if (url && !seen.has(url)) {
            seen.add(url);
            batch.push(url);
          }
        }
      }
      if (seen.size > PREFETCH_CACHE_CAP) {
        // Trim oldest entries (Set preserves insertion order)
        let excess = seen.size - PREFETCH_CACHE_CAP;
        for (const k of seen) {
          seen.delete(k);
          if (--excess <= 0) break;
        }
      }
      if (batch.length > 0) {
        void Image.prefetch(batch, 'memory-disk').catch(() => {});
      }
    },
    [timeline.rowOffsets, timeline.rows, paddingTop, containerHeight, tileSize, getCategory, getThumbUrl],
  );

  const scheduleHideScrubber = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      if (!isDraggingScrubberRef.current) {
        scrubberVisibleRef.current = false;
        scrubberVisibleSV.value = withTiming(0, { duration: 280 });
      }
    }, 1400);
  }, [scrubberVisibleSV]);

  const handleListScroll = useCallback(
    (e: any) => {
      onScroll?.(e);
      const offsetY = e?.nativeEvent?.contentOffset?.y ?? 0;
      lastOffsetRef.current = offsetY;
      updateFloatingHeader(offsetY);

      if (isDraggingScrubberRef.current) return;
      const loadedContentH = e?.nativeEvent?.contentSize?.height ?? timeline.totalHeight;
      const effectiveContentH = Math.max(loadedContentH, timeline.estimatedTotalHeight);
      const layoutH = e?.nativeEvent?.layoutMeasurement?.height ?? containerHeight;
      const maxScroll = Math.max(1, effectiveContentH - layoutH);
      scrollRatioSV.value = Math.min(1, Math.max(0, offsetY / maxScroll));

      // Only trigger Reanimated timing when transitioning hidden -> visible
      if (!scrubberVisibleRef.current) {
        scrubberVisibleRef.current = true;
        scrubberVisibleSV.value = withTiming(1, { duration: 140 });
      }
      scheduleHideScrubber();
    },
    [onScroll, updateFloatingHeader, timeline.totalHeight, timeline.estimatedTotalHeight, containerHeight, scrollRatioSV, scrubberVisibleSV, scheduleHideScrubber],
  );

  const handleScrollEndDragInternal = useCallback(
    (e: any) => {
      onScrollEndDrag?.(e);
      const offsetY = e?.nativeEvent?.contentOffset?.y ?? lastOffsetRef.current;
      prefetchAroundOffset(offsetY);
    },
    [onScrollEndDrag, prefetchAroundOffset],
  );

  const handleMomentumScrollEndInternal = useCallback(
    (e: any) => {
      onMomentumScrollEnd?.(e);
      const offsetY = e?.nativeEvent?.contentOffset?.y ?? lastOffsetRef.current;
      prefetchAroundOffset(offsetY);
    },
    [onMomentumScrollEnd, prefetchAroundOffset],
  );

  const handleScrubToOffset = useCallback(
    (offsetY: number, anchor: TimelineMonthAnchor) => {
      // For unloaded older months, only update the scrubber pill while dragging;
      // the single server jump runs cleanly on release via handleScrubEnd.
      if (anchor.loaded === false) return;
      const maxOffset = Math.max(0, timeline.totalHeight + paddingTop + paddingBottom - containerHeight);
      listRef.current?.scrollToOffset({
        offset: Math.min(maxOffset, Math.max(0, offsetY)),
        animated: false,
      });
    },
    [timeline.totalHeight, paddingTop, paddingBottom, containerHeight],
  );

  const handleScrubEnd = useCallback(
    (anchor: TimelineMonthAnchor) => {
      if (anchor.loaded === false && onJumpToMonth) {
        onJumpToMonth(anchor);
      }
    },
    [onJumpToMonth],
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

  const handleEndReached = useCallback(() => {
    if (hasMore && !loadingMore && !loading && onLoadMore) {
      onLoadMore();
    }
  }, [hasMore, loadingMore, loading, onLoadMore]);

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
          <TimelineHeaderView
            item={item}
            selectionMode={selectionMode}
            allSelected={allSelected}
            onToggleMonthPaths={onToggleMonthPaths}
            colors={colors}
          />
        );
      }

      let mask = 0;
      if (selectionMode && selectedPaths.size > 0) {
        for (let i = 0; i < item.items.length; i++) {
          if (selectedPaths.has(item.items[i].path)) {
            mask |= 1 << i;
          }
        }
      }

      return (
        <TimelineTilesRowView
          items={item.items}
          startIndex={item.startIndex}
          tileSize={tileSize}
          selectionMode={selectionMode}
          selectionMask={mask}
          getCategory={getCategory}
          getCategoryMeta={getCategoryMeta}
          getThumbUrl={getThumbUrl}
          onPressTile={handlePressTile}
          onWarmTile={onWarmFile}
          onLongPressTile={onLongPressFile}
          colors={colors}
        />
      );
    },
    [
      selectionMode,
      selectedPaths,
      onToggleMonthPaths,
      colors,
      tileSize,
      getCategory,
      getCategoryMeta,
      getThumbUrl,
      handlePressTile,
      onWarmFile,
      onLongPressFile,
    ],
  );

  const keyExtractor = useCallback((row: TimelineRow<T>) => row.key, []);

  const extraData = useMemo(
    () => (selectionMode ? selectedPaths : null),
    [selectionMode, selectedPaths],
  );

  const contentContainerStyle = useMemo(
    () => ({ paddingTop, paddingBottom }),
    [paddingTop, paddingBottom],
  );

  const handleLayout = useCallback((e: any) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0) {
      setContainerWidth((prev) => (Math.abs(prev - width) > 1 ? width : prev));
    }
    if (height > 0) {
      setContainerHeight((prev) => (Math.abs(prev - height) > 1 ? height : prev));
    }
  }, []);

  if (loading && !timeline.rows.length) {
    return (
      <View style={[styles.center, { paddingTop }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.loadingText, { color: colors.textMuted }]}>Loading timeline…</Text>
      </View>
    );
  }

  return (
    <View style={styles.root} onLayout={handleLayout}>
      <FlatList
        ref={listRef}
        data={timeline.rows}
        keyExtractor={keyExtractor}
        renderItem={renderRow}
        getItemLayout={getItemLayout}
        contentContainerStyle={contentContainerStyle}
        showsVerticalScrollIndicator={false}
        onScroll={handleListScroll}
        onScrollEndDrag={handleScrollEndDragInternal}
        onMomentumScrollEnd={handleMomentumScrollEndInternal}
        onEndReached={handleEndReached}
        onEndReachedThreshold={1.5}
        scrollEventThrottle={16}
        // Safe to enable now that we use a single floating header overlay
        // instead of stickyHeaderIndices (frees native view & texture memory).
        removeClippedSubviews={Platform.OS === 'android'}
        initialNumToRender={10}
        maxToRenderPerBatch={6}
        updateCellsBatchingPeriod={40}
        windowSize={5}
        extraData={extraData}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressViewOffset={paddingTop}
          />
        }
        ListFooterComponent={
          loadingMore ? (
            <View style={styles.footerLoader}>
              <ActivityIndicator size="small" color={colors.primary} />
            </View>
          ) : null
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

      {/* Single lightweight floating sticky month header (zero stickyHeaderIndices overhead) */}
      {floatingMonth && timeline.rows.length > 0 && (
        <TouchableOpacity
          disabled={!selectionMode}
          onPress={handleFloatingHeaderPress}
          activeOpacity={0.75}
          style={[
            styles.floatingHeader,
            {
              top: paddingTop,
              height: TIMELINE_HEADER_HEIGHT,
              backgroundColor: colors.bg,
            },
          ]}
          accessibilityRole={selectionMode ? 'button' : 'header'}
          accessibilityLabel={
            selectionMode
              ? `${floatingAllSelected ? 'Deselect' : 'Select'} all loaded items in ${floatingMonth.label}`
              : `${floatingMonth.label}, ${floatingMonth.count} items`
          }
        >
          <Text style={[styles.headerTitle, { color: colors.text }]} numberOfLines={1}>
            {floatingMonth.label}
          </Text>
          <View style={styles.headerMeta}>
            <Text style={[styles.headerCount, { color: colors.textMuted }]}>
              {floatingMonth.count.toLocaleString()}
            </Text>
            {selectionMode && (
              <View
                style={[
                  styles.headerCheck,
                  {
                    backgroundColor: floatingAllSelected ? colors.primary : 'transparent',
                    borderColor: floatingAllSelected ? colors.primary : colors.textMuted,
                  },
                ]}
              >
                {floatingAllSelected && (
                  <AppIcon androidName="check" iosName="checkmark" color={Colors.white} size={11} />
                )}
              </View>
            )}
          </View>
        </TouchableOpacity>
      )}

      {/* Quick return chip when the user jumped into an older month slice */}
      {isJumped && onBackToLatest && (
        <TouchableOpacity
          onPress={onBackToLatest}
          activeOpacity={0.85}
          style={[
            styles.backToLatestPill,
            {
              top: paddingTop + TIMELINE_HEADER_HEIGHT + Spacing.two,
              backgroundColor: colors.primary,
            },
          ]}
          accessibilityRole="button"
          accessibilityLabel="Back to latest photos"
        >
          <AppIcon androidName="arrow_upward" iosName="arrow.up" color={Colors.white} size={14} />
          <Text style={styles.backToLatestText}>Latest</Text>
        </TouchableOpacity>
      )}

      <DateScrubber
        anchors={timeline.monthAnchors}
        trackTop={paddingTop + Spacing.two}
        trackBottom={paddingBottom + Spacing.two}
        containerHeight={containerHeight}
        scrollRatioSV={scrollRatioSV}
        visibleSV={scrubberVisibleSV}
        onScrubToOffset={handleScrubToOffset}
        onScrubEnd={handleScrubEnd}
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
  footerLoader: {
    paddingVertical: Spacing.four,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floatingHeader: {
    position: 'absolute',
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.four,
    zIndex: 10,
  },
  backToLatestPill: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.full,
    zIndex: 15,
    elevation: 4,
  },
  backToLatestText: {
    color: Colors.white,
    fontSize: TextScale.xs,
    fontWeight: '700',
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
