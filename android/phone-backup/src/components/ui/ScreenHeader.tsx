import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { AppIcon } from '@/components/AppIcon';
import { Spacing, TextScale } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';

export type ScreenHeaderProps = {
  title: string;
  subtitle?: string;
  kicker?: string;
  fallbackRoute?: string;
  onBack?: () => void;
  right?: React.ReactNode;
  showBack?: boolean;
};

export function ScreenHeader({
  title,
  subtitle,
  kicker,
  fallbackRoute = '/',
  onBack,
  right,
  showBack = true,
}: ScreenHeaderProps) {
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const handleBack = () => {
    if (onBack) {
      onBack();
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace(fallbackRoute as any);
  };

  return (
    <View
      style={[
        styles.root,
        {
          paddingTop: insets.top + Spacing.three,
          backgroundColor: colors.bg,
          borderBottomColor: colors.surfaceBorder,
        },
      ]}
    >
      {showBack ? (
        <TouchableOpacity
          onPress={handleBack}
          hitSlop={6}
          style={[styles.backBtn, { backgroundColor: colors.surfaceSoft }]}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} />
        </TouchableOpacity>
      ) : null}
      <View style={styles.titleWrap}>
        {kicker ? (
          <Text style={[styles.kicker, { color: colors.primary }]} numberOfLines={1}>
            {kicker}
          </Text>
        ) : null}
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={[styles.subtitle, { color: colors.textSecondary }]} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right ? <View style={styles.right}>{right}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleWrap: {
    flex: 1,
    minWidth: 0,
  },
  kicker: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  title: {
    fontSize: TextScale.lg,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: TextScale.xs,
    fontWeight: '500',
    marginTop: 1,
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
});
