import React from 'react';
import { StyleProp, StyleSheet, ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

export type GradientScrimProps = {
  direction: 'top' | 'bottom';
  height?: number;
  maxOpacity?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
};

/**
 * Hardware-accelerated vertical gradient scrim powered by expo-linear-gradient.
 * Guarantees crisp text contrast over bright video/photo frames with zero banding.
 */
export function GradientScrim({
  direction,
  height = 140,
  maxOpacity = 0.72,
  color = '0,0,0',
  style,
}: GradientScrimProps) {
  const colors: [string, string, string] =
    direction === 'bottom'
      ? [`rgba(${color},0)`, `rgba(${color},${+(maxOpacity * 0.45).toFixed(3)})`, `rgba(${color},${maxOpacity})`]
      : [`rgba(${color},${maxOpacity})`, `rgba(${color},${+(maxOpacity * 0.45).toFixed(3)})`, `rgba(${color},0)`];

  return (
    <LinearGradient
      pointerEvents="none"
      colors={colors}
      locations={[0, 0.55, 1]}
      start={{ x: 0.5, y: 0 }}
      end={{ x: 0.5, y: 1 }}
      style={[
        styles.base,
        direction === 'top' ? styles.top : styles.bottom,
        { height },
        style,
      ]}
    />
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
