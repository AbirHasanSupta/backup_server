import React, { useEffect, useRef, useState } from 'react';
import {
  Dimensions,
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Image } from 'expo-image';
import { Colors, AppColors, Radius, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { PostKindBadge } from './PostKindBadge';
import { ReactionEmojiBar } from './ReactionEmojiBar';
import { PostItemsModal } from './PostItemsModal';
import {
  buildPreviewUrl,
  buildShareThumbnailUrl,
  buildThumbnailUrl,
} from '../../../downloader';

const { width: SCREEN_W } = Dimensions.get('window');

function registerDoubleTap(ref: { current: number }): boolean {
  const now = Date.now();
  const isDouble = now - ref.current < 300;
  ref.current = now;
  return isDouble;
}

function formatVideoDuration(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export type FeedCardServerConfig = {
  ip: string;
  port: string;
  key: string;
  deviceId: string;
} | null;

export type FeedCardItem = {
  path: string;
  size: number;
  modified_time: number;
  uploaded_time?: number;
  created_at?: number;
  is_video?: boolean;
  share_id?: number | string;
  source_id?: string;
  caption?: string | null;
  group_caption?: string | null;
  group_id?: string;
  group_items?: FeedCardItem[];
  shared_by?: string;
  shared_by_device_id?: string;
  comment_count?: number;
  is_own_post?: boolean;
  post_kind?: string | null;
  post_title?: string | null;
  reaction_counts?: Record<string, number>;
  user_reactions?: string[];
  uri?: string | null;
  download_uri?: string | null;
  thumb_uri?: string | null;
  duration?: number | null;
  duration_sec?: number | null;
};

export type FeedCardProps<T extends FeedCardItem> = {
  item: T;
  serverConfig: FeedCardServerConfig;
  sourceId: string;
  getFileCategory: (name: string) => 'image' | 'video' | 'audio' | 'other';
  formatDate: (ts: number | undefined) => string;
  onPreview: (file: T, postItems?: T[]) => void;
  onWarmPreview: (file: T) => void;
  onReact: (file: T, emoji: string) => void;
  onOpenComments: (file: T) => void;
  onShowReactors: (file: T) => void;
  onManage: (file: T) => void;
  onHide: (file: T) => void;
  onOpenDeviceProfile: (deviceId: string, deviceName: string) => void;
  onOpenReels: (items: T[]) => void;
  onDownloadPost: (items: T[]) => void;
  colors: AppColors;
};

export function FeedCard<T extends FeedCardItem>({
  item,
  serverConfig,
  sourceId,
  getFileCategory,
  formatDate,
  onPreview,
  onWarmPreview,
  onReact,
  onOpenComments,
  onShowReactors,
  onManage,
  onHide,
  onOpenDeviceProfile,
  onOpenReels,
  onDownloadPost,
  colors,
}: FeedCardProps<T>) {
  const items = (item.group_items && item.group_items.length > 0 ? item.group_items : [item]) as T[];
  const [activeIndex, setActiveIndex] = useState(0);
  const [cardWidth, setCardWidth] = useState(SCREEN_W);
  const [mediaAspectRatio, setMediaAspectRatio] = useState<number | null>(null);
  const effectiveRatio = mediaAspectRatio ?? 1.0;
  const mediaHeight = Math.round(cardWidth / effectiveRatio);
  const commentCount = item.comment_count ?? 0;
  const isOwnPost = Boolean(
    item.is_own_post || (serverConfig?.deviceId && item.shared_by_device_id === serverConfig.deviceId),
  );
  const lastTapRef = useRef(0);
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showHeart, setShowHeart] = useState(false);

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
    };
  }, []);
  const [allItemsVisible, setAllItemsVisible] = useState(false);
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const reducedMotion = useReducedMotion();
  const heartScale = useSharedValue(0);
  const heartAnimStyle = useAnimatedStyle(() => ({
    opacity: heartScale.value,
    transform: [{ scale: heartScale.value }],
  }));
  const sharerDisplayName = item.shared_by || item.shared_by_device_id || '';
  const initial = sharerDisplayName.trim().charAt(0).toUpperCase();
  const videoItems = items.filter((entry) => Boolean(entry.is_video || getFileCategory(entry.path) === 'video'));

  const getThumbnail = (entry: T) => {
    const category = getFileCategory(entry.path);
    const isVideo = entry.is_video ?? category === 'video';
    const effectiveSourceId = entry.source_id ?? item.source_id ?? sourceId;
    const localThumb = entry.thumb_uri || (entry as any).thumbUri || (isVideo ? null : entry.uri);
    if (localThumb) return localThumb;
    if (entry.uri && !isVideo) return entry.uri;
    if (!serverConfig) return entry.uri || '';
    if (entry.share_id != null) return buildShareThumbnailUrl(serverConfig, entry.share_id);
    return isVideo
      ? buildThumbnailUrl(serverConfig, entry.path, 'shared', effectiveSourceId)
      : buildPreviewUrl(serverConfig, entry.path, 'shared', effectiveSourceId);
  };

  const handleImageLoad = (e: any) => {
    const w = e?.source?.width;
    const h = e?.source?.height;
    if (w && h && !mediaAspectRatio) {
      const rawRatio = w / h;
      const clampedRatio = Math.min(Math.max(rawRatio, 0.8), 1.91);
      setMediaAspectRatio(clampedRatio);
    }
  };

  const handleMediaPress = (subItem: T) => {
    const isDoubleTap = registerDoubleTap(lastTapRef);
    if (isDoubleTap) {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      if (!(item.user_reactions || []).includes('❤️')) {
        onReact(item, '❤️');
      }
      setShowHeart(true);
      heartScale.value = 0;
      const hideHeart = () => setShowHeart(false);
      if (reducedMotion) {
        heartScale.value = withSequence(
          withTiming(1, { duration: 120 }),
          withDelay(400, withTiming(0, { duration: 120 }, (finished) => {
            if (finished) runOnJS(hideHeart)();
          })),
        );
      } else {
        heartScale.value = withSequence(
          withSpring(1, { damping: 10, stiffness: 260 }),
          withDelay(450, withTiming(0, { duration: 200 }, (finished) => {
            if (finished) runOnJS(hideHeart)();
          })),
        );
      }
    } else {
      if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = setTimeout(() => {
        singleTapTimerRef.current = null;
        onPreview(subItem, items);
      }, 250);
    }
  };

  return (
    <View
      style={[styles.card, { backgroundColor: colors.surface, borderBottomColor: colors.surfaceBorder }]}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (w > 0 && Math.abs(w - cardWidth) > 1) {
          setCardWidth(w);
        }
      }}
    >
      <View style={styles.cardHeader}>
        <View style={styles.sharerInfo}>
          {!!sharerDisplayName && (
            <TouchableOpacity
              style={styles.sharedByRow}
              onPress={() => item.shared_by_device_id && onOpenDeviceProfile(item.shared_by_device_id, sharerDisplayName)}
              hitSlop={6}
              disabled={!item.shared_by_device_id}
              accessibilityRole="button"
              accessibilityLabel={`View posts from ${sharerDisplayName}`}
            >
              <View style={[styles.avatarCircle, { backgroundColor: colors.primarySoft }]}>
                {initial ? (
                  <Text style={[styles.avatarInitial, { color: colors.primary }]}>{initial}</Text>
                ) : (
                  <AppIcon androidName="person" iosName="person.fill" color={colors.primary} size={14} />
                )}
              </View>
              <View style={styles.sharerTextCol}>
                <Text style={[styles.sharedByText, { color: colors.text }]} numberOfLines={1}>
                  {sharerDisplayName}
                </Text>
                <Text style={[styles.fileDate, { color: colors.textMuted }]} numberOfLines={1}>
                  {formatDate(item.created_at ?? item.modified_time)}
                </Text>
              </View>
            </TouchableOpacity>
          )}
          {!sharerDisplayName && (
            <Text style={[styles.fileDate, { color: colors.textMuted }]}>
              {formatDate(item.created_at ?? item.modified_time)}
            </Text>
          )}
        </View>
        <View style={styles.headerRight}>
          <PostKindBadge item={item} colors={colors} />
          <TouchableOpacity
            onPress={() => (isOwnPost ? onManage(item) : onHide(item))}
            style={styles.menuBtn}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel={isOwnPost ? 'Manage post' : 'Hide post'}
          >
            <AppIcon androidName="more_vert" iosName="ellipsis" color={colors.textSecondary} size={20} />
          </TouchableOpacity>
        </View>
      </View>

      <View style={[styles.mediaContainer, { width: cardWidth, height: mediaHeight }]}>
        <FlatList
          data={items}
          keyExtractor={(it, idx) => (it.share_id != null ? String(it.share_id) : `${it.path}_${idx}`)}
          horizontal
          pagingEnabled
          directionalLockEnabled
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          onScroll={(e) => {
            const x = e.nativeEvent.contentOffset.x;
            const idx = Math.round(x / (cardWidth || 1));
            if (idx !== activeIndex && idx >= 0 && idx < items.length) {
              setActiveIndex(idx);
            }
          }}
          scrollEventThrottle={32}
          renderItem={({ item: subItem, index: slideIndex }) => {
            const category = getFileCategory(subItem.path);
            const isVideo = subItem.is_video ?? category === 'video';
            const thumbUrl = getThumbnail(subItem);

            return (
              <TouchableOpacity
                style={[styles.mediaWrap, { width: cardWidth, height: mediaHeight }]}
                onPress={() => handleMediaPress(subItem)}
                onPressIn={() => onWarmPreview(subItem)}
                activeOpacity={0.9}
                accessibilityRole="button"
                accessibilityLabel={`${isVideo ? 'Video' : 'Photo'} ${slideIndex + 1} of ${items.length}. Tap to open, double-tap to like.`}
              >
                <Image
                  source={{ uri: thumbUrl }}
                  style={styles.mediaImage}
                  contentFit="cover"
                  transition={0}
                  cachePolicy="memory-disk"
                  onLoad={handleImageLoad}
                  onError={() => { if (!mediaAspectRatio) setMediaAspectRatio(1.0); }}
                />
                {isVideo && (
                  <View style={styles.videoBadge}>
                    <AppIcon androidName="play_arrow" iosName="play.fill" color={Colors.onMedia} size={24} />
                  </View>
                )}
                {isVideo && Number(subItem.duration_sec ?? subItem.duration ?? 0) > 0 && (
                  <View style={styles.durationBadge} pointerEvents="none">
                    <Text style={styles.durationBadgeText}>
                      {formatVideoDuration(Number(subItem.duration_sec ?? subItem.duration))}
                    </Text>
                  </View>
                )}
                {showHeart && slideIndex === activeIndex && (
                  <Animated.View
                    pointerEvents="none"
                    style={[styles.heartOverlay, heartAnimStyle]}
                  >
                    <AppIcon androidName="favorite" iosName="heart.fill" color={Colors.heartPink} size={76} />
                  </Animated.View>
                )}
              </TouchableOpacity>
            );
          }}
        />

        {items.length > 1 && (
          <View style={styles.indexBadge}>
            <Text style={styles.indexBadgeText}>
              {activeIndex + 1}/{items.length}
            </Text>
          </View>
        )}

        {items.length > 1 && (
          <View style={styles.dotsOverlay} pointerEvents="none">
            <View style={styles.dotsPill}>
              {items.slice(0, 7).map((_, idx) => {
                const isDotActive = idx === activeIndex || (activeIndex >= 7 && idx === 6);
                return (
                  <View
                    key={idx}
                    style={[
                      styles.dot,
                      isDotActive ? styles.dotActive : styles.dotInactive,
                    ]}
                  />
                );
              })}
            </View>
          </View>
        )}
      </View>

      <PostItemsModal
        visible={allItemsVisible}
        items={items}
        videoItems={videoItems}
        colors={colors}
        getThumbnail={getThumbnail}
        isVideoItem={(entry) => Boolean(entry.is_video || getFileCategory(entry.path) === 'video')}
        onClose={() => setAllItemsVisible(false)}
        onOpenReels={onOpenReels}
        onDownloadPost={onDownloadPost}
        onPreview={onPreview}
      />

      <View style={styles.body}>
        <ReactionEmojiBar
          reactionCounts={item.reaction_counts}
          userReactions={item.user_reactions}
          onReact={(emoji) => onReact(item, emoji)}
          onShowReactors={() => onShowReactors(item)}
          commentCount={commentCount}
          onOpenComments={() => onOpenComments(item)}
          rightSlot={
            items.length > 1 ? (
              <TouchableOpacity
                style={[styles.viewAllChip, { backgroundColor: colors.primarySoft }]}
                onPress={() => setAllItemsVisible(true)}
                accessibilityRole="button"
                accessibilityLabel={`View all ${items.length} post items`}
                activeOpacity={0.75}
              >
                <AppIcon androidName="grid_view" iosName="square.grid.2x2" color={colors.primary} size={13} />
                <Text style={[styles.viewAllChipText, { color: colors.primary }]}>
                  {items.length} items
                </Text>
              </TouchableOpacity>
            ) : null
          }
          colors={colors}
        />

        {!!(item.group_caption || item.caption) && (() => {
          const fullCaption = item.group_caption || item.caption || '';
          const isLongCaption = fullCaption.length > 110 || fullCaption.split('\n').length > 2;
          return (
            <TouchableOpacity
              activeOpacity={isLongCaption ? 0.75 : 1}
              disabled={!isLongCaption}
              onPress={isLongCaption ? () => setCaptionExpanded((v) => !v) : undefined}
              accessibilityRole={isLongCaption ? 'button' : 'text'}
              accessibilityLabel={isLongCaption ? (captionExpanded ? 'Show less caption' : 'Show full caption') : undefined}
            >
              <Text
                style={[styles.caption, { color: colors.text }]}
                numberOfLines={isLongCaption && !captionExpanded ? 2 : undefined}
              >
                {!!item.shared_by && (
                  <Text style={styles.captionAuthor}>
                    {item.shared_by}{' '}
                  </Text>
                )}
                {fullCaption}
              </Text>
              {isLongCaption && (
                <Text style={[styles.captionToggle, { color: colors.textMuted }]}>
                  {captionExpanded ? 'less' : 'more'}
                </Text>
              )}
            </TouchableOpacity>
          );
        })()}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: 'hidden',
    marginBottom: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + 2,
    flexShrink: 1,
    maxWidth: '50%',
  },
  sharerInfo: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  viewAllChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 28,
    paddingHorizontal: 9,
    borderRadius: Radius.full,
  },
  viewAllChipText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  mediaContainer: {
    position: 'relative',
    width: '100%',
    backgroundColor: Colors.mediaBg,
  },
  mediaWrap: {
    backgroundColor: Colors.mediaBg,
    position: 'relative',
  },
  mediaImage: {
    width: '100%',
    height: '100%',
  },
  videoBadge: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    marginTop: -20,
    marginLeft: -20,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  durationBadge: {
    position: 'absolute',
    bottom: Spacing.two,
    right: Spacing.two,
    backgroundColor: 'rgba(0,0,0,0.72)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: Radius.sm,
  },
  durationBadgeText: {
    color: Colors.onMedia,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  heartOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  indexBadge: {
    position: 'absolute',
    top: Spacing.two,
    right: Spacing.two,
    backgroundColor: 'rgba(0,0,0,0.65)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Radius.full,
  },
  indexBadgeText: {
    color: Colors.onMedia,
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  dotsOverlay: {
    position: 'absolute',
    bottom: Spacing.two,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  dotsPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  dot: {
    height: 5,
    borderRadius: 2.5,
  },
  dotActive: {
    width: 14,
    backgroundColor: Colors.onMedia,
  },
  dotInactive: {
    width: 5,
    backgroundColor: 'rgba(255,255,255,0.55)',
  },
  body: {
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.one + 2,
    paddingBottom: Spacing.two + 2,
    gap: Spacing.one,
  },
  avatarCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitial: {
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
  sharerTextCol: {
    flexShrink: 1,
    minWidth: 0,
  },
  sharedByRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    flex: 1,
  },
  sharedByText: {
    fontSize: TextScale.sm,
    fontWeight: '700',
    flexShrink: 1,
  },
  fileDate: {
    fontSize: TextScale.xs,
  },
  menuBtn: {
    padding: 4,
  },
  caption: {
    fontSize: TextScale.sm,
    lineHeight: 19,
  },
  captionAuthor: {
    fontWeight: '700',
  },
  captionToggle: {
    fontSize: TextScale.xs,
    fontWeight: '600',
    marginTop: 1,
  },
});
