import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { Colors, Radius, Spacing, TextScale, TouchTarget } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';

export type ErrorStateProps = {
  title?: string;
  message: string;
  retryLabel?: string;
  onRetry?: () => void;
  icon?: string;
  iosIcon?: string;
  darkSurface?: boolean;
};

export function ErrorState({
  title = 'Something went wrong',
  message,
  retryLabel = 'Try Again',
  onRetry,
  icon = 'cloud_off',
  iosIcon = 'wifi.slash',
  darkSurface = false,
}: ErrorStateProps) {
  const { colors } = useAppTheme();

  return (
    <View style={styles.root}>
      <View
        style={[
          styles.iconWrap,
          { backgroundColor: darkSurface ? 'rgba(248,113,113,0.18)' : colors.errorSoft },
        ]}
      >
        <AppIcon androidName={icon} iosName={iosIcon} color={colors.error} size={34} />
      </View>
      <Text style={[styles.title, { color: darkSurface ? Colors.white : colors.text }]}>{title}</Text>
      <Text
        style={[
          styles.message,
          { color: darkSurface ? 'rgba(255,255,255,0.72)' : colors.textSecondary },
        ]}
      >
        {message}
      </Text>
      {onRetry ? (
        <TouchableOpacity
          onPress={onRetry}
          activeOpacity={0.85}
          style={[styles.retryBtn, { backgroundColor: colors.primary }]}
          accessibilityRole="button"
          accessibilityLabel={retryLabel}
        >
          <AppIcon androidName="refresh" iosName="arrow.clockwise" color={colors.white} size={17} />
          <Text style={[styles.retryText, { color: colors.white }]}>{retryLabel}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.seven,
    paddingVertical: Spacing.eight,
    gap: Spacing.three,
  },
  iconWrap: {
    width: 72,
    height: 72,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.one,
  },
  title: {
    fontSize: TextScale.lg,
    fontWeight: '800',
    textAlign: 'center',
  },
  message: {
    fontSize: TextScale.sm,
    lineHeight: 20,
    textAlign: 'center',
    fontWeight: '500',
    maxWidth: 300,
  },
  retryBtn: {
    marginTop: Spacing.two,
    minHeight: TouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.five,
    borderRadius: Radius.full,
  },
  retryText: {
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
});
