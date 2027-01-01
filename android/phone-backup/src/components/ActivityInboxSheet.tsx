import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';
import { AppColors, Radius, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet, ConfirmDialog, EmptyState } from '@/components/ui';
import { useAppTheme } from '@/hooks/use-app-theme';
import { formatRelativeOrLocal } from '@/utils/dateFormat';
import { hapticLight, hapticSelection } from '@/utils/haptics';
import {
  ActivityCategory,
  ActivityItem,
  initActivityCollector,
  resolveActivityRoute,
  useActivityInbox,
} from '@/utils/activityStore';

type FilterTab = 'all' | 'social' | 'backup' | 'memories';

const FILTER_TABS: { id: FilterTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'social', label: 'Social' },
  { id: 'backup', label: 'Backup' },
  { id: 'memories', label: 'Memories' },
];

function matchesFilter(category: ActivityCategory, filter: FilterTab): boolean {
  if (filter === 'all') return true;
  if (filter === 'social') return category === 'share' || category === 'comment' || category === 'reaction';
  if (filter === 'backup') return category === 'failed_sync' || category === 'pairing';
  if (filter === 'memories') return category === 'rewind' || category === 'memory';
  return true;
}

function getCategoryMeta(
  category: ActivityCategory,
  colors: AppColors,
): { androidIcon: string; iosIcon: string; fg: string; bg: string } {
  switch (category) {
    case 'share':
      return { androidIcon: 'photo_library', iosIcon: 'photo.on.rectangle.angled', fg: colors.primary, bg: colors.primarySoft };
    case 'comment':
      return { androidIcon: 'chat_bubble', iosIcon: 'bubble.left.fill', fg: colors.accentEmerald, bg: colors.successSoft };
    case 'reaction':
      return { androidIcon: 'favorite', iosIcon: 'heart.fill', fg: colors.accentPink, bg: colors.errorSoft };
    case 'rewind':
      return { androidIcon: 'movie', iosIcon: 'film.fill', fg: colors.accentPurple, bg: colors.primarySoft };
    case 'memory':
      return { androidIcon: 'auto_awesome', iosIcon: 'sparkles', fg: colors.accentPurple, bg: colors.primarySoft };
    case 'pairing':
      return { androidIcon: 'devices', iosIcon: 'iphone.and.arrow.forward', fg: colors.success, bg: colors.successSoft };
    case 'failed_sync':
    default:
      return { androidIcon: 'error_outline', iosIcon: 'exclamationmark.triangle.fill', fg: colors.error, bg: colors.errorSoft };
  }
}

function dayBucketLabel(tsMs: number): 'Today' | 'Yesterday' | 'Earlier' {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  if (tsMs >= startOfToday) return 'Today';
  if (tsMs >= startOfYesterday) return 'Yesterday';
  return 'Earlier';
}

type ActivityInboxContextValue = {
  openInbox: () => void;
  closeInbox: () => void;
  unreadCount: number;
};

const ActivityInboxContext = createContext<ActivityInboxContextValue>({
  openInbox: () => {},
  closeInbox: () => {},
  unreadCount: 0,
});

export function useActivityInboxSheet() {
  return useContext(ActivityInboxContext);
}

export function ActivityInboxProvider({ children }: { children: React.ReactNode }) {
  const [visible, setVisible] = useState(false);
  const inbox = useActivityInbox();
  const { refresh } = inbox;

  useEffect(() => {
    return initActivityCollector();
  }, []);

  const openInbox = useCallback(() => {
    hapticLight();
    setVisible(true);
    void refresh();
  }, [refresh]);

  const closeInbox = useCallback(() => {
    setVisible(false);
  }, []);

  const value = useMemo(
    () => ({ openInbox, closeInbox, unreadCount: inbox.unreadCount }),
    [openInbox, closeInbox, inbox.unreadCount],
  );

  return (
    <ActivityInboxContext.Provider value={value}>
      {children}
      <ActivityInboxSheet
        visible={visible}
        onClose={closeInbox}
        items={inbox.items}
        unreadCount={inbox.unreadCount}
        loading={inbox.loading}
        onRefresh={inbox.refresh}
        onMarkRead={inbox.markRead}
        onMarkAllRead={inbox.markAllRead}
        onClearRead={inbox.clearRead}
        onClearAll={inbox.clearAll}
        onDeleteItem={inbox.deleteItem}
      />
    </ActivityInboxContext.Provider>
  );
}

type SheetProps = {
  visible: boolean;
  onClose: () => void;
  items: ActivityItem[];
  unreadCount: number;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onMarkRead: (id: string) => Promise<ActivityItem[]>;
  onMarkAllRead: () => Promise<ActivityItem[]>;
  onClearRead: () => Promise<ActivityItem[]>;
  onClearAll: () => Promise<ActivityItem[]>;
  onDeleteItem: (id: string) => Promise<ActivityItem[]>;
};

