import React, { useEffect, useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import Animated, {
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { AppColors, Radius, Shadows, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { useAppTheme } from '@/hooks/use-app-theme';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

const RING_SIZE = 226;
const INNER_SIZE = 176;
const SVG_SIZE = RING_SIZE - 8;
const STROKE_WIDTH = 7;
const ARC_RADIUS = (SVG_SIZE - STROKE_WIDTH) / 2;
const CIRCUMFERENCE = 2 * Math.PI * ARC_RADIUS;

export type SyncPhase = 'scanning' | 'checking' | 'uploading' | 'stopping' | 'idle';

interface Props {
  isActive: boolean;
  progress: number;
  uploaded: number;
  total: number;
  phase?: SyncPhase;
  checked?: number;
  checkTotal?: number;
}

export function SyncProgressRing({
  isActive,
  progress,
  uploaded,
  total,
  phase = 'idle',
  checked = 0,
  checkTotal = 0,
}: Props) {
  const { colors } = useAppTheme();
  const reducedMotion = useReducedMotion();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const pulse = useSharedValue(1);
  const sweep = useSharedValue(0);
  const glow = useSharedValue(0);
  const progressSV = useSharedValue(0);

  const isDeterminate = isActive && (phase === 'checking' || phase === 'uploading' || phase === 'stopping');
  const clampedPct = Math.max(0, Math.min(100, progress));

  useEffect(() => {
    progressSV.value = withTiming(isDeterminate ? clampedPct / 100 : 0, {
      duration: reducedMotion ? 0 : 280,
      easing: Easing.out(Easing.cubic),
    });
  }, [clampedPct, isDeterminate, progressSV, reducedMotion]);

  useEffect(() => {
    if (isActive && phase !== 'stopping' && !reducedMotion) {
      pulse.value = withRepeat(
        withSequence(
          withTiming(1.05, { duration: 900, easing: Easing.inOut(Easing.ease) }),
          withTiming(1, { duration: 900, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        true,
      );
      glow.value = withRepeat(
        withSequence(
          withTiming(1, { duration: 1200, easing: Easing.inOut(Easing.ease) }),
          withTiming(0.35, { duration: 1200, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        true,
      );
      if (!isDeterminate) {
        sweep.value = withRepeat(
          withTiming(360, { duration: 1300, easing: Easing.linear }),
          -1,
          false,
        );
      } else {
        sweep.value = withTiming(0, { duration: 240 });
      }
    } else {
      pulse.value = withTiming(1, { duration: reducedMotion ? 0 : 280 });
      sweep.value = withTiming(0, { duration: reducedMotion ? 0 : 240 });
      glow.value = withTiming(0, { duration: reducedMotion ? 0 : 280 });
    }
  }, [isActive, isDeterminate, phase, reducedMotion, pulse, sweep, glow]);

  const pulseStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulse.value }],
  }));

  const sweepStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${sweep.value}deg` }],
  }));

  const glowStyle = useAnimatedStyle(() => ({
    opacity: glow.value * 0.28,
    transform: [{ scale: 1 + glow.value * 0.08 }],
  }));

  const animatedArcProps = useAnimatedProps(() => ({
    strokeDashoffset: CIRCUMFERENCE * (1 - progressSV.value),
  }));

  const progressPct = Math.round(clampedPct);
  const arcColor =
    phase === 'stopping'
      ? colors.warning
      : isActive
        ? colors.primary
        : colors.success;

  const label = (() => {
    if (!isActive) return 'Ready to back up';
    if (phase === 'stopping') return 'Finishing current file\u2026';
    if (phase === 'scanning') return 'Scanning folders';
    if (phase === 'checking') return checkTotal > 0 ? `${checked} of ${checkTotal} checked` : 'Checking server';
    if (phase === 'uploading' && total > 0) return `${uploaded} of ${total} files`;
    return 'Preparing backup';
  })();

  return (
    <View style={styles.container}>
      <Animated.View style={[styles.outerGlow, glowStyle]} pointerEvents="none" />
      <Animated.View style={[styles.halo, pulseStyle]} pointerEvents="none" />

      <View style={styles.ring}>
        {/* True SVG progress arc (determinate while uploading/checking, rotating sweep while scanning) */}
        <Animated.View style={[styles.svgWrap, !isDeterminate && isActive ? sweepStyle : undefined]} pointerEvents="none">
          <Svg width={SVG_SIZE} height={SVG_SIZE}>
            <Circle
              cx={SVG_SIZE / 2}
              cy={SVG_SIZE / 2}
              r={ARC_RADIUS}
              stroke={colors.surfaceBorder}
              strokeWidth={STROKE_WIDTH}
              fill="none"
            />
            {isDeterminate ? (
              <AnimatedCircle
                cx={SVG_SIZE / 2}
                cy={SVG_SIZE / 2}
                r={ARC_RADIUS}
                stroke={arcColor}
                strokeWidth={STROKE_WIDTH}
                strokeLinecap="round"
                fill="none"
                strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
                animatedProps={animatedArcProps}
                rotation={-90}
                origin={`${SVG_SIZE / 2}, ${SVG_SIZE / 2}`}
              />
            ) : isActive ? (
              <Circle
                cx={SVG_SIZE / 2}
                cy={SVG_SIZE / 2}
                r={ARC_RADIUS}
                stroke={arcColor}
                strokeWidth={STROKE_WIDTH}
                strokeLinecap="round"
                fill="none"
                strokeDasharray={`${CIRCUMFERENCE * 0.28} ${CIRCUMFERENCE}`}
                rotation={-90}
                origin={`${SVG_SIZE / 2}, ${SVG_SIZE / 2}`}
              />
            ) : (
              <Circle
                cx={SVG_SIZE / 2}
                cy={SVG_SIZE / 2}
                r={ARC_RADIUS}
                stroke={colors.success}
                strokeWidth={STROKE_WIDTH - 2}
                strokeOpacity={0.35}
                fill="none"
              />
            )}
          </Svg>
        </Animated.View>

        <View style={styles.inner}>
          <View style={styles.iconWrap}>
            <AppIcon
              androidName={phase === 'stopping' ? 'hourglass_top' : isActive ? 'sync' : 'cloud_done'}
              iosName={phase === 'stopping' ? 'hourglass' : isActive ? 'arrow.triangle.2.circlepath' : 'checkmark.icloud'}
              color={arcColor}
              size={30}
              fallback={phase === 'stopping' ? 'S' : isActive ? 'S' : 'OK'}
            />
          </View>
          {isActive && (phase === 'checking' || phase === 'uploading') ? (
            <View style={styles.percentRow}>
              <Text style={styles.progressNumber}>{progressPct}</Text>
              <Text style={styles.progressSymbol}>%</Text>
            </View>
          ) : (
            <Text style={styles.readyText}>
              {phase === 'stopping' ? 'Stopping' : isActive ? 'Working' : 'All set'}
            </Text>
          )}
          <Text style={styles.progressLabel} numberOfLines={2}>
            {label}
          </Text>
        </View>
      </View>
    </View>
  );
}

const createStyles = (colors: AppColors) => StyleSheet.create({
  container: {
    width: RING_SIZE,
    height: RING_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outerGlow: {
    position: 'absolute',
    width: RING_SIZE + 20,
    height: RING_SIZE + 20,
    borderRadius: (RING_SIZE + 20) / 2,
    backgroundColor: colors.primaryGlow,
  },
  halo: {
    position: 'absolute',
    width: RING_SIZE,
    height: RING_SIZE,
    borderRadius: RING_SIZE / 2,
    backgroundColor: colors.primaryGlow,
  },
  svgWrap: {
    position: 'absolute',
    width: SVG_SIZE,
    height: SVG_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    width: SVG_SIZE,
    height: SVG_SIZE,
    borderRadius: SVG_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    ...Shadows.soft,
  },
  inner: {
    width: INNER_SIZE,
    height: INNER_SIZE,
    borderRadius: INNER_SIZE / 2,
    backgroundColor: colors.surfaceSoft,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.five,
  },
  iconWrap: {
    width: 54,
    height: 54,
    borderRadius: Radius.full,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.three,
  },
  percentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  progressNumber: {
    fontSize: TextScale.xxl,
    fontWeight: '800',
    color: colors.text,
    lineHeight: 38,
  },
  progressSymbol: {
    fontSize: TextScale.sm,
    fontWeight: '800',
    color: colors.primary,
    marginTop: 4,
  },
  readyText: {
    fontSize: TextScale.lg,
    fontWeight: '800',
    color: colors.text,
  },
  progressLabel: {
    fontSize: TextScale.sm,
    color: colors.textSecondary,
    marginTop: Spacing.two,
    textAlign: 'center',
    fontWeight: '600',
  },
});
