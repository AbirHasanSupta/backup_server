import React from 'react';
import { ActivityIndicator, StyleProp, StyleSheet, Text, TouchableOpacity, ViewStyle } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { Radius, Spacing, TextScale, TouchTarget } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';
import { hapticLight } from '@/utils/haptics';

export type AppButtonVariant = 'primary' | 'secondary' | 'outline' | 'danger' | 'ghost';

export type AppButtonProps = {
  label: string;
  onPress: () => void;
  variant?: AppButtonVariant;
  icon?: string;
  iosIcon?: string;
  loading?: boolean;
  disabled?: boolean;
  haptic?: boolean;
  fullWidth?: boolean;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
};

export function AppButton({
  label,
  onPress,
  variant = 'primary',
  icon,
  iosIcon,
  loading = false,
  disabled = false,
  haptic = true,
  fullWidth = false,
  compact = false,
  style,
  accessibilityLabel,
}: AppButtonProps) {
  const { colors } = useAppTheme();
  const isDisabled = disabled || loading;

  const bg =
    variant === 'primary'
      ? colors.primary
      : variant === 'secondary'
        ? colors.primarySoft
        : variant === 'danger'
          ? colors.error
          : 'transparent';

  const borderColor =
    variant === 'outline'
      ? colors.surfaceBorder
      : variant === 'secondary'
        ? colors.primarySoft
        : 'transparent';

  const fg =
    variant === 'primary' || variant === 'danger'
      ? colors.white
      : variant === 'secondary'
        ? colors.primary
        : colors.text;

  return (
    <TouchableOpacity
      onPress={() => {
        if (haptic) hapticLight();
        onPress();
      }}
      disabled={isDisabled}
      activeOpacity={0.8}
      style={[
        styles.base,
        compact ? styles.compact : styles.regular,
        fullWidth && styles.fullWidth,
        {
          backgroundColor: bg,
          borderColor,
          borderWidth: variant === 'outline' ? 1 : 0,
          opacity: isDisabled ? 0.5 : 1,
        },
        style,
      ]}
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      accessibilityLabel={accessibilityLabel ?? label}
    >
      {loading ? (
        <ActivityIndicator size="small" color={fg} />
      ) : (
        <>
          {icon ? (
            <AppIcon androidName={icon} iosName={iosIcon} color={fg} size={compact ? 16 : 18} />
          ) : null}
          <Text style={[styles.label, compact && styles.compactLabel, { color: fg }]} numberOfLines={1}>
            {label}
          </Text>
        </>
      )}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
    borderRadius: Radius.full,
  },
  regular: {
    minHeight: TouchTarget,
    paddingHorizontal: Spacing.five,
  },
  compact: {
    minHeight: 38,
    paddingHorizontal: Spacing.three + 2,
  },
  fullWidth: {
    width: '100%',
  },
  label: {
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
  compactLabel: {
    fontSize: TextScale.xs,
  },
});
