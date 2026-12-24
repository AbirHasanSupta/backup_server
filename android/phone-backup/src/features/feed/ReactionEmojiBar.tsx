import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { AppColors, Radius, Spacing, TextScale } from '@/constants/theme';
import { FEED_REACTIONS, getOrderedReactionCounts } from '@/constants/reactions';
import { hapticLight } from '@/utils/haptics';

export type ReactionEmojiBarProps = {
  reactionCounts?: Record<string, number>;
  userReactions?: string[];
  onReact: (emoji: string) => void;
  onShowReactors?: () => void;
  colors: AppColors;
};

/**
 * Canonical 6-reaction feed bar (Like, Heart, Cry, Angry, Wow, Celebrate)
 * with overlapping mini-emoji summary stack and full accessibility labels.
 */
export function ReactionEmojiBar({
  reactionCounts,
  userReactions,
  onReact,
  onShowReactors,
  colors,
}: ReactionEmojiBarProps) {
  const orderedTotals = getOrderedReactionCounts(reactionCounts);
  const total = orderedTotals.reduce((a, b) => a + b.count, 0);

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
              onLongPress={total > 0 ? onShowReactors : undefined}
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
    paddingHorizontal: 4,
    paddingVertical: 5,
    borderRadius: Radius.full,
    borderWidth: 1,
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
    alignSelf: 'flex-start',
    gap: 6,
    paddingVertical: 2,
  },
  miniStack: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  miniEmoji: {
    fontSize: 13,
    includeFontPadding: false,
  },
  totalText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    includeFontPadding: false,
  },
});
