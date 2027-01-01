import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  StatusBar,
  DeviceEventEmitter,
  RefreshControl,
  TouchableOpacity,
  AppState,
} from 'react-native';
import Animated, {
  FadeIn,
  FadeInDown,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import {
  getCurrentSyncState,
  stopCurrentSync,
  forceStopCurrentSync,
  runSync,
} from '../../../backgroundTask';
import { checkDeviceConnection } from '../../../uploader';
import { getPairedPeers } from '../../../p2pSettings';
import { setServerAvailable } from '../../../connectionMode';
import {
  getServerIp,
  getServerName,
  setServerName,
  getServerPort,
  getLastSyncTime,
  getTotalSynced,
  getSyncInterval,
  getSyncPaused,
  getFolders,
  formatSyncIntervalLabel,
  saveServerProfile,
  getConnectionMode,
  formatHostForUrl,
} from '../../../settings';
import { Colors, AppColors, Spacing, Radius, TextScale, BottomTabInset, Shadows } from '@/constants/theme';
import { SyncProgressRing, SyncPhase } from '@/components/SyncProgressRing';
import { StatCard } from '@/components/StatCard';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet, useToast } from '@/components/ui';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useCollapsibleHeader } from '@/hooks/useCollapsibleHeader';
import { getStreakData } from '../../../streak';
import { StreakBadge } from '@/components/StreakBadge';
import { ActivityBellButton } from '@/components/ActivityBellButton';
import { getPendingBackupSummary, invalidatePendingBackupCache } from '../../../pendingBackup';
import { getFailedUploadsSummary } from '@/utils/failedUploadsStore';
import { getCleanupSummary, invalidateCleanupCache, formatFreeUpBytes } from '../../../freeUpStorage';
import { hapticMedium, hapticWarning, hapticError } from '@/utils/haptics';
import { formatRelativeOrLocal } from '@/utils/dateFormat';

function formatRelativeTime(ts: number | null): string {
  // After 24h show absolute local AM/PM so "Last sync" isn't forever "Nd ago".
  return formatRelativeOrLocal(ts, {
    assumeSeconds: false,
    maxRelativeSeconds: 86400,
    neverLabel: 'Never',
  });
}

