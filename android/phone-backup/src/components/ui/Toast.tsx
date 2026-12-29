import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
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

export type ToastType = 'info' | 'success' | 'warning' | 'error';

export type ToastOptions = {
  message: string;
  type?: ToastType;
  durationMs?: number;
  actionLabel?: string;
  onAction?: () => void;
};

type ToastContextValue = {
  showToast: (opts: ToastOptions | string) => void;
  hideToast: () => void;
};

const ToastContext = createContext<ToastContextValue | null>(null);

const ICON_MAP: Record<ToastType, { android: string; ios: string }> = {
  info: { android: 'info', ios: 'info.circle.fill' },
  success: { android: 'check_circle', ios: 'checkmark.circle.fill' },
  warning: { android: 'warning', ios: 'exclamationmark.triangle.fill' },
  error: { android: 'error', ios: 'xmark.circle.fill' },
};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const { colors, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<ToastOptions | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const translateY = useSharedValue(-120);
  const opacity = useSharedValue(0);

  const hideToast = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    opacity.value = withTiming(0, { duration: 180, easing: Easing.out(Easing.cubic) });
    translateY.value = withTiming(-80, { duration: 200, easing: Easing.in(Easing.cubic) });
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      setToast(null);
    }, 220);
  }, [opacity, translateY]);

  const showToast = useCallback((input: ToastOptions | string) => {
    const opts: ToastOptions = typeof input === 'string' ? { message: input, type: 'info' } : input;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    setToast(opts);
    translateY.value = withTiming(0, { duration: 240, easing: Easing.out(Easing.cubic) });
    opacity.value = withTiming(1, { duration: 200 });

    const duration = opts.durationMs ?? 2800;
    if (duration > 0) {
      timerRef.current = setTimeout(() => {
        hideToast();
      }, duration);
    }
  }, [hideToast, opacity, translateY]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, []);

  const animStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: translateY.value }],
  }));

  const value = useMemo(() => ({ showToast, hideToast }), [showToast, hideToast]);

  const tone = toast?.type ?? 'info';
  const accentColor =
    tone === 'success'
      ? colors.success
      : tone === 'warning'
        ? colors.warning
        : tone === 'error'
          ? colors.error
          : colors.primary;
  const icon = ICON_MAP[tone];

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toast ? (
        <Animated.View
          pointerEvents="box-none"
          style={[
            styles.overlay,
            { top: insets.top + Spacing.two },
            animStyle,
          ]}
        >
          <View
            accessible
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={[
              styles.card,
              {
                backgroundColor: isDark ? colors.surfaceElevated : colors.ink,
                borderColor: isDark ? colors.surfaceBorder : 'rgba(255,255,255,0.12)',
              },
            ]}
          >
            <View style={[styles.iconBadge, { backgroundColor: `${accentColor}26` }]}>
              <AppIcon androidName={icon.android} iosName={icon.ios} color={accentColor} size={17} />
            </View>
            <Text style={styles.message} numberOfLines={2}>
              {toast.message}
            </Text>
            {toast.actionLabel && toast.onAction ? (
              <TouchableOpacity
                onPress={() => {
                  const fn = toast.onAction;
                  hideToast();
                  fn?.();
                }}
                style={styles.actionBtn}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={toast.actionLabel}
              >
                <Text style={[styles.actionText, { color: colors.primaryLight }]}>{toast.actionLabel}</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                onPress={hideToast}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Dismiss notification"
              >
                <AppIcon androidName="close" iosName="xmark" color="rgba(255,255,255,0.65)" size={16} />
              </TouchableOpacity>
            )}
          </View>
        </Animated.View>
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      showToast: (_opts: ToastOptions | string) => {},
      hideToast: () => {},
    };
  }
  return ctx;
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    left: Spacing.four,
    right: Spacing.four,
    zIndex: 9999,
    alignItems: 'center',
  },
  card: {
    width: '100%',
    maxWidth: 460,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: Spacing.three,
    borderRadius: Radius.lg,
    borderWidth: 1,
    ...Shadows.card,
  },
  iconBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  message: {
    flex: 1,
    color: Colors.white,
    fontSize: TextScale.sm,
    fontWeight: '700',
    lineHeight: 19,
  },
  actionBtn: {
    paddingHorizontal: Spacing.two,
    paddingVertical: 4,
  },
  actionText: {
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
});
