import React from 'react';
import { StyleProp, StyleSheet, Text, View, ViewStyle } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { useAppTheme } from '@/hooks/use-app-theme';

export type AvatarProps = {
  name?: string | null;
  size?: number;
  active?: boolean;
  tint?: string;
  backgroundColor?: string;
  style?: StyleProp<ViewStyle>;
};

export function Avatar({
  name,
  size = 36,
  active = false,
  tint,
  backgroundColor,
  style,
}: AvatarProps) {
  const { colors } = useAppTheme();
  const initial = (name || '').trim().charAt(0).toUpperCase();
  const bg = backgroundColor ?? (active ? colors.primary : colors.primarySoft);
  const fg = tint ?? (active ? colors.white : colors.primary);

  return (
    <View
      style={[
        styles.base,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: bg,
        },
        style,
      ]}
    >
      {initial ? (
        <Text style={[styles.initial, { color: fg, fontSize: Math.round(size * 0.42) }]}>
          {initial}
        </Text>
      ) : (
        <AppIcon androidName="person" iosName="person.fill" color={fg} size={Math.round(size * 0.5)} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  initial: {
    fontWeight: '800',
  },
});