export function ActivityInboxSheet({
  visible,
  onClose,
  items,
  unreadCount,
  loading,
  onRefresh,
  onMarkRead,
  onMarkAllRead,
  onClearRead,
  onClearAll,
  onDeleteItem,
}: SheetProps) {
  const router = useRouter();
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [refreshing, setRefreshing] = useState(false);
  const [clearAllConfirmOpen, setClearAllConfirmOpen] = useState(false);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (navTimerRef.current) clearTimeout(navTimerRef.current);
    };
  }, []);

  const filteredItems = useMemo(
    () => items.filter((item) => matchesFilter(item.category, filter)),
    [items, filter],
  );

  const hasReadItems = useMemo(() => items.some((i) => i.read), [items]);

  const sections = useMemo(() => {
    const groups: Record<'Today' | 'Yesterday' | 'Earlier', ActivityItem[]> = {
      Today: [],
      Yesterday: [],
      Earlier: [],
    };
    for (const item of filteredItems) {
      groups[dayBucketLabel(item.createdAt || 0)].push(item);
    }
    return (['Today', 'Yesterday', 'Earlier'] as const)
      .filter((title) => groups[title].length > 0)
      .map((title) => ({ title, data: groups[title] }));
  }, [filteredItems]);

  const handlePullRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }, [onRefresh]);

  const handlePressItem = useCallback(
    async (item: ActivityItem) => {
      hapticLight();
      if (!item.read) {
        await onMarkRead(item.id);
      }
      onClose();
      const targetRoute = resolveActivityRoute(item);
      if (targetRoute.startsWith('/feed')) {
        void AsyncStorage.setItem('feed_force_refresh', '1');
      }
      // Allow modal dismissal frame to start cleanly before pushing route on Android.
      if (navTimerRef.current) clearTimeout(navTimerRef.current);
      navTimerRef.current = setTimeout(() => {
        router.push(targetRoute as any);
      }, 80);
    },
    [onMarkRead, onClose, router],
  );

  return (
    <AppBottomSheet
      visible={visible}
      onClose={onClose}
      title={unreadCount > 0 ? `Activity (${unreadCount})` : 'Activity'}
      maxHeightRatio={0.86}
    >
      {/* Top filter chips + quick actions */}
      <View style={styles.topControls}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
          style={styles.chipScroll}
        >
          {FILTER_TABS.map((tab) => {
            const active = filter === tab.id;
            return (
              <TouchableOpacity
                key={tab.id}
                onPress={() => {
                  hapticSelection();
                  setFilter(tab.id);
                }}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? colors.primarySoft : colors.surfaceSoft,
                    borderColor: active ? colors.primary : colors.surfaceBorder,
                  },
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.chipText, { color: active ? colors.primary : colors.textSecondary }]}>
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        <View style={styles.actionRow}>
          <View style={styles.actionLeft}>
            <TouchableOpacity
              onPress={() => {
                hapticLight();
                void onMarkAllRead();
              }}
              disabled={unreadCount === 0}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Mark all notifications as read"
            >
              <Text style={[styles.actionText, { color: unreadCount > 0 ? colors.primary : colors.textMuted }]}>
                Mark all read
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                hapticLight();
                void onClearRead();
              }}
              disabled={!hasReadItems}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Clear read notifications"
            >
              <Text style={[styles.actionText, { color: hasReadItems ? colors.textSecondary : colors.textMuted }]}>
                Clear read
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                hapticLight();
                setClearAllConfirmOpen(true);
              }}
              disabled={items.length === 0}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Clear all notifications"
            >
              <Text style={[styles.actionText, { color: items.length > 0 ? colors.error : colors.textMuted }]}>
                Clear all
              </Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            onPress={() => {
              hapticLight();
              onClose();
              if (navTimerRef.current) clearTimeout(navTimerRef.current);
              navTimerRef.current = setTimeout(() => {
                router.push('/settings' as any);
              }, 80);
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Notification settings"
          >
            <AppIcon androidName="tune" iosName="slider.horizontal.3" color={colors.textSecondary} size={18} />
          </TouchableOpacity>
        </View>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : sections.length === 0 ? (
        <ScrollView
          contentContainerStyle={styles.emptyWrap}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handlePullRefresh}
              tintColor={colors.primary}
              colors={[colors.primary]}
            />
          }
        >
          <EmptyState
            icon="notifications_none"
            iosIcon="bell"
            title={filter === 'all' ? 'All caught up' : `No ${filter} activity`}
            subtitle="New shares, comments, reactions, rewind reels, pairing updates, and backup alerts will appear here."
            actionLabel={filter !== 'all' ? 'Show all' : undefined}
            onAction={filter !== 'all' ? () => setFilter('all') : undefined}
            tone="muted"
          />
        </ScrollView>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(item) => item.id}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handlePullRefresh}
              tintColor={colors.primary}
              colors={[colors.primary]}
            />
          }
          renderSectionHeader={({ section }) => (
            <Text style={[styles.sectionHeader, { color: colors.textMuted }]}>{section.title}</Text>
          )}
          renderItem={({ item }) => {
            const meta = getCategoryMeta(item.category, colors);
            return (
              <TouchableOpacity
                onPress={() => void handlePressItem(item)}
                activeOpacity={0.75}
                style={[
                  styles.row,
                  {
                    backgroundColor: item.read ? colors.surface : colors.primarySoft,
                    borderColor: item.read ? colors.surfaceBorder : colors.primarySoft,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={`${item.title}. ${item.body}`}
              >
                <View style={[styles.iconWrap, { backgroundColor: meta.bg }]}>
                  <AppIcon androidName={meta.androidIcon} iosName={meta.iosIcon} color={meta.fg} size={18} />
                </View>
                <View style={styles.rowBody}>
                  <View style={styles.titleRow}>
                    <Text
                      style={[
                        styles.rowTitle,
                        { color: colors.text, fontWeight: item.read ? '600' : '800' },
                      ]}
                      numberOfLines={1}
                    >
                      {item.title}
                    </Text>
                    <Text style={[styles.rowTime, { color: colors.textMuted }]}>
                      {formatRelativeOrLocal(item.createdAt, { assumeSeconds: false })}
                    </Text>
                  </View>
                  <Text style={[styles.rowSubtitle, { color: colors.textSecondary }]} numberOfLines={2}>
                    {item.body}
                  </Text>
                </View>
                {!item.read && <View style={[styles.unreadDot, { backgroundColor: colors.primary }]} />}
                <TouchableOpacity
                  onPress={() => {
                    hapticLight();
                    void onDeleteItem(item.id);
                  }}
                  hitSlop={8}
                  style={styles.dismissBtn}
                  accessibilityRole="button"
                  accessibilityLabel="Dismiss notification"
                >
                  <AppIcon androidName="close" iosName="xmark" color={colors.textMuted} size={15} />
                </TouchableOpacity>
              </TouchableOpacity>
            );
          }}
        />
      )}

      <ConfirmDialog
        visible={clearAllConfirmOpen}
        title="Clear all activity?"
        message="Remove every item from your Activity Inbox on this device?"
        confirmLabel="Clear all"
        tone="danger"
        icon="delete_sweep"
        iosIcon="trash"
        onCancel={() => setClearAllConfirmOpen(false)}
        onConfirm={() => {
          setClearAllConfirmOpen(false);
          void onClearAll();
        }}
      />
    </AppBottomSheet>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    topControls: {
      gap: Spacing.two,
      paddingBottom: Spacing.two,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.surfaceBorder,
    },
    chipScroll: {
      flexGrow: 0,
    },
    chipRow: {
      paddingHorizontal: Spacing.four,
      gap: Spacing.two,
    },
    chip: {
      paddingHorizontal: Spacing.three,
      paddingVertical: 6,
      borderRadius: Radius.full,
      borderWidth: 1,
    },
    chipText: {
      fontSize: TextScale.xs,
      fontWeight: '700',
    },
    actionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: Spacing.four,
    },
    actionLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.three,
    },
    actionText: {
      fontSize: TextScale.xs,
      fontWeight: '800',
    },
    center: {
      paddingVertical: 48,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyWrap: {
      paddingVertical: 32,
      paddingHorizontal: Spacing.four,
      alignItems: 'center',
    },
    listContent: {
      paddingHorizontal: Spacing.four,
      paddingTop: Spacing.two,
      paddingBottom: Spacing.four,
    },
    sectionHeader: {
      fontSize: 11,
      fontWeight: '800',
      textTransform: 'uppercase',
      letterSpacing: 0.6,
      marginTop: Spacing.two,
      marginBottom: Spacing.one + 2,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.three,
      padding: Spacing.three,
      borderRadius: Radius.lg,
      borderWidth: 1,
      marginBottom: Spacing.two,
    },
    iconWrap: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
    },
    rowBody: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.two,
    },
    rowTitle: {
      flex: 1,
      fontSize: TextScale.sm,
    },
    rowTime: {
      fontSize: 11,
      fontWeight: '500',
    },
    rowSubtitle: {
      fontSize: TextScale.xs,
      lineHeight: 16,
    },
    unreadDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    dismissBtn: {
      padding: 4,
      marginLeft: -4,
    },
  });
