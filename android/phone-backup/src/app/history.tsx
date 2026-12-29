import React, { useState, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  RefreshControl,
  StatusBar,
  TouchableOpacity,
  BackHandler,
} from 'react-native';
import Animated, {
  FadeInDown,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { getSyncHistory, clearSyncHistory } from '../../syncHistory';
import type { SyncSession } from '@/components/HistorySessionCard';
import { AppColors, Spacing, Radius, TextScale, BottomTabInset, Shadows } from '@/constants/theme';
import { HistorySessionCard } from '@/components/HistorySessionCard';
import { AppIcon } from '@/components/AppIcon';
import { ConfirmDialog, EmptyState, useToast } from '@/components/ui';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { AnimatedListItem } from '@/components/AnimatedListItem';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useCollapsibleHeader } from '@/hooks/useCollapsibleHeader';
import { hapticSelection, hapticSuccess } from '@/utils/haptics';

type HistoryFilter = 'all' | 'completed' | 'errors';

function formatDuration(ms: number): string {
  const totalSecs = Math.floor(ms / 1000);
  if (totalSecs < 60) return `${totalSecs}s`;
  const totalMins = Math.floor(totalSecs / 60);
  if (totalMins < 60) {
    const s = totalSecs % 60;
    return s > 0 ? `${totalMins}m ${s}s` : `${totalMins}m`;
  }
  const totalHrs = Math.floor(totalMins / 60);
  if (totalHrs < 24) {
    const m = totalMins % 60;
    return m > 0 ? `${totalHrs}h ${m}m` : `${totalHrs}h`;
  }
  const totalDays = Math.floor(totalHrs / 24);
  if (totalDays < 30) {
    const h = totalHrs % 24;
    return h > 0 ? `${totalDays}d ${h}h` : `${totalDays}d`;
  }
  const totalMonths = Math.floor(totalDays / 30);
  if (totalMonths < 12) {
    const d = totalDays % 30;
    return d > 0 ? `${totalMonths}mo ${d}d` : `${totalMonths}mo`;
  }
  const years = Math.floor(totalMonths / 12);
  const mo = totalMonths % 12;
  return mo > 0 ? `${years}y ${mo}mo` : `${years}y`;
}

interface ListHeaderProps {
  styles: ReturnType<typeof createStyles>;
  colors: AppColors;
  summary: { totalUploaded: number; totalErrors: number; totalDurationMs: number } | null;
  filter: HistoryFilter;
  counts: { all: number; completed: number; errors: number };
  onFilterChange: (next: HistoryFilter) => void;
}

