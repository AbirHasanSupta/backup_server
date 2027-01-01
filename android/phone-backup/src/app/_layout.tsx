import { Stack, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { DeviceEventEmitter } from 'react-native';
import {
  useFonts,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  Inter_800ExtraBold,
} from '@expo-google-fonts/inter';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import * as MediaLibrary from 'expo-media-library';
import { registerBackgroundTask, getCurrentSyncState } from '../../backgroundTask';
import {
  setupNotifications,
  showMemoriesNotification,
  addMemoriesTapListener,
  getInitialMemoriesTap,
  showFlashbackNotification,
  addFlashbackTapListener,
  getInitialFlashbackTap,
  showStreakRiskNotification,
  showRecapReadyNotification,
  addRecapTapListener,
  getInitialRecapTap,
  getInitialSharedPostTap,
  addSharedPostTapListener,
} from '../../notificationService';
import { checkAndNotifyNewShares } from '../../uploader';
import {
  getLastMemoryNotifiedDate,
  setLastMemoryNotifiedDate,
  getLastFlashbackNotifiedAt,
  setLastFlashbackNotifiedAt,
  getLastRecapNotifiedMonth,
  setLastRecapNotifiedMonth,
  getNotificationPrefs,
} from '../../settings';
import { getTodaysMemories, getRandomFlashback, generateRewindReel, getRewindReelStatus } from '../../downloader';
import { connectWebSocket, disconnectWebSocket } from '../../websocketClient';
import { initializeP2PServer } from '../../p2pServer';
import { initConnectionMode, checkServerReachable } from '../../connectionMode';
import {
  getStreakData,
  getLastStreakRiskNotifiedDate,
  setLastStreakRiskNotifiedDate,
  todayStr as streakTodayStr,
} from '../../streak';
import { syncWidgetServerConfig, syncWidgetBackupSnapshot } from '../../widget';
import { AppThemeProvider, useAppTheme } from '@/hooks/use-app-theme';
import { ToastProvider } from '@/components/ui/Toast';
import { DownloadProgressPill } from '@/components/ui/DownloadProgressPill';
import { P2PPairingRequestSheet } from '@/components/P2PPairingRequestSheet';
import { ActivityInboxProvider } from '@/components/ActivityInboxSheet';

export const unstable_settings = {
  // Ensure cold deep links (e.g., notification taps) anchor back to the tab shell.
  anchor: '(tabs)',
};

async function checkAndNotifyMemories() {
  const prefs = await getNotificationPrefs();
  if (!prefs.memories) return;
  // Phone local calendar day — never UTC via toISOString (wrong near midnight in +TZ).
  const todayStr = streakTodayStr();
  const lastNotified = await getLastMemoryNotifiedDate();
  if (lastNotified === todayStr) return;

  const res = await getTodaysMemories();
  const groups = Array.isArray(res?.groups) ? res.groups : [];
  const count = groups.reduce((sum, g) => sum + (Array.isArray(g?.items) ? g.items.length : 0), 0);
  if (count > 0) {
    await showMemoriesNotification(count);
    await setLastMemoryNotifiedDate(todayStr);
  }
}

// Surprise notification unrelated to "On This Day" — fires at a randomized
// 2-5 day interval so it doesn't feel scheduled/predictable.
const FLASHBACK_MIN_INTERVAL_DAYS = 2;
const FLASHBACK_MAX_INTERVAL_DAYS = 5;

async function checkAndNotifyFlashback() {
  const prefs = await getNotificationPrefs();
  if (!prefs.flashback) return;
  const lastNotifiedAt = await getLastFlashbackNotifiedAt();
  const thresholdDays = FLASHBACK_MIN_INTERVAL_DAYS +
    Math.random() * (FLASHBACK_MAX_INTERVAL_DAYS - FLASHBACK_MIN_INTERVAL_DAYS);
  const thresholdMs = thresholdDays * 24 * 60 * 60 * 1000;
  if (lastNotifiedAt && Date.now() - lastNotifiedAt < thresholdMs) return;

  const item = await getRandomFlashback();
  if (item) {
    await showFlashbackNotification(item);
    await setLastFlashbackNotifiedAt(Date.now());
  } else if (!lastNotifiedAt) {
    // Empty library: avoid re-hitting the API on every cold start before any media exists.
    await setLastFlashbackNotifiedAt(Date.now());
  }
}

// Recap covers the prior calendar month, so it's only worth checking once
// that month is fully over — otherwise the reel would be built from a
// partial month and rebuilt again once more files land.
function previousMonthKey(now: Date): { year: number; month: number; key: string } {
  const year = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
  const month = now.getMonth() === 0 ? 12 : now.getMonth();
  return { year, month, key: `${year}-${String(month).padStart(2, '0')}` };
}

async function checkAndNotifyRecap() {
  const prefs = await getNotificationPrefs();
  if (!prefs.recap) return;
  const { year, month, key } = previousMonthKey(new Date());
  const lastNotified = await getLastRecapNotifiedMonth();
  if (lastNotified === key) return;

  try {
    const status = await getRewindReelStatus(year, month);
    if (status.ready) {
      await showRecapReadyNotification(year, month);
      await setLastRecapNotifiedMonth(key);
      return;
    }
    if (status.status === 'none') {
      // Not enough media that month — stop checking so it doesn't retry every launch.
      await setLastRecapNotifiedMonth(key);
      return;
    }
    if (status.status !== 'generating') {
      await generateRewindReel(year, month).catch(() => {});
    }
    // Still building — leave lastNotified unset so a future app open checks again.
  } catch {
    // Offline or server unreachable — try again next launch.
  }
}

async function checkAndNotifyStreakRisk() {
  const prefs = await getNotificationPrefs();
  if (!prefs.streakRisk) return;
  const todayStr = streakTodayStr();
  const lastNotified = await getLastStreakRiskNotifiedDate();
  if (lastNotified === todayStr) return;

  const hourNow = new Date().getHours();
  if (hourNow < 18) return; // only warn in the evening, once the day's sync window is closing

  const streak = await getStreakData();
  if (streak.atRisk && streak.currentStreak > 0) {
    await showStreakRiskNotification(streak.currentStreak);
    await setLastStreakRiskNotifiedDate(todayStr);
  }
}

export default function RootLayout() {
  // Load Inter asynchronously without blocking startup if fonts take a moment.
  useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    Inter_800ExtraBold,
  });

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AppThemeProvider>
          <ToastProvider>
            <ActivityInboxProvider>
              <RootLayoutContent />
              <DownloadProgressPill />
              <P2PPairingRequestSheet />
            </ActivityInboxProvider>
          </ToastProvider>
        </AppThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function RootLayoutContent() {
  const { colors } = useAppTheme();
  const router = useRouter();

  useEffect(() => {
    (async () => {
      try {
        await MediaLibrary.requestPermissionsAsync().catch(() => {});
      } catch {}
      await setupNotifications().catch(() => {});
      await registerBackgroundTask();
      syncWidgetServerConfig().catch(() => {});
      getCurrentSyncState()
        .then((s) => syncWidgetBackupSnapshot({ syncing: Boolean(s?.active) }))
        .catch(() => syncWidgetBackupSnapshot({ syncing: false }));
      initializeP2PServer();
      initConnectionMode().catch(() => {});
      connectWebSocket().catch(() => {});
      checkAndNotifyMemories().catch(() => {});
      checkAndNotifyFlashback().catch(() => {});
      checkAndNotifyStreakRisk().catch(() => {});
      checkAndNotifyRecap().catch(() => {});
      checkAndNotifyNewShares().catch(() => {});
    })();

    // Background mesh network roaming / network reconnect listener (LAN, Wi-Fi, Cellular, VPN)
    let networkSub: { remove: () => void } | null = null;
    try {
      /* eslint-disable-next-line @typescript-eslint/no-require-imports */
      const Network = require('expo-network');
      if (Network?.addNetworkStateListener) {
        networkSub = Network.addNetworkStateListener((state: any) => {
          if (state?.isConnected) {
            checkServerReachable({ force: true, timeoutMs: 1500 }).catch(() => {});
            connectWebSocket().catch(() => {});
            checkAndNotifyNewShares().catch(() => {});
          }
        });
      }
    } catch {}

    const settingsSub = DeviceEventEmitter.addListener('settings-updated', () => {
      syncWidgetServerConfig().catch(() => {});
      getCurrentSyncState()
        .then((s) => syncWidgetBackupSnapshot({ syncing: Boolean(s?.active) }))
        .catch(() => syncWidgetBackupSnapshot({ syncing: false }));
    });
    const failedSub = DeviceEventEmitter.addListener('failed-uploads-updated', (summary: any) => {
      syncWidgetBackupSnapshot({
        failedCount: typeof summary?.count === 'number' ? summary.count : undefined,
      }).catch(() => {});
    });
    const pendingSub = DeviceEventEmitter.addListener('pending-backup-updated', (summary: any) => {
      syncWidgetBackupSnapshot({
        pendingCount: typeof summary?.count === 'number' ? summary.count : undefined,
      }).catch(() => {});
    });

    return () => {
      settingsSub.remove();
      failedSub.remove();
      pendingSub.remove();
      networkSub?.remove?.();
      disconnectWebSocket();
    };
  }, []);

  useEffect(() => {
    let active = true;
    // Read once so memories/flashback/shares don't race on the same sticky last-response.
    (async () => {
      const isSharedPost = await getInitialSharedPostTap();
      if (!active) return;
      if (isSharedPost) {
        void AsyncStorage.setItem('feed_force_refresh', '1');
        router.push('/feed');
        return;
      }
      const isFlashback = await getInitialFlashbackTap();
      if (!active) return;
      if (isFlashback) {
        router.push('/memories?flashback=1');
        return;
      }
      const isMemories = await getInitialMemoriesTap();
      if (active && isMemories) {
        router.push('/memories');
        return;
      }
      const recapTarget = await getInitialRecapTap();
      if (active && recapTarget) {
        router.push(`/memories?recap=1&recapYear=${recapTarget.year}&recapMonth=${recapTarget.month ?? ''}`);
      }
    })();
    const unsubscribeMemories = addMemoriesTapListener(() => router.push('/memories'));
    const unsubscribeFlashback = addFlashbackTapListener(() => router.push('/memories?flashback=1'));
    const unsubscribeRecap = addRecapTapListener((target: { year: number; month: number | null }) =>
      router.push(`/memories?recap=1&recapYear=${target.year}&recapMonth=${target.month ?? ''}`)
    );
    const unsubscribeSharedPost = addSharedPostTapListener(() => {
      void AsyncStorage.setItem('feed_force_refresh', '1');
      router.push('/feed');
    });
    return () => {
      active = false;
      unsubscribeMemories();
      unsubscribeFlashback();
      unsubscribeRecap();
      unsubscribeSharedPost();
    };
  }, [router]);

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        animation: 'slide_from_right',
        gestureEnabled: true,
        contentStyle: { backgroundColor: colors.bg },
      }}
    >
      <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
      <Stack.Screen name="folders" />
      <Stack.Screen name="history" />
      <Stack.Screen name="memories" />
      <Stack.Screen name="wrapped" options={{ animation: 'slide_from_bottom' }} />
      <Stack.Screen name="quiz" options={{ animation: 'fade', freezeOnBlur: true }} />
      <Stack.Screen name="roulette" options={{ animation: 'fade', freezeOnBlur: true }} />
      <Stack.Screen name="pending" />
      <Stack.Screen name="places" />
      <Stack.Screen name="free-up" />
      <Stack.Screen name="saved-reels" />
      <Stack.Screen name="link-browser" />
      <Stack.Screen name="sync-now" options={{ animation: 'none' }} />
    </Stack>
  );
}
