import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  SharedValue,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { AppColors, Radius, Shadows, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { hapticSelection } from '@/utils/haptics';
import { TimelineMonthAnchor, findAnchorAtRatio } from './timelineUtils';

const THUMB_HEIGHT = 44;
const RAIL_WIDTH = 28;

export type DateScrubberProps = {
  anchors: TimelineMonthAnchor[];
  trackTop: number;
  trackBottom: number;
  containerHeight: number;
  scrollRatioSV: SharedValue<number>;
  visibleSV: SharedValue<number>;
  onScrubToOffset: (offsetY: number, anchor: TimelineMonthAnchor) => void;
  /** Fired once when the user releases the scrubber thumb (ideal for server jumps). */
  onScrubEnd?: (anchor: TimelineMonthAnchor) => void;
  onDragStateChange?: (dragging: boolean) => void;
  colors: AppColors;
};

/**
 * Google Photos-style right-edge draggable date scrubber.
 * Uses vertical-only Pan gesture (`failOffsetX`) so Android horizontal back
 * navigation continues to work reliably.
 */
export function DateScrubber({
  anchors,
  trackTop,
  trackBottom,
  containerHeight,
  scrollRatioSV,
  visibleSV,
  onScrubToOffset,
  onScrubEnd,
  onDragStateChange,
  colors,
}: DateScrubberProps) {
  const usableHeight = Math.max(80, containerHeight - trackTop - trackBottom - THUMB_HEIGHT);
  const draggingSV = useSharedValue(0);
  const dragRatioSV = useSharedValue(0);
  const [activeLabel, setActiveLabel] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const lastMonthKeyRef = useRef<string>('');
  const lastAnchorRef = useRef<TimelineMonthAnchor | null>(null);

  const handleScrubRatio = useCallback(
    (ratio: number) => {
      const anchor = findAnchorAtRatio(anchors, ratio);
      if (!anchor) return;
      lastAnchorRef.current = anchor;
      if (anchor.monthKey !== lastMonthKeyRef.current) {
        lastMonthKeyRef.current = anchor.monthKey;
        setActiveLabel(anchor.shortLabel);
        hapticSelection();
      }
      onScrubToOffset(anchor.offsetY, anchor);
    },
    [anchors, onScrubToOffset],
  );

  const handleDragStart = useCallback(() => {
    setIsDragging(true);
    onDragStateChange?.(true);
  }, [onDragStateChange]);

  const handleDragEnd = useCallback(() => {
    const finalAnchor = lastAnchorRef.current;
    lastAnchorRef.current = null;
    setIsDragging(false);
    lastMonthKeyRef.current = '';
    onDragStateChange?.(false);
    if (finalAnchor && onScrubEnd) {
      onScrubEnd(finalAnchor);
    }
  }, [onDragStateChange, onScrubEnd]);

  useEffect(() => {
    return () => {
      onDragStateChange?.(false);
    };
  }, [onDragStateChange]);

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY([-6, 6])
        .failOffsetX([-20, 20])
        .onStart((e) => {
          draggingSV.value = 1;
          visibleSV.value = withTiming(1, { duration: 120 });
          const nextRatio = Math.min(1, Math.max(0, (e.y - THUMB_HEIGHT / 2) / usableHeight));
          dragRatioSV.value = nextRatio;
          runOnJS(handleDragStart)();
          runOnJS(handleScrubRatio)(nextRatio);
        })
        .onUpdate((e) => {
          const nextRatio = Math.min(1, Math.max(0, (e.y - THUMB_HEIGHT / 2) / usableHeight));
          dragRatioSV.value = nextRatio;
          runOnJS(handleScrubRatio)(nextRatio);
        })
        .onFinalize(() => {
          // onFinalize also runs when failOffsetX cancels the gesture before onStart.
          if (!draggingSV.value) return;
          scrollRatioSV.value = dragRatioSV.value;
          draggingSV.value = 0;
          runOnJS(handleDragEnd)();
          visibleSV.value = withTiming(0, { duration: 280 });
        }),
    [usableHeight, draggingSV, dragRatioSV, scrollRatioSV, visibleSV, handleDragStart, handleDragEnd, handleScrubRatio],
  );

  const railAnimStyle = useAnimatedStyle(() => ({
    opacity: draggingSV.value ? 1 : visibleSV.value,
  }));

  const thumbAnimStyle = useAnimatedStyle(() => {
    const ratio = draggingSV.value ? dragRatioSV.value : scrollRatioSV.value;
    const clamped = Math.min(1, Math.max(0, ratio));
    return {
      transform: [{ translateY: clamped * usableHeight }],
    };
  });

  if (anchors.length < 2) return null;

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.overlay,
        { top: trackTop, bottom: trackBottom },
      ]}
    >
      <GestureDetector gesture={panGesture}>
        <Animated.View style={[styles.rail, railAnimStyle]}>
          <Animated.View style={[styles.thumbWrap, thumbAnimStyle]}>
            {isDragging && activeLabel ? (
              <View
                style={[
                  styles.datePill,
                  { backgroundColor: colors.surfaceElevated, borderColor: colors.surfaceBorder },
                  Shadows.card,
                ]}
              >
                <Text style={[styles.datePillText, { color: colors.text }]} numberOfLines={1}>
                  {activeLabel}
                </Text>
              </View>
            ) : null}
            <View
              style={[
                styles.thumb,
                {
                  backgroundColor: isDragging ? colors.primary : colors.surfaceElevated,
                  borderColor: isDragging ? colors.primary : colors.surfaceBorder,
                },
                Shadows.card,
              ]}
            >
              <AppIcon
                androidName="unfold_more"
                iosName="chevron.up.chevron.down"
                color={isDragging ? colors.white : colors.textSecondary}
                size={16}
              />
            </View>
          </Animated.View>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    right: 0,
    width: RAIL_WIDTH + 120,
    alignItems: 'flex-end',
    zIndex: 20,
  },
  rail: {
    width: RAIL_WIDTH,
    height: '100%',
    alignItems: 'center',
  },
  thumbWrap: {
    width: RAIL_WIDTH,
    height: THUMB_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingRight: 2,
  },
  thumb: {
    width: 28,
    height: THUMB_HEIGHT,
    borderTopLeftRadius: Radius.full,
    borderBottomLeftRadius: Radius.full,
    borderTopRightRadius: Radius.sm,
    borderBottomRightRadius: Radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  datePill: {
    position: 'absolute',
    right: 36,
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.full,
    borderWidth: 1,
    minWidth: 88,
    alignItems: 'center',
  },
  datePillText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
});
