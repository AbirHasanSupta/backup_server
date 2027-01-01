import React, { useCallback, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { Colors, Radius, Spacing, TextScale } from '@/constants/theme';
import { hapticLight, hapticSelection } from '@/utils/haptics';

const HANDLE_WIDTH = 18;
const MIN_GAP_SEC = 1.0;

export type VideoTrimScrubberProps = {
  duration: number;
  startSec: number;
  endSec: number;
  currentTimeSec: number;
  onChangeRange: (start: number, end: number) => void;
  onSeek?: (sec: number) => void;
};

function formatTime(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

export function VideoTrimScrubber({
  duration,
  startSec,
  endSec,
  currentTimeSec,
  onChangeRange,
  onSeek,
}: VideoTrimScrubberProps) {
  const [trackWidth, setTrackWidth] = useState(280);
  const safeDuration = Math.max(MIN_GAP_SEC, duration || MIN_GAP_SEC);
  const startBaseRef = useRef(startSec);
  const endBaseRef = useRef(endSec);
  const startSecRef = useRef(startSec);
  const endSecRef = useRef(endSec);
  const safeDurationRef = useRef(safeDuration);
  const trackWidthRef = useRef(trackWidth);
  const onChangeRangeRef = useRef(onChangeRange);
  const onSeekRef = useRef(onSeek);

  startSecRef.current = startSec;
  endSecRef.current = endSec;
  safeDurationRef.current = safeDuration;
  trackWidthRef.current = trackWidth;
  onChangeRangeRef.current = onChangeRange;
  onSeekRef.current = onSeek;

  const updateStart = useCallback((dx: number) => {
    const dur = safeDurationRef.current;
    const width = Math.max(1, trackWidthRef.current);
    const curEnd = endSecRef.current;
    const deltaSec = (dx / width) * dur;
    const raw = Math.max(0, Math.min(startBaseRef.current + deltaSec, curEnd - MIN_GAP_SEC));
    const next = Math.round(raw * 10) / 10;
    onChangeRangeRef.current(next, curEnd);
    onSeekRef.current?.(next);
  }, []);

  const updateEnd = useCallback((dx: number) => {
    const dur = safeDurationRef.current;
    const width = Math.max(1, trackWidthRef.current);
    const curStart = startSecRef.current;
    const deltaSec = (dx / width) * dur;
    const raw = Math.min(dur, Math.max(endBaseRef.current + deltaSec, curStart + MIN_GAP_SEC));
    const next = Math.round(raw * 10) / 10;
    onChangeRangeRef.current(curStart, next);
    onSeekRef.current?.(Math.max(curStart, next - 0.5));
  }, []);

  const captureStartBase = useCallback(() => {
    startBaseRef.current = startSecRef.current;
    hapticLight();
  }, []);

  const captureEndBase = useCallback(() => {
    endBaseRef.current = endSecRef.current;
    hapticLight();
  }, []);

  const leftGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-4, 4])
        .onStart(() => {
          'worklet';
          runOnJS(captureStartBase)();
        })
        .onUpdate((e) => {
          'worklet';
          runOnJS(updateStart)(e.translationX);
        }),
    [captureStartBase, updateStart],
  );

  const rightGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-4, 4])
        .onStart(() => {
          'worklet';
          runOnJS(captureEndBase)();
        })
        .onUpdate((e) => {
          'worklet';
          runOnJS(updateEnd)(e.translationX);
        }),
    [captureEndBase, updateEnd],
  );

  const applyPreset = useCallback(
    (seconds: number | null) => {
      hapticSelection();
      if (seconds == null || seconds >= safeDuration) {
        onChangeRange(0, safeDuration);
        onSeek?.(0);
        return;
      }
      const nextEnd = Math.min(safeDuration, startSec + seconds);
      const nextStart = Math.max(0, nextEnd - seconds);
      onChangeRange(Math.round(nextStart * 10) / 10, Math.round(nextEnd * 10) / 10);
      onSeek?.(nextStart);
    },
    [safeDuration, startSec, onChangeRange, onSeek],
  );

  const leftPct = Math.max(0, Math.min(1, startSec / safeDuration));
  const rightPct = Math.max(leftPct, Math.min(1, endSec / safeDuration));
  const playPct = Math.max(0, Math.min(1, currentTimeSec / safeDuration));
  const clipLen = Math.max(0, endSec - startSec);

  const presets = [
    { label: '15s', sec: 15 },
    { label: '30s', sec: 30 },
    { label: '60s', sec: 60 },
    { label: 'Full', sec: null },
  ].filter((p) => p.sec == null || p.sec < safeDuration);

  return (
    <View style={styles.wrap}>
      <View style={styles.readoutRow}>
        <Text style={styles.readoutRange}>
          {formatTime(startSec)} – {formatTime(endSec)}
        </Text>
        <Text style={styles.readoutLength}>{clipLen.toFixed(1)}s selected</Text>
      </View>

      <View
        style={styles.trackWrap}
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          if (w > 40) setTrackWidth(w);
        }}
      >
        <View style={styles.trackBg} />
        <View
          style={[
            styles.selectedTrack,
            {
              left: `${leftPct * 100}%`,
              right: `${(1 - rightPct) * 100}%`,
            },
          ]}
        />
        <View
          style={[
            styles.playhead,
            { left: `${playPct * 100}%` },
          ]}
        />

        <GestureDetector gesture={leftGesture}>
          <View
            style={[
              styles.handle,
              styles.handleLeft,
              { left: Math.max(0, leftPct * trackWidth - HANDLE_WIDTH / 2) },
            ]}
            accessibilityLabel="Trim start handle"
          >
            <View style={styles.handleBar} />
          </View>
        </GestureDetector>

        <GestureDetector gesture={rightGesture}>
          <View
            style={[
              styles.handle,
              styles.handleRight,
              { left: Math.min(trackWidth - HANDLE_WIDTH, Math.max(0, rightPct * trackWidth - HANDLE_WIDTH / 2)) },
            ]}
            accessibilityLabel="Trim end handle"
          >
            <View style={styles.handleBar} />
          </View>
        </GestureDetector>
      </View>

      {presets.length > 1 && (
        <View style={styles.presetRow}>
          {presets.map((p) => (
            <TouchableOpacity
              key={p.label}
              onPress={() => applyPreset(p.sec)}
              style={styles.presetChip}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={`Trim to ${p.label}`}
            >
              <Text style={styles.presetText}>{p.label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: '100%',
    gap: Spacing.three,
    paddingHorizontal: Spacing.four,
  },
  readoutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  readoutRange: {
    color: Colors.white,
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  readoutLength: {
    color: '#60A5FA',
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  trackWrap: {
    height: 48,
    justifyContent: 'center',
    position: 'relative',
  },
  trackBg: {
    height: 36,
    borderRadius: Radius.md,
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  selectedTrack: {
    position: 'absolute',
    height: 36,
    backgroundColor: 'rgba(37, 99, 235, 0.35)',
    borderTopWidth: 2,
    borderBottomWidth: 2,
    borderColor: '#60A5FA',
  },
  playhead: {
    position: 'absolute',
    top: 4,
    bottom: 4,
    width: 2,
    backgroundColor: Colors.white,
    borderRadius: 1,
  },
  handle: {
    position: 'absolute',
    width: HANDLE_WIDTH,
    height: 44,
    borderRadius: Radius.sm,
    backgroundColor: '#60A5FA',
    alignItems: 'center',
    justifyContent: 'center',
    top: 2,
  },
  handleLeft: {
    borderTopRightRadius: 2,
    borderBottomRightRadius: 2,
  },
  handleRight: {
    borderTopLeftRadius: 2,
    borderBottomLeftRadius: 2,
  },
  handleBar: {
    width: 3,
    height: 18,
    borderRadius: 1.5,
    backgroundColor: Colors.white,
  },
  presetRow: {
    flexDirection: 'row',
    gap: Spacing.two,
    justifyContent: 'center',
  },
  presetChip: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  presetText: {
    color: Colors.white,
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
});
