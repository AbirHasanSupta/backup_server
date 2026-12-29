import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { AppColors, Radius, TextScale } from '@/constants/theme';

export type PostKindBadgeItem = {
  post_kind?: string | null;
  post_title?: string | null;
  reaction_counts?: Record<string, number>;
};

type PostKindBadgeDef = {
  androidIcon: string;
  iosIcon: string;
  label: string;
  tintKey: keyof Pick<
    AppColors,
    'accentPurple' | 'accentAmber' | 'accentPink' | 'accentEmerald' | 'primary' | 'info' | 'error'
  >;
  bgAlpha: string;
};

const POST_KIND_BADGES: Record<string, PostKindBadgeDef> = {
  memory: {
    androidIcon: 'calendar_today',
    iosIcon: 'calendar',
    label: 'Memory',
    tintKey: 'accentPurple',
    bgAlpha: '26',
  },
  flashback: {
    androidIcon: 'bolt',
    iosIcon: 'bolt.fill',
    label: 'Flashback',
    tintKey: 'accentAmber',
    bgAlpha: '26',
  },
  rewind: {
    androidIcon: 'movie',
    iosIcon: 'film',
    label: 'Rewind Reel',
    tintKey: 'accentPink',
    bgAlpha: '26',
  },
  roulette: {
    androidIcon: 'casino',
    iosIcon: 'dice.fill',
    label: 'Roulette',
    tintKey: 'primary',
    bgAlpha: '26',
  },
  quiz: {
    androidIcon: 'psychology',
    iosIcon: 'brain.head.profile',
    label: 'Guess the Year',
    tintKey: 'accentPurple',
    bgAlpha: '26',
  },
  trip: {
    androidIcon: 'explore',
    iosIcon: 'safari.fill',
    label: 'Trip',
    tintKey: 'accentEmerald',
    bgAlpha: '26',
  },
  place: {
    androidIcon: 'location_on',
    iosIcon: 'mappin.and.ellipse',
    label: 'Place',
    tintKey: 'info',
    bgAlpha: '26',
  },
};

const TRENDING_BADGE: PostKindBadgeDef = {
  androidIcon: 'local_fire_department',
  iosIcon: 'flame.fill',
  label: 'Trending',
  tintKey: 'error',
  bgAlpha: '26',
};

export function PostKindBadge({
  item,
  colors,
}: {
  item: PostKindBadgeItem;
  colors: AppColors;
}) {
  const totalReactions = Object.values(item.reaction_counts || {}).reduce((a, b) => a + b, 0);
  const trending = totalReactions >= 5;
  const kind = item.post_kind;

  let def: PostKindBadgeDef | null = null;
  let text = '';

  if (!kind) {
    if (!trending) return null;
    def = TRENDING_BADGE;
    text = TRENDING_BADGE.label;
  } else {
    const base = POST_KIND_BADGES[kind];
    if (!base) return null;
    const title = (item.post_title || '').trim();
    def = trending
      ? { ...base, androidIcon: TRENDING_BADGE.androidIcon, iosIcon: TRENDING_BADGE.iosIcon }
      : base;
    text = title ? `${base.label} · ${title}` : base.label;
  }

  const fg = colors[def.tintKey];
  const bg = `${fg}${def.bgAlpha}`;

  return (
    <View
      style={[styles.badge, { backgroundColor: bg }]}
      accessible
      accessibilityLabel={text}
    >
      <AppIcon androidName={def.androidIcon} iosName={def.iosIcon} color={fg} size={13} />
      <Text style={[styles.text, { color: fg }]} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    flexShrink: 1,
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.full,
  },
  text: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    lineHeight: TextScale.sm,
    includeFontPadding: false,
    flexShrink: 1,
  },
});