function ListHeader({ styles, colors, summary, filter, counts, onFilterChange }: ListHeaderProps) {
  const pills: { id: HistoryFilter; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'completed', label: 'Completed', count: counts.completed },
    { id: 'errors', label: 'Errors', count: counts.errors },
  ];

  return (
    <>
      {summary && (
        <Animated.View
          entering={FadeInDown.duration(350).delay(100)}
          style={styles.summaryBanner}
          accessible
          accessibilityLabel={`Summary: ${summary.totalUploaded.toLocaleString()} total uploaded, ${formatDuration(summary.totalDurationMs)} total time, ${summary.totalErrors.toLocaleString()} errors`}
        >
          <SummaryChip
            icon="cloud_done"
            iosIcon="checkmark.icloud"
            value={summary.totalUploaded.toLocaleString()}
            label="total uploaded"
            color={colors.success}
            colors={colors}
          />
          <View style={styles.bannerDivider} />
          <SummaryChip
            icon="schedule"
            iosIcon="clock"
            value={formatDuration(summary.totalDurationMs)}
            label="total time"
            color={colors.primary}
            colors={colors}
          />
          <View style={styles.bannerDivider} />
          <SummaryChip
            icon="error_outline"
            iosIcon="exclamationmark.circle"
            value={summary.totalErrors.toLocaleString()}
            label="errors"
            color={summary.totalErrors > 0 ? colors.error : colors.textMuted}
            colors={colors}
          />
        </Animated.View>
      )}

      {counts.all > 0 && (
        <View style={styles.filterRow}>
          {pills.map((pill) => {
            const active = filter === pill.id;
            const isErrorPill = pill.id === 'errors' && pill.count > 0;
            const activeBg = isErrorPill ? colors.errorSoft : colors.primarySoft;
            const activeFg = isErrorPill ? colors.error : colors.primary;
            return (
              <TouchableOpacity
                key={pill.id}
                onPress={() => {
                  if (filter !== pill.id) hapticSelection();
                  onFilterChange(pill.id);
                }}
                style={[
                  styles.filterPill,
                  {
                    backgroundColor: active ? activeBg : colors.surface,
                    borderColor: active ? activeFg : colors.surfaceBorder,
                  },
                ]}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${pill.label}, ${pill.count} sessions`}
              >
                <Text
                  style={[
                    styles.filterPillText,
                    { color: active ? activeFg : colors.textSecondary },
                  ]}
                >
                  {pill.label} ({pill.count})
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      <View style={styles.listPad} />
    </>
  );
}

export default function HistoryScreen() {
  const { colors, isDark } = useAppTheme();
  const { showToast } = useToast();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [sessions, setSessions] = useState<SyncSession[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [confirmClearVisible, setConfirmClearVisible] = useState(false);

  const headerHeight = Spacing.five + 88;
  const {
    onScroll,
    onScrollEndDrag,
    onMomentumScrollEnd,
    headerAnimatedStyle,
    contentInsetStyle,
    statusBarFillStyle,
    onHeaderLayout,
    containerPaddingTop,
    expandHeader,
  } = useCollapsibleHeader({
    headerHeight,
    topInset: insets.top,
  });

  const load = useCallback(async () => {
    const data = await getSyncHistory();
    setSessions(data);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (router.canGoBack()) router.back();
        else router.replace('/settings');
        return true;
      });
      return () => sub.remove();
    }, [router])
  );

  const onRefresh = useCallback(async () => {
    expandHeader(0);
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load, expandHeader]);

  const handleClear = useCallback(() => {
    setConfirmClearVisible(true);
  }, []);

  const handleConfirmClear = useCallback(async () => {
    setConfirmClearVisible(false);
    await clearSyncHistory();
    setSessions([]);
    setFilter('all');
    hapticSuccess();
    showToast({ type: 'info', message: 'Sync history cleared' });
  }, [showToast]);

  const counts = useMemo(() => {
    let completed = 0;
    let errors = 0;
    for (const s of sessions) {
      if ((s.outcome ?? 'completed') === 'completed' && (s.errors ?? 0) === 0) completed++;
      if ((s.errors ?? 0) > 0 || s.outcome === 'failed' || s.outcome === 'force_stopped') errors++;
    }
    return { all: sessions.length, completed, errors };
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    if (filter === 'completed') {
      return sessions.filter((s) => (s.outcome ?? 'completed') === 'completed' && (s.errors ?? 0) === 0);
    }
    if (filter === 'errors') {
      return sessions.filter(
        (s) => (s.errors ?? 0) > 0 || s.outcome === 'failed' || s.outcome === 'force_stopped'
      );
    }
    return sessions;
  }, [sessions, filter]);

  const summary = useMemo(() => {
    if (!sessions.length) return null;
    const totalUploaded   = sessions.reduce((s, r) => s + (r.uploaded ?? 0), 0);
    const totalErrors     = sessions.reduce((s, r) => s + (r.errors ?? 0), 0);
    const totalDurationMs = sessions.reduce((s, r) => s + (r.durationMs ?? 0), 0);
    return { totalUploaded, totalErrors, totalDurationMs };
  }, [sessions]);

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />
      <View style={[statusBarFillStyle, { backgroundColor: colors.bg }]} />

      <Animated.View
        onLayout={onHeaderLayout}
        style={[styles.pageHeader, { paddingTop: Spacing.five }, headerAnimatedStyle, { backgroundColor: colors.bg }]}
      >
        <TouchableOpacity
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings'))}
          style={styles.backBtn}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Back to settings"
        >
          <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} />
        </TouchableOpacity>
        <View style={styles.pageHeaderMain}>
          <Text style={styles.pageTitle} accessibilityRole="header">Sync History</Text>
          <Text style={styles.pageSubtitle}>
            {sessions.length > 0
              ? `${sessions.length} session${sessions.length === 1 ? '' : 's'} recorded`
              : 'Your backup audit trail'}
          </Text>
        </View>
        {sessions.length > 0 && (
          <AnimatedPressable
            onPress={handleClear}
            style={styles.clearBtn}
            scaleDown={0.9}
            accessibilityRole="button"
            accessibilityLabel="Clear sync history"
          >
            <AppIcon androidName="delete_sweep" iosName="trash" color={colors.error} size={16} fallback="X" />
            <Text style={[styles.clearBtnText, { color: colors.error }]}>Clear</Text>
          </AnimatedPressable>
        )}
      </Animated.View>

      <Animated.View style={contentInsetStyle}>
        <FlatList<SyncSession>
          style={{ flex: 1 }}
          data={filteredSessions}
          keyExtractor={(item) => item.id}
          renderItem={({ item, index }) => (
            <AnimatedListItem index={index}>
              <HistorySessionCard session={item} />
            </AnimatedListItem>
          )}
          ListHeaderComponent={
            <ListHeader
              styles={styles}
              colors={colors}
              summary={summary}
              filter={filter}
              counts={counts}
              onFilterChange={setFilter}
            />
          }
          ListEmptyComponent={
            sessions.length === 0 ? (
              <EmptyState
                icon="history"
                iosIcon="clock.arrow.circlepath"
                title="No sync history yet"
                subtitle="Each time a sync completes, stops, or fails, a record will appear here so you can verify exactly what was backed up."
              />
            ) : (
              <EmptyState
                icon={filter === 'errors' ? 'check_circle' : 'filter_list_off'}
                iosIcon={filter === 'errors' ? 'checkmark.circle.fill' : 'line.3.horizontal.decrease.circle'}
                title={filter === 'errors' ? 'No failed sessions' : 'No matching sessions'}
                subtitle={
                  filter === 'errors'
                    ? 'Every recorded backup session finished cleanly.'
                    : 'Try switching filters to view all recorded sessions.'
                }
                tone={filter === 'errors' ? 'success' : 'muted'}
                actionLabel="Show all"
                onAction={() => setFilter('all')}
              />
            )
          }
          contentContainerStyle={[
            styles.listContent,
            {
              paddingTop: containerPaddingTop + Spacing.two,
              paddingBottom: BottomTabInset + insets.bottom + Spacing.five,
            },
          ]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={colors.primary}
              colors={[colors.primary]}
              progressViewOffset={containerPaddingTop}
            />
          }
          onScroll={onScroll}
          onScrollEndDrag={onScrollEndDrag}
          onMomentumScrollEnd={onMomentumScrollEnd}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
        />
      </Animated.View>

      <ConfirmDialog
        visible={confirmClearVisible}
        title="Clear sync history"
        message="This will permanently remove all sync history from this device. The server's records are not affected."
        confirmLabel="Clear all"
        tone="danger"
        icon="delete_sweep"
        iosIcon="trash.fill"
        onCancel={() => setConfirmClearVisible(false)}
        onConfirm={handleConfirmClear}
      />
    </View>
  );
}

function SummaryChip({
  icon, iosIcon, value, label, color, colors,
}: {
  icon: string; iosIcon: string; value: string;
  label: string; color: string; colors: AppColors;
}) {
  return (
    <View style={{ alignItems: 'center', flex: 1, gap: 3 }}>
      <AppIcon androidName={icon} iosName={iosIcon} color={color} size={18} fallback="." />
      <Text style={{ fontSize: TextScale.md, fontWeight: '800', color }}>{value}</Text>
      <Text style={{ fontSize: TextScale.xs, color: colors.textMuted, fontWeight: '500' }}>{label}</Text>
    </View>
  );
}

const createStyles = (colors: AppColors) => StyleSheet.create({
  root: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: Spacing.five,
    flexGrow: 1,
  },
  pageHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingHorizontal: Spacing.five,
    paddingBottom: Spacing.four,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
    backgroundColor: colors.surfaceSoft,
  },
  pageHeaderMain: {
    flex: 1,
  },
  pageTitle: {
    fontSize: TextScale.xl,
    fontWeight: '800',
    color: colors.text,
    letterSpacing: -0.5,
  },
  pageSubtitle: {
    fontSize: TextScale.sm,
    color: colors.textSecondary,
    fontWeight: '500',
    marginTop: 2,
  },
  clearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Radius.md,
    backgroundColor: colors.errorSoft,
    borderWidth: 1,
    borderColor: colors.errorBorder,
    marginTop: Spacing.one,
  },
  clearBtnText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  summaryBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    paddingVertical: Spacing.four,
    paddingHorizontal: Spacing.three,
    ...Shadows.card,
  },
  bannerDivider: {
    width: 1,
    height: 40,
    backgroundColor: colors.surfaceBorder,
  },
  filterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
    marginTop: Spacing.three,
  },
  filterPill: {
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: 7,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  filterPillText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  listPad: {
    height: Spacing.four,
  },
});
