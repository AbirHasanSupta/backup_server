import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Animated, { FadeIn, FadeOut, ZoomIn } from 'react-native-reanimated';
import { AppColors, Radius, Shadows, Spacing, TextScale } from '@/constants/theme';
import { FEED_REACTIONS, getOrderedReactionCounts } from '@/constants/reactions';
import { AppIcon } from '@/components/AppIcon';
import { hapticLight, hapticSelection } from '@/utils/haptics';

export type ReactionEmojiBarProps = {
  reactionCounts?: Record<string, number>;
  userReactions?: string[];
  onReact: (emoji: string) => void;
  onShowReactors?: () => void;
  colors: AppColors;
};

/**
 * Canonical 6-reaction feed bar (Like, Heart, Cry, Angry, Wow, Celebrate):
 * - Quick tap any emoji pill directly (zero hidden discovery cost).
 * - Long-press any emoji (or the React tray button) to pop a spring-animated
 *   floating magnifying reaction tray with haptic feedback.
 * - Overlapping mini-emoji summary stack opens ReactorsListSheet.
 */
export function ReactionEmojiBar({
  reactionCounts,
  userReactions,
  onReact,
  onShowReactors,
  colors,
}: ReactionEmojiBarProps) {
  const [trayVisible, setTrayVisible] = useState(false);
  const [hoveredEmoji, setHoveredEmoji] = useState<string | null>(null);
  const orderedTotals = getOrderedReactionCounts(reactionCounts);
  const total = orderedTotals.reduce((a, b) => a + b.count, 0);

  const openTray = () => {
    hapticSelection();
    setHoveredEmoji(null);
    setTrayVisible(true);
  };

  const pickFromTray = (emoji: string) => {
    hapticLight();
    setTrayVisible(false);
    setHoveredEmoji(null);
    onReact(emoji);
  };

  return (
    <View style={styles.wrapper}>
      <View style={styles.bar}>
        {FEED_REACTIONS.map(({ emoji, label }) => {
          const count = reactionCounts?.[emoji] || 0;
          const active = userReactions?.includes(emoji) || false;
          return (
            <TouchableOpacity
              key={emoji}
              onPress={() => {
                hapticLight();
                onReact(emoji);
              }}
              onLongPress={openTray}
              delayLongPress={220}
              style={[
                styles.emojiBtn,
                {
                  backgroundColor: active ? colors.primarySoft : colors.surfaceSoft,
                  borderColor: active ? colors.primary : colors.surfaceBorder,
                },
              ]}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${label} reaction${count > 0 ? `, ${count}` : ''}`}
              accessibilityHint="Tap to react, or hold to open enlarged reaction tray"
            >
              <Text style={styles.emojiText}>{emoji}</Text>
              {count > 0 && (
                <Text
                  style={[
                    styles.countText,
                    { color: active ? colors.primary : colors.textSecondary },
                  ]}
                >
                  {count}
                </Text>
              )}
            </TouchableOpacity>
          );
        })}
        <TouchableOpacity
          onPress={openTray}
          style={[
            styles.trayTrigger,
            { backgroundColor: colors.surfaceSoft, borderColor: colors.surfaceBorder },
          ]}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Open reaction picker"
        >
          <AppIcon androidName="add_reaction" iosName="face.smiling" color={colors.textSecondary} size={15} />
        </TouchableOpacity>
      </View>

      {total > 0 && onShowReactors && (
        <TouchableOpacity
          onPress={onShowReactors}
          hitSlop={8}
          style={styles.summaryRow}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={`View all ${total} reactions`}
        >
          <View style={styles.miniStack}>
            {orderedTotals.slice(0, 4).map(({ emoji }, idx) => (
              <Text
                key={emoji}
                style={[styles.miniEmoji, idx > 0 && { marginLeft: -4 }]}
              >
                {emoji}
              </Text>
            ))}
          </View>
          <Text style={[styles.totalText, { color: colors.textSecondary }]}>
            {total} {total === 1 ? 'reaction' : 'reactions'}
          </Text>
        </TouchableOpacity>
      )}

      <Modal
        visible={trayVisible}
        transparent
        animationType="none"
        statusBarTranslucent
        onRequestClose={() => setTrayVisible(false)}
      >
        <Pressable style={styles.trayBackdrop} onPress={() => setTrayVisible(false)}>
          <Pressable onPress={() => {}}>
          <Animated.View
            entering={ZoomIn.springify().damping(16).stiffness(280)}
            exiting={FadeOut.duration(120)}
            style={[
              styles.floatingTray,
              {
                backgroundColor: colors.surfaceElevated,
                borderColor: colors.surfaceBorder,
              },
            ]}
          >
            {FEED_REACTIONS.map(({ emoji, label }, idx) => {
              const active = userReactions?.includes(emoji) || false;
              const magnified = hoveredEmoji === emoji;
              return (
                <Animated.View
                  key={emoji}
                  entering={FadeIn.delay(idx * 25).duration(120)}
                >
                  <TouchableOpacity
                    onPress={() => pickFromTray(emoji)}
                    onPressIn={() => {
                      hapticSelection();
                      setHoveredEmoji(emoji);
                    }}
                    onPressOut={() => setHoveredEmoji(null)}
                    style={[
                      styles.trayItem,
                      active && { backgroundColor: colors.primarySoft },
                      magnified && styles.trayItemMagnified,
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={`React with ${label}`}
                  >
                    <Text style={[styles.trayEmoji, magnified && styles.trayEmojiMagnified]}>
                      {emoji}
                    </Text>
                    <Text
                      style={[
                        styles.trayLabel,
                        { color: active ? colors.primary : colors.textSecondary },
                      ]}
                      numberOfLines={1}
                    >
                      {label}
                    </Text>
                  </TouchableOpacity>
                </Animated.View>
              );
            })}
          </Animated.View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    gap: Spacing.one + 2,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 5,
  },
  emojiBtn: {
    flex: 1,
    minHeight: 34,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    paddingHorizontal: 3,
    paddingVertical: 5,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  trayTrigger: {
    width: 32,
    height: 34,
    borderRadius: Radius.full,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emojiText: {
    fontSize: 15,
    lineHeight: 18,
    includeFontPadding: false,
  },
  countText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '800',
    includeFontPadding: false,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    alignSelf: 'flex-start',
    paddingVertical: 2,
  },
  miniStack: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  miniEmoji: {
    fontSize: 13,
    lineHeight: 16,
  },
  totalText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  trayBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.32)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.three,
  },
  floatingTray: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    maxWidth: '100%',
    gap: 2,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.two,
    borderRadius: Radius.full,
    borderWidth: 1,
    ...Shadows.card,
  },
  trayItem: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderRadius: Radius.lg,
    minWidth: 44,
    flexShrink: 1,
  },
  trayItemMagnified: {
    transform: [{ translateY: -8 }, { scale: 1.18 }],
  },
  trayEmoji: {
    fontSize: 22,
    lineHeight: 26,
  },
  trayEmojiMagnified: {
    fontSize: 26,
    lineHeight: 30,
  },
  trayLabel: {
    fontSize: 9.5,
    fontWeight: '700',
    marginTop: 2,
  },
});
