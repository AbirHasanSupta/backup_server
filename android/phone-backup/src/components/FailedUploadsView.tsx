import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppColors, Radius, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { AnimatedListItem } from '@/components/AnimatedListItem';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { ConfirmDialog, EmptyState, useToast } from '@/components/ui';
import { useAppTheme } from '@/hooks/use-app-theme';
import { formatRelativeOrLocal } from '@/utils/dateFormat';
import { hapticError, hapticLight, hapticMedium, hapticSelection, hapticSuccess } from '@/utils/haptics';
import { getCurrentSyncState } from '../../backgroundTask';
import {
  FAILURE_REASON_META,
  FAILURE_REASON_ORDER,
  FailedUploadEntry,
  UploadFailureReason,
  clearFailedUploads,
  removeFailedUpload,
  retryFailedUploads,
} from '@/utils/failedUploadsStore';

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tiff', 'tif', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'avi', 'webm', '3gp', 'm4v']);

function getFileCategory(name: string): 'image' | 'video' | 'other' {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  return 'other';
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getFolderLabel(relativePath: string): string {
  const parts = relativePath.split('/');
  return parts.length > 1 ? parts[0] : 'Device';
}

type FailedUploadsViewProps = {
  entries: FailedUploadEntry[];
  onRefresh: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
};

export function FailedUploadsView({ entries, onRefresh, onBusyChange }: FailedUploadsViewProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useAppTheme();
  const { showToast } = useToast();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [reasonFilter, setReasonFilter] = useState<'all' | UploadFailureReason>('all');
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [brokenThumbs, setBrokenThumbs] = useState<Set<string>>(new Set());
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryingSingleKey, setRetryingSingleKey] = useState<string | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, currentName: '' });
  const [clearDialogVisible, setClearDialogVisible] = useState(false);
  const cancelRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    onBusyChange?.(retrying || retryingSingleKey !== null);
  }, [retrying, retryingSingleKey, onBusyChange]);

  const reasonCounts = useMemo(() => {
    const counts: Partial<Record<UploadFailureReason, number>> = {};
    for (const item of entries) {
      counts[item.reason] = (counts[item.reason] || 0) + 1;
    }
    return counts;
  }, [entries]);

  // If current filter becomes empty after retries/dismissals, reset back to 'all'.
  useEffect(() => {
    if (reasonFilter !== 'all' && !(reasonCounts[reasonFilter] ?? 0)) {
      setReasonFilter('all');
    }
  }, [reasonFilter, reasonCounts]);

  const visibleEntries = useMemo(() => {
    if (reasonFilter === 'all') return entries;
    return entries.filter((e) => e.reason === reasonFilter);
  }, [entries, reasonFilter]);

  const hasAuthErrors = (reasonCounts.auth ?? 0) > 0;
  const hasPermissionErrors = (reasonCounts.permission ?? 0) > 0;

  const getReasonTint = useCallback(
    (reason: UploadFailureReason): { fg: string; bg: string } => {
      switch (reason) {
        case 'network':
          return { fg: colors.warning, bg: colors.warningSoft };
        case 'auth':
        case 'checksum':
        case 'server':
          return { fg: colors.error, bg: colors.errorSoft };
        case 'permission':
        case 'too_large':
          return { fg: colors.warning, bg: colors.warningSoft };
        case 'missing_local':
        default:
          return { fg: colors.textSecondary, bg: colors.surfaceSoft };
      }
    },
    [colors],
  );

  const handlePullRefresh = useCallback(async () => {
    setPullRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setPullRefreshing(false);
    }
  }, [onRefresh]);

  const toggleExpand = useCallback((key: string) => {
    hapticLight();
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const handleDismiss = useCallback(
    async (entry: FailedUploadEntry) => {
      hapticLight();
      await removeFailedUpload(entry.key);
      showToast({ type: 'info', message: `Dismissed ${entry.name}` });
    },
    [showToast],
  );

  const handleRetrySingle = useCallback(
    async (entry: FailedUploadEntry) => {
      if (retrying || retryingSingleKey) return;
      const syncState = await getCurrentSyncState().catch(() => null);
      if (syncState?.active) {
        showToast({ type: 'warning', message: 'Sync in progress — wait before retrying from here.' });
        return;
      }
      hapticMedium();
      setRetryingSingleKey(entry.key);
      try {
        const result = await retryFailedUploads([entry]);
        if (!mountedRef.current) return;
        if (result.succeeded.length > 0) {
          hapticSuccess();
          showToast({ type: 'success', message: `Backed up ${entry.name}` });
        } else {
          hapticError();
          showToast({
            type: 'error',
            message: result.abortedByAuth
              ? 'Server rejected credentials. Reconnect in Settings.'
              : `Retry failed for ${entry.name}`,
          });
        }
      } finally {
        if (mountedRef.current) setRetryingSingleKey(null);
      }
    },
    [retrying, retryingSingleKey, showToast],
  );

  const handleRetryBatch = useCallback(async () => {
    if (retrying || retryingSingleKey || visibleEntries.length === 0) return;
    const syncState = await getCurrentSyncState().catch(() => null);
    if (syncState?.active) {
      showToast({ type: 'warning', message: 'Sync in progress — wait before retrying from here.' });
      return;
    }
    hapticMedium();
    cancelRef.current = false;
    setCanceling(false);
    setRetrying(true);
    setProgress({ done: 0, total: visibleEntries.length, currentName: visibleEntries[0]?.name || '' });

    try {
      const result = await retryFailedUploads(visibleEntries, {
        shouldStop: () => cancelRef.current,
        onProgress: (done, total, entry) => {
          if (mountedRef.current) {
            setProgress({ done, total, currentName: entry.name });
          }
        },
      });

      if (!mountedRef.current) return;
      if (result.abortedByAuth) {
        hapticError();
        showToast({
          type: 'error',
          message: 'Stopped early: server rejected credentials. Reconnect in Settings.',
        });
      } else if (result.failed.length === 0 && result.succeeded.length > 0) {
        hapticSuccess();
        showToast({
          type: 'success',
          message: `Backed up ${result.succeeded.length} failed file${result.succeeded.length === 1 ? '' : 's'}`,
        });
      } else if (result.succeeded.length > 0) {
        showToast({
          type: 'warning',
          message: `${result.succeeded.length} succeeded, ${result.failed.length} still failed`,
        });
      } else if (!cancelRef.current) {
        hapticError();
        showToast({
          type: 'error',
          message: `Could not back up ${result.failed.length} file${result.failed.length === 1 ? '' : 's'}`,
        });
      } else {
        showToast({ type: 'info', message: 'Retry stopped' });
      }
    } finally {
      cancelRef.current = false;
      if (mountedRef.current) {
        setRetrying(false);
        setCanceling(false);
      }
    }
  }, [retrying, retryingSingleKey, visibleEntries, showToast]);

  const handleConfirmClear = useCallback(async () => {
    setClearDialogVisible(false);
    hapticLight();
    await clearFailedUploads();
    showToast({ type: 'info', message: 'Cleared failed upload list' });
  }, [showToast]);

  const availableReasons = useMemo(
    () => FAILURE_REASON_ORDER.filter((r) => (reasonCounts[r] ?? 0) > 0),
    [reasonCounts],
  );

  if (entries.length === 0) {
    return (
      <ScrollView
        contentContainerStyle={styles.emptyWrap}
        refreshControl={
          <RefreshControl
            refreshing={pullRefreshing}
            onRefresh={handlePullRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      >
        <EmptyState
          icon="check_circle"
          iosIcon="checkmark.circle.fill"
          title="No failed uploads"
          subtitle="Any file that fails during backup will appear here with the exact reason and a one-tap retry."
          tone="success"
        />
      </ScrollView>
    );
  }

  return (
    <View style={styles.root}>
      {/* Contextual action banners */}
      {(hasAuthErrors || hasPermissionErrors) && (
        <View style={styles.bannerStack}>
          {hasAuthErrors && (
            <TouchableOpacity
              style={[styles.banner, { backgroundColor: colors.errorSoft, borderColor: colors.error }]}
              onPress={() => router.push('/settings')}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Reconnect server in Settings"
            >
              <AppIcon androidName="key_off" iosName="key.slash.fill" color={colors.error} size={18} />
              <Text style={[styles.bannerText, { color: colors.text }]} numberOfLines={2}>
                Server rejected your key or device. Tap to reconnect in Settings.
              </Text>
              <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.error} size={18} />
            </TouchableOpacity>
          )}
          {hasPermissionErrors && (
            <TouchableOpacity
              style={[styles.banner, { backgroundColor: colors.warningSoft, borderColor: colors.warning }]}
              onPress={() => router.push('/folders')}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Check folder permissions"
            >
              <AppIcon androidName="lock" iosName="lock.fill" color={colors.warning} size={18} />
              <Text style={[styles.bannerText, { color: colors.text }]} numberOfLines={2}>
                Some files could not be read. Re-grant access in Folders.
              </Text>
              <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.warning} size={18} />
            </TouchableOpacity>
          )}
        </View>
      )}

      {/* Reason filter chips */}
      {availableReasons.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
          style={styles.chipScroll}
        >
          <TouchableOpacity
            onPress={() => {
              hapticSelection();
              setReasonFilter('all');
            }}
            style={[
              styles.chip,
              {
                backgroundColor: reasonFilter === 'all' ? colors.primarySoft : colors.surface,
                borderColor: reasonFilter === 'all' ? colors.primary : colors.surfaceBorder,
              },
            ]}
            accessibilityRole="button"
            accessibilityState={{ selected: reasonFilter === 'all' }}
          >
            <Text style={[styles.chipText, { color: reasonFilter === 'all' ? colors.primary : colors.textSecondary }]}>
              All ({entries.length})
            </Text>
          </TouchableOpacity>
          {availableReasons.map((reason) => {
            const active = reasonFilter === reason;
            const meta = FAILURE_REASON_META[reason];
            const count = reasonCounts[reason] || 0;
            return (
              <TouchableOpacity
                key={reason}
                onPress={() => {
                  hapticSelection();
                  setReasonFilter(reason);
                }}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? colors.primarySoft : colors.surface,
                    borderColor: active ? colors.primary : colors.surfaceBorder,
                  },
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.chipText, { color: active ? colors.primary : colors.textSecondary }]}>
                  {meta.shortLabel} ({count})
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}

      <FlatList
        data={visibleEntries}
        keyExtractor={(item) => item.key}
        contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + 104 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={pullRefreshing}
            onRefresh={handlePullRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
        renderItem={({ item, index }) => {
          const category = getFileCategory(item.name);
          const meta = FAILURE_REASON_META[item.reason] || FAILURE_REASON_META.unknown;
          const tint = getReasonTint(item.reason);
          const isExpanded = expandedKeys.has(item.key);
          const isThumbBroken = brokenThumbs.has(item.key);
          const isSingleBusy = retryingSingleKey === item.key;

          return (
            <AnimatedListItem index={index}>
              <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
                <View style={styles.cardTopRow}>
                  <View style={styles.thumbWrap}>
                    {category === 'image' && item.uri && !isThumbBroken ? (
                      <Image
                        source={{ uri: item.uri }}
                        style={styles.thumb}
                        contentFit="cover"
                        cachePolicy="memory"
                        transition={0}
                        onError={() =>
                          setBrokenThumbs((prev) => {
                            const next = new Set(prev);
                            next.add(item.key);
                            return next;
                          })
                        }
                      />
                    ) : (
                      <View style={[styles.thumb, styles.thumbFallback, { backgroundColor: colors.surfaceSoft }]}>
                        <AppIcon
                          androidName={category === 'video' ? 'videocam' : 'insert_drive_file'}
                          iosName={category === 'video' ? 'video.fill' : 'doc.fill'}
                          color={colors.textMuted}
                          size={20}
                        />
                      </View>
                    )}
                  </View>

                  <View style={styles.cardInfo}>
                    <Text style={[styles.fileName, { color: colors.text }]} numberOfLines={1}>
                      {item.name}
                    </Text>
                    <Text style={[styles.fileMeta, { color: colors.textSecondary }]} numberOfLines={1}>
                      {getFolderLabel(item.relativePath)}
                      {item.size > 0 ? ` · ${formatBytes(item.size)}` : ''}
                      {item.lastFailedAt ? ` · ${formatRelativeOrLocal(item.lastFailedAt, { assumeSeconds: false })}` : ''}
                    </Text>
                    <View style={styles.reasonRow}>
                      <View style={[styles.reasonPill, { backgroundColor: tint.bg }]}>
                        <AppIcon androidName={meta.androidIcon} iosName={meta.iosIcon} color={tint.fg} size={12} />
                        <Text style={[styles.reasonPillText, { color: tint.fg }]}>{item.reasonLabel || meta.label}</Text>
                      </View>
                      {item.attempts > 1 && (
                        <View style={[styles.attemptBadge, { backgroundColor: colors.surfaceSoft }]}>
                          <Text style={[styles.attemptText, { color: colors.textMuted }]}>{item.attempts}x</Text>
                        </View>
                      )}
                    </View>
                  </View>

                  <View style={styles.cardActions}>
                    <TouchableOpacity
                      onPress={() => void handleRetrySingle(item)}
                      disabled={retrying || retryingSingleKey !== null}
                      style={[styles.iconBtn, { backgroundColor: colors.primarySoft }]}
                      accessibilityRole="button"
                      accessibilityLabel={`Retry ${item.name}`}
                    >
                      {isSingleBusy ? (
                        <ActivityIndicator size="small" color={colors.primary} />
                      ) : (
                        <AppIcon androidName="refresh" iosName="arrow.clockwise" color={colors.primary} size={16} />
                      )}
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => void handleDismiss(item)}
                      disabled={retrying || retryingSingleKey !== null}
                      style={[styles.iconBtn, { backgroundColor: colors.surfaceSoft }]}
                      accessibilityRole="button"
                      accessibilityLabel={`Dismiss ${item.name}`}
                    >
                      <AppIcon androidName="close" iosName="xmark" color={colors.textMuted} size={16} />
                    </TouchableOpacity>
                  </View>
                </View>

                <TouchableOpacity
                  onPress={() => toggleExpand(item.key)}
                  activeOpacity={0.75}
                  style={[styles.hintRow, { borderTopColor: colors.surfaceBorder }]}
                >
                  <Text style={[styles.hintText, { color: colors.textSecondary }]} numberOfLines={isExpanded ? 4 : 1}>
                    {isExpanded ? item.detail || item.hint : item.hint}
                  </Text>
                  <AppIcon
                    androidName={isExpanded ? 'expand_less' : 'expand_more'}
                    iosName={isExpanded ? 'chevron.up' : 'chevron.down'}
                    color={colors.textMuted}
                    size={16}
                  />
                </TouchableOpacity>
              </View>
            </AnimatedListItem>
          );
        }}
      />

      {/* Sticky bottom action bar */}
      <View
        style={[
          styles.bottomBar,
          {
            paddingBottom: insets.bottom + Spacing.three,
            backgroundColor: colors.bg,
            borderTopColor: colors.surfaceBorder,
          },
        ]}
      >
        <TouchableOpacity
          onPress={() => setClearDialogVisible(true)}
          disabled={retrying || retryingSingleKey !== null}
          style={[styles.clearBtn, { borderColor: colors.surfaceBorder, backgroundColor: colors.surface }]}
          accessibilityRole="button"
          accessibilityLabel="Clear failed upload list"
        >
          <AppIcon androidName="delete_sweep" iosName="trash" color={colors.textSecondary} size={18} />
        </TouchableOpacity>
        <AnimatedPressable
          style={[styles.retryAllBtn, { backgroundColor: colors.primary, opacity: retryingSingleKey ? 0.55 : 1 }]}
          onPress={handleRetryBatch}
          disabled={retrying || retryingSingleKey !== null}
          scaleDown={0.98}
          accessibilityRole="button"
          accessibilityLabel={
            reasonFilter === 'all'
              ? `Retry all ${visibleEntries.length} failed uploads`
              : `Retry ${visibleEntries.length} filtered failed uploads`
          }
        >
          <AppIcon androidName="refresh" iosName="arrow.clockwise" color={colors.white} size={18} />
          <Text style={[styles.retryAllText, { color: colors.white }]}>
            {reasonFilter === 'all'
              ? `Retry All Failed (${visibleEntries.length})`
              : `Retry ${FAILURE_REASON_META[reasonFilter].shortLabel} (${visibleEntries.length})`}
          </Text>
        </AnimatedPressable>
      </View>

      {retrying && (
        <View style={styles.overlay}>
          <View style={[styles.overlayCard, { backgroundColor: colors.surface }]}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={[styles.overlayTitle, { color: colors.text }]}>Retrying failed uploads…</Text>
            <Text style={[styles.overlaySubtitle, { color: colors.textSecondary }]}>
              {progress.done} of {progress.total} files
            </Text>
            {progress.currentName ? (
              <Text style={[styles.overlayFile, { color: colors.textMuted }]} numberOfLines={1}>
                {progress.currentName}
              </Text>
            ) : null}
            <View style={[styles.progressTrack, { backgroundColor: colors.surfaceSoft }]}>
              <View
                style={[
                  styles.progressFill,
                  {
                    backgroundColor: colors.primary,
                    width: `${Math.min(100, Math.round((progress.done / Math.max(1, progress.total)) * 100))}%`,
                  },
                ]}
              />
            </View>
            <TouchableOpacity
              style={[styles.cancelBtn, { borderColor: colors.surfaceBorder, backgroundColor: colors.surfaceSoft }]}
              disabled={canceling}
              onPress={() => {
                hapticLight();
                cancelRef.current = true;
                setCanceling(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="Stop retrying failed uploads"
            >
              <Text style={[styles.cancelBtnText, { color: colors.textSecondary }]}>
                {canceling ? 'Stopping…' : 'Cancel'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      <ConfirmDialog
        visible={clearDialogVisible}
        title="Clear failed list?"
        message="This removes the error entries from this screen. Your files on disk stay untouched and will still be checked on the next backup."
        confirmLabel="Clear"
        tone="danger"
        onCancel={() => setClearDialogVisible(false)}
        onConfirm={() => void handleConfirmClear()}
      />
    </View>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    root: { flex: 1 },
    emptyWrap: {
      flexGrow: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: Spacing.five,
    },
    bannerStack: {
      paddingHorizontal: Spacing.four,
      gap: Spacing.two,
      marginBottom: Spacing.two,
    },
    banner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.two,
      paddingHorizontal: Spacing.three,
      paddingVertical: Spacing.two + 2,
      borderRadius: Radius.lg,
      borderWidth: 1,
    },
    bannerText: {
      flex: 1,
      fontSize: TextScale.xs,
      fontWeight: '700',
    },
    chipScroll: {
      flexGrow: 0,
      marginBottom: Spacing.two,
    },
    chipRow: {
      paddingHorizontal: Spacing.four,
      gap: Spacing.two,
      paddingVertical: 2,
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
    listContent: {
      paddingHorizontal: Spacing.four,
      paddingTop: Spacing.one,
    },
    card: {
      borderRadius: Radius.lg,
      borderWidth: 1,
      marginBottom: Spacing.two,
      overflow: 'hidden',
    },
    cardTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: Spacing.three,
      gap: Spacing.three,
    },
    thumbWrap: {
      position: 'relative',
    },
    thumb: {
      width: 46,
      height: 46,
      borderRadius: Radius.md,
    },
    thumbFallback: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    cardInfo: {
      flex: 1,
      minWidth: 0,
      gap: 3,
    },
    fileName: {
      fontSize: TextScale.sm,
      fontWeight: '800',
    },
    fileMeta: {
      fontSize: TextScale.xs,
      fontWeight: '600',
    },
    reasonRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.one + 2,
      marginTop: 2,
    },
    reasonPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: Spacing.two,
      paddingVertical: 2,
      borderRadius: Radius.full,
    },
    reasonPillText: {
      fontSize: 11,
      fontWeight: '800',
    },
    attemptBadge: {
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: Radius.full,
    },
    attemptText: {
      fontSize: 10,
      fontWeight: '800',
    },
    cardActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.one + 2,
    },
    iconBtn: {
      width: 34,
      height: 34,
      borderRadius: Radius.full,
      alignItems: 'center',
      justifyContent: 'center',
    },
    hintRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.two,
      paddingHorizontal: Spacing.three,
      paddingVertical: Spacing.two,
      borderTopWidth: StyleSheet.hairlineWidth,
      backgroundColor: colors.surfaceSoft,
    },
    hintText: {
      flex: 1,
      fontSize: TextScale.xs,
      fontWeight: '600',
    },
    bottomBar: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      paddingHorizontal: Spacing.four,
      paddingTop: Spacing.three,
      borderTopWidth: StyleSheet.hairlineWidth,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.two,
    },
    clearBtn: {
      width: 52,
      height: 52,
      borderRadius: Radius.lg,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    retryAllBtn: {
      flex: 1,
      minHeight: 52,
      borderRadius: Radius.lg,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.two,
    },
    retryAllText: {
      fontWeight: '900',
      fontSize: TextScale.base,
    },
    overlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0,0,0,0.35)',
      alignItems: 'center',
      justifyContent: 'center',
      padding: Spacing.five,
    },
    overlayCard: {
      width: '100%',
      maxWidth: 290,
      borderRadius: Radius.xl,
      padding: Spacing.five,
      alignItems: 'center',
      gap: Spacing.two,
    },
    overlayTitle: {
      fontSize: TextScale.base,
      fontWeight: '800',
    },
    overlaySubtitle: {
      fontSize: TextScale.sm,
      fontWeight: '600',
    },
    overlayFile: {
      fontSize: TextScale.xs,
      fontWeight: '600',
      maxWidth: '100%',
    },
    progressTrack: {
      width: '100%',
      height: 8,
      borderRadius: Radius.full,
      overflow: 'hidden',
      marginTop: Spacing.one,
    },
    progressFill: {
      height: '100%',
      borderRadius: Radius.full,
    },
    cancelBtn: {
      marginTop: Spacing.two,
      paddingHorizontal: Spacing.five,
      paddingVertical: Spacing.two,
      borderRadius: Radius.full,
      borderWidth: 1,
    },
    cancelBtnText: {
      fontSize: TextScale.xs,
      fontWeight: '800',
    },
  });