function formatEtaShort(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const totalSec = Math.round(sec);
  if (totalSec < 60) return `${totalSec}s left`;
  const mins = Math.floor(totalSec / 60);
  if (mins < 60) return `${mins}m ${totalSec % 60}s left`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m left`;
}

function formatTransferTelemetry(detail: any): string {
  const parts: string[] = [];
  const folder = typeof detail?.currentFolder === 'string' ? detail.currentFolder.split('/').pop() : '';
  if (folder) parts.push(folder);
  const speed = Number(detail?.speedBytesPerSec || 0);
  if (speed > 0) {
    parts.push(`${(speed / (1024 * 1024)).toFixed(speed >= 10 * 1024 * 1024 ? 1 : 2)} MB/s`);
  }
  const eta = Number(detail?.etaSec);
  if (Number.isFinite(eta) && eta > 0) {
    parts.push(formatEtaShort(eta));
  }
  return parts.join(' · ');
}

function applyProgressUpdate(
  current: number,
  total: number,
  detail: any,
  setters: {
    setPhase: (p: SyncPhase) => void;
    setProgress: (n: number) => void;
    setUploaded: (n: number) => void;
    setTotal: (n: number) => void;
    setChecked: (n: number) => void;
    setCheckTotal: (n: number) => void;
    setStatusMessage: (s: string) => void;
  }
) {
  if (detail?.stopping) {
    setters.setPhase('stopping');
    setters.setUploaded(current || 0);
    setters.setTotal(total || 0);
    setters.setProgress(total > 0 ? Math.round((current / total) * 100) : 0);
    const fileName = detail?.currentFile ? (detail.currentFile.split('/').pop() || detail.currentFile) : '';
    setters.setStatusMessage(fileName ? `Finishing ${fileName}` : 'Stopping backup');
    return;
  }

  if (detail?.phase === 'scanning') {
    const scannedFiles = detail.files || 0;
    const skipped = detail.skipped || 0;
    setters.setPhase('scanning');
    setters.setProgress(0);
    setters.setUploaded(0);
    setters.setTotal(0);
    if (skipped > 0) {
      setters.setStatusMessage(
        scannedFiles > 0
          ? `Scanning: ${skipped.toLocaleString()} checked, ${scannedFiles} new`
          : `Scanning: ${skipped.toLocaleString()} checked`
      );
    } else {
      setters.setStatusMessage(
        scannedFiles
          ? `Scanning files: ${scannedFiles.toLocaleString()} found`
          : 'Scanning your selected folders'
      );
    }
    return;
  }

  if (detail?.phase === 'checking') {
    const checked = detail.checked || 0;
    const count = detail.total || 0;
    setters.setPhase('checking');
    setters.setChecked(checked);
    setters.setCheckTotal(count);
    setters.setProgress(count > 0 ? Math.round((checked / count) * 100) : 0);
    setters.setUploaded(0);
    setters.setTotal(0);
    if (detail.recovery) {
      setters.setStatusMessage(
        count > 0
          ? `Recovering cache: ${checked.toLocaleString()} / ${count.toLocaleString()}`
          : 'Recovering backed-up files from server…'
      );
    } else if (detail.localCheck) {
      setters.setStatusMessage(
        count > 0
          ? `Checking local cache: ${checked.toLocaleString()} / ${count.toLocaleString()}`
          : 'Checking local cache'
      );
    } else {
      setters.setStatusMessage(
        count > 0
          ? `Checking server: ${checked.toLocaleString()} / ${count.toLocaleString()}`
          : 'Checking server'
      );
    }
    return;
  }

  setters.setPhase('uploading');
  setters.setUploaded(current);
  setters.setTotal(total);
  setters.setProgress(total > 0 ? Math.round((current / total) * 100) : 0);
  const telemetry = formatTransferTelemetry(detail);
  if (detail?.currentFile && current < total) {
    const name = detail.currentFile.split('/').pop() || detail.currentFile;
    setters.setStatusMessage(telemetry ? `Uploading ${name}\n${telemetry}` : `Uploading ${name}`);
  } else if (total > 0) {
    const remaining = Math.max(total - current, 0);
    setters.setStatusMessage(
      telemetry
        ? `${current}/${total} uploaded - ${remaining} remaining\n${telemetry}`
        : `${current}/${total} uploaded - ${remaining} remaining`
    );
  }
}

type ServerStatus = 'connected' | 'disconnected' | 'removed' | 'unknown' | 'checking';

const HEADER_HEIGHT = 140;

export default function HomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const { showToast } = useToast();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);
  useEffect(() => { syncingRef.current = syncing; }, [syncing]);
  const [phase, setPhase] = useState<SyncPhase>('idle');
  const [progress, setProgress] = useState(0);
  const [uploaded, setUploaded] = useState(0);
  const [total, setTotal] = useState(0);
  const [checked, setChecked] = useState(0);
  const [checkTotal, setCheckTotal] = useState(0);
  const [statusMessage, setStatusMessage] = useState('');

  const [lastSyncTime, setLastSyncTimeState] = useState<number | null>(null);
  const [totalSynced, setTotalSyncedState] = useState(0);
  const [syncInterval, setSyncIntervalState] = useState(15);
  const [syncPaused, setSyncPausedState] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [forceStopPressedAt, setForceStopPressedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [streakData, setStreakData] = useState<{
    currentStreak: number;
    atRisk: boolean;
    longestStreak: number;
    lastSyncDate: string | null;
  }>({
    currentStreak: 0,
    atRisk: false,
    longestStreak: 0,
    lastSyncDate: null,
  });
  const [streakModalVisible, setStreakModalVisible] = useState(false);
  const [pendingFilesCount, setPendingFilesCount] = useState<number | null>(null);
  const [failedUploadsCount, setFailedUploadsCount] = useState(0);
  const [cleanupSummary, setCleanupSummary] = useState<{ count: number; totalBytes: number } | null>(null);

  const DOUBLE_TAP_WINDOW_MS = 1200;

  const [serverStatus, setServerStatus] = useState<ServerStatus>('unknown');
  const [serverLabel, setServerLabel] = useState('No server');
  const [pairedPeers, setPairedPeersState] = useState<any[]>([]);

  useEffect(() => {
    const sub1 = DeviceEventEmitter.addListener('p2p-peers-updated', (updated?: any[]) => {
      if (Array.isArray(updated)) {
        setPairedPeersState(updated);
      } else {
        getPairedPeers().then((peers) => setPairedPeersState(peers || [])).catch(() => {});
      }
    });
    const sub2 = DeviceEventEmitter.addListener('p2p-peer-paired', () => {
      getPairedPeers().then((peers) => setPairedPeersState(peers || [])).catch(() => {});
    });
    return () => {
      sub1.remove();
      sub2.remove();
    };
  }, []);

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

  const failureCountRef = useRef(0);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadAll = useCallback(async () => {
    const [lt, ts, si, paused, ip, name, peers] = await Promise.all([
      getLastSyncTime(),
      getTotalSynced(),
      getSyncInterval(),
      getSyncPaused(),
      getServerIp(),
      getServerName(),
      getPairedPeers().catch(() => []),
    ]);

    setLastSyncTimeState(lt);
    setTotalSyncedState(ts);
    setSyncIntervalState(si);
    setSyncPausedState(paused);
    setServerLabel(name || ip || 'No server');
    setPairedPeersState(Array.isArray(peers) ? peers : []);

    if (!ip) {
      setServerStatus('unknown');
      failureCountRef.current = 0;
      return;
    }

    if (!name) {
      try {
        const port = await getServerPort();
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2500);
        const hostTarget = formatHostForUrl(ip);
        const res = await fetch(`http://${hostTarget}:${port}/ping`, { signal: controller.signal });
        clearTimeout(timeout);
        if (res.ok) {
          const data = await res.json();
          if (data?.name) {
            await setServerName(data.name);
            setServerLabel(data.name);
            const mode = await getConnectionMode();
            await saveServerProfile({ ip, port: Number(port) || 8000, name: data.name, connectionMode: mode }).catch(() => {});
          }
        }
      } catch {}
    }

    if (syncingRef.current) {
      setServerStatus('connected');
      void setServerAvailable(true);
      failureCountRef.current = 0;
      return;
    }

    setServerStatus(prev => (prev === 'connected' ? prev : 'checking'));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const result = await checkDeviceConnection({ signal: controller.signal });
      clearTimeout(timeout);
      setServerStatus(result.connected ? 'connected' : 'removed');
      void setServerAvailable(result.connected);
      if (result.connected) {
        failureCountRef.current = 0;
      } else {
        failureCountRef.current += 1;
      }
    } catch {
      clearTimeout(timeout);
      failureCountRef.current += 1;
      setServerStatus('disconnected');
      void setServerAvailable(false);
    }
  }, []);

  const loadStreak = useCallback(async () => {
    try {
      const data = await getStreakData();
      setStreakData({
        currentStreak: data.currentStreak,
        atRisk: data.atRisk,
        longestStreak: data.longestStreak,
        lastSyncDate: data.lastSyncDate,
      });
    } catch {
      // Streak is optional — dashboard still works without it.
    }
  }, []);

  const loadPendingSummary = useCallback(async () => {
    try {
      const summary = await getPendingBackupSummary();
      setPendingFilesCount(typeof summary.count === 'number' ? summary.count : null);
    } catch {
      // Pending summary is optional — dashboard still works without it.
    }
  }, []);

  const loadFailedSummary = useCallback(async () => {
    try {
      const summary = await getFailedUploadsSummary();
      setFailedUploadsCount(summary.count || 0);
    } catch {
      // Optional summary.
    }
  }, []);

  const loadCleanupSummary = useCallback(async () => {
    try {
      const summary = await getCleanupSummary();
      setCleanupSummary(summary.totalBytes > 0 ? { count: summary.count, totalBytes: summary.totalBytes } : null);
    } catch {
      // Cleanup summary is optional — dashboard still works without it.
    }
  }, []);

  const applySyncSnapshot = useCallback((snapshot: any) => {
    if (!snapshot?.active) {
      setSyncing(false);
      setStopRequested(false);
      setForceStopPressedAt(null);
      setPhase('idle');
      return;
    }

    setSyncing(true);
    setStopRequested((prev) => prev || !!snapshot.stopping);

    const detail = {
      ...(snapshot.detail || {}),
      phase: snapshot.phase || snapshot.detail?.phase || 'uploading',
      stopping: !!snapshot.stopping,
    };

    applyProgressUpdate(snapshot.current || 0, snapshot.total || 0, detail, {
      setPhase,
      setProgress,
      setUploaded,
      setTotal,
      setChecked,
      setCheckTotal,
      setStatusMessage,
    });
  }, []);

  useFocusEffect(
    useCallback(() => {
      // Reset backoff so screen immediately refreshes on open
      failureCountRef.current = 0;
      if (!syncingRef.current) {
        loadAll();
      }
      loadStreak();
      loadPendingSummary();
      loadFailedSummary();
      loadCleanupSummary();
      getCurrentSyncState().then(applySyncSnapshot).catch(() => {});
    }, [applySyncSnapshot, loadAll, loadStreak, loadPendingSummary, loadFailedSummary, loadCleanupSummary])
  );

  // Adaptive health-check polling with exponential backoff and AppState lifecycle awareness
  useEffect(() => {
    let appActive = AppState.currentState === 'active';

    const schedulePoll = () => {
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      if (syncing || !appActive) return;

      const step = Math.min(failureCountRef.current, 4);
      const delay = (serverStatus === 'disconnected' || serverStatus === 'unknown')
        ? [15000, 30000, 60000, 120000, 180000][step]
        : 30000;

      pollTimerRef.current = setTimeout(() => {
        if (appActive && !syncingRef.current) {
          void loadAll();
        }
      }, delay);
    };

    schedulePoll();

    const sub = AppState.addEventListener('change', (nextState) => {
      const wasActive = appActive;
      appActive = nextState === 'active';
      if (!appActive) {
        if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      } else if (!wasActive) {
        failureCountRef.current = 0;
        if (!syncingRef.current) {
          void loadAll();
        }
        schedulePoll();
      }
    });

    return () => {
      sub.remove();
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, [loadAll, syncing, serverStatus]);

  useEffect(() => {
    const onStarted = () => {
      setSyncing(true);
      setStopRequested(false);
      setForceStopPressedAt(null);
      setPhase('scanning');
      setProgress(0);
      setUploaded(0);
      setTotal(0);
      setChecked(0);
      setCheckTotal(0);
      setStatusMessage('Starting backup');
    };

    const onProgress = ({
      current,
      total: tot,
      detail,
    }: {
      current: number;
      total: number;
      detail?: any;
    }) => {
      setSyncing(true);
      if (detail?.stopping) setStopRequested(true);
      applyProgressUpdate(current, tot, detail, {
        setPhase,
        setProgress,
        setUploaded,
        setTotal,
        setChecked,
        setCheckTotal,
        setStatusMessage,
      });
    };

    const onCompleted = (data: {
      lastSyncTime?: number;
      totalSynced?: number;
      uploaded?: number;
      skipped?: number;
      errors?: number;
      stopped?: boolean;
    }) => {
      setSyncing(false);
      setStopRequested(false);
      setForceStopPressedAt(null);
      setPhase('idle');
      if (data.lastSyncTime) setLastSyncTimeState(data.lastSyncTime);
      if (data.totalSynced) setTotalSyncedState(data.totalSynced);

      const uploadedCount = data.uploaded ?? 0;
      const errorCount = data.errors ?? 0;
      const skippedCount = data.skipped ?? 0;

      if (data.stopped) {
        setStatusMessage(`Stopped - ${uploadedCount} file${uploadedCount !== 1 ? 's' : ''} backed up`);
      } else if (errorCount > 0) {
        setStatusMessage(
          uploadedCount > 0
            ? `${uploadedCount} backed up, ${errorCount} failed`
            : `${errorCount} file${errorCount !== 1 ? 's' : ''} need attention; ${skippedCount} already backed up`
        );
      } else {
        setStatusMessage(
          uploadedCount > 0
            ? `${uploadedCount} file${uploadedCount !== 1 ? 's' : ''} backed up`
            : 'Everything is already up to date'
        );
      }
      loadStreak();
      loadPendingSummary();
      loadFailedSummary();
      loadCleanupSummary();
      // loadAll() was suppressed during sync — call it now to refresh last-sync
      // time, total synced count, and re-probe the server connection.
      loadAll();
    };

    const onFailed = ({ message }: { message?: string }) => {
      setSyncing(false);
      setStopRequested(false);
      setForceStopPressedAt(null);
      setPhase('idle');
      setStatusMessage(message || 'Backup failed. Check your connection.');
      // loadAll() was suppressed during sync — refresh server status now.
      loadAll();
    };

    const onPendingUpdated = () => {
      loadPendingSummary();
    };

    const subs = [
      DeviceEventEmitter.addListener('sync-started', onStarted),
      DeviceEventEmitter.addListener('sync-progress', onProgress),
      DeviceEventEmitter.addListener('sync-state', applySyncSnapshot),
      DeviceEventEmitter.addListener('sync-completed', onCompleted),
      DeviceEventEmitter.addListener('sync-failed', onFailed),
      DeviceEventEmitter.addListener('pending-backup-updated', onPendingUpdated),
      DeviceEventEmitter.addListener('failed-uploads-updated', (summary: any) => {
        setFailedUploadsCount(Number(summary?.count) || 0);
      }),
      DeviceEventEmitter.addListener('cleanup-candidates-updated', (summary: any) => {
        setCleanupSummary(
          summary?.totalBytes > 0
            ? { count: summary.count ?? 0, totalBytes: summary.totalBytes }
            : null
        );
      }),
      DeviceEventEmitter.addListener('settings-updated', () => {
        loadAll();
        invalidatePendingBackupCache();
        invalidateCleanupCache();
        loadPendingSummary();
        loadFailedSummary();
        loadCleanupSummary();
      }),
    ];

    return () => subs.forEach((sub) => sub.remove());
  }, [applySyncSnapshot, loadAll, loadPendingSummary, loadFailedSummary, loadCleanupSummary, loadStreak]);

  const handleSync = async () => {
    const snapshot = await getCurrentSyncState().catch(() => null);

    if (syncing || snapshot?.active) {
      if (snapshot?.active) applySyncSnapshot(snapshot);

      if (stopRequested || snapshot?.stopping) {
        const now = Date.now();
        const isDoubleTap = forceStopPressedAt !== null && (now - forceStopPressedAt) < DOUBLE_TAP_WINDOW_MS;

        if (isDoubleTap) {
          setForceStopPressedAt(null);
          setStopRequested(false);
          setSyncing(false);
          setPhase('idle');
          setStatusMessage('Backup force-stopped');
          hapticError();
          await forceStopCurrentSync();
        } else {
          setForceStopPressedAt(now);
          hapticWarning();
        }
        return;
      }

      const changed = await stopCurrentSync();
      if (changed) {
        hapticWarning();
        setStopRequested(true);
        setForceStopPressedAt(null);
        setPhase('stopping');
        setStatusMessage('Finishing current file, then stopping…');
      } else {
        const latest = await getCurrentSyncState().catch(() => null);
        if (latest?.stopping || latest?.stopRequested) {
          setStopRequested(true);
          setPhase('stopping');
          setStatusMessage('Finishing current file, then stopping…');
        }
      }
      return;
    }

    // New syncs require connectivity; allow stop/force-stop while an active sync runs.
    if (
      serverStatus === 'disconnected' ||
      serverStatus === 'unknown' ||
      serverStatus === 'removed'
    ) {
      return;
    }

    const ip = await getServerIp();
    if (!ip) {
      showToast({
        type: 'warning',
        message: 'Connect a server in Settings to start backing up.',
        actionLabel: 'Settings',
        onAction: () => router.push('/settings'),
      });
      return;
    }

    try {
      const status = await checkDeviceConnection();
      if (!status.connected) {
        setServerStatus('removed');
        showToast({
          type: 'error',
          message: 'Device removed from server — reconnect in Settings.',
          actionLabel: 'Settings',
          onAction: () => router.push('/settings'),
        });
        return;
      }
      setServerStatus('connected');
    } catch {
      const mode = await getConnectionMode();
      setServerStatus('disconnected');
      showToast({
        type: 'error',
        message:
          mode === 'private-network'
            ? 'Server unreachable — check Tailscale/WireGuard.'
            : 'Server unreachable — check Wi-Fi and server.',
      });
      return;
    }

    const folders = await getFolders();
    if (folders.length === 0) {
      showToast({
        type: 'warning',
        message: 'Add at least one folder before backing up.',
        actionLabel: 'Folders',
        onAction: () => router.push('/folders'),
      });
      return;
    }

    try {
      hapticMedium();
      await runSync();
    } catch {
      // Sync failure is surfaced via the sync-failed event listener.
    }
  };

  const onRefresh = useCallback(async () => {
    expandHeader(0);
    setRefreshing(true);
    try {
      await loadAll();
    } finally {
      setRefreshing(false);
    }
  }, [loadAll, expandHeader]);

  const statusColors: Record<ServerStatus, string> = {
    connected: colors.success,
    disconnected: colors.error,
    removed: colors.error,
    checking: colors.warning,
    unknown: colors.textMuted,
  };

  const statusLabels: Record<ServerStatus, string> = {
    connected: serverLabel,
    disconnected: 'Offline',
    removed: 'Disconnected',
    checking: 'Checking',
    unknown: 'No server',
  };

  const intervalLabel = formatSyncIntervalLabel(syncInterval);

  const isP2PDeviceAvailable = serverStatus !== 'connected' && pairedPeers.length > 0;

  const serverColor = isP2PDeviceAvailable ? colors.accentEmerald : statusColors[serverStatus];

  let displayStatusLabel = statusLabels[serverStatus];
  if (isP2PDeviceAvailable) {
    if (pairedPeers.length === 1) {
      const p = pairedPeers[0];
      displayStatusLabel = `P2P Active • ${p.deviceName || p.username || '1 Peer'}`;
    } else {
      displayStatusLabel = `P2P Active • ${pairedPeers.length} Peers`;
    }
  }

  const isOffline = (serverStatus === 'disconnected' || serverStatus === 'unknown' || serverStatus === 'removed') && !isP2PDeviceAvailable;

  return (
    <View style={styles.screen}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />
      <View style={[statusBarFillStyle, { backgroundColor: colors.bg }]} />

      <Animated.View
        onLayout={onHeaderLayout}
        style={[styles.header, headerAnimatedStyle, { backgroundColor: colors.bg }]}
      >
        <View style={styles.headerTopRow}>
          <View style={styles.titleBlock}>
            <Text style={styles.kicker}>Private phone backup</Text>
            <Text style={styles.appTitle}>Everything safe, quietly.</Text>
            <Text style={styles.appSubtitle}>Your folders sync to your own computer.</Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.two }}>
            {streakData.currentStreak > 0 && (
              <AnimatedPressable
                onPress={() => { hapticMedium(); setStreakModalVisible(true); }}
                scaleDown={0.92}
                accessibilityLabel="View streak details"
              >
                <StreakBadge colors={colors} streak={streakData.currentStreak} atRisk={streakData.atRisk} />
              </AnimatedPressable>
            )}
            <ActivityBellButton />
          </View>
        </View>
        <AnimatedPressable style={[styles.serverPill, { borderColor: serverColor }]} onPress={loadAll}>
          <View style={[styles.statusDot, { backgroundColor: serverColor }]} />
          <Text style={[styles.serverPillText, { color: serverColor }]} numberOfLines={1}>
            {displayStatusLabel}
          </Text>
        </AnimatedPressable>
      </Animated.View>

      <Animated.View style={contentInsetStyle}>
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: containerPaddingTop + Spacing.two,
            paddingBottom: BottomTabInset + insets.bottom + 34,
          },
        ]}
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        onScrollEndDrag={onScrollEndDrag}
        onMomentumScrollEnd={onMomentumScrollEnd}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressViewOffset={containerPaddingTop}
          />
        }
      >
        <Animated.View entering={FadeInDown.duration(400).delay(100)} style={styles.heroPanel}>
          <SyncProgressRing
            isActive={syncing}
            progress={progress}
            uploaded={uploaded}
            total={total}
            phase={syncing ? phase : 'idle'}
            checked={checked}
            checkTotal={checkTotal}
          />
          {statusMessage ? <Text style={styles.statusMsg}>{statusMessage}</Text> : null}
          {syncPaused && !syncing && (
            <View style={styles.pausedBadge}>
              <AppIcon androidName="pause" iosName="pause.fill" color={colors.warning} size={14} fallback="P" />
              <Text style={styles.pausedText}>Auto sync paused</Text>
            </View>
          )}
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(400).delay(200)} style={styles.statsRow}>
          <StatCard
            icon="inventory_2"
            iosIcon="archivebox"
            label="Files synced"
            value={totalSynced > 0 ? totalSynced.toLocaleString() : '-'}
            tint={colors.primary}
            dimColor={colors.primarySoft}
            onPress={() => { hapticMedium(); router.push('/restore'); }}
          />
          <StatCard
            icon="history"
            iosIcon="clock.arrow.circlepath"
            label="Last sync"
            value={formatRelativeTime(lastSyncTime)}
            tint={colors.success}
            dimColor={colors.successSoft}
            onPress={() => { hapticMedium(); router.push('/history'); }}
          />
          <StatCard
            icon="schedule"
            iosIcon="timer"
            label="Interval"
            value={syncPaused ? 'Paused' : intervalLabel}
            tint={syncPaused ? colors.textMuted : colors.warning}
            dimColor={colors.warningSoft}
            onPress={() => { hapticMedium(); router.push('/settings'); }}
          />
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(400).delay(230)}>
          <AnimatedPressable
            id="sync-now-button"
            style={[
              styles.syncBtn,
              syncing && !stopRequested && styles.syncBtnStop,
              stopRequested && !forceStopPressedAt && styles.syncBtnStopping,
              stopRequested && !!forceStopPressedAt && styles.syncBtnForceHint,
              isOffline && !syncing && styles.disabledBtn,
            ]}
            onPress={handleSync}
            disabled={isOffline && !syncing}
            scaleDown={0.96}
            accessibilityLabel={
              syncing
                ? stopRequested
                  ? forceStopPressedAt
                    ? 'Tap again to force stop'
                    : 'Stopping sync — tap again to force stop'
                  : 'Stop sync'
                : isOffline
                  ? 'Sync unavailable while offline'
                  : 'Sync now'
            }
          >
            {syncing ? (
              stopRequested ? (
                <View style={styles.syncBtnInner}>
                  <AppIcon
                    androidName={forceStopPressedAt ? 'warning' : 'hourglass_top'}
                    iosName={forceStopPressedAt ? 'exclamationmark.triangle.fill' : 'hourglass'}
                    color={colors.white}
                    size={20}
                    fallback="!"
                  />
                  <View>
                    <Text style={styles.syncBtnText}>
                      {forceStopPressedAt ? 'Tap again to force stop' : 'Stopping…'}
                    </Text>
                    {!forceStopPressedAt && (
                      <Text style={styles.syncBtnHint}>Double-tap to force stop</Text>
                    )}
                  </View>
                </View>
              ) : (
                <View style={styles.syncBtnInner}>
                  <AppIcon
                    androidName="stop"
                    iosName="stop.fill"
                    color={colors.white}
                    size={20}
                    fallback="S"
                  />
                  <Text style={styles.syncBtnText}>Stop Sync</Text>
                </View>
              )
            ) : (
              <View style={styles.syncBtnInner}>
                <AppIcon androidName="cloud_upload" iosName="icloud.and.arrow.up" color={colors.white} size={20} fallback="UP" />
                <Text style={styles.syncBtnText}>Sync Now</Text>
              </View>
            )}
          </AnimatedPressable>
        </Animated.View>

        {failedUploadsCount > 0 && (
          <Animated.View entering={FadeInDown.duration(350).delay(230)} style={styles.pendingSection}>
            <Text style={[styles.sectionKicker, { color: colors.error }]}>Needs attention</Text>
            <AnimatedPressable
              style={[styles.pendingCard, { borderColor: colors.error, backgroundColor: colors.errorSoft }]}
              onPress={() => { hapticMedium(); router.push('/pending?tab=failed'); }}
              disabled={syncing}
              scaleDown={0.98}
              accessibilityRole="button"
              accessibilityLabel={`Inspect ${failedUploadsCount} failed uploads`}
            >
              <View style={[styles.pendingIconWrap, { backgroundColor: colors.surface }]}>
                <AppIcon androidName="error_outline" iosName="exclamationmark.triangle.fill" color={colors.error} size={18} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.pendingTitle, { color: colors.error }]}>
                  {failedUploadsCount} failed upload{failedUploadsCount === 1 ? '' : 's'}
                </Text>
                <Text style={styles.pendingSubtitle}>
                  Tap to inspect reasons and retry
                </Text>
              </View>
              <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.error} size={18} />
            </AnimatedPressable>
          </Animated.View>
        )}

        <Animated.View entering={FadeInDown.duration(400).delay(250)} style={styles.pendingSection}>
          <Text style={styles.sectionKicker}>New files</Text>
          <AnimatedPressable
            style={styles.pendingCard}
            onPress={() => { hapticMedium(); router.push('/pending'); }}
            disabled={syncing}
            scaleDown={0.98}
            accessibilityRole="button"
            accessibilityLabel="Open new files"
          >
            <View style={[styles.pendingIconWrap, { backgroundColor: colors.warningSoft }]}>
              <AppIcon androidName="note_add" iosName="doc.badge.plus" color={colors.warning} size={18} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.pendingTitle}>
                {syncing
                  ? 'Syncing new files…'
                  : pendingFilesCount === null
                    ? 'Check for new files'
                    : pendingFilesCount === 0
                      ? '0 new files'
                      : `${pendingFilesCount} new file${pendingFilesCount === 1 ? '' : 's'}`}
              </Text>
              <Text style={styles.pendingSubtitle}>
                {syncing
                  ? 'Available to review once the current sync finishes'
                  : pendingFilesCount === null
                    ? 'Refresh on the page to scan'
                    : pendingFilesCount === 0
                      ? 'Everything in your folders is backed up'
                      : 'Tap to review and back up'}
              </Text>
            </View>
            <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.textMuted} size={18} />
          </AnimatedPressable>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(400).delay(270)} style={styles.pendingSection}>
          <Text style={styles.sectionKicker}>Storage</Text>
          <AnimatedPressable
            style={styles.pendingCard}
            onPress={() => { hapticMedium(); router.push('/free-up'); }}
            disabled={syncing}
            scaleDown={0.98}
            accessibilityRole="button"
            accessibilityLabel="Free up storage"
          >
            <View style={[styles.pendingIconWrap, { backgroundColor: colors.successSoft }]}>
              <AppIcon androidName="delete_sweep" iosName="trash.circle.fill" color={colors.success} size={18} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.pendingTitle}>
                {cleanupSummary && cleanupSummary.totalBytes > 0
                  ? `Free up ${formatFreeUpBytes(cleanupSummary.totalBytes)}`
                  : 'Free up storage'}
              </Text>
              <Text style={styles.pendingSubtitle}>
                {syncing
                  ? 'Cleanup stays paused while sync is active'
                  : cleanupSummary && cleanupSummary.totalBytes > 0
                    ? `${cleanupSummary.count} backed-up file${cleanupSummary.count === 1 ? '' : 's'} can be safely removed from your phone`
                    : 'Find backed-up files you can safely remove from your phone'}
              </Text>
            </View>
            <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.textMuted} size={18} />
          </AnimatedPressable>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(400).delay(285)} style={styles.pendingSection}>
          <Text style={styles.sectionKicker}>Explore & Manage</Text>
          <View style={styles.quickHubGrid}>
            {[
              { label: 'Memories', icon: 'auto_awesome', ios: 'sparkles', tint: colors.accentPurple, route: '/memories' },
              { label: 'Saved Reels', icon: 'video_library', ios: 'play.square.stack.fill', tint: colors.accentPink, route: '/saved-reels' },
              { label: 'Folders', icon: 'folder', ios: 'folder.fill', tint: colors.primary, route: '/folders' },
              { label: 'History', icon: 'history', ios: 'clock.arrow.circlepath', tint: colors.accentEmerald, route: '/history' },
            ].map((item) => (
              <AnimatedPressable
                key={item.route}
                style={styles.quickHubCard}
                onPress={() => { hapticMedium(); router.push(item.route as any); }}
                scaleDown={0.95}
                accessibilityLabel={`Open ${item.label}`}
              >
                <View style={[styles.quickHubIconWrap, { backgroundColor: `${item.tint}1F` }]}>
                  <AppIcon androidName={item.icon} iosName={item.ios} color={item.tint} size={20} />
                </View>
                <Text style={styles.quickHubLabel} numberOfLines={1}>{item.label}</Text>
              </AnimatedPressable>
            ))}
          </View>
        </Animated.View>

        {serverStatus === 'unknown' && (
          <Animated.View entering={FadeIn.duration(300)} style={styles.noticeCard}>
            <View style={styles.noticeIcon}>
              <AppIcon androidName="wifi_off" iosName="wifi.slash" color={colors.warning} size={20} fallback="!" />
            </View>
            <View style={styles.noticeCopy}>
              <Text style={styles.noticeTitle}>Connect a server</Text>
              <Text style={styles.noticeBody}>
                Enter your server IP or use Discover to find it automatically on your network.
              </Text>
              <TouchableOpacity
                style={[styles.noticeActionBtn, { backgroundColor: colors.warning }]}
                onPress={() => { hapticMedium(); router.push('/settings'); }}
                accessibilityRole="button"
                accessibilityLabel="Open Settings to connect a server"
              >
                <Text style={styles.noticeActionText}>Open Settings</Text>
              </TouchableOpacity>
            </View>
          </Animated.View>
        )}

        {serverStatus === 'disconnected' && (
          <Animated.View entering={FadeIn.duration(300)} style={[styles.noticeCard, styles.errorCard]}>
            <View style={[styles.noticeIcon, styles.errorIcon]}>
              <AppIcon androidName="error" iosName="exclamationmark.triangle" color={colors.error} size={20} fallback="!" />
            </View>
            <View style={styles.noticeCopy}>
              <Text style={[styles.noticeTitle, { color: colors.error }]}>Server unreachable</Text>
              <Text style={styles.noticeBody}>
                Make sure the desktop app is running and both devices are on the same network.
              </Text>
              <View style={styles.noticeActionsRow}>
                <TouchableOpacity
                  style={[styles.noticeActionBtn, { backgroundColor: colors.error }]}
                  onPress={() => { hapticMedium(); void loadAll(); }}
                  accessibilityRole="button"
                  accessibilityLabel="Retry connecting to server"
                >
                  <Text style={styles.noticeActionText}>Retry</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.noticeActionBtnOutline, { borderColor: colors.errorBorder }]}
                  onPress={() => { hapticMedium(); router.push('/settings'); }}
                  accessibilityRole="button"
                  accessibilityLabel="Open Settings"
                >
                  <Text style={[styles.noticeActionTextOutline, { color: colors.error }]}>Settings</Text>
                </TouchableOpacity>
              </View>
            </View>
          </Animated.View>
        )}

        {serverStatus === 'removed' && (
          <Animated.View entering={FadeIn.duration(300)} style={[styles.noticeCard, styles.errorCard]}>
            <View style={[styles.noticeIcon, styles.errorIcon]}>
              <AppIcon androidName="link_off" iosName="link.badge.minus" color={colors.error} size={20} fallback="!" />
            </View>
            <View style={styles.noticeCopy}>
              <Text style={[styles.noticeTitle, { color: colors.error }]}>Device disconnected</Text>
              <Text style={styles.noticeBody}>
                This phone was removed from the desktop app. Reconnect in Settings to resume backups.
              </Text>
              <TouchableOpacity
                style={[styles.noticeActionBtn, { backgroundColor: colors.error }]}
                onPress={() => { hapticMedium(); router.push('/settings'); }}
                accessibilityRole="button"
                accessibilityLabel="Open Settings to reconnect"
              >
                <Text style={styles.noticeActionText}>Reconnect</Text>
              </TouchableOpacity>
            </View>
          </Animated.View>
        )}
      </ScrollView>
      </Animated.View>

      <AppBottomSheet
        visible={streakModalVisible}
        onClose={() => setStreakModalVisible(false)}
        title={`${streakData.currentStreak} day${streakData.currentStreak === 1 ? '' : 's'} streak`}
        maxHeightRatio={0.62}
      >
        <View style={styles.streakSheetBody}>
          <View style={[styles.streakModalIconWrap, { backgroundColor: streakData.atRisk ? colors.errorSoft : colors.warningSoft }]}>
            <AppIcon
              androidName="local_fire_department"
              iosName="flame.fill"
              color={streakData.atRisk ? colors.error : colors.warning}
              size={28}
              fallback="*"
            />
          </View>
          <Text style={styles.modalDesc}>
            Your streak counts consecutive days you&apos;ve backed up at least one file. Sync at least once a day to keep it going — miss a full day and it resets to zero.
          </Text>
          <View style={styles.streakStatsRow}>
            <View style={styles.streakStatItem}>
              <Text style={styles.streakStatValue}>{streakData.currentStreak}</Text>
              <Text style={styles.streakStatLabel}>Current</Text>
            </View>
            <View style={styles.streakStatDivider} />
            <View style={styles.streakStatItem}>
              <Text style={styles.streakStatValue}>{streakData.longestStreak}</Text>
              <Text style={styles.streakStatLabel}>Longest</Text>
            </View>
          </View>
          <View style={styles.streakWeekRow} accessible accessibilityLabel={`Last 7 days backup streak, ${Math.min(7, streakData.currentStreak)} active days`}>
            {Array.from({ length: 7 }).map((_, idx) => {
              const daysAgo = 6 - idx;
              const d = new Date();
              d.setDate(d.getDate() - daysAgo);
              const label = d.toLocaleDateString('en-US', { weekday: 'narrow' });
              const isToday = daysAgo === 0;
              const active =
                streakData.currentStreak > 0 &&
                (streakData.atRisk
                  ? daysAgo >= 1 && daysAgo <= streakData.currentStreak
                  : daysAgo < streakData.currentStreak);
              return (
                <View key={daysAgo} style={styles.streakDayCol}>
                  <View
                    style={[
                      styles.streakDayDot,
                      active
                        ? { backgroundColor: colors.warning, borderColor: colors.warning }
                        : isToday && streakData.atRisk
                          ? { backgroundColor: colors.errorSoft, borderColor: colors.error, borderStyle: 'dashed' }
                          : { backgroundColor: colors.surfaceSoft, borderColor: colors.surfaceBorder },
                    ]}
                  >
                    {active && <AppIcon androidName="check" iosName="checkmark" color={Colors.white} size={12} />}
                  </View>
                  <Text
                    style={[
                      styles.streakDayLabel,
                      { color: isToday ? colors.text : colors.textMuted, fontWeight: isToday ? '800' : '600' },
                    ]}
                  >
                    {isToday ? 'Today' : label}
                  </Text>
                </View>
              );
            })}
          </View>
          {streakData.atRisk && (
            <Text style={styles.modalWarning}>Sync today to keep your streak alive.</Text>
          )}
          <TouchableOpacity
            style={[styles.modalConfirmBtn, { backgroundColor: colors.primary, marginTop: Spacing.four }]}
            onPress={() => setStreakModalVisible(false)}
            accessibilityRole="button"
            accessibilityLabel="Close streak details"
          >
            <Text style={styles.modalConfirmText}>Got it</Text>
          </TouchableOpacity>
        </View>
      </AppBottomSheet>
    </View>
  );
}

