import { Tabs, usePathname, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { DeviceEventEmitter, Platform, View, StyleSheet } from 'react-native';
import {
  useFonts,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  Inter_800ExtraBold,
} from '@expo-google-fonts/inter';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import * as MediaLibrary from 'expo-media-library';
import { registerBackgroundTask } from '../../backgroundTask';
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
import { syncWidgetServerConfig } from '../../widget';
import { getPendingBackupSummary } from '../../pendingBackup';
import { AppColors, Radius, Shadows, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { AppThemeProvider, useAppTheme } from '@/hooks/use-app-theme';
import { ToastProvider } from '@/components/ui/Toast';
import { P2PPairingRequestSheet } from '@/components/P2PPairingRequestSheet';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  interpolateColor,
} from 'react-native-reanimated';

type TabIconProps = {
  /** Android Material icon name for inactive state */
  androidName: string;
  /** Optional Android Material icon name for active/focused state */
  androidNameFocused?: string;
  /** iOS SF Symbol name for the inactive (outline) state */
  iosName: string;
  /** iOS SF Symbol name for the active (filled) state — typically the `.fill` variant */
  iosNameFocused?: string;
  focused: boolean;
  showDot?: boolean;
  dotColor?: string;
  colors: AppColors;
  styles: ReturnType<typeof createStyles>;
};

function TabIcon({ androidName, androidNameFocused, iosName, iosNameFocused, focused, showDot = false, dotColor, colors, styles }: TabIconProps) {
  const scale = useSharedValue(focused ? 1 : 0);

  useEffect(() => {
    scale.value = withSpring(focused ? 1 : 0, { damping: 14, stiffness: 350, mass: 0.6 });
  }, [focused, scale]);

  const iconAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 0.9 + scale.value * 0.1 }],
    backgroundColor: interpolateColor(scale.value, [0, 1], ['transparent', colors.primarySoft]),
  }));

  // Filled when active: on iOS swap to the .fill SF Symbol; on Android swap glyph if provided, and use bold weight
  const resolvedAndroidName = focused && androidNameFocused ? androidNameFocused : androidName;
  const resolvedIosName = focused && iosNameFocused ? iosNameFocused : iosName;

  return (
    <Animated.View style={[styles.iconWrapper, iconAnimStyle]}>
      <AppIcon
        androidName={resolvedAndroidName}
        iosName={resolvedIosName}
        size={22}
        color={focused ? colors.primary : colors.textSecondary}
        weight={focused ? 'bold' : 'regular'}
        fallback="*"
      />
      {showDot && (
        <View
          style={[
            styles.tabBadgeDot,
            { backgroundColor: dotColor ?? colors.primary, borderColor: colors.surface },
          ]}
        />
      )}
    </Animated.View>
  );
}

async function checkAndNotifyMemories() {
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
            <RootLayoutContent />
            <P2PPairingRequestSheet />
          </ToastProvider>
        </AppThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function RootLayoutContent() {
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors, insets.bottom), [colors, insets.bottom]);
  const router = useRouter();
  const pathname = usePathname();
  const [hasPendingFiles, setHasPendingFiles] = useState(false);
  const [hasNewFeedPosts, setHasNewFeedPosts] = useState(false);

  useEffect(() => {
    const refreshPendingDot = () => {
      getPendingBackupSummary()
        .then((s) => setHasPendingFiles((s?.count ?? 0) > 0))
        .catch(() => {});
    };
    refreshPendingDot();
    const s1 = DeviceEventEmitter.addListener('pending-backup-updated', refreshPendingDot);
    const s2 = DeviceEventEmitter.addListener('sync-completed', refreshPendingDot);
    const s3 = DeviceEventEmitter.addListener('feed_updated', () => setHasNewFeedPosts(true));
    const s4 = DeviceEventEmitter.addListener('p2p-share-received', () => setHasNewFeedPosts(true));
    return () => {
      s1.remove();
      s2.remove();
      s3.remove();
      s4.remove();
    };
  }, []);

  useEffect(() => {
    if (pathname === '/feed') {
      setHasNewFeedPosts(false);
    }
  }, [pathname]);

  useEffect(() => {
    (async () => {
      try {
        await MediaLibrary.requestPermissionsAsync().catch(() => {});
      } catch {}
      await setupNotifications().catch(() => {});
      await registerBackgroundTask();
      syncWidgetServerConfig().catch(() => {});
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

    return () => {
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
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarShowLabel: true,
          tabBarHideOnKeyboard: true,
          animation: 'fade',
          tabBarStyle: styles.tabBar,
          tabBarBackground: () => <View style={styles.tabBarBg} />,
          tabBarLabelStyle: styles.tabLabel,
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.textSecondary,
          tabBarIconStyle: styles.tabIcon,
          tabBarItemStyle: styles.tabItem,
          freezeOnBlur: true,
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Backup',
            tabBarAccessibilityLabel: hasPendingFiles ? 'Backup dashboard tab, new files pending' : 'Backup dashboard tab',
            tabBarIcon: ({ focused }) => (
              <TabIcon
                androidName="cloud_upload"
                iosName="icloud.and.arrow.up"
                iosNameFocused="icloud.and.arrow.up.fill"
                focused={focused}
                showDot={hasPendingFiles && !focused}
                dotColor={colors.warning}
                colors={colors}
                styles={styles}
              />
            ),
          }}
        />
        <Tabs.Screen
          name="restore"
          options={{
            title: 'Library',
            tabBarAccessibilityLabel: 'Library and restore tab',
            tabBarIcon: ({ focused }) => (
              <TabIcon
                androidName="cloud_download"
                iosName="icloud.and.arrow.down"
                iosNameFocused="icloud.and.arrow.down.fill"
                focused={focused}
                colors={colors}
                styles={styles}
              />
            ),
          }}
        />
        <Tabs.Screen
          name="reels"
          options={{
            title: 'Reels',
            tabBarAccessibilityLabel: 'Short video reels tab',
            tabBarIcon: ({ focused }) => (
              <TabIcon
                androidName="movie"
                iosName="play.rectangle"
                iosNameFocused="play.rectangle.fill"
                focused={focused}
                colors={colors}
                styles={styles}
              />
            ),
            freezeOnBlur: true,
          }}
        />
        <Tabs.Screen
          name="feed"
          options={{
            title: 'Feed',
            tabBarAccessibilityLabel: hasNewFeedPosts ? 'Shared feed tab, new posts' : 'Shared feed tab',
            tabBarIcon: ({ focused }) => (
              <TabIcon
                androidName="dynamic_feed"
                iosName="heart.text.square"
                iosNameFocused="heart.text.square.fill"
                focused={focused}
                showDot={hasNewFeedPosts && !focused}
                dotColor={colors.accentPink}
                colors={colors}
                styles={styles}
              />
            ),
          }}
        />
        <Tabs.Screen
          name="settings"
          options={{
            title: 'Settings',
            tabBarAccessibilityLabel: 'Settings tab',
            tabBarIcon: ({ focused }) => (
              <TabIcon
                androidName="settings"
                iosName="gearshape"
                iosNameFocused="gearshape.fill"
                focused={focused}
                colors={colors}
                styles={styles}
              />
            ),
          }}
        />
        <Tabs.Screen
          name="folders"
          options={{ href: null, tabBarStyle: { display: 'none' } }}
        />
        <Tabs.Screen
          name="history"
          options={{ href: null, tabBarStyle: { display: 'none' } }}
        />
        <Tabs.Screen
          name="memories"
          options={{ href: null, tabBarStyle: { display: 'none' } }}
        />
        <Tabs.Screen
          name="wrapped"
          options={{ href: null, tabBarStyle: { display: 'none' } }}
        />
        <Tabs.Screen
          name="quiz"
          options={{ href: null, tabBarStyle: { display: 'none' }, freezeOnBlur: true }}
        />
        <Tabs.Screen
          name="roulette"
          options={{ href: null, tabBarStyle: { display: 'none' }, freezeOnBlur: true }}
        />
        <Tabs.Screen
          name="pending"
          options={{ href: null, tabBarStyle: { display: 'none' } }}
        />
        <Tabs.Screen
          name="places"
          options={{ href: null, tabBarStyle: { display: 'none' } }}
        />
        <Tabs.Screen
          name="free-up"
          options={{ href: null, tabBarStyle: { display: 'none' } }}
        />
        <Tabs.Screen
          name="saved-reels"
          options={{ href: null, tabBarStyle: { display: 'none' } }}
        />
        <Tabs.Screen
          name="link-browser"
          options={{ href: null, tabBarStyle: { display: 'none' } }}
        />
      </Tabs>
  );
}

const TAB_BAR_HEIGHT = Platform.OS === 'android' ? 74 : 80;

const createStyles = (colors: AppColors, bottomInset: number) => StyleSheet.create({
  tabBar: {
    position: 'absolute',
    bottom: Math.max(bottomInset, 10),
    left: 16,
    right: 16,
    height: TAB_BAR_HEIGHT,
    borderTopWidth: 0,
    borderRadius: Radius.xxl,
    backgroundColor: colors.surface,
    ...Shadows.card,
  },
  tabBarBg: {
    flex: 1,
    borderRadius: Radius.xxl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 8,
    paddingBottom: Platform.OS === 'android' ? 10 : 8,
  },
  tabIcon: {
    width: 44,
    height: 34,
    marginBottom: 0,
  },
  iconWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 42,
    height: 32,
    borderRadius: Radius.full,
    position: 'relative',
  },
  tabBadgeDot: {
    position: 'absolute',
    top: 3,
    right: 6,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5,
  },
  tabLabel: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    marginTop: 1,
    paddingBottom: 1,
  },
});