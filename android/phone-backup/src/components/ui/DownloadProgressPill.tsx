import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from '@/components/AppIcon';
import { Colors, Radius, Shadows, Spacing, TextScale } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';
import {
  dismissDownloadProgress,
  useDownloadProgress,
} from '@/utils/downloadProgressStore';

export type DownloadProgressPillProps = {
  /** Override top inset position so the pill sits cleanly below a modal header. */
  topOffset?: number;
  /** Subtle dark backdrop styling for media viewers (MediaLightbox). */
  onMedia?: boolean;
};

/**
 * Floating non-blocking download progress pill.
 * Mounted at root AND inside native <Modal> windows (MediaLightbox, PostItemsModal)
 * so users always see live progress without leaving their current preview/view.
 */
export function DownloadProgressPill({
  topOffset,
  onMedia = false,
}: DownloadProgressPillProps) {
  const { colors, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
  const liveState = useDownloadProgress();
  const [renderedState, setRenderedState] = useState(liveState);
  const unmountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const opacity = useSharedValue(0);
  const translateY = useSharedValue(-16);

  useEffect(() => {
    if (unmountTimerRef.current) {
      clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
    if (liveState) {
      setRenderedState(liveState);
      opacity.value = withTiming(1, { duration: 190, easing: Easing.out(Easing.cubic) });
      translateY.value = withTiming(0, { duration: 220, easing: Easing.out(Easing.cubic) });
    } else {
      opacity.value = withTiming(0, { duration: 160 });
      translateY.value = withTiming(-16, { duration: 160 });
      unmountTimerRef.current = setTimeout(() => {
        unmountTimerRef.current = null;
        setRenderedState(null);
      }, 180);
    }
  }, [liveState, opacity, translateY]);

  useEffect(() => {
    return () => {
      if (unmountTimerRef.current) {
        clearTimeout(unmountTimerRef.current);
        unmountTimerRef.current = null;
      }
    };
  }, []);

  const animStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: translateY.value }],
  }));

  const state = renderedState;
  if (!state) return null;

  const isActive = state.status === 'preparing' || state.status === 'downloading';

  const accentColor =
    state.status === 'success'
      ? colors.success
      : state.status === 'warning'
        ? colors.warning
        : state.status === 'error'
          ? colors.error
          : colors.primaryLight;

  const icon =
    state.status === 'success'
      ? { android: 'check_circle', ios: 'checkmark.circle.fill' }
      : state.status === 'warning'
        ? { android: 'warning', ios: 'exclamationmark.triangle.fill' }
        : state.status === 'error'
          ? { android: 'error', ios: 'xmark.circle.fill' }
          : { android: 'download', ios: 'arrow.down.circle.fill' };

  const cardBg = onMedia
    ? 'rgba(18, 22, 30, 0.92)'
    : isDark
      ? colors.surfaceElevated
      : colors.ink;
  const borderColor = onMedia
    ? 'rgba(255, 255, 255, 0.16)'
    : isDark
      ? colors.surfaceBorder
      : 'rgba(255, 255, 255, 0.12)';

  const top = topOffset ?? insets.top + Spacing.two;

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[styles.overlay, { top }, animStyle]}
    >
      <View
        accessible
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[
          styles.card,
          {
            backgroundColor: cardBg,
            borderColor,
          },
        ]}
      >
        <View style={[styles.iconWrap, { backgroundColor: `${accentColor}28` }]}>
          {isActive ? (
            <ActivityIndicator size="small" color={accentColor} />
          ) : (
            <AppIcon androidName={icon.android} iosName={icon.ios} color={accentColor} size={17} />
          )}
        </View>

        <View style={styles.textCol}>
          <View style={styles.titleRow}>
            <Text style={styles.title} numberOfLines={1}>
              {state.message}
            </Text>
            {isActive && (state.bytesTotal > 0 || state.total > 1 || state.percent > 0) ? (
              <Text style={styles.percent}>{state.percent}%</Text>
            ) : null}
          </View>

          {isActive && state.fileName ? (
            <Text style={styles.subtitle} numberOfLines={1}>
              {state.fileName}
            </Text>
          ) : null}

          {isActive ? (
            <View style={styles.track}>
              <View
                style={[
                  styles.fill,
                  {
                    width: `${Math.max(4, Math.min(100, state.percent))}%`,
                    backgroundColor: accentColor,
                  },
                ]}
              />
            </View>
          ) : null}
        </View>

        {!isActive ? (
          <TouchableOpacity
            onPress={() => dismissDownloadProgress(state.id)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Dismiss download status"
          >
            <AppIcon androidName="close" iosName="xmark" color="rgba(255,255,255,0.65)" size={16} />
          </TouchableOpacity>
        ) : null}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    left: Spacing.four,
    right: Spacing.four,
    zIndex: 9998,
    elevation: 9998,
    alignItems: 'center',
  },
  card: {
    width: '100%',
    maxWidth: 440,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    borderRadius: Radius.lg,
    borderWidth: 1,
    ...Shadows.card,
  },
  iconWrap: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  textCol: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  title: {
    flex: 1,
    color: Colors.white,
    fontSize: TextScale.xs + 1,
    fontWeight: '700',
  },
  percent: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: TextScale.xs,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  subtitle: {
    color: 'rgba(255,255,255,0.68)',
    fontSize: TextScale.xs - 0.5,
    fontWeight: '500',
  },
  track: {
    height: 3,
    width: '100%',
    borderRadius: 1.5,
    backgroundColor: 'rgba(255,255,255,0.18)',
    overflow: 'hidden',
    marginTop: 2,
  },
  fill: {
    height: '100%',
    borderRadius: 1.5,
  },
});
