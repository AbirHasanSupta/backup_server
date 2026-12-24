import React from 'react';
import { StyleProp, StyleSheet, TouchableOpacity, View, ViewStyle } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { Radius } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';
import { hapticLight } from '@/utils/haptics';

export type IconButtonProps = {
  icon: string;
  iosIcon?: string;
  onPress: () => void;
  size?: number;
  iconSize?: number;
  color?: string;
  backgroundColor?: string;
  disabled?: boolean;
  showBadgeDot?: boolean;
  badgeColor?: string;
  accessibilityLabel: string;
  style?: StyleProp<ViewStyle>;
};

export function IconButton({
  icon,
  iosIcon,
  onPress,
  size = 40,
  iconSize = 20,
  color,
  backgroundColor,
  disabled = false,
  showBadgeDot = false,
  badgeColor,
  accessibilityLabel,
  style,
}: IconButtonProps) {
  const { colors } = useAppTheme();
  const hitPad = size < 48 ? Math.ceil((48 - size) / 2) : 0;

  return (
    <TouchableOpacity
      onPress={() => {
        hapticLight();
        onPress();
      }}
      disabled={disabled}
      hitSlop={hitPad}
      activeOpacity={0.75}
      style={[
        styles.base,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: backgroundColor ?? colors.surfaceSoft,
          opacity: disabled ? 0.45 : 1,
        },
        style,
      ]}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      accessibilityLabel={accessibilityLabel}
    >
      <AppIcon androidName={icon} iosName={iosIcon} color={color ?? colors.text} size={iconSize} />
      {showBadgeDot ? (
        <View
          style={[
            styles.dot,
            { backgroundColor: badgeColor ?? colors.primary, borderColor: colors.bg },
          ]}
        />
      ) : null}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  dot: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 9,
    height: 9,
    borderRadius: Radius.full,
    borderWidth: 1.5,
  },
});
