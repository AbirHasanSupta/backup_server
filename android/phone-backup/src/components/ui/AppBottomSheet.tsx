import React, { useCallback, useEffect, useMemo } from 'react';
import {
  Dimensions,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ViewStyle,
} from 'react-native';
import Animated, {
  cancelAnimation,
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from '@/components/AppIcon';
import { Radius, Shadows, Spacing, TextScale } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useModalKeyboardHeight } from '@/hooks/useKeyboardHeight';

const { height: SCREEN_H } = Dimensions.get('window');
const DISMISS_THRESHOLD = 110;

export type AppBottomSheetProps = {
  visible: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
  maxHeightRatio?: number;
  disableDismiss?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  showCloseButton?: boolean;
};

/**
 * Unified draggable bottom sheet backed by Reanimated 4 + Gesture Handler.
 * Handles Android Modal keyboard offset, safe-area insets, backdrop fade,
 * hardware back, and rubber-band drag-to-dismiss from the handle/header.
 */
export function AppBottomSheet({
  visible,
  onClose,
  title,
  subtitle,
  headerRight,
  children,
  maxHeightRatio = 0.88,
  disableDismiss = false,
  contentStyle,
  showCloseButton = true,
}: AppBottomSheetProps) {
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { keyboardHeight } = useModalKeyboardHeight();

  const translateY = useSharedValue(0);
  const isDismissing = useSharedValue(false);

  const dismiss = useCallback(() => {
    if (!disableDismiss) onClose();
  }, [disableDismiss, onClose]);

  useEffect(() => {
    if (visible) {
      cancelAnimation(translateY);
      translateY.value = 0;
      isDismissing.value = false;
    }
  }, [visible, translateY, isDismissing]);

  const makeDismissPan = useCallback(
    () =>
      Gesture.Pan()
        .enabled(!disableDismiss)
        .activeOffsetY([10, 9999])
        .failOffsetX([-20, 20])
        .onUpdate((e) => {
          translateY.value = e.translationY > 0 ? e.translationY : e.translationY * 0.12;
        })
        .onEnd((e) => {
          if (e.translationY > DISMISS_THRESHOLD || e.velocityY > 550) {
            isDismissing.value = true;
            translateY.value = withTiming(SCREEN_H, { duration: 220 }, (finished) => {
              if (finished) runOnJS(dismiss)();
              else isDismissing.value = false;
            });
          } else {
            translateY.value = withSpring(0, { damping: 22, stiffness: 320, mass: 0.7 });
          }
        })
        .onFinalize(() => {
          if (!isDismissing.value && translateY.value !== 0) {
            translateY.value = withSpring(0, { damping: 22, stiffness: 320, mass: 0.7 });
          }
        }),
    [disableDismiss, dismiss, translateY, isDismissing],
  );

  const handlePanGesture = useMemo(() => makeDismissPan(), [makeDismissPan]);
  const titlePanGesture = useMemo(() => makeDismissPan(), [makeDismissPan]);

  const sheetAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: Math.max(0, translateY.value) }],
  }));

  const backdropAnimStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translateY.value, [0, SCREEN_H * 0.45], [1, 0], Extrapolation.CLAMP),
  }));

  const androidKeyboardOffset = Platform.OS === 'android' ? keyboardHeight : 0;
  const maxHeight =
    keyboardHeight > 0
      ? Math.min(SCREEN_H * maxHeightRatio, SCREEN_H - keyboardHeight - insets.top - 16)
      : SCREEN_H * maxHeightRatio;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={dismiss}
      statusBarTranslucent
    >
      <GestureHandlerRootView unstable_forceActive style={styles.root}>
        <KeyboardAvoidingView
          style={styles.root}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          pointerEvents="box-none"
        >
          <Animated.View style={[styles.backdrop, backdropAnimStyle]} pointerEvents="box-none">
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={dismiss}
              disabled={disableDismiss}
              accessibilityRole="button"
              accessibilityLabel="Close sheet"
            />
          </Animated.View>

          <Animated.View
            style={[
              styles.sheet,
              {
                backgroundColor: colors.surface,
                borderColor: colors.surfaceBorder,
                paddingBottom: Math.max(insets.bottom, Spacing.three) + Spacing.one,
                marginBottom: androidKeyboardOffset,
                maxHeight,
              },
              sheetAnimStyle,
            ]}
          >
            <GestureDetector gesture={handlePanGesture}>
              <View style={styles.handleWrap}>
                <View style={[styles.handle, { backgroundColor: colors.surfaceBorder }]} />
              </View>
            </GestureDetector>

            {(title || showCloseButton || headerRight) && (
              <View style={[styles.header, { borderBottomColor: colors.surfaceBorder }]}>
                <GestureDetector gesture={titlePanGesture}>
                  <View style={styles.headerText}>
                    {title ? (
                      <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
                        {title}
                      </Text>
                    ) : null}
                    {subtitle ? (
                      <Text style={[styles.subtitle, { color: colors.textSecondary }]} numberOfLines={2}>
                        {subtitle}
                      </Text>
                    ) : null}
                  </View>
                </GestureDetector>
                <View style={styles.headerRight}>
                  {headerRight}
                  {showCloseButton ? (
                    <TouchableOpacity
                      onPress={dismiss}
                      disabled={disableDismiss}
                      hitSlop={10}
                      activeOpacity={0.7}
                      style={[styles.closeBtn, { backgroundColor: colors.surfaceSoft }]}
                      accessibilityRole="button"
                      accessibilityLabel="Close"
                    >
                      <AppIcon androidName="close" iosName="xmark" color={colors.textSecondary} size={18} />
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>
            )}

            <View style={[styles.content, contentStyle]}>{children}</View>
          </Animated.View>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(11, 18, 32, 0.52)',
  },
  sheet: {
    borderTopLeftRadius: Radius.xxl,
    borderTopRightRadius: Radius.xxl,
    borderTopWidth: 1,
    overflow: 'hidden',
    ...Shadows.card,
  },
  handleWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: Spacing.two + 2,
    paddingBottom: Spacing.two,
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: Radius.full,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: TextScale.md,
    fontWeight: '800',
  },
  subtitle: {
    fontSize: TextScale.xs,
    fontWeight: '500',
    lineHeight: 16,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    zIndex: 10,
    elevation: 10,
  },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    flexShrink: 1,
  },
});
