import React, { useState, useCallback, useMemo, useRef } from 'react';
import { View, Text, FlatList, StyleSheet, StatusBar, RefreshControl, TouchableOpacity, BackHandler, Switch } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import Animated, {
  FadeInDown,
} from 'react-native-reanimated';
import {
  getFolders,
  addFolder,
  removeFolder,
  getFileTypes,
  setFileTypes,
  getSyncHiddenFiles,
  setSyncHiddenFiles,
  clearScanSnapshot,
  clearFolderUploads,
  getServerIp,
  resolveReachableServer,
} from '../../settings';
import { invalidatePendingBackupCache } from '../../pendingBackup';
import { runSync, getCurrentSyncState, setUIPriorityMode } from '../../backgroundTask';
import { AppColors, Spacing, Radius, TextScale, BottomTabInset, Shadows } from '@/constants/theme';
import { FolderCard, Folder } from '@/components/FolderCard';
import { FileTypeSelector } from '@/components/FileTypeSelector';
import { AppIcon } from '@/components/AppIcon';
import { EmptyState, useToast } from '@/components/ui';
import { AnimatedListItem } from '@/components/AnimatedListItem';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useCollapsibleHeader } from '@/hooks/useCollapsibleHeader';
import { checkDeviceConnection } from '../../uploader';
import { sanitizeErrorMessage } from '@/utils/errorUtils';
import { hapticError, hapticSelection, hapticSuccess } from '@/utils/haptics';

const HEADER_HEIGHT = 120;

