import React, { useState, useCallback, useMemo } from 'react';
import { View, Text, FlatList, StyleSheet, StatusBar, Alert, RefreshControl, TouchableOpacity, BackHandler } from 'react-native';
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
  clearFolderUploads,
  getServerIp,
  resolveReachableServer,
} from '../../settings';
import { runSync, getCurrentSyncState, setUIPriorityMode } from '../../backgroundTask';
import { AppColors, Spacing, Radius, TextScale, BottomTabInset, Shadows } from '@/constants/theme';
import { FolderCard, Folder } from '@/components/FolderCard';
import { FileTypeSelector } from '@/components/FileTypeSelector';
import { AppIcon } from '@/components/AppIcon';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useCollapsibleHeader } from '@/hooks/useCollapsibleHeader';
import { checkDeviceConnection } from '../../uploader';
import { sanitizeErrorMessage } from '@/utils/errorUtils';

const HEADER_HEIGHT = 120;

export default function FoldersScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { colors, isDark } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [folders, setFolders] = useState<Folder[]>([]);
  const [selectedTypes, setSelectedTypes] = useState<string[]>(['all']);
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const [pullRefreshing, setPullRefreshing] = useState(false);

  const [serverStatus, setServerStatus] = useState<'connected' | 'disconnected' | 'unknown' | 'checking'>('unknown');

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
    const [f, t] = await Promise.all([getFolders(), getFileTypes()]);
    setFolders(f);
    setSelectedTypes(t);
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
    } catch (err: any) {
      Alert.alert('Error', sanitizeErrorMessage(err, 'Could not add folder. Check folder permissions.'));
    }
  };

  const handleRemove = async (uri: string) => {
    const updated = await removeFolder(uri);
    setFolders(updated);
  };

  const handleRefresh = async (folder: Folder) => {
    setRefreshing(folder.uri);
    try {
      await clearFolderUploads(folder.name);

      const result = await runSync(null, {
        forceRefreshFolder: folder.name,
        targetFolderUri: folder.uri,
      });

      Alert.alert(
        'Refresh complete',
        `Finished backing up "${folder.name}". ${result?.uploaded ?? 0} files uploaded.`
      );
    } catch (err: any) {
      Alert.alert('Error', sanitizeErrorMessage(err, 'Could not refresh backup. Check server connection.'));
    } finally {
      setRefreshing(null);
    }
  };

  const handleTypeChange = async (types: string[]) => {
    setSelectedTypes(types);
    await setFileTypes(types);
  };

  const renderEmpty = () => (
    <View style={styles.emptyState}>
      <View style={styles.emptyIcon}>
        <AppIcon androidName="folder_open" iosName="folder" color={colors.primary} size={34} fallback="F" />
      </View>
      <Text style={styles.emptyTitle}>Choose what gets backed up</Text>
      <Text style={styles.emptyBody}>
        Add a folder once and Phone Backup will keep it protected automatically.
      </Text>
      <Text style={styles.emptyGesture}>Swipe left on a folder to remove, right to refresh</Text>
      <AnimatedPressable style={styles.emptyButton} onPress={handleAddFolder} scaleDown={0.95}>
        <AppIcon androidName="add" iosName="plus" color={colors.white} size={18} fallback="+" />
        <Text style={styles.emptyButtonText}>Add folder</Text>
      </AnimatedPressable>
    </View>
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
          accessibilityLabel="Back to settings"
        >
          <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} />
        </TouchableOpacity>
        <View style={styles.titleBlock}>
          <Text style={styles.kicker}>Backup sources</Text>
          <Text style={styles.title}>Folders</Text>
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
            <Animated.View entering={FadeInDown.duration(300).delay(100)} style={styles.filterSection}>
              <FileTypeSelector selected={selectedTypes} onChange={handleTypeChange} />
            </Animated.View>
          }
          ListEmptyComponent={renderEmpty}
          renderItem={({ item }) => (
            <View style={item.uri === refreshing ? styles.refreshingCard : undefined}>
              <FolderCard folder={item} onRemove={handleRemove} onRefresh={handleRefresh} refreshDisabled={isOffline} />
            </View>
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
  filterSection: {
    marginBottom: Spacing.four,
    padding: Spacing.four,
    borderRadius: Radius.lg,
    backgroundColor: colors.surfaceSoft,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  listContent: {
    paddingHorizontal: Spacing.six,
    paddingTop: Spacing.four,
  },
  listContentEmpty: {
    flexGrow: 1,
  },
  emptyState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.seven,
    paddingTop: Spacing.eight,
    gap: Spacing.three,
  },
  emptyIcon: {
    width: 76,
    height: 76,
    borderRadius: Radius.full,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.one,
  },
  emptyTitle: {
    fontSize: TextScale.lg,
    fontWeight: '900',
    color: colors.text,
    textAlign: 'center',
  },
  emptyBody: {
    fontSize: TextScale.base,
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 22,
    fontWeight: '600',
  },
  emptyGesture: {
    fontSize: TextScale.xs,
    color: colors.textMuted,
    textAlign: 'center',
    fontWeight: '600',
    fontStyle: 'italic',
  },
  emptyButton: {
    marginTop: Spacing.two,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 48,
    paddingHorizontal: Spacing.five,
    borderRadius: Radius.full,
    backgroundColor: colors.primary,
  },
  emptyButtonText: {
    color: colors.white,
    fontSize: TextScale.base,
    fontWeight: '900',
  },
  refreshingCard: {
    opacity: 0.45,
  },
});