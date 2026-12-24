import React, { useEffect } from 'react';
import { DimensionValue, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { Radius, Spacing } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';

export type SkeletonProps = {
  width?: DimensionValue;
  height: number;
  borderRadius?: number;
  style?: StyleProp<ViewStyle>;
};

export function Skeleton({
  width = '100%',
  height,
  borderRadius = Radius.md,
  style,
}: SkeletonProps) {
  const { colors } = useAppTheme();
  const reducedMotion = useReducedMotion();
  const opacity = useSharedValue(reducedMotion ? 0.7 : 0.45);

  useEffect(() => {
    if (reducedMotion) {
      opacity.value = 0.7;
      return;
    }
    opacity.value = withRepeat(
      withSequence(
        withTiming(0.95, { duration: 680 }),
        withTiming(0.45, { duration: 680 }),
      ),
      -1,
      false,
    );
  }, [opacity, reducedMotion]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
  }));

  return (
    <Animated.View
      style={[
        {
          width,
          height,
          borderRadius,
          backgroundColor: colors.surfaceSoft,
        },
        animStyle,
        style,
      ]}
    />
  );
}

export function FeedSkeletonCard() {
  const { colors } = useAppTheme();
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: colors.surface, borderColor: colors.surfaceBorder },
      ]}
    >
      <View style={styles.header}>
        <Skeleton width={38} height={38} borderRadius={Radius.full} />
        <View style={styles.meta}>
          <Skeleton width="48%" height={12} borderRadius={Radius.full} />
          <Skeleton width="30%" height={9} borderRadius={Radius.full} />
        </View>
      </View>
      <Skeleton width="100%" height={220} borderRadius={Radius.md} />
      <Skeleton width="72%" height={11} borderRadius={Radius.full} style={{ marginTop: Spacing.three }} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginBottom: Spacing.four,
    padding: Spacing.three,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: Spacing.three,
  },
  meta: {
    flex: 1,
    marginLeft: Spacing.two,
    gap: Spacing.one + 2,
  },
});