export default function FoldersScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { colors, isDark } = useAppTheme();
  const { showToast } = useToast();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [folders, setFolders] = useState<Folder[]>([]);
  const [unreadableUris, setUnreadableUris] = useState<Set<string>>(new Set());
  const [selectedTypes, setSelectedTypes] = useState<string[]>(['all']);
  const [syncHiddenFiles, setSyncHiddenFilesState] = useState(false);
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const [pullRefreshing, setPullRefreshing] = useState(false);

  const [serverStatus, setServerStatus] = useState<'connected' | 'disconnected' | 'unknown' | 'checking'>('unknown');
  const probeGenRef = useRef(0);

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
    headerHeight: HEADER_HEIGHT,
    topInset: insets.top,
  });

  const checkServer = useCallback(async () => {
    const ip = await getServerIp();
    if (!ip) { setServerStatus('unknown'); return; }

    const snapshot = await getCurrentSyncState().catch(() => null);
    if (snapshot?.active) {
      setServerStatus('connected');
      return;
    }

    setServerStatus(prev => (prev === 'connected' ? prev : 'checking'));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const result = await checkDeviceConnection({ signal: controller.signal });
      clearTimeout(timeout);
      setServerStatus(result.connected ? 'connected' : 'disconnected');
    } catch {
      clearTimeout(timeout);
      // Attempt mesh failover re-discovery before marking offline
      const resolved = await resolveReachableServer().catch(() => ({ ok: false, reconnected: false }));
      if (resolved.ok && resolved.reconnected) {
        try {
          const retry = await checkDeviceConnection();
          setServerStatus(retry.connected ? 'connected' : 'disconnected');
          return;
        } catch {}
      }
      setServerStatus('disconnected');
    }
  }, []);

  const isOffline = serverStatus === 'disconnected' || serverStatus === 'unknown';

  const loadData = useCallback(async () => {
    const gen = ++probeGenRef.current;
    const [f, t, hidden] = await Promise.all([getFolders(), getFileTypes(), getSyncHiddenFiles()]);
    if (gen !== probeGenRef.current) return;
    setFolders(f);
    setSelectedTypes(t);
    setSyncHiddenFilesState(Boolean(hidden));
    // Probe SAF folder readability in background so revoked permissions surface clearly
    if (Array.isArray(f) && f.length > 0 && FileSystem.StorageAccessFramework?.readDirectoryAsync) {
      const checks = await Promise.all(
        f.map(async (entry: Folder) => {
          try {
            await FileSystem.StorageAccessFramework.readDirectoryAsync(entry.uri);
            return null;
          } catch {
            return entry.uri;
          }
        }),
      );
      if (gen !== probeGenRef.current) return;
      setUnreadableUris(new Set(checks.filter((u): u is string => Boolean(u))));
    } else {
      setUnreadableUris(new Set());
    }
  }, []);

  const handlePullRefresh = useCallback(async () => {
    expandHeader(0);
    setPullRefreshing(true);
    try {
      await Promise.all([loadData(), checkServer()]);
    } finally {
      setPullRefreshing(false);
    }
  }, [loadData, checkServer, expandHeader]);

  useFocusEffect(
    useCallback(() => {
      setUIPriorityMode(true);
      let alive = true;
      (async () => {
        await loadData();
        if (!alive) return;
        await checkServer();
      })();
      return () => {
        setUIPriorityMode(false);
        alive = false;
      };
    }, [loadData, checkServer])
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

  const handleAddFolder = async () => {
    try {
      const perm = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
      if (!perm.granted) return;
      const raw = perm.directoryUri.split('/').pop() as string;
      const name = decodeURIComponent(raw);
      const updated = await addFolder(perm.directoryUri, name);
      setFolders(updated);
      hapticSuccess();
      showToast({ type: 'success', message: `Added "${name}"` });
    } catch (err: any) {
      hapticError();
      showToast({
        type: 'error',
        message: sanitizeErrorMessage(err, 'Could not add folder. Check permissions.'),
      });
    }
  };

  const handleRemove = async (uri: string) => {
    const removed = folders.find((f) => f.uri === uri);
    const updated = await removeFolder(uri);
    setFolders(updated);
    hapticSuccess();
    showToast({
      type: 'info',
      message: removed ? `Removed "${removed.name}"` : 'Folder removed',
    });
  };

  const handleRefresh = async (folder: Folder) => {
    setRefreshing(folder.uri);
    try {
      await clearFolderUploads(folder.name);

      const result = await runSync(null, {
        forceRefreshFolder: folder.name,
        targetFolderUri: folder.uri,
      });

      hapticSuccess();
      showToast({
        type: 'success',
        message: `Refreshed "${folder.name}" · ${result?.uploaded ?? 0} uploaded`,
      });
    } catch (err: any) {
      hapticError();
      showToast({
        type: 'error',
        message: sanitizeErrorMessage(err, 'Could not refresh backup. Check server connection.'),
      });
    } finally {
      setRefreshing(null);
    }
  };

  const handleTypeChange = async (types: string[]) => {
    setSelectedTypes(types);
    await setFileTypes(types);
  };

  const handleToggleHiddenFiles = async (enabled: boolean) => {
    if (enabled === syncHiddenFiles) return;
    hapticSelection();
    setSyncHiddenFilesState(enabled);
    await setSyncHiddenFiles(enabled);
    await clearScanSnapshot().catch(() => {});
    invalidatePendingBackupCache();
    showToast({
      type: enabled ? 'warning' : 'info',
      message: enabled
        ? 'Hidden files enabled — may include large caches like .thumbnails.'
        : 'Hidden folders & system files (like .thumbnails) will be skipped.',
    });
  };

  const renderEmpty = () => (
    <EmptyState
      icon="folder_open"
      iosIcon="folder"
      title="Choose what gets backed up"
      subtitle="Add a folder once and Phone Backup will keep it protected automatically. Swipe left to remove, right to refresh."
      actionLabel="Add folder"
      actionIcon="add"
      actionIosIcon="plus"
      onAction={handleAddFolder}
    />
  );

  return (
    <View style={styles.screen}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />
      <View style={[statusBarFillStyle, { backgroundColor: colors.bg }]} />

      <Animated.View
        onLayout={onHeaderLayout}
        style={[styles.header, headerAnimatedStyle, { backgroundColor: colors.bg }]}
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
        <View style={styles.titleBlock}>
          <Text style={styles.kicker}>Backup sources</Text>
          <Text style={styles.title} accessibilityRole="header">Folders</Text>
          <Text style={styles.subtitle}>
            {folders.length > 0
              ? `${folders.length} folder${folders.length !== 1 ? 's' : ''} selected`
              : 'Pick folders to protect'}
          </Text>
        </View>
        <AnimatedPressable
          id="add-folder-button"
          style={styles.addBtn}
          onPress={handleAddFolder}
          scaleDown={0.92}
          accessibilityRole="button"
          accessibilityLabel="Add folder"
        >
          <AppIcon androidName="add" iosName="plus" color={colors.white} size={18} fallback="+" />
          <Text style={styles.addBtnText}>Add</Text>
        </AnimatedPressable>
      </Animated.View>

      <Animated.View style={contentInsetStyle}>
        <FlatList
          style={{ flex: 1 }}
          data={folders}
          keyExtractor={(item) => item.uri}
          contentContainerStyle={[
            styles.listContent,
            folders.length === 0 && styles.listContentEmpty,
            {
              paddingTop: containerPaddingTop + Spacing.two,
              paddingBottom: BottomTabInset + insets.bottom + 24,
            },
          ]}
          ListHeaderComponent={
            <Animated.View entering={FadeInDown.duration(300).delay(100)} style={styles.headerSections}>
              <View style={styles.filterSection}>
                <FileTypeSelector selected={selectedTypes} onChange={handleTypeChange} />
              </View>
              <TouchableOpacity
                style={styles.hiddenToggleCard}
                onPress={() => void handleToggleHiddenFiles(!syncHiddenFiles)}
                activeOpacity={0.8}
                accessibilityRole="switch"
                accessibilityState={{ checked: syncHiddenFiles }}
                accessibilityLabel="Sync hidden and system files"
              >
                <View style={[styles.hiddenToggleIcon, { backgroundColor: syncHiddenFiles ? colors.warningSoft : colors.surface }]}>
                  <AppIcon
                    androidName={syncHiddenFiles ? 'visibility' : 'visibility_off'}
                    iosName={syncHiddenFiles ? 'eye.fill' : 'eye.slash'}
                    color={syncHiddenFiles ? colors.warning : colors.textSecondary}
                    size={18}
                  />
                </View>
                <View style={styles.hiddenToggleBody}>
                  <Text style={styles.hiddenToggleTitle}>Sync hidden &amp; system files</Text>
                  <Text style={styles.hiddenToggleSubtitle}>
                    Include dot-prefixed folders &amp; files like .thumbnails, .trash, and .nomedia
                  </Text>
                </View>
                <Switch
                  value={syncHiddenFiles}
                  onValueChange={(val) => void handleToggleHiddenFiles(val)}
                  trackColor={{ false: colors.surfaceBorder, true: colors.primary }}
                  thumbColor={colors.white}
                />
              </TouchableOpacity>
              <View style={{ gap: Spacing.two }}>
                <Text style={{ fontSize: TextScale.xs, fontWeight: '600', color: colors.textMuted }}>
                  Tap a suggestion to pick it from your device:
                </Text>
                <View style={styles.recommendRow}>
                  {['Camera', 'DCIM', 'Screenshots', 'WhatsApp Media', 'Downloads'].map((label) => (
                    <TouchableOpacity
                      key={label}
                      style={styles.recommendChip}
                      onPress={() => {
                        showToast({ type: 'info', message: `Select "${label}" in the folder picker.` });
                        void handleAddFolder();
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Open folder picker to add ${label}`}
                    >
                      <AppIcon androidName="create_new_folder" iosName="folder.badge.plus" color={colors.primary} size={13} />
                      <Text style={styles.recommendChipText}>{label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
              {isOffline && folders.length > 0 && (
                <View style={styles.offlineBanner} accessible accessibilityLabel="Server offline. Folder refresh is paused until reconnected.">
                  <AppIcon androidName="cloud_off" iosName="icloud.slash" color={colors.warning} size={16} />
                  <Text style={styles.offlineBannerText}>
                    Server offline — folder refresh is paused until reconnected.
                  </Text>
                </View>
              )}
            </Animated.View>
          }
          ListEmptyComponent={renderEmpty}
          renderItem={({ item, index }) => (
            <AnimatedListItem index={index}>
              <View
                style={item.uri === refreshing ? styles.refreshingCard : undefined}
                accessibilityState={{ busy: item.uri === refreshing }}
              >
                <FolderCard
                  folder={item}
                  onRemove={handleRemove}
                  onRefresh={handleRefresh}
                  refreshDisabled={isOffline}
                  permissionLost={unreadableUris.has(item.uri)}
                />
              </View>
            </AnimatedListItem>
          )}
          onScroll={onScroll}
          onScrollEndDrag={onScrollEndDrag}
          onMomentumScrollEnd={onMomentumScrollEnd}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={pullRefreshing}
              onRefresh={handlePullRefresh}
              tintColor={colors.primary}
              colors={[colors.primary]}
              progressViewOffset={containerPaddingTop}
            />
          }
        />
      </Animated.View>
    </View>
  );
}

const createStyles = (colors: AppColors) => StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: Spacing.three,
    paddingHorizontal: Spacing.six,
    paddingTop: Spacing.four,
    paddingBottom: Spacing.four,
    backgroundColor: colors.bg,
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
  titleBlock: {
    flex: 1,
    gap: Spacing.one,
  },
  kicker: {
    color: colors.primary,
    fontSize: TextScale.xs,
    fontWeight: '800',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  title: {
    fontSize: TextScale.xl,
    fontWeight: '900',
    color: colors.text,
  },
  subtitle: {
    fontSize: TextScale.sm,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  addBtn: {
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    backgroundColor: colors.primary,
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.two,
    ...Shadows.soft,
  },
  addBtnText: {
    fontSize: TextScale.sm,
    fontWeight: '900',
    color: colors.white,
  },
  headerSections: {
    gap: Spacing.three,
    marginBottom: Spacing.four,
  },
  recommendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  recommendChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.full,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  recommendChipText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    color: colors.primary,
  },
  filterSection: {
    padding: Spacing.four,
    borderRadius: Radius.lg,
    backgroundColor: colors.surfaceSoft,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  hiddenToggleCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: Spacing.three,
    borderRadius: Radius.lg,
    backgroundColor: colors.surfaceSoft,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  hiddenToggleIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hiddenToggleBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  hiddenToggleTitle: {
    fontSize: TextScale.sm,
    fontWeight: '700',
    color: colors.text,
  },
  hiddenToggleSubtitle: {
    fontSize: TextScale.xs,
    color: colors.textSecondary,
    lineHeight: 16,
  },
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: Spacing.two + 2,
    borderRadius: Radius.md,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: colors.warningBorder,
  },
  offlineBannerText: {
    flex: 1,
    fontSize: TextScale.xs,
    fontWeight: '600',
    color: colors.warning,
  },
  listContent: {
    paddingHorizontal: Spacing.six,
    paddingTop: Spacing.four,
  },
  listContentEmpty: {
    flexGrow: 1,
  },
  refreshingCard: {
    opacity: 0.45,
  },
});