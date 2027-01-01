import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Colors, Radius } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useActivityInboxSheet } from '@/components/ActivityInboxSheet';

export type ActivityBellButtonProps = {
  size?: number;
};

export function ActivityBellButton({ size = 20 }: ActivityBellButtonProps) {
  const { colors } = useAppTheme();
  const { openInbox, unreadCount } = useActivityInboxSheet();
  const badgeText = unreadCount > 9 ? '9+' : String(unreadCount);

  return (
    <TouchableOpacity
      onPress={openInbox}
      activeOpacity={0.75}
      hitSlop={6}
      style={[
        styles.btn,
        {
          backgroundColor: colors.surfaceSoft,
          borderColor: colors.surfaceBorder,
        },
      ]}
      accessibilityRole="button"
      accessibilityLabel={
        unreadCount > 0 ? `Open activity inbox, ${unreadCount} unread` : 'Open activity inbox'
      }
    >
      <AppIcon
        androidName={unreadCount > 0 ? 'notifications_active' : 'notifications_none'}
        iosName={unreadCount > 0 ? 'bell.badge.fill' : 'bell'}
        color={unreadCount > 0 ? colors.primary : colors.text}
        size={size}
      />
      {unreadCount > 0 && (
        <View style={[styles.badge, { backgroundColor: colors.error, borderColor: colors.bg }]}>
          <Text style={styles.badgeText}>{badgeText}</Text>
        </View>
      )}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  btn: {
    width: 36,
    height: 36,
    borderRadius: Radius.full,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  badge: {
    position: 'absolute',
    top: -4,
    right: -5,
    minWidth: 17,
    height: 17,
    borderRadius: 9,
    paddingHorizontal: 3,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: Colors.white,
    fontSize: 9,
    fontWeight: '900',
    lineHeight: 11,
  },
});
