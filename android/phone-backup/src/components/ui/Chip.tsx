import React from 'react';
import { StyleProp, StyleSheet, Text, TouchableOpacity, ViewStyle } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { Radius, Spacing, TextScale } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';
import { hapticSelection } from '@/utils/haptics';

export type ChipProps = {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  icon?: string;
  iosIcon?: string;
  tint?: string;
  count?: number;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
};

export function Chip({
  label,
  selected = false,
  onPress,
  icon,
  iosIcon,
  tint,
  count,
  disabled = false,
  style,
  accessibilityLabel,
}: ChipProps) {
  const { colors } = useAppTheme();
  const accent = tint ?? colors.primary;
  const fg = selected ? accent : colors.textSecondary;
  const bg = selected ? `${accent}20` : colors.surface;
  const borderColor = selected ? accent : colors.surfaceBorder;

  return (
    <TouchableOpacity
      onPress={
        onPress
          ? () => {
              hapticSelection();
              onPress();
            }
          : undefined
      }
      disabled={!onPress || disabled}
      activeOpacity={0.78}
      style={[
        styles.base,
        { backgroundColor: bg, borderColor, opacity: disabled ? 0.45 : 1 },
        style,
      ]}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      accessibilityLabel={
        accessibilityLabel ?? (count !== undefined ? `${label}, ${count}` : label)
      }
    >
      {icon ? <AppIcon androidName={icon} iosName={iosIcon} color={fg} size={14} /> : null}
      <Text style={[styles.label, { color: fg }]} numberOfLines={1}>
        {count !== undefined ? `${label} (${count})` : label}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: Spacing.three,
    paddingVertical: 7,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  label: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
});
