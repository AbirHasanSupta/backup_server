import React, { useCallback, useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { AppColors, Colors, Radius, Shadows, Spacing, TextScale } from '@/constants/theme';
import { FEED_REACTIONS, getOrderedReactionCounts } from '@/constants/reactions';
import { AppIcon } from '@/components/AppIcon';
import { hapticLight, hapticSelection } from '@/utils/haptics';

export type ReactionEmojiBarProps = {
  reactionCounts?: Record<string, number>;
  userReactions?: string[];
  onReact: (emoji: string) => void;
  onShowReactors?: () => void;
  commentCount?: number;
  onOpenComments?: () => void;
  rightSlot?: React.ReactNode;
  colors: AppColors;
};

/**
 * Compact, modern single-row social action bar for Feed cards:
 * - Left: primary reaction toggle (shows user's active emoji or heart), comment
 *   action with inline count, and quick reaction tray trigger.
 * - Right: overlapping mini-emoji reactors summary (+ optional trailing slot
 *   such as multi-item "N items" button).
 * - Long-pressing the reaction button or tapping the tray trigger opens the
 *   spring-animated floating 6-emoji picker (Like, Heart, Cry, Angry, Wow, Celebrate).
 */
export function ReactionEmojiBar({
  reactionCounts,
  userReactions,
  onReact,
  onShowReactors,
  commentCount = 0,
  onOpenComments,
  rightSlot,
  colors,
}: ReactionEmojiBarProps) {
  const [trayVisible, setTrayVisible] = useState(false);
  const [hoveredEmoji, setHoveredEmoji] = useState<string | null>(null);
  const trayProgress = useSharedValue(0);
  const orderedTotals = getOrderedReactionCounts(reactionCounts);
  const total = orderedTotals.reduce((a, b) => a + b.count, 0);
  const activeEmoji = userReactions?.[0] ?? null;

  useEffect(() => {
    if (trayVisible) {
      cancelAnimation(trayProgress);
      trayProgress.value = 0.86;
      trayProgress.value = withTiming(1, { duration: 110, easing: Easing.out(Easing.cubic) });
    } else {
      cancelAnimation(trayProgress);
      trayProgress.value = 0;
    }
  }, [trayVisible, trayProgress]);

  const trayAnimStyle = useAnimatedStyle(() => ({
    opacity: trayProgress.value,
    transform: [{ scale: 0.9 + trayProgress.value * 0.1 }],
  }));

  const openTray = useCallback(() => {
    hapticSelection();
    setHoveredEmoji(null);
    setTrayVisible(true);
  }, []);

  const closeTray = useCallback(() => {
    cancelAnimation(trayProgress);
    setHoveredEmoji(null);
    setTrayVisible(false);
  }, [trayProgress]);

  const handlePrimaryReact = () => {
    hapticLight();
    onReact(activeEmoji ?? '❤️');
  };

  const pickFromTray = (emoji: string) => {
    hapticLight();
    closeTray();
    onReact(emoji);
  };

  return (
    <View style={styles.row}>
      <View style={styles.leftCluster}>
        <TouchableOpacity
          onPress={handlePrimaryReact}
          onLongPress={openTray}
          delayLongPress={220}
          style={[
            styles.actionBtn,
            activeEmoji
              ? { backgroundColor: colors.primarySoft }
              : null,
          ]}
          hitSlop={6}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityState={{ selected: Boolean(activeEmoji) }}
          accessibilityLabel={activeEmoji ? `Remove ${activeEmoji} reaction` : 'Like post'}
          accessibilityHint="Tap to react, or hold to choose from all reactions"
        >
          {activeEmoji ? (
            activeEmoji === '❤️' ? (
              <AppIcon androidName="favorite" iosName="heart.fill" color={Colors.heartPink} size={21} />
            ) : (
              <Text style={styles.activeEmoji}>{activeEmoji}</Text>
            )
          ) : (
            <AppIcon androidName="favorite_border" iosName="heart" color={colors.text} size={22} />
          )}
        </TouchableOpacity>

        {onOpenComments && (
          <TouchableOpacity
            onPress={() => {
              hapticLight();
              onOpenComments();
            }}
            style={styles.actionBtn}
            hitSlop={6}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={commentCount > 0 ? `Open ${commentCount} comments` : 'Add a comment'}
          >
            <AppIcon
              androidName="chat_bubble_outline"
              iosName="bubble.left"
              color={colors.text}
              size={20}
            />
            {commentCount > 0 && (
              <Text style={[styles.inlineCount, { color: colors.text }]}>
                {commentCount}
              </Text>
            )}
          </TouchableOpacity>
        )}

        <TouchableOpacity
          onPress={openTray}
          style={styles.actionBtn}
          hitSlop={6}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Open reaction picker"
        >
          <AppIcon
            androidName="add_reaction"
            iosName="face.smiling"
            color={colors.textSecondary}
            size={20}
          />
        </TouchableOpacity>
      </View>

      <View style={styles.rightCluster}>
        {total > 0 && onShowReactors && (
          <TouchableOpacity
            onPress={onShowReactors}
            hitSlop={8}
            style={[
              styles.reactorsPill,
              { backgroundColor: colors.surfaceSoft },
            ]}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={`View all ${total} reactions`}
          >
            <View style={styles.miniStack}>
              {orderedTotals.slice(0, 3).map(({ emoji }, idx) => (
                <Text
                  key={emoji}
                  style={[styles.miniEmoji, idx > 0 && { marginLeft: -5 }]}
                >
                  {emoji}
                </Text>
              ))}
            </View>
            <Text style={[styles.totalText, { color: colors.textSecondary }]}>
              {total}
            </Text>
          </TouchableOpacity>
        )}
        {rightSlot}
      </View>

      {trayVisible && (
        <Modal
          visible
          transparent
          animationType="none"
          statusBarTranslucent
          onRequestClose={closeTray}
        >
          <Pressable style={styles.trayBackdrop} onPress={closeTray}>
            <Pressable onPress={() => {}}>
              <Animated.View
                style={[
                  styles.floatingTray,
                  {
                    backgroundColor: colors.surfaceElevated,
                    borderColor: colors.surfaceBorder,
                  },
                  trayAnimStyle,
                ]}
              >
                {FEED_REACTIONS.map(({ emoji, label }) => {
                  const active = userReactions?.includes(emoji) || false;
                  const magnified = hoveredEmoji === emoji;
                  return (
                    <TouchableOpacity
                      key={emoji}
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
                  );
                })}
              </Animated.View>
            </Pressable>
          </Pressable>
        </Modal>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 34,
    gap: Spacing.two,
  },
  leftCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  rightCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + 2,
    flexShrink: 1,
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minWidth: 34,
    height: 32,
    paddingHorizontal: 6,
    borderRadius: Radius.full,
  },
  activeEmoji: {
    fontSize: 18,
    lineHeight: 22,
    includeFontPadding: false,
  },
  inlineCount: {
    fontSize: TextScale.xs + 1,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  reactorsPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 28,
    paddingHorizontal: 9,
    borderRadius: Radius.full,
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
    fontVariant: ['tabular-nums'],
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
