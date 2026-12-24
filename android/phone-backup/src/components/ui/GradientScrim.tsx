import React from 'react';
import { StyleProp, StyleSheet, View, ViewStyle } from 'react-native';

export type GradientScrimProps = {
  direction: 'top' | 'bottom';
  height?: number;
  maxOpacity?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
};

const STOPS = [0, 0.08, 0.18, 0.3, 0.44, 0.58, 0.72, 0.85, 0.94, 1];

/**
 * Pure-RN smooth vertical scrim (no native gradient dependency required).
 * Renders stacked translucent bands with an eased opacity curve for crisp,
 * banding-free readability over bright video and photo frames.
 */
export function GradientScrim({
  direction,
  height = 140,
  maxOpacity = 0.72,
  color = '0,0,0',
  style,
}: GradientScrimProps) {
  const bands = direction === 'bottom' ? STOPS : [...STOPS].reverse();
  return (
    <View
      pointerEvents="none"
      style={[
        styles.base,
        direction === 'top' ? styles.top : styles.bottom,
        { height },
        style,
      ]}
    >
      {bands.map((stop, idx) => {
        // Quadratic ease-in gives natural feathered falloff without hard edge
        const alpha = +(stop * stop * maxOpacity).toFixed(3);
        return (
          <View
            key={idx}
            style={{ flex: 1, backgroundColor: `rgba(${color},${alpha})` }}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  top: { top: 0 },
  bottom: { bottom: 0 },
});