const createStyles = (colors: AppColors) => StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  header: {
    paddingHorizontal: Spacing.six,
    paddingTop: Spacing.four,
    paddingBottom: Spacing.five,
    gap: Spacing.four,
    backgroundColor: colors.bg,
  },
  titleBlock: {
    gap: Spacing.one,
    flexShrink: 1,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  kicker: {
    color: colors.primary,
    fontSize: TextScale.xs,
    fontWeight: '800',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  appTitle: {
    fontSize: TextScale.xl,
    fontWeight: '900',
    color: colors.text,
  },
  appSubtitle: {
    fontSize: TextScale.sm,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  serverPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: Radius.full,
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: colors.surface,
    maxWidth: '100%',
    gap: 7,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: Radius.full,
  },
  serverPillText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  scrollContent: {
    paddingHorizontal: Spacing.six,
    gap: Spacing.six,
  },
  heroPanel: {
    alignItems: 'center',
    gap: Spacing.four,
    paddingVertical: Spacing.six,
    borderRadius: Radius.xxl,
    backgroundColor: colors.surfaceSoft,
  },
  statusMsg: {
    fontSize: TextScale.base,
    color: colors.textSecondary,
    textAlign: 'center',
    fontWeight: '700',
    paddingHorizontal: Spacing.five,
  },
  pausedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    backgroundColor: colors.warningSoft,
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.four,
    paddingVertical: 7,
  },
  pausedText: {
    fontSize: TextScale.xs,
    color: colors.warning,
    fontWeight: '800',
  },
  statsRow: {
    flexDirection: 'row',
    gap: Spacing.three,
  },
  pendingSection: {
    gap: Spacing.two,
  },
  sectionKicker: {
    fontSize: TextScale.xs,
    fontWeight: '800',
    color: colors.textMuted,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  pendingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    backgroundColor: colors.surface,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    padding: Spacing.four,
  },
  pendingIconWrap: {
    width: 40,
    height: 40,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pendingTitle: {
    fontSize: TextScale.base,
    fontWeight: '800',
    color: colors.text,
  },
  pendingSubtitle: {
    fontSize: TextScale.sm,
    color: colors.textSecondary,
    fontWeight: '600',
    marginTop: 2,
  },
  syncBtn: {
    minHeight: 56,
    backgroundColor: colors.primary,
    borderRadius: Radius.lg,
    paddingVertical: Spacing.four,
    alignItems: 'center',
    justifyContent: 'center',
    ...Shadows.soft,
  },
  syncBtnBusy: {
    opacity: 0.92,
  },
  disabledBtn: {
    opacity: 0.45,
  },
  syncBtnStop: {
    backgroundColor: colors.error,
  },
  syncBtnStopping: {
    backgroundColor: colors.warning,
    opacity: 1,
  },
  syncBtnForceHint: {
    backgroundColor: Colors.forceStopOrange,
    opacity: 1,
  },
  syncBtnInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  syncBtnText: {
    fontSize: TextScale.md,
    fontWeight: '900',
    color: colors.white,
  },
  syncBtnHint: {
    fontSize: TextScale.xs,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.75)',
    textAlign: 'center',
    marginTop: 2,
  },
  noticeCard: {
    flexDirection: 'row',
    gap: Spacing.three,
    backgroundColor: colors.warningSoft,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: colors.warningBorder,
    padding: Spacing.four,
  },
  errorCard: {
    backgroundColor: colors.errorSoft,
    borderColor: colors.errorBorder,
  },
  noticeIcon: {
    width: 38,
    height: 38,
    borderRadius: Radius.full,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorIcon: {
    backgroundColor: colors.surface,
  },
  noticeCopy: {
    flex: 1,
    gap: Spacing.one,
  },
  noticeTitle: {
    fontSize: TextScale.base,
    fontWeight: '900',
    color: colors.warning,
  },
  noticeBody: {
    fontSize: TextScale.sm,
    color: colors.textSecondary,
    lineHeight: 20,
    fontWeight: '600',
  },
  noticeActionsRow: {
    flexDirection: 'row',
    gap: Spacing.two,
    marginTop: Spacing.two,
  },
  noticeActionBtn: {
    alignSelf: 'flex-start',
    marginTop: Spacing.two,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.two,
    borderRadius: Radius.full,
  },
  noticeActionText: {
    color: Colors.white,
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  noticeActionBtnOutline: {
    alignSelf: 'flex-start',
    marginTop: Spacing.two,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.two,
    borderRadius: Radius.full,
    borderWidth: 1,
    backgroundColor: colors.surface,
  },
  noticeActionTextOutline: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  quickHubGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two + 2,
  },
  quickHubCard: {
    width: '48%',
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
    backgroundColor: colors.surface,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
  },
  quickHubIconWrap: {
    width: 36,
    height: 36,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickHubLabel: {
    fontSize: TextScale.sm,
    fontWeight: '800',
    color: colors.text,
    flexShrink: 1,
  },
  streakSheetBody: {
    alignItems: 'center',
    paddingBottom: Spacing.three,
  },
  streakModalIconWrap: {
    width: 56,
    height: 56,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.three,
  },
  modalTitle: {
    fontSize: TextScale.md,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
    marginBottom: Spacing.two,
  },
  modalDesc: {
    fontSize: TextScale.xs,
    color: colors.textSecondary,
    fontWeight: '500',
    textAlign: 'center',
    lineHeight: 18,
  },
  streakStatsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.five,
    marginTop: Spacing.four,
  },
  streakStatItem: { alignItems: 'center', minWidth: 70 },
  streakStatValue: { fontSize: TextScale.xl, fontWeight: '900', color: colors.text },
  streakStatLabel: { fontSize: TextScale.xs, color: colors.textMuted, fontWeight: '600', marginTop: 2 },
  streakStatDivider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
    backgroundColor: colors.surfaceBorder,
  },
  streakWeekRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    marginTop: Spacing.four,
    paddingHorizontal: Spacing.one,
  },
  streakDayCol: {
    alignItems: 'center',
    gap: 5,
    minWidth: 36,
  },
  streakDayDot: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  streakDayLabel: {
    fontSize: 10,
  },
  modalWarning: {
    fontSize: TextScale.xs,
    color: colors.warning,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: Spacing.three,
  },
  modalConfirmBtn: {
    width: '100%',
    paddingVertical: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.md,
  },
  modalConfirmText: {
    fontSize: TextScale.sm,
    fontWeight: '800',
    color: Colors.white,
  },
});