import { Tabs, usePathname } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { DeviceEventEmitter, Platform, View, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  interpolateColor,
} from 'react-native-reanimated';
import { getPendingBackupSummary } from '../../../pendingBackup';
import { AppColors, Radius, Shadows, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { useAppTheme } from '@/hooks/use-app-theme';

let GlassViewComp: React.ComponentType<any> | null = null;
let glassAvailable = false;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ge = require('expo-glass-effect');
  if (ge?.GlassView && typeof ge?.isLiquidGlassAvailable === 'function' && ge.isLiquidGlassAvailable()) {
    GlassViewComp = ge.GlassView;
    glassAvailable = true;
  }
} catch {
  GlassViewComp = null;
  glassAvailable = false;
}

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

function TabIcon({
  androidName,
  androidNameFocused,
  iosName,
  iosNameFocused,
  focused,
  showDot = false,
  dotColor,
  colors,
  styles,
}: TabIconProps) {
  const scale = useSharedValue(focused ? 1 : 0);

  useEffect(() => {
    scale.value = withSpring(focused ? 1 : 0, { damping: 14, stiffness: 350, mass: 0.6 });
  }, [focused, scale]);

  const iconAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 0.9 + scale.value * 0.1 }],
    backgroundColor: interpolateColor(scale.value, [0, 1], ['transparent', colors.primarySoft]),
  }));

  const resolvedAndroidName = focused && androidNameFocused ? androidNameFocused : androidName;
  const resolvedIosName = focused && iosNameFocused ? iosNameFocused : iosName;

  return (
    <Animated.View
      style={[styles.iconWrapper, iconAnimStyle]}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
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

export default function TabsLayout() {
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors, insets.bottom), [colors, insets.bottom]);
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

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarShowLabel: true,
        tabBarHideOnKeyboard: true,
        animation: 'fade',
        tabBarStyle: styles.tabBar,
        tabBarBackground: () =>
          glassAvailable && GlassViewComp ? (
            <GlassViewComp glassEffectStyle="regular" style={styles.tabBarBgGlass} />
          ) : (
            <View style={styles.tabBarBg} />
          ),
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
          tabBarAccessibilityLabel: hasPendingFiles
            ? 'Backup dashboard tab, new files pending'
            : 'Backup dashboard tab',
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
    </Tabs>
  );
}

const TAB_BAR_HEIGHT = Platform.OS === 'android' ? 74 : 80;

const createStyles = (colors: AppColors, bottomInset: number) =>
  StyleSheet.create({
    tabBar: {
      position: 'absolute',
      bottom: Math.max(bottomInset, 10),
      left: 16,
      right: 16,
      height: TAB_BAR_HEIGHT,
      borderTopWidth: 0,
      borderRadius: Radius.xxl,
      backgroundColor: glassAvailable ? 'transparent' : colors.surface,
      ...Shadows.card,
    },
    tabBarBg: {
      flex: 1,
      borderRadius: Radius.xxl,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.surfaceBorder,
    },
    tabBarBgGlass: {
      flex: 1,
      borderRadius: Radius.xxl,
      overflow: 'hidden',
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
