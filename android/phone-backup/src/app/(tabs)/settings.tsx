import React, { useState, useCallback, useMemo, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  ScrollView,
  StyleSheet,
  StatusBar,
  Switch,
  TouchableOpacity,
  RefreshControl,
  Platform,
  Linking,
  Share,
  DeviceEventEmitter,
} from 'react-native';
import Constants from 'expo-constants';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import Animated, {
  FadeInDown,
} from 'react-native-reanimated';
import {
  getServerIp,
  setServerIp,
  getServerPort,
  setServerPort,
  getConnectionMode,
  setConnectionMode,
  getApiKey,
  setApiKey,
  getServerName,
  setServerName,
  getUsername,
  setUsername,
  getSyncInterval,
  setSyncInterval,
  getSyncPaused,
  setSyncPaused,
  clearAllUploads,
  clearScanSnapshot,
  SYNC_INTERVAL_PRESETS,
  setDeviceToken,
  getServerCertFingerprint,
  setServerCertFingerprint,
  getSavedServers,
  saveServerProfile,
  removeSavedServer,
  switchToSavedServer,
  parseServerAddress,
  formatHostForUrl,
  isPrivateNetworkAddress,
  DEFAULT_NOTIFICATION_PREFS,
  getNotificationPrefs,
  setNotificationPref,
  getWifiOnlySync,
  setWifiOnlySync,
  getChargingOnlySync,
  setChargingOnlySync,
  getWakeLockEnabled,
  setWakeLockEnabled,
} from '../../../settings';
import { getSyncHistory } from '../../../syncHistory';
import { hapticMedium, hapticLight, hapticSuccess, hapticError } from '@/utils/haptics';
import { registerBackgroundTask, runSync, getCurrentSyncState } from '../../../backgroundTask';
import { connectToServer } from '../../../connectToServer';
import { checkDeviceConnection } from '../../../uploader';
import { updateUsernameOnServer, getGoogleDriveApiKey, saveGoogleDriveApiKey } from '../../../downloader';
import { setServerAvailable } from '../../../connectionMode';
import { syncWidgetServerConfig, triggerAllWidgetsRefresh } from '../../../widget';
import { AppColors, Spacing, Radius, TextScale, BottomTabInset, Shadows } from '@/constants/theme';
import { ServerDiscoverySheet } from '@/components/ServerDiscoverySheet';
import { P2PDiscoverySheet } from '@/components/P2PDiscoverySheet';
import {
  isP2PEnabled,
  setP2PEnabled,
  getPairedPeers,
  removePairedPeer,
  getLocalPeerIdentity,
} from '../../../p2pSettings';
import { startP2PServer, stopP2PServer, getP2PServerStatus } from '../../../p2pServer';
import { AppIcon } from '@/components/AppIcon';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { ConfirmDialog, useToast } from '@/components/ui';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useCollapsibleHeader } from '@/hooks/useCollapsibleHeader';
import { useKeyboardHeight } from '@/hooks/useKeyboardHeight';
import { clearAllDiskCache, getPreviewCacheStats } from '@/utils/previewCacheManager';
import { clearGeocodeCache } from '@/utils/geocode';
import { invalidateCleanupCache } from '../../../freeUpStorage';
import { invalidatePendingBackupCache } from '../../../pendingBackup';
import { sanitizeErrorMessage } from '@/utils/errorUtils';

function SectionHeader({ title, styles }: { title: string; styles: ReturnType<typeof createStyles> }) {
  return <Text style={styles.sectionHeader}>{title}</Text>;
}

function SettingsCard({ children, styles }: { children: React.ReactNode; styles: ReturnType<typeof createStyles> }) {
  return <View style={styles.settingsCard}>{children}</View>;
}

function FieldLabel({ text, styles }: { text: string; styles: ReturnType<typeof createStyles> }) {
  return <Text style={styles.fieldLabel}>{text}</Text>;
}

