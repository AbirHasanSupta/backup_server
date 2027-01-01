import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppColors, Colors, Radius, Shadows, Spacing, TextScale } from '@/constants/theme';
import { FEED_REACTIONS, getOrderedReactionCounts } from '@/constants/reactions';
import { AppIcon } from '@/components/AppIcon';
import { hapticLight, hapticSelection } from '@/utils/haptics';

type AnchorRect = { x: number; y: number; width: number; height: number };

const ESTIMATED_TRAY_H = 66;
const TRAY_GAP = 8;
const TRAY_EDGE_PAD = Spacing.three;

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
 * - Long-pressing the reaction button or tapping the tray trigger opens a
 *   floating 6-emoji picker anchored directly above (or below, if near the
 *   top edge) the reaction icon — Facebook style.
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
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const leftClusterRef = useRef<View>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [trayVisible, setTrayVisible] = useState(false);
  const [anchorRect, setAnchorRect] = useState<AnchorRect | null>(null);
  const [traySize, setTraySize] = useState<{ width: number; height: number }>({
    width: Math.min(winW - TRAY_EDGE_PAD * 2, 320),
    height: ESTIMATED_TRAY_H,
  });
  const [hoveredEmoji, setHoveredEmoji] = useState<string | null>(null);
  const trayProgress = useSharedValue(0);
  const orderedTotals = getOrderedReactionCounts(reactionCounts);
  const total = orderedTotals.reduce((a, b) => a + b.count, 0);
  const activeEmoji = userReactions?.[0] ?? null;

  useEffect(() => {
    if (trayVisible) {
      cancelAnimation(trayProgress);
      trayProgress.value = 0.01;
      trayProgress.value = withTiming(1, { duration: 120, easing: Easing.out(Easing.cubic) });
    } else {
      cancelAnimation(trayProgress);
      trayProgress.value = 0;
    }
  }, [trayVisible, trayProgress]);

  const openTray = useCallback(() => {
    hapticSelection();
    setHoveredEmoji(null);
    const node = leftClusterRef.current;
    if (node && typeof node.measureInWindow === 'function') {
      node.measureInWindow((x, y, width, height) => {
        if (!mountedRef.current) return;
        if (Number.isFinite(x) && Number.isFinite(y) && height > 0) {
          setAnchorRect({ x, y, width, height });
        } else {
          setAnchorRect(null);
        }
        setTrayVisible(true);
      });
    } else {
      setAnchorRect(null);
      setTrayVisible(true);
    }
  }, []);

  const closeTray = useCallback(() => {
    cancelAnimation(trayProgress);
    setHoveredEmoji(null);
    setTrayVisible(false);
  }, [trayProgress]);

  // Compute anchored position: prefer directly above the react icon cluster;
  // flip directly below only when there isn't enough room above (top edge).
  const minTop = insets.top + Spacing.two;
  const maxBottom = winH - insets.bottom - Spacing.three;
  const trayW = Math.min(traySize.width || 320, winW - TRAY_EDGE_PAD * 2);
  const trayH = traySize.height || ESTIMATED_TRAY_H;
  const spaceAbove = anchorRect ? anchorRect.y - TRAY_GAP - minTop : -1;
  const placeBelow = anchorRect ? spaceAbove < trayH : false;

  const computedTop = anchorRect
    ? placeBelow
      ? Math.min(maxBottom - trayH, Math.max(minTop, anchorRect.y + anchorRect.height + TRAY_GAP))
      : Math.max(minTop, anchorRect.y - trayH - TRAY_GAP)
    : Math.max(minTop, (winH - trayH) / 2);

  const computedLeft = anchorRect
    ? Math.max(TRAY_EDGE_PAD, Math.min(anchorRect.x, winW - trayW - TRAY_EDGE_PAD))
    : Math.max(TRAY_EDGE_PAD, (winW - trayW) / 2);

  const trayAnimStyle = useAnimatedStyle(() => {
    const slideOffset = placeBelow ? -6 : 6;
    return {
      opacity: trayProgress.value,
      transform: [
        { translateY: (1 - trayProgress.value) * slideOffset },
        { scale: 0.9 + trayProgress.value * 0.1 },
      ],
    };
  });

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
      <View ref={leftClusterRef} collapsable={false} style={styles.leftCluster}>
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
            <Pressable
              onPress={() => {}}
              onLayout={(e) => {
                const { width, height } = e.nativeEvent.layout;
                if (
                  width > 0 &&
                  height > 0 &&
                  (Math.abs(width - traySize.width) > 2 || Math.abs(height - traySize.height) > 2)
                ) {
                  setTraySize({ width, height });
                }
              }}
              style={[
                styles.trayAnchorWrap,
                {
                  top: computedTop,
                  left: computedLeft,
                  maxWidth: winW - TRAY_EDGE_PAD * 2,
                },
              ]}
            >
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
    backgroundColor: 'rgba(0,0,0,0.14)',
  },
  trayAnchorWrap: {
    position: 'absolute',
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
