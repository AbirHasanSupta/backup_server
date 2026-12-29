import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { Colors, Radius, Spacing, TextScale } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';

export type EmptyStateProps = {
  icon: string;
  iosIcon?: string;
  title: string;
  subtitle?: string;
  actionLabel?: string;
  actionIcon?: string;
  actionIosIcon?: string;
  onAction?: () => void;
  tone?: 'primary' | 'success' | 'error' | 'muted';
  darkSurface?: boolean;
};

export function EmptyState({
  icon,
  iosIcon,
  title,
  subtitle,
  actionLabel,
  actionIcon,
  actionIosIcon,
  onAction,
  tone = 'primary',
  darkSurface = false,
}: EmptyStateProps) {
  const { colors } = useAppTheme();

  const accent =
    tone === 'success'
      ? colors.success
      : tone === 'error'
        ? colors.error
        : tone === 'muted'
          ? (darkSurface ? 'rgba(255,255,255,0.65)' : colors.textMuted)
          : colors.primary;

  const badgeBg = darkSurface
    ? 'rgba(255,255,255,0.12)'
    : tone === 'success'
      ? colors.successSoft
      : tone === 'error'
        ? colors.errorSoft
        : tone === 'muted'
          ? colors.surfaceSoft
          : colors.primarySoft;

  return (
    <View style={styles.root}>
      <View style={[styles.iconWrap, { backgroundColor: badgeBg }]}>
        <AppIcon androidName={icon} iosName={iosIcon} color={accent} size={34} />
      </View>
      <Text style={[styles.title, { color: darkSurface ? Colors.white : colors.text }]}>
        {title}
      </Text>
      {subtitle ? (
        <Text
          style={[
            styles.subtitle,
            { color: darkSurface ? 'rgba(255,255,255,0.7)' : colors.textSecondary },
          ]}
        >
          {subtitle}
        </Text>
      ) : null}
      {actionLabel && onAction ? (
        <TouchableOpacity
          onPress={onAction}
          style={[
            styles.cta,
            {
              backgroundColor: darkSurface ? 'rgba(255,255,255,0.18)' : colors.primary,
              borderColor: darkSurface ? 'rgba(255,255,255,0.3)' : 'transparent',
              borderWidth: darkSurface ? 1 : 0,
            },
          ]}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
        >
          {actionIcon ? (
            <AppIcon androidName={actionIcon} iosName={actionIosIcon} color={Colors.white} size={17} />
          ) : null}
          <Text style={styles.ctaText}>{actionLabel}</Text>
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
    paddingHorizontal: Spacing.six,
    paddingVertical: Spacing.seven,
    gap: Spacing.two + 2,
  },
  iconWrap: {
    width: 74,
    height: 74,
    borderRadius: 37,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.one,
  },
  title: {
    fontSize: TextScale.lg,
    fontWeight: '800',
    textAlign: 'center',
  },
  subtitle: {
    fontSize: TextScale.sm,
    fontWeight: '500',
    textAlign: 'center',
    lineHeight: 20,
    maxWidth: 300,
  },
  cta: {
    marginTop: Spacing.two,
    minHeight: 46,
    paddingHorizontal: Spacing.five,
    borderRadius: Radius.full,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
  },
  ctaText: {
    color: Colors.white,
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
});