const HEADER_HEIGHT = 100;

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const { keyboardHeight } = useKeyboardHeight();
  const { colors, isDark, mode, setMode } = useAppTheme();
  const { showToast } = useToast();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const router = useRouter();

  const [serverIp, setServerIpState] = useState('');
  const [serverPort, setServerPortState] = useState('8000');
  const [serverName, setServerNameState] = useState('');
  const [connectionMode, setConnectionModeState] = useState<'lan' | 'private-network'>('lan');
  const [username, setUsernameState] = useState('');
  const [savingUsername, setSavingUsername] = useState(false);
  const [apiKey, setApiKeyState] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [syncInterval, setSyncIntervalState] = useState(60);
  const [syncPaused, setSyncPausedState] = useState(false);
  const [savingServer, setSavingServer] = useState(false);
  const [discoveryVisible, setDiscoveryVisible] = useState(false);
  const [savedServers, setSavedServers] = useState<any[]>([]);
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const [p2pEnabled, setP2PEnabledState] = useState(true);
  const [p2pStatus, setP2PStatus] = useState<any>({ running: false, port: 8088 });
  const [localPeer, setLocalPeer] = useState<{ deviceName?: string; username?: string } | null>(null);
  const [pairedPeers, setPairedPeersState] = useState<any[]>([]);
  const [p2pDiscoveryVisible, setP2PDiscoveryVisible] = useState(false);
  const [confirmPeer, setConfirmPeer] = useState<{ id: string; label?: string } | null>(null);
  const [confirmServer, setConfirmServer] = useState<any | null>(null);
  const [confirmRefreshAll, setConfirmRefreshAll] = useState(false);
  const [cacheSizeLabel, setCacheSizeLabel] = useState<string | null>(null);
  const [serverLatencyMs, setServerLatencyMs] = useState<number | null>(null);
  const [serverVersion, setServerVersion] = useState<string | null>(null);
  const [testingHealth, setTestingHealth] = useState(false);
  const [driveApiKey, setDriveApiKeyState] = useState('');
  const [showDriveKey, setShowDriveKey] = useState(false);
  const [savingDriveKey, setSavingDriveKey] = useState(false);
  const [notifPrefs, setNotifPrefs] = useState(DEFAULT_NOTIFICATION_PREFS);
  const [wifiOnlySync, setWifiOnlySyncState] = useState(false);
  const [chargingOnlySync, setChargingOnlySyncState] = useState(false);
  const [wakeLockEnabled, setWakeLockEnabledState] = useState(true);
  const [certFingerprint, setCertFingerprintState] = useState('');

  type ServerStatus = 'connected' | 'disconnected' | 'unknown' | 'checking';
  const [serverStatus, setServerStatus] = useState<ServerStatus>('unknown');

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

  const checkServer = useCallback(async (opts?: { toast?: boolean }) => {
    const ip = await getServerIp();
    const port = (await getServerPort()) || 8000;
    if (!ip) {
      setServerStatus('unknown');
      setServerLatencyMs(null);
      setServerVersion(null);
      void setServerAvailable(false);
      if (opts?.toast) showToast({ type: 'info', message: 'Set a server address first.' });
      return;
    }

    const pingHealth = async (signal: AbortSignal) => {
      const start = Date.now();
      const hostTarget = formatHostForUrl(ip);
      const res = await fetch(`http://${hostTarget}:${port}/ping`, { signal });
      const latency = Math.max(1, Date.now() - start);
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      return { latency, version: typeof data?.version === 'string' ? data.version : null };
    };

    if (!opts?.toast) {
      const snapshot = await getCurrentSyncState().catch(() => null);
      if (snapshot?.active) {
        setServerStatus('connected');
        return;
      }
    }

    setServerStatus(prev => (prev === 'connected' && !opts?.toast ? prev : 'checking'));
    if (opts?.toast) setTestingHealth(true);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const [result, ping] = await Promise.all([
        checkDeviceConnection({ signal: controller.signal }),
        pingHealth(controller.signal).catch(() => null),
      ]);
      clearTimeout(timeout);
      setServerStatus(result.connected ? 'connected' : 'disconnected');
      setServerLatencyMs(ping?.latency ?? null);
      if (ping?.version) setServerVersion(ping.version);
      void setServerAvailable(result.connected);
      if (opts?.toast) {
        if (result.connected) {
          hapticSuccess();
          showToast({
            type: 'success',
            message: ping?.latency ? `Connected · ${ping.latency} ms` : 'Server is reachable',
          });
        } else {
          hapticError();
          showToast({ type: 'error', message: 'Could not reach server. Check Wi-Fi or address.' });
        }
      }
    } catch {
      clearTimeout(timeout);
      setServerStatus('disconnected');
      setServerLatencyMs(null);
      void setServerAvailable(false);
      if (opts?.toast) {
        hapticError();
        showToast({ type: 'error', message: 'Connection test timed out.' });
      }
    } finally {
      if (opts?.toast) setTestingHealth(false);
    }
  }, [showToast]);

  const isOffline = serverStatus === 'disconnected' || serverStatus === 'unknown';

  const loadSettings = useCallback(async () => {
    const [ip, port, key, interval, paused, saved, name, savedUsername, mode] = await Promise.all([
      getServerIp(),
      getServerPort(),
      getApiKey(),
      getSyncInterval(),
      getSyncPaused(),
      getSavedServers(),
      getServerName(),
      getUsername(),
      getConnectionMode(),
    ]);
    try {
      const [p2pOn, peers, status, identity] = await Promise.all([
        isP2PEnabled(),
        getPairedPeers(),
        getP2PServerStatus(),
        getLocalPeerIdentity().catch(() => null),
      ]);
      setP2PEnabledState(p2pOn);
      setPairedPeersState(peers || []);
      setP2PStatus(status || { running: false, port: 8088 });
      setLocalPeer(identity);
    } catch {}
    setServerIpState(ip);
    setServerPortState(String(port));
    setApiKeyState(key);
    setSyncIntervalState(interval);
    setSyncPausedState(paused);
    setSavedServers(saved);
    setServerNameState(name || '');
    setConnectionModeState(mode);
    setUsernameState(savedUsername || '');
    getGoogleDriveApiKey()
      .then((k) => setDriveApiKeyState(typeof k === 'string' ? k : ''))
      .catch(() => {});
    getNotificationPrefs()
      .then((prefs) => setNotifPrefs(prefs))
      .catch(() => {});
    getWifiOnlySync()
      .then((v) => setWifiOnlySyncState(v))
      .catch(() => {});
    getChargingOnlySync()
      .then((v) => setChargingOnlySyncState(v))
      .catch(() => {});
    getWakeLockEnabled()
      .then((v) => setWakeLockEnabledState(v))
      .catch(() => {});
    getServerCertFingerprint()
      .then((fp) => setCertFingerprintState(typeof fp === 'string' ? fp : ''))
      .catch(() => {});
    getPreviewCacheStats()
      .then((stats) => setCacheSizeLabel(stats.formattedSize))
      .catch(() => setCacheSizeLabel(null));

    // If server name is not set or equals the IP, attempt to resolve friendly name from server
    if (ip && (!name || name === ip)) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2500);
        const hostTarget = formatHostForUrl(ip);
        const res = await fetch(`http://${hostTarget}:${port || 8000}/ping`, { signal: controller.signal });
        clearTimeout(timeout);
        if (res.ok) {
          const data = await res.json();
          if (data?.name) {
            await setServerName(data.name);
            setServerNameState(data.name);
            const updated = await saveServerProfile({
              ip,
              port: Number(port) || 8000,
              name: data.name,
              connectionMode: mode,
            });
            setSavedServers(updated);
          }
        }
      } catch {}
    }
  }, []);

  const handlePullRefresh = useCallback(async () => {
    expandHeader(0);
    setPullRefreshing(true);
    try {
      await Promise.all([loadSettings(), checkServer()]);
    } finally {
      setPullRefreshing(false);
    }
  }, [loadSettings, checkServer, expandHeader]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('settings-updated', () => {
      loadSettings();
    });
    return () => sub.remove();
  }, [loadSettings]);

  useFocusEffect(
    useCallback(() => {
      loadSettings();
      checkServer();
    }, [loadSettings, checkServer])
  );

  const handleSaveUsername = async () => {
    setSavingUsername(true);
    try {
      const trimmed = username.trim();
      await setUsername(trimmed);
      setUsernameState(trimmed);
      try {
        await updateUsernameOnServer(trimmed);
        hapticSuccess();
        showToast({ type: 'success', message: trimmed ? `Display name saved as "${trimmed}".` : 'Display name cleared.' });
      } catch (err: any) {
        hapticError();
        showToast({
          type: 'warning',
          message: sanitizeErrorMessage(err, 'Saved locally — server sync failed.'),
        });
      }
    } finally {
      setSavingUsername(false);
    }
  };

  const handleToggleP2P = async (val: boolean) => {
    setP2PEnabledState(val);
    await setP2PEnabled(val);
    if (val) {
      const st = await startP2PServer();
      setP2PStatus(st);
    } else {
      await stopP2PServer();
      setP2PStatus({ running: false, port: 8088 });
    }
  };

  const handleRemovePeer = (peerId: string, label?: string) => {
    setConfirmPeer({ id: peerId, label });
  };

  const confirmRemovePeer = async () => {
    if (!confirmPeer) return;
    const { id } = confirmPeer;
    setConfirmPeer(null);
    const updated = await removePairedPeer(id);
    setPairedPeersState(updated);
    hapticLight();
    showToast({ type: 'info', message: 'Paired phone removed.' });
  };

  const handleSaveServer = async () => {
    if (!serverIp.trim()) {
      hapticError();
      showToast({ type: 'error', message: 'Enter the server IP or private-network hostname.' });
      return;
    }

    const parsed = parseServerAddress(serverIp, Number.parseInt(serverPort, 10) || 8000);
    const cleanIp = parsed.host;
    const portNum = parsed.port;

    if (!cleanIp) {
      hapticError();
      showToast({ type: 'error', message: 'Enter a valid server IP or hostname.' });
      return;
    }

    if (isNaN(portNum) || portNum < 1 || portNum > 65535) {
      hapticError();
      showToast({ type: 'error', message: 'Port must be between 1 and 65535.' });
      return;
    }

    setServerIpState(cleanIp);
    setServerPortState(String(portNum));
    const isPrivate = connectionMode === 'private-network' || isPrivateNetworkAddress(cleanIp);
    const selectedMode = isPrivate ? 'private-network' : 'lan';
    setConnectionModeState(selectedMode);

    setSavingServer(true);
    try {
      const key = apiKey.trim() || 'YOUR_SECRET_KEY';
      let discoveredName = '';
      let discoveredTailscale = null;
      let discoveredAllIps: string[] = [];
      let discoveredServerId = '';
      let discoveredHostname = '';
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2500);
        const hostTarget = formatHostForUrl(cleanIp);
        const res = await fetch(`http://${hostTarget}:${portNum}/ping`, { signal: controller.signal });
        clearTimeout(timeout);
        if (res.ok) {
          const data = await res.json();
          discoveredName = data?.name || '';
          discoveredTailscale = data?.tailscale || null;
          discoveredAllIps = Array.isArray(data?.all_ips) ? data.all_ips : [];
          discoveredServerId = data?.server_id || '';
          discoveredHostname = data?.hostname || '';
        }
      } catch {}

      const unifiedCandidates = [
        cleanIp,
        ...(Array.isArray(discoveredTailscale?.ips) ? discoveredTailscale.ips : []),
        discoveredTailscale?.dns_name || '',
        ...discoveredAllIps,
      ].filter(Boolean);

      await Promise.all([
        setServerIp(cleanIp),
        setServerPort(portNum),
        setConnectionMode(selectedMode),
        setApiKey(key),
        setServerName(discoveredName || cleanIp),
        setDeviceToken(''),
        setServerCertFingerprint(''),
        saveServerProfile({
          ip: cleanIp,
          port: portNum,
          serverId: discoveredServerId,
          name: discoveredName || cleanIp,
          apiKey: key,
          all_ips: discoveredAllIps.length > 0 ? discoveredAllIps : [cleanIp],
          candidateIps: unifiedCandidates,
          tailscale: discoveredTailscale,
          hostname: discoveredHostname,
          connectionMode: selectedMode,
        }),
      ]);

      setServerNameState(discoveredName || cleanIp);
      setCertFingerprintState('');
      syncWidgetServerConfig().catch(() => {});
      const updatedSaved = await getSavedServers();
      setSavedServers(updatedSaved);

      showToast({
        type: 'info',
        message:
          selectedMode === 'private-network'
            ? 'Server saved — connecting over Tailscale/WireGuard…'
            : 'Server saved — connecting…',
      });

      connectToServer(cleanIp, portNum, key)
        .then(async (result) => {
          if (result.status === 'accepted') {
            setServerStatus('connected');
            syncWidgetServerConfig().catch(() => {});
            if (result.username) {
              setUsernameState(result.username);
            }
            hapticSuccess();
            showToast({ type: 'success', message: 'Connected and ready to back up.' });
          } else if (result.status === 'rejected') {
            hapticError();
            showToast({ type: 'error', message: 'Server rejected this device — ask owner to approve.' });
          } else if (result.status === 'error') {
            hapticError();
            showToast({ type: 'error', message: result.reason || 'Could not connect to server.' });
          }
          setSavedServers(await getSavedServers());
          checkServer();
        })
        .catch((err: any) => {
          hapticError();
          showToast({
            type: 'error',
            message: sanitizeErrorMessage(
              err,
              selectedMode === 'private-network'
                ? 'Could not reach server. Check Tailscale/WireGuard.'
                : 'Could not reach server. Check Wi-Fi.'
            ),
          });
          checkServer();
        });
    } finally {
      setSavingServer(false);
    }
  };

  const handleServerSelected = async (server: {
    serverId?: string;
    ip: string;
    port: number;
    name: string;
    version: string;
    all_ips?: string[];
    candidateIps?: string[];
    hostname?: string;
    connectionMode?: 'lan' | 'private-network';
    tailscale?: { available?: boolean; ips?: string[]; dns_name?: string } | null;
  }) => {
    const parsed = parseServerAddress(server.ip, server.port);
    const cleanIp = parsed.host;
    const port = parsed.port || server.port;
    if (!cleanIp) return;

    setServerIpState(cleanIp);
    setServerPortState(String(port));
    setServerNameState(server.name || cleanIp);

    const isPrivate =
      server.connectionMode === 'private-network' ||
      connectionMode === 'private-network' ||
      isPrivateNetworkAddress(cleanIp);
    const selectedMode = isPrivate ? 'private-network' : 'lan';
    setConnectionModeState(selectedMode);

    const key = apiKey.trim() || 'YOUR_SECRET_KEY';
    const unifiedCandidates = [
      cleanIp,
      ...(Array.isArray(server.tailscale?.ips) ? server.tailscale.ips : []),
      server.tailscale?.dns_name || '',
      ...(Array.isArray(server.all_ips) ? server.all_ips : []),
      ...(Array.isArray(server.candidateIps) ? server.candidateIps : []),
    ].filter(Boolean);

    await Promise.all([
      setServerIp(cleanIp),
      setServerPort(port),
      setConnectionMode(selectedMode),
      setServerName(server.name),
      setApiKey(key),
      setDeviceToken(''),
      setServerCertFingerprint(''),
      saveServerProfile({
        serverId: server.serverId || '',
        ip: cleanIp,
        port,
        name: server.name || cleanIp,
        apiKey: key,
        all_ips: server.all_ips || [cleanIp],
        candidateIps: unifiedCandidates,
        tailscale: server.tailscale || null,
        hostname: server.hostname || '',
        connectionMode: selectedMode,
      }),
    ]);

    setCertFingerprintState('');
    setServerLatencyMs(null);
    setServerVersion(null);
    syncWidgetServerConfig().catch(() => {});
    setSavedServers(await getSavedServers());

    showToast({
      type: 'info',
      message: `Found "${server.name}" (${cleanIp}:${port}) — connecting…`,
    });

    connectToServer(cleanIp, port, key)
      .then(async (result) => {
        if (result.status === 'accepted') {
          setServerStatus('connected');
          syncWidgetServerConfig().catch(() => {});
          if (result.username) {
            setUsernameState(result.username);
          }
          hapticSuccess();
          showToast({ type: 'success', message: `Connected to "${server.name}".` });
        } else if (result.status === 'rejected') {
          hapticError();
          showToast({ type: 'error', message: 'Rejected — check API key or ask for approval.' });
        } else if (result.status === 'error') {
          hapticError();
          showToast({ type: 'error', message: result.reason || 'Could not connect to server.' });
        }
        setSavedServers(await getSavedServers());
        checkServer();
      })
      .catch((err: any) => {
        hapticError();
        showToast({
          type: 'error',
          message: sanitizeErrorMessage(
            err,
            selectedMode === 'private-network'
              ? 'Could not reach server. Check Tailscale/WireGuard.'
              : 'Could not reach server. Check Wi-Fi.'
          ),
        });
        checkServer();
      });
  };

  const handleSwitchServer = async (item: any) => {
    hapticMedium();
    const switched = await switchToSavedServer(item.id);
    if (switched) {
      setServerIpState(switched.ip);
      setServerPortState(String(switched.port));
      setServerNameState(switched.name || switched.ip);
      setConnectionModeState(switched.connectionMode === 'private-network' ? 'private-network' : 'lan');
      setApiKeyState(switched.apiKey || '');
      setServerLatencyMs(null);
      setServerVersion(null);
      getServerCertFingerprint()
        .then((fp) => setCertFingerprintState(typeof fp === 'string' ? fp : ''))
        .catch(() => setCertFingerprintState(''));
      setSavedServers(await getSavedServers());
      syncWidgetServerConfig().catch(() => {});
      checkServer();
      showToast({
        type: 'success',
        message: `Switched to "${switched.name || switched.ip}".`,
      });
    }
  };

  const handleRemoveSaved = (item: any) => {
    setConfirmServer(item);
  };

  const confirmRemoveSaved = async () => {
    if (!confirmServer) return;
    const target = confirmServer;
    setConfirmServer(null);
    hapticLight();
    const updated = await removeSavedServer(target.id);
    setSavedServers(updated);
    showToast({ type: 'info', message: `Removed "${target.name || target.ip}".` });
  };

  const handleIntervalChange = async (minutes: number) => {
    setSyncIntervalState(minutes);
    await setSyncInterval(minutes);
    await registerBackgroundTask(minutes);
  };

  const handlePauseToggle = async (val: boolean) => {
    setSyncPausedState(val);
    await setSyncPaused(val);
  };

  const handleCleanCache = async () => {
    hapticMedium();
    try {
      await Promise.all([
        clearAllDiskCache(),
        clearGeocodeCache(),
      ]);
      invalidateCleanupCache();
      invalidatePendingBackupCache();
      const updatedStats = await getPreviewCacheStats().catch(() => null);
      setCacheSizeLabel(updatedStats?.formattedSize ?? '0 B');
      hapticSuccess();
      showToast({ type: 'success', message: 'Temporary preview & location caches cleared.' });
    } catch (err: any) {
      hapticError();
      showToast({
        type: 'error',
        message: sanitizeErrorMessage(err, 'Could not clear disk cache.'),
      });
    }
  };

  const handleRefreshAll = () => {
    setConfirmRefreshAll(true);
  };

  const executeRefreshAll = async () => {
    setConfirmRefreshAll(false);
    try {
      const count = await clearAllUploads();
      await clearScanSnapshot();
      const result = await runSync(null, { forceRefreshAll: true });
      hapticSuccess();
      showToast({
        type: 'success',
        message: `Cleared ${count} cached · ${result?.uploaded ?? 0} uploaded.`,
      });
    } catch (err: any) {
      hapticError();
      showToast({
        type: 'error',
        message: sanitizeErrorMessage(err, 'Could not refresh backups. Check server status.'),
      });
    }
  };

  return (
    <View style={styles.screen}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />
      <View style={[statusBarFillStyle, { backgroundColor: colors.bg }]} />

      <Animated.View
        onLayout={onHeaderLayout}
        style={[styles.header, headerAnimatedStyle, { backgroundColor: colors.bg }]}
      >
        <Text style={styles.kicker}>Preferences</Text>
        <Text style={styles.title}>Settings</Text>
        <Text style={styles.subtitle}>Connect the desktop server and tune backup behavior.</Text>
      </Animated.View>

      <Animated.View style={contentInsetStyle}>
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: containerPaddingTop + Spacing.two,
            paddingBottom: BottomTabInset + insets.bottom + 34 + (Platform.OS === 'android' ? keyboardHeight : 0),
          },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={true}
        onScroll={onScroll}
        onScrollEndDrag={onScrollEndDrag}
        onMomentumScrollEnd={onMomentumScrollEnd}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={pullRefreshing}
            onRefresh={handlePullRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressViewOffset={containerPaddingTop}
          />
        }
      >
        <Animated.View entering={FadeInDown.duration(300).delay(60)}>
          <SettingsCard styles={styles}>
            <View style={styles.healthRow}>
              <View
                style={[
                  styles.healthIconWrap,
                  {
                    backgroundColor:
                      serverStatus === 'connected'
                        ? colors.successSoft
                        : serverStatus === 'checking'
                          ? colors.warningSoft
                          : serverStatus === 'disconnected'
                            ? colors.errorSoft
                            : colors.surfaceSoft,
                  },
                ]}
              >
                <AppIcon
                  androidName={
                    serverStatus === 'connected'
                      ? 'cloud_done'
                      : serverStatus === 'checking'
                        ? 'sync'
                        : serverStatus === 'disconnected'
                          ? 'cloud_off'
                          : 'cloud_queue'
                  }
                  iosName={
                    serverStatus === 'connected'
                      ? 'checkmark.icloud.fill'
                      : serverStatus === 'checking'
                        ? 'arrow.triangle.2.circlepath'
                        : serverStatus === 'disconnected'
                          ? 'xmark.icloud.fill'
                          : 'icloud'
                  }
                  color={
                    serverStatus === 'connected'
                      ? colors.success
                      : serverStatus === 'checking'
                        ? colors.warning
                        : serverStatus === 'disconnected'
                          ? colors.error
                          : colors.textMuted
                  }
                  size={22}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.healthTitle}>
                  {serverStatus === 'connected'
                    ? (serverName || serverIp || 'Server connected')
                    : serverStatus === 'checking'
                      ? 'Checking server…'
                      : serverStatus === 'disconnected'
                        ? 'Server unreachable'
                        : 'No server configured'}
                </Text>
                <Text style={styles.healthMeta} numberOfLines={1}>
                  {[
                    connectionMode === 'private-network' ? 'Private Network' : 'Local Wi-Fi',
                    serverLatencyMs != null ? `${serverLatencyMs} ms` : null,
                    serverVersion ? `v${serverVersion}` : null,
                  ].filter(Boolean).join(' · ')}
                </Text>
              </View>
            </View>
            <AnimatedPressable
              style={[styles.outlineBtn, { marginTop: Spacing.two }]}
              onPress={() => { hapticLight(); void checkServer({ toast: true }); }}
              disabled={testingHealth}
              scaleDown={0.96}
              accessibilityRole="button"
              accessibilityLabel="Test connection to backup server"
            >
              <AppIcon androidName="network_check" iosName="antenna.radiowaves.left.and.right" color={colors.primary} size={17} />
              <Text style={styles.outlineBtnText}>{testingHealth ? 'Testing…' : 'Test connection'}</Text>
            </AnimatedPressable>
          </SettingsCard>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(300).delay(100)}>
          <View style={styles.sectionHeaderRow}>
            <SectionHeader title="Server connection" styles={styles} />
            <TouchableOpacity
              onPress={() => { hapticLight(); void checkServer(); }}
              style={[
                styles.statusChip,
                {
                  backgroundColor:
                    serverStatus === 'connected'
                      ? colors.successSoft
                      : serverStatus === 'checking'
                        ? colors.warningSoft
                        : serverStatus === 'disconnected'
                          ? colors.errorSoft
                          : colors.surfaceSoft,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={`Server status: ${serverStatus}. Tap to re-check.`}
            >
              <View
                style={[
                  styles.statusChipDot,
                  {
                    backgroundColor:
                      serverStatus === 'connected'
                        ? colors.success
                        : serverStatus === 'checking'
                          ? colors.warning
                          : serverStatus === 'disconnected'
                            ? colors.error
                            : colors.textMuted,
                  },
                ]}
              />
              <Text
                style={[
                  styles.statusChipText,
                  {
                    color:
                      serverStatus === 'connected'
                        ? colors.success
                        : serverStatus === 'checking'
                          ? colors.warning
                          : serverStatus === 'disconnected'
                            ? colors.error
                            : colors.textMuted,
                  },
                ]}
              >
                {serverStatus === 'connected'
                  ? 'Connected'
                  : serverStatus === 'checking'
                    ? 'Checking…'
                    : serverStatus === 'disconnected'
                      ? 'Offline'
                      : 'Not set'}
              </Text>
            </TouchableOpacity>
          </View>
          <SettingsCard styles={styles}>
            {savedServers.length > 0 && (
              <>
                <FieldLabel text="Saved servers" styles={styles} />
                <View style={styles.savedServersList}>
                  {savedServers.map((srv) => {
                    const isActive = srv.ip === serverIp && String(srv.port) === String(serverPort);
                    const displayName = (isActive && serverName) ? serverName : (srv.name || srv.ip);
                    return (
                      <View
                        key={srv.id || `${srv.ip}:${srv.port}`}
                        style={[styles.savedServerRow, isActive && styles.savedServerRowActive]}
                      >
                        <View
                          style={[
                            styles.savedServerIcon,
                            { backgroundColor: isActive ? colors.successSoft : colors.primarySoft },
                          ]}
                        >
                          <AppIcon
                            androidName="desktop_windows"
                            iosName="desktopcomputer"
                            color={isActive ? colors.success : colors.primary}
                            size={18}
                            fallback="PC"
                          />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.savedServerName} numberOfLines={1}>
                            {displayName}
                          </Text>
                          <Text style={styles.savedServerMeta} numberOfLines={1}>
                            {srv.ip}:{srv.port} • {srv.connectionMode === 'private-network' ? 'Tailscale / WireGuard' : 'LAN'}
                          </Text>
                        </View>
                        {isActive ? (
                          <View style={[styles.activeBadge, { backgroundColor: colors.successSoft }]}>
                            <AppIcon androidName="check" iosName="checkmark" color={colors.success} size={12} />
                            <Text style={[styles.activeBadgeText, { color: colors.success }]}>Active</Text>
                          </View>
                        ) : (
                          <TouchableOpacity
                            style={[styles.switchBtn, { backgroundColor: colors.primarySoft }]}
                            onPress={() => handleSwitchServer(srv)}
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                            accessibilityLabel={`Switch to ${displayName}`}
                          >
                            <Text style={[styles.switchBtnText, { color: colors.primary }]}>Switch</Text>
                          </TouchableOpacity>
                        )}
                        <TouchableOpacity
                          style={styles.removeSavedBtn}
                          onPress={() => handleRemoveSaved(srv)}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                          accessibilityLabel={`Remove ${displayName}`}
                        >
                          <AppIcon androidName="close" iosName="xmark" color={colors.textMuted} size={16} />
                        </TouchableOpacity>
                      </View>
                    );
                  })}
                </View>
                <View style={styles.divider} />
              </>
            )}

            <FieldLabel text="Connection" styles={styles} />
            <View style={styles.connectionModeRow}>
              <TouchableOpacity
                style={[styles.connectionModeBtn, connectionMode === 'lan' && styles.connectionModeBtnActive]}
                onPress={() => setConnectionModeState('lan')}
                accessibilityLabel="Use LAN connection"
              >
                <Text style={[styles.connectionModeText, connectionMode === 'lan' && styles.connectionModeTextActive]}>LAN</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.connectionModeBtn, connectionMode === 'private-network' && styles.connectionModeBtnActive]}
                onPress={() => setConnectionModeState('private-network')}
                accessibilityLabel="Use Tailscale or WireGuard connection"
              >
                <Text style={[styles.connectionModeText, connectionMode === 'private-network' && styles.connectionModeTextActive]}>Tailscale / WireGuard</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.hintText}>
              {connectionMode === 'private-network'
                ? 'Use the desktop’s Tailscale IP or MagicDNS name, or the WireGuard tunnel address. Both devices must be connected to the same private network.'
                : 'Use Discover when the phone and desktop are on the same local network.'}
            </Text>

            <FieldLabel text={connectionMode === 'private-network' ? 'Private-network address' : 'Server IP address'} styles={styles} />
            <TextInput
              id="server-ip-input"
              style={styles.textInput}
              value={serverIp}
              onChangeText={setServerIpState}
              placeholder={connectionMode === 'private-network' ? '100.x.x.x or desktop.tailnet.ts.net' : '192.168.1.100 or http://myserver'}
              placeholderTextColor={colors.textMuted}
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="next"
            />
            {serverIp.trim().length > 0 && !parseServerAddress(serverIp.trim(), Number(serverPort) || 8000)?.host && (
              <Text style={[styles.hintText, { color: colors.error, marginTop: 4 }]}>
                Enter a valid hostname, IPv4, or IPv6 address.
              </Text>
            )}

            <FieldLabel text="Port" styles={styles} />
            <TextInput
              id="server-port-input"
              style={styles.textInput}
              value={serverPort}
              onChangeText={setServerPortState}
              placeholder="8000"
              placeholderTextColor={colors.textMuted}
              keyboardType="numeric"
              returnKeyType="next"
            />
            {serverPort.trim().length > 0 && (Number.isNaN(Number(serverPort)) || Number(serverPort) < 1 || Number(serverPort) > 65535) && (
              <Text style={[styles.hintText, { color: colors.error, marginTop: 4 }]}>
                Port must be between 1 and 65535.
              </Text>
            )}
            {certFingerprint ? (
              <Text style={[styles.hintText, { marginTop: 6 }]} selectable>
                TLS fingerprint: {certFingerprint.slice(0, 24)}{certFingerprint.length > 24 ? '…' : ''}
              </Text>
            ) : null}

            <FieldLabel text="API key" styles={styles} />
            <View style={styles.inputWithIconRow}>
              <TextInput
                id="api-key-input"
                style={styles.textInputBare}
                value={apiKey}
                onChangeText={setApiKeyState}
                placeholder="Your secret key"
                placeholderTextColor={colors.textMuted}
                secureTextEntry={!showApiKey}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="done"
              />
              <TouchableOpacity
                onPress={() => setShowApiKey(v => !v)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={showApiKey ? 'Hide API key' : 'Show API key'}
              >
                <AppIcon
                  androidName={showApiKey ? 'visibility_off' : 'visibility'}
                  iosName={showApiKey ? 'eye.slash' : 'eye'}
                  color={colors.textSecondary}
                  size={20}
                />
              </TouchableOpacity>
            </View>

            <View style={styles.buttonRow}>
              {connectionMode === 'lan' && <AnimatedPressable
                id="discover-servers-button"
                style={styles.outlineBtn}
                onPress={() => setDiscoveryVisible(true)}
                scaleDown={0.95}
                accessibilityLabel="Discover servers on network"
              >
                <AppIcon androidName="search" iosName="magnifyingglass" color={colors.primary} size={18} fallback="S" />
                <Text style={styles.outlineBtnText}>Discover</Text>
              </AnimatedPressable>}
              <AnimatedPressable
                id="save-server-button"
                style={styles.primaryBtn}
                onPress={handleSaveServer}
                disabled={savingServer}
                scaleDown={0.95}
                accessibilityLabel="Save server settings"
              >
                <AppIcon androidName="check" iosName="checkmark" color={colors.white} size={18} fallback="OK" />
                <Text style={styles.primaryBtnText}>{savingServer ? 'Saving' : 'Save'}</Text>
              </AnimatedPressable>
            </View>
          </SettingsCard>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(300).delay(120)}>
          <SectionHeader title="Direct Phone-to-Phone (P2P)" styles={styles} />
          <SettingsCard styles={styles}>
            <View style={styles.toggleRow}>
              <View style={styles.toggleIcon}>
                <AppIcon
                  androidName="wifi"
                  iosName="wifi"
                  color={p2pEnabled ? colors.primary : colors.textMuted}
                  size={20}
                  fallback="W"
                />
              </View>
              <View style={styles.toggleInfo}>
                <Text style={styles.toggleLabel}>Local Wi-Fi P2P</Text>
                <Text style={styles.toggleSub}>
                  {p2pEnabled
                    ? `Active on port ${p2pStatus?.port || 8088}${localPeer?.deviceName ? ` · This phone: ${localPeer.username ? `${localPeer.username} (${localPeer.deviceName})` : localPeer.deviceName}` : ''}`
                    : 'Disabled. Devices communicate through desktop server only.'}
                </Text>
              </View>
              <Switch
                value={p2pEnabled}
                onValueChange={handleToggleP2P}
                trackColor={{ false: colors.surfaceBorder, true: colors.primarySoft }}
                thumbColor={p2pEnabled ? colors.primary : colors.textMuted}
                accessibilityLabel="Toggle direct P2P mode"
              />
            </View>

            {p2pEnabled && (
              <>
                <View style={styles.divider} />
                <View style={styles.buttonRow}>
                  <AnimatedPressable
                    style={styles.outlineBtn}
                    onPress={() => setP2PDiscoveryVisible(true)}
                    scaleDown={0.95}
                    accessibilityLabel="Find nearby phones on Wi-Fi"
                  >
                    <AppIcon androidName="phone_android" iosName="iphone" color={colors.primary} size={18} fallback="P" />
                    <Text style={styles.outlineBtnText}>Find Nearby Phones</Text>
                  </AnimatedPressable>
                </View>

                <Text style={styles.hintText}>
                  If nearby phones do not appear, ensure both are on the same Wi-Fi network with AP/client isolation disabled.
                </Text>
                {pairedPeers.length > 0 && (
                  <>
                    <View style={styles.divider} />
                    <FieldLabel text={`Paired Devices (${pairedPeers.length})`} styles={styles} />
                    <View style={styles.savedServersList}>
                      {pairedPeers.map((peer) => (
                        <View key={peer.peerId} style={styles.savedServerRow}>
                          <View style={styles.savedServerIcon}>
                            <AppIcon androidName="phone_android" iosName="iphone" size={16} color={colors.primary} fallback="D" />
                          </View>
                          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text style={styles.savedServerName} numberOfLines={1}>
                              {peer.username ? `${peer.username} (${peer.deviceName})` : peer.deviceName}
                            </Text>
                            <Text style={styles.savedServerMeta} numberOfLines={1}>
                              {peer.ip ? `${peer.ip}:${peer.port}` : 'Local Wi-Fi'}
                            </Text>
                          </View>
                          <TouchableOpacity
                            onPress={() => handleRemovePeer(peer.peerId, peer.username || peer.deviceName)}
                            hitSlop={8}
                            style={styles.removeSavedBtn}
                            accessibilityRole="button"
                            accessibilityLabel={`Remove paired device ${peer.username || peer.deviceName}`}
                          >
                            <AppIcon androidName="close" iosName="xmark" size={14} color={colors.textMuted} fallback="x" />
                          </TouchableOpacity>
                        </View>
                      ))}
                    </View>
                  </>
                )}
              </>
            )}
          </SettingsCard>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(300).delay(150)}>
          <SectionHeader title="Sync schedule" styles={styles} />
          <SettingsCard styles={styles}>
            <View style={styles.toggleRow}>
              <View style={styles.toggleIcon}>
                <AppIcon
                  androidName={syncPaused ? 'pause' : 'sync'}
                  iosName={syncPaused ? 'pause.fill' : 'arrow.triangle.2.circlepath'}
                  color={syncPaused ? colors.warning : colors.primary}
                  size={20}
                  fallback={syncPaused ? 'P' : 'S'}
                />
              </View>
              <View style={styles.toggleInfo}>
                <Text style={styles.toggleLabel}>Auto sync</Text>
                <Text style={styles.toggleSub}>
                  {syncPaused ? 'Paused. Manual Sync Now still works.' : 'Runs automatically in the background.'}
                </Text>
              </View>
              <Switch
                value={!syncPaused}
                onValueChange={(val) => handlePauseToggle(!val)}
                trackColor={{ false: colors.surfaceBorder, true: colors.primarySoft }}
                thumbColor={!syncPaused ? colors.primary : colors.textMuted}
                accessibilityLabel="Toggle auto sync"
              />
            </View>

            {!syncPaused && (
              <>
                <View style={styles.divider} />
                <FieldLabel text="Sync every" styles={styles} />
                <View style={styles.presetGrid}>
                  {SYNC_INTERVAL_PRESETS.map((p) => {
                    const active = syncInterval === p.value;
                    return (
                      <AnimatedPressable
                        key={p.value}
                        style={[styles.presetChip, active && styles.presetChipActive]}
                        onPress={() => handleIntervalChange(p.value)}
                        scaleDown={0.9}
                        accessibilityLabel={`Set sync interval to ${p.label}`}
                      >
                        <Text style={[styles.presetText, active && styles.presetTextActive]}>
                          {p.label}
                        </Text>
                      </AnimatedPressable>
                    );
                  })}
                </View>
                <Text style={styles.hintText}>
                  Android may delay background work to preserve battery, especially when the phone is idle.
                </Text>
              </>
            )}

            <View style={styles.divider} />
            <View style={styles.toggleRow}>
              <View style={styles.toggleIcon}>
                <AppIcon androidName="wifi" iosName="wifi" color={colors.primary} size={18} />
              </View>
              <View style={styles.toggleInfo}>
                <Text style={styles.toggleLabel}>Wi-Fi only auto backup</Text>
                <Text style={styles.toggleSub}>Skip background sync on cellular data.</Text>
              </View>
              <Switch
                value={wifiOnlySync}
                onValueChange={(val) => {
                  hapticLight();
                  setWifiOnlySyncState(val);
                  void setWifiOnlySync(val);
                }}
                trackColor={{ false: colors.surfaceBorder, true: colors.primarySoft }}
                thumbColor={wifiOnlySync ? colors.primary : colors.textMuted}
                accessibilityLabel="Toggle Wi-Fi only auto backup"
              />
            </View>
            <View style={styles.divider} />
            <View style={styles.toggleRow}>
              <View style={styles.toggleIcon}>
                <AppIcon androidName="battery_charging_full" iosName="battery.100.bolt" color={colors.primary} size={18} />
              </View>
              <View style={styles.toggleInfo}>
                <Text style={styles.toggleLabel}>Charging only auto backup</Text>
                <Text style={styles.toggleSub}>Run background sync only when plugged in.</Text>
              </View>
              <Switch
                value={chargingOnlySync}
                onValueChange={(val) => {
                  hapticLight();
                  setChargingOnlySyncState(val);
                  void setChargingOnlySync(val);
                }}
                trackColor={{ false: colors.surfaceBorder, true: colors.primarySoft }}
                thumbColor={chargingOnlySync ? colors.primary : colors.textMuted}
                accessibilityLabel="Toggle charging only auto backup"
              />
            </View>
            <View style={styles.divider} />
            <View style={styles.toggleRow}>
              <View style={styles.toggleIcon}>
                <AppIcon androidName="bolt" iosName="bolt.fill" color={colors.primary} size={18} />
              </View>
              <View style={styles.toggleInfo}>
                <Text style={styles.toggleLabel}>Keep CPU awake during sync</Text>
                <Text style={styles.toggleSub}>Prevents long uploads from stalling on screen off.</Text>
              </View>
              <Switch
                value={wakeLockEnabled}
                onValueChange={(val) => {
                  hapticLight();
                  setWakeLockEnabledState(val);
                  void setWakeLockEnabled(val);
                }}
                trackColor={{ false: colors.surfaceBorder, true: colors.primarySoft }}
                thumbColor={wakeLockEnabled ? colors.primary : colors.textMuted}
                accessibilityLabel="Toggle keep CPU awake during sync"
              />
            </View>
          </SettingsCard>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(300).delay(175)}>
          <SectionHeader title="Manage" styles={styles} />
          <SettingsCard styles={styles}>
            <AnimatedPressable
              style={styles.navRow}
              onPress={() => router.push('/link-browser')}
              scaleDown={0.98}
              accessibilityLabel="Link a browser"
            >
              <View style={styles.toggleIcon}>
                <AppIcon androidName="qr_code_scanner" iosName="qrcode.viewfinder" color={colors.primary} size={20} fallback="QR" />
              </View>
              <View style={styles.toggleInfo}>
                <Text style={styles.toggleLabel}>Link a browser</Text>
                <Text style={styles.toggleSub}>Scan a web login QR code or enter its code</Text>
              </View>
              <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.textMuted} size={18} fallback=">" />
            </AnimatedPressable>
            <View style={styles.divider} />
            <AnimatedPressable
              style={styles.navRow}
              onPress={() => router.push('/folders')}
              scaleDown={0.98}
              accessibilityLabel="Backup Folders"
            >
              <View style={styles.toggleIcon}>
                <AppIcon androidName="folder" iosName="folder" color={colors.primary} size={20} fallback="F" />
              </View>
              <View style={styles.toggleInfo}>
                <Text style={styles.toggleLabel}>Backup Folders</Text>
                <Text style={styles.toggleSub}>Choose which folders sync</Text>
              </View>
              <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.textMuted} size={18} fallback=">" />
            </AnimatedPressable>
            <View style={styles.divider} />
            <AnimatedPressable
              style={styles.navRow}
              onPress={() => router.push('/history')}
              scaleDown={0.98}
              accessibilityLabel="Sync History"
            >
              <View style={styles.toggleIcon}>
                <AppIcon androidName="history" iosName="clock.arrow.circlepath" color={colors.primary} size={20} fallback="H" />
              </View>
              <View style={styles.toggleInfo}>
                <Text style={styles.toggleLabel}>Sync History</Text>
                <Text style={styles.toggleSub}>View past backup sessions</Text>
              </View>
              <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.textMuted} size={18} fallback=">" />
            </AnimatedPressable>
          </SettingsCard>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(300).delay(200)}>
          <SectionHeader title="Your profile" styles={styles} />
          <SettingsCard styles={styles}>
            <FieldLabel text="Your name" styles={styles} />
            <TextInput
              id="username-input"
              style={styles.textInput}
              value={username}
              onChangeText={setUsernameState}
              placeholder="e.g. Alex"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="words"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={handleSaveUsername}
            />
            <AnimatedPressable
              id="save-username-button"
              style={styles.primaryBtn}
              onPress={handleSaveUsername}
              disabled={savingUsername}
              scaleDown={0.95}
              accessibilityLabel="Save your name"
            >
              <AppIcon androidName="check" iosName="checkmark" color={colors.white} size={18} fallback="OK" />
              <Text style={styles.primaryBtnText}>{savingUsername ? 'Saving…' : 'Save'}</Text>
            </AnimatedPressable>
          </SettingsCard>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(300).delay(300)}>
          <SectionHeader title="Data management" styles={styles} />
          <SettingsCard styles={styles}>
            <AnimatedPressable
              id="clean-cache-button"
              style={styles.outlineBtn}
              onPress={handleCleanCache}
              scaleDown={0.95}
              accessibilityRole="button"
              accessibilityLabel="Clean disk cache"
            >
              <AppIcon androidName="delete_sweep" iosName="trash" color={colors.primary} size={18} fallback="C" />
              <Text style={styles.outlineBtnText}>
                {cacheSizeLabel ? `Clean disk cache (${cacheSizeLabel})` : 'Clean disk cache'}
              </Text>
            </AnimatedPressable>
            <Text style={styles.hintText}>
              Removes temporary preview images and disk cache files to free up storage space.
            </Text>

            <View style={styles.divider} />

            <AnimatedPressable
              id="refresh-widgets-button"
              style={styles.outlineBtn}
              onPress={async () => {
                hapticLight();
                const ok = await triggerAllWidgetsRefresh();
                showToast({
                  type: ok ? 'success' : 'info',
                  message: ok ? 'Home screen widgets refreshed.' : 'Widgets are available on Android builds.',
                });
              }}
              scaleDown={0.95}
              accessibilityRole="button"
              accessibilityLabel="Refresh home screen widgets"
            >
              <AppIcon androidName="widgets" iosName="square.grid.2x2" color={colors.primary} size={18} />
              <Text style={styles.outlineBtnText}>Refresh home widgets</Text>
            </AnimatedPressable>
            <Text style={styles.hintText}>
              Updates Sync Now, Streak &amp; Status, On This Day, Memories, and Quiz widgets on your home screen.
            </Text>

            <View style={styles.divider} />

            <AnimatedPressable
              id="refresh-all-button"
              style={[styles.dangerBtn, isOffline && styles.disabledBtn]}
              onPress={handleRefreshAll}
              disabled={isOffline}
              scaleDown={0.95}
              accessibilityRole="button"
              accessibilityLabel="Refresh all backups"
            >
              <AppIcon androidName="restart_alt" iosName="arrow.clockwise" color={isOffline ? colors.textMuted : colors.error} size={18} fallback="R" />
              <Text style={[styles.dangerBtnText, isOffline && { color: colors.textMuted }]}>Refresh all backups</Text>
            </AnimatedPressable>
            <Text style={styles.hintText}>
              {isOffline
                ? 'Connect to a server first to use this feature.'
                : 'Use this when files are missing on the server. Existing cache entries are cleared, then files upload again.'}
            </Text>
          </SettingsCard>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(300).delay(400)}>
          <SectionHeader title="Appearance" styles={styles} />
          <SettingsCard styles={styles}>
            <FieldLabel text="Theme" styles={styles} />
            <View style={styles.connectionModeRow}>
              {([
                { value: 'system', label: 'System', android: 'contrast', ios: 'circle.lefthalf.filled' },
                { value: 'light', label: 'Light', android: 'light_mode', ios: 'sun.max.fill' },
                { value: 'dark', label: 'Dark', android: 'dark_mode', ios: 'moon.fill' },
              ] as const).map((opt) => {
                const active = mode === opt.value;
                return (
                  <TouchableOpacity
                    key={opt.value}
                    style={[styles.connectionModeBtn, { flexDirection: 'row', gap: 6 }, active && styles.connectionModeBtnActive]}
                    onPress={() => {
                      hapticLight();
                      void setMode(opt.value);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={`Use ${opt.label.toLowerCase()} theme`}
                  >
                    <AppIcon
                      androidName={opt.android}
                      iosName={opt.ios}
                      color={active ? colors.primary : colors.textSecondary}
                      size={15}
                    />
                    <Text style={[styles.connectionModeText, active && styles.connectionModeTextActive]}>
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text style={styles.hintText}>
              {mode === 'system'
                ? `Following your device appearance (${isDark ? 'Dark' : 'Light'}).`
                : mode === 'dark'
                  ? 'Always using the dark theme.'
                  : 'Always using the light theme.'}
            </Text>
          </SettingsCard>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(300).delay(425)}>
          <SectionHeader title="Notifications & Activity" styles={styles} />
          <SettingsCard styles={styles}>
            {([
              { key: 'activityInboxEnabled', label: 'Activity Inbox history', sub: 'Save alerts inside the Activity bell', android: 'inbox', ios: 'tray.fill' },
              { key: 'comments', label: 'Comments & replies', sub: 'Only on your posts/reels or replies to you', android: 'chat_bubble', ios: 'bubble.left.fill' },
              { key: 'reactions', label: 'Reactions', sub: 'Only when someone reacts to your posts/reels', android: 'favorite', ios: 'heart.fill' },
              { key: 'newShares', label: 'New shared posts', sub: 'When friends share photos or reels with you', android: 'dynamic_feed', ios: 'bell.badge.fill' },
              { key: 'memories', label: 'On This Day memories', sub: 'Daily throwback reminders', android: 'auto_awesome', ios: 'sparkles' },
              { key: 'flashback', label: 'Surprise flashbacks', sub: 'Occasional rediscovered moments', android: 'history_toggle_off', ios: 'clock.arrow.circlepath' },
              { key: 'streakRisk', label: 'Streak reminders', sub: 'Evening nudge to keep your streak alive', android: 'local_fire_department', ios: 'flame.fill' },
              { key: 'recap', label: 'Monthly recap ready', sub: 'When a new Rewind Reel finishes rendering', android: 'movie', ios: 'film.fill' },
              { key: 'syncAlerts', label: 'Backup & pairing alerts', sub: 'Failed uploads and device pairing updates', android: 'sync_problem', ios: 'exclamationmark.arrow.triangle.2.circlepath' },
            ] as const).map((item, idx) => (
              <React.Fragment key={item.key}>
                {idx > 0 && <View style={styles.divider} />}
                <View style={styles.toggleRow}>
                  <View style={styles.toggleIcon}>
                    <AppIcon androidName={item.android} iosName={item.ios} color={colors.primary} size={18} />
                  </View>
                  <View style={styles.toggleInfo}>
                    <Text style={styles.toggleLabel}>{item.label}</Text>
                    <Text style={styles.toggleSub}>{item.sub}</Text>
                  </View>
                  <Switch
                    value={notifPrefs[item.key]}
                    onValueChange={(val) => {
                      hapticLight();
                      setNotifPrefs((prev) => ({ ...prev, [item.key]: val }));
                      void setNotificationPref(item.key, val).catch(() => {});
                    }}
                    trackColor={{ false: colors.surfaceBorder, true: colors.primarySoft }}
                    thumbColor={notifPrefs[item.key] ? colors.primary : colors.textMuted}
                    accessibilityLabel={`Toggle ${item.label.toLowerCase()} notifications`}
                  />
                </View>
              </React.Fragment>
            ))}
          </SettingsCard>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(300).delay(440)}>
          <SectionHeader title="Google Drive" styles={styles} />
          <SettingsCard styles={styles}>
            <FieldLabel text="Drive API key (optional)" styles={styles} />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.two }}>
              <TextInput
                style={[styles.textInput, { flex: 1, marginBottom: 0 }]}
                value={driveApiKey}
                onChangeText={setDriveApiKeyState}
                placeholder="AIza..."
                placeholderTextColor={colors.textMuted}
                secureTextEntry={!showDriveKey}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel="Google Drive API key"
              />
              <TouchableOpacity
                onPress={() => { hapticLight(); setShowDriveKey((v) => !v); }}
                style={styles.removeSavedBtn}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={showDriveKey ? 'Hide Google Drive API key' : 'Show Google Drive API key'}
              >
                <AppIcon
                  androidName={showDriveKey ? 'visibility_off' : 'visibility'}
                  iosName={showDriveKey ? 'eye.slash' : 'eye'}
                  color={colors.textSecondary}
                  size={20}
                />
              </TouchableOpacity>
            </View>
            <Text style={styles.hintText}>
              Used to browse public Google Drive folders in Library even without a desktop server.
            </Text>
            <AnimatedPressable
              style={[styles.primaryBtn, { marginTop: Spacing.two }]}
              disabled={savingDriveKey}
              scaleDown={0.96}
              accessibilityRole="button"
              accessibilityLabel="Save Google Drive API key"
              onPress={async () => {
                setSavingDriveKey(true);
                try {
                  await saveGoogleDriveApiKey(driveApiKey.trim());
                  hapticSuccess();
                  showToast({
                    type: 'success',
                    message: driveApiKey.trim() ? 'Google Drive API key saved' : 'Google Drive API key cleared',
                  });
                } catch {
                  hapticError();
                  showToast({ type: 'error', message: 'Could not save Google Drive API key.' });
                } finally {
                  setSavingDriveKey(false);
                }
              }}
            >
              <AppIcon androidName="check" iosName="checkmark" color={colors.white} size={18} />
              <Text style={styles.primaryBtnText}>{savingDriveKey ? 'Saving…' : 'Save API key'}</Text>
            </AnimatedPressable>
          </SettingsCard>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(300).delay(450)}>
          <SectionHeader title="Background & Reliability" styles={styles} />
          <SettingsCard styles={styles}>
            <AnimatedPressable
              style={styles.outlineBtn}
              onPress={() => {
                hapticLight();
                Linking.openSettings().catch(() => {
                  showToast({ type: 'error', message: 'Could not open system settings.' });
                });
              }}
              scaleDown={0.96}
              accessibilityRole="button"
              accessibilityLabel="Open Android app settings for battery and notifications"
            >
              <AppIcon androidName="battery_saver" iosName="battery.100" color={colors.primary} size={18} />
              <Text style={styles.outlineBtnText}>Battery &amp; notification settings</Text>
            </AnimatedPressable>
            <Text style={styles.hintText}>
              To keep auto-backup reliable on Samsung, Xiaomi, or OnePlus phones, set Battery to Unrestricted and allow notifications.
            </Text>
            <View style={styles.divider} />
            <AnimatedPressable
              style={styles.outlineBtn}
              onPress={() => {
                hapticLight();
                void (async () => {
                  try {
                    const hist = await getSyncHistory();
                    const recent = (hist || []).slice(0, 10).map((s: any) =>
                      `• ${new Date(s.startedAt).toISOString()} [${s.outcome || 'completed'}] up=${s.uploaded || 0} err=${s.errors || 0}`,
                    );
                    const report = [
                      `Phone Backup Diagnostics`,
                      `App Version: ${Constants.expoConfig?.version ?? 'Unknown'}`,
                      `Platform: ${Platform.OS} ${Platform.Version}`,
                      `Mode: ${connectionMode}`,
                      `Server: ${serverIp ? `${serverIp}:${serverPort}` : '(not set)'}`,
                      `Status: ${serverStatus}${serverLatencyMs != null ? ` (${serverLatencyMs} ms)` : ''}`,
                      `Server Version: ${serverVersion || 'unknown'}`,
                      `TLS Fingerprint: ${certFingerprint ? 'set' : 'none'}`,
                      `Wi-Fi Only: ${wifiOnlySync} | Charging Only: ${chargingOnlySync} | WakeLock: ${wakeLockEnabled}`,
                      `Drive API Key: ${driveApiKey.trim() ? 'set' : 'none'}`,
                      `P2P Enabled: ${p2pEnabled} | Paired Peers: ${pairedPeers.length}`,
                      `Recent Syncs:`,
                      ...(recent.length > 0 ? recent : ['• (none)']),
                    ].join('\n');
                    await Share.share({ message: report, title: 'Phone Backup Diagnostics' });
                  } catch {
                    showToast({ type: 'error', message: 'Could not export diagnostics.' });
                  }
                })();
              }}
              scaleDown={0.96}
              accessibilityRole="button"
              accessibilityLabel="Share diagnostic report and recent sync log"
            >
              <AppIcon androidName="bug_report" iosName="doc.text.magnifyingglass" color={colors.primary} size={18} />
              <Text style={styles.outlineBtnText}>Share diagnostics</Text>
            </AnimatedPressable>
          </SettingsCard>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(300).delay(500)}>
          <SectionHeader title="About" styles={styles} />
          <SettingsCard styles={styles}>
            <View style={styles.aboutRow}>
              <Text style={styles.aboutLabel}>App version</Text>
              <Text style={styles.aboutValue}>{Constants.expoConfig?.version ?? 'Unknown'}</Text>
            </View>
            <View style={styles.divider} />
            <View style={styles.aboutRow}>
              <Text style={styles.aboutLabel}>Server stack</Text>
              <Text style={styles.aboutValue}>Python + FastAPI</Text>
            </View>
            <View style={styles.divider} />
            <View style={styles.aboutRow}>
              <Text style={styles.aboutLabel}>Framework</Text>
              <Text style={styles.aboutValue}>Expo SDK 57</Text>
            </View>
          </SettingsCard>
        </Animated.View>
      </ScrollView>
      </Animated.View>

      {discoveryVisible ? (
        <ServerDiscoverySheet
          visible
          onSelect={handleServerSelected}
          onClose={() => setDiscoveryVisible(false)}
        />
      ) : null}
      <P2PDiscoverySheet
        visible={p2pDiscoveryVisible}
        colors={colors}
        onClose={() => setP2PDiscoveryVisible(false)}
      />

      <ConfirmDialog
        visible={confirmPeer !== null}
        title="Remove paired phone?"
        message={`Unpair "${confirmPeer?.label || 'this device'}"? You can pair again anytime over Wi-Fi.`}
        confirmLabel="Remove"
        tone="danger"
        icon="link_off"
        iosIcon="iphone.slash"
        onCancel={() => setConfirmPeer(null)}
        onConfirm={() => { void confirmRemovePeer(); }}
      />

      <ConfirmDialog
        visible={confirmServer !== null}
        title="Remove saved server?"
        message={`Remove "${confirmServer?.name || confirmServer?.ip || 'this server'}" from saved servers?`}
        confirmLabel="Remove"
        tone="danger"
        icon="delete_forever"
        iosIcon="trash.fill"
        onCancel={() => setConfirmServer(null)}
        onConfirm={() => { void confirmRemoveSaved(); }}
      />

      <ConfirmDialog
        visible={confirmRefreshAll}
        title="Refresh all backups?"
        message="This clears the sync cache and re-checks every file against the server. Files missing on the server will be re-uploaded."
        confirmLabel="Refresh all"
        tone="warning"
        icon="restart_alt"
        iosIcon="arrow.clockwise"
        onCancel={() => setConfirmRefreshAll(false)}
        onConfirm={() => { void executeRefreshAll(); }}
      />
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
    paddingBottom: Spacing.four,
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
  scrollContent: {
    paddingHorizontal: Spacing.six,
    gap: Spacing.three,
  },
  sectionHeader: {
    fontSize: TextScale.xs,
    fontWeight: '900',
    color: colors.textSecondary,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    paddingTop: Spacing.three,
    paddingBottom: Spacing.two,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radius.full,
    marginTop: Spacing.one,
  },
  statusChipDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  statusChipText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  inputWithIconRow: {
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceSoft,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    paddingHorizontal: Spacing.four,
    gap: Spacing.two,
  },
  textInputBare: {
    flex: 1,
    minHeight: 44,
    fontSize: TextScale.base,
    color: colors.text,
    fontWeight: '600',
  },
  settingsCard: {
    backgroundColor: colors.surface,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    padding: Spacing.four,
    gap: Spacing.three,
    ...Shadows.card,
  },
  fieldLabel: {
    fontSize: TextScale.xs,
    fontWeight: '800',
    color: colors.textSecondary,
    marginBottom: -Spacing.two,
  },
  textInput: {
    minHeight: 46,
    backgroundColor: colors.surfaceSoft,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
    fontSize: TextScale.base,
    color: colors.text,
    fontWeight: '600',
  },
  buttonRow: {
    flexDirection: 'row',
    gap: Spacing.three,
    marginTop: Spacing.two,
  },
  outlineBtn: {
    flex: 1,
    minHeight: 46,
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: Radius.lg,
    paddingVertical: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: Spacing.two,
    backgroundColor: colors.primarySoft,
  },
  outlineBtnText: {
    fontSize: TextScale.sm,
    fontWeight: '900',
    color: colors.primary,
  },
  primaryBtn: {
    flex: 1,
    minHeight: 46,
    backgroundColor: colors.primary,
    borderRadius: Radius.lg,
    paddingVertical: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: Spacing.two,
  },
  primaryBtnText: {
    fontSize: TextScale.sm,
    fontWeight: '900',
    color: colors.white,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  toggleIcon: {
    width: 42,
    height: 42,
    borderRadius: Radius.md,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toggleInfo: {
    flex: 1,
    gap: 3,
  },
  toggleLabel: {
    fontSize: TextScale.base,
    fontWeight: '900',
    color: colors.text,
  },
  toggleSub: {
    fontSize: TextScale.xs,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  divider: {
    height: 1,
    backgroundColor: colors.surfaceBorder,
    marginVertical: Spacing.one,
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  presetChip: {
    minHeight: 36,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.two,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    backgroundColor: colors.surfaceSoft,
    justifyContent: 'center',
  },
  presetChipActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  presetText: {
    fontSize: TextScale.sm,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  presetTextActive: {
    color: colors.primary,
    fontWeight: '900',
  },
  connectionModeRow: {
    flexDirection: 'row',
    gap: Spacing.two,
    marginBottom: Spacing.two,
  },
  connectionModeBtn: {
    flex: 1,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    backgroundColor: colors.surfaceSoft,
    paddingHorizontal: Spacing.two,
  },
  connectionModeBtnActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  connectionModeText: {
    color: colors.textSecondary,
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  connectionModeTextActive: {
    color: colors.primary,
  },
  hintText: {
    fontSize: TextScale.xs,
    color: colors.textMuted,
    lineHeight: 17,
    fontWeight: '600',
  },
  dangerBtn: {
    minHeight: 46,
    backgroundColor: colors.errorSoft,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: colors.errorBorder,
    paddingVertical: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: Spacing.two,
  },
  dangerBtnText: {
    fontSize: TextScale.base,
    fontWeight: '900',
    color: colors.error,
  },
  aboutRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.one,
  },
  aboutLabel: {
    fontSize: TextScale.sm,
    color: colors.textSecondary,
    fontWeight: '700',
  },
  aboutValue: {
    fontSize: TextScale.sm,
    color: colors.text,
    fontWeight: '800',
    textAlign: 'right',
  },
  disabledBtn: {
    opacity: 0.4,
  },
  savedServersList: {
    gap: Spacing.two,
    marginTop: Spacing.two,
    marginBottom: Spacing.two,
  },
  savedServerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceSoft,
    borderRadius: Radius.lg,
    padding: Spacing.three,
    gap: Spacing.three,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  savedServerRowActive: {
    borderColor: colors.primary,
    backgroundColor: colors.surfaceElevated,
  },
  savedServerIcon: {
    width: 36,
    height: 36,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  savedServerName: {
    fontSize: TextScale.sm,
    fontWeight: '800',
    color: colors.text,
  },
  savedServerMeta: {
    fontSize: TextScale.xs,
    color: colors.textMuted,
    fontWeight: '600',
    marginTop: 1,
  },
  activeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: Radius.full,
  },
  activeBadgeText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  switchBtn: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.md,
  },
  switchBtnText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  removeSavedBtn: {
    padding: 6,
  },
  healthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  healthIconWrap: {
    width: 44,
    height: 44,
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  healthTitle: {
    fontSize: TextScale.base,
    fontWeight: '800',
    color: colors.text,
  },
  healthMeta: {
    fontSize: TextScale.xs,
    fontWeight: '600',
    color: colors.textMuted,
    marginTop: 2,
  },
});
