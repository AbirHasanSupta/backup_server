import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Dimensions,
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { AppBottomSheet } from '@/components/ui/AppBottomSheet';
import { getReactionMeta, sortReactionEmojis } from '@/constants/reactions';
import { AppColors, Radius, Spacing, TextScale } from '@/constants/theme';
import { formatRelativeOrLocal } from '@/utils/dateFormat';
import { getMediaReactions } from '../../downloader';

const { height: SCREEN_H } = Dimensions.get('window');

type Reactor = {
  id: number | string;
  media_id: number | string;
  source_id: string;
  emoji: string;
  created_at: number;
  display_name: string;
  is_own: boolean;
};

export function ReactorsListSheet({
  visible,
  mediaId,
  colors,
  onClose,
  scope = 'post',
}: {
  visible: boolean;
  mediaId?: number | string | null;
  colors: AppColors;
  onClose: () => void;
  scope?: string;
}) {
  const [loading, setLoading] = useState(false);
  const [reactions, setReactions] = useState<Reactor[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [filter, setFilter] = useState<string>('all');

  useEffect(() => {
    if (!visible || mediaId == null) return;
    let active = true;
    setLoading(true);
    setFilter('all');
    setReactions([]);
    setCounts({});

    getMediaReactions(mediaId, scope)
      .then((res) => {
        if (!active) return;
        setReactions(Array.isArray(res?.reactions) ? res.reactions : []);
        setCounts(res?.counts && typeof res.counts === 'object' ? res.counts : {});
      })
      .catch(() => {
        if (active) {
          setReactions([]);
          setCounts({});
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [visible, mediaId, scope]);

  // Sort tabs strictly in canonical feed reaction order
  const emojiTabs = useMemo(
    () => sortReactionEmojis(Object.keys(counts).filter((e) => (counts[e] || 0) > 0)),
    [counts],
  );
  const total = useMemo(() => Object.values(counts).reduce((a, b) => a + b, 0), [counts]);
  const filtered = filter === 'all' ? reactions : reactions.filter((r) => r.emoji === filter);

  return (
    <AppBottomSheet
      visible={visible}
      onClose={onClose}
      title={`${total} ${total === 1 ? 'Reaction' : 'Reactions'}`}
      maxHeightRatio={0.72}
    >
      {emojiTabs.length > 1 && (
        <FlatList
          data={['all', ...emojiTabs]}
          horizontal
          showsHorizontalScrollIndicator={false}
          keyExtractor={(e) => e}
          contentContainerStyle={styles.tabRow}
          renderItem={({ item: e }) => {
            const active = filter === e;
            const meta = e === 'all' ? undefined : getReactionMeta(e);
            const label = e === 'all' ? `All reactions, ${total}` : `${meta?.label ?? e}, ${counts[e]}`;
            return (
              <TouchableOpacity
                onPress={() => setFilter(e)}
                style={[
                  styles.tab,
                  {
                    borderColor: active ? colors.primary : colors.surfaceBorder,
                    backgroundColor: active ? colors.primarySoft : colors.surfaceSoft,
                  },
                ]}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={label}
              >
                <Text style={[styles.tabText, { color: active ? colors.primary : colors.textSecondary }]}>
                  {e === 'all' ? `All ${total}` : `${e} ${counts[e]}`}
                </Text>
              </TouchableOpacity>
            );
          }}
        />
      )}

      {loading ? (
        <View style={styles.centerPad}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : filtered.length === 0 ? (
        <View style={styles.centerPad}>
          <Text style={[styles.emptyText, { color: colors.textMuted }]}>No reactions yet.</Text>
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(r) => String(r.id)}
          style={styles.list}
          contentContainerStyle={styles.listContent}
          renderItem={({ item: r }) => {
            const name = r.display_name || r.source_id || 'Member';
            const initial = name.trim().charAt(0).toUpperCase() || '?';
            return (
              <View style={styles.row}>
                <View style={[styles.avatar, { backgroundColor: r.is_own ? colors.primarySoft : colors.surfaceSoft }]}>
                  <Text style={[styles.avatarText, { color: r.is_own ? colors.primary : colors.textSecondary }]}>
                    {initial}
                  </Text>
                  <Text style={styles.emojiBadge}>{r.emoji}</Text>
                </View>
                <View style={styles.rowInfo}>
                  <Text style={[styles.rowName, { color: colors.text }]} numberOfLines={1}>
                    {name}{r.is_own ? ' (You)' : ''}
                  </Text>
                  <Text style={[styles.rowTime, { color: colors.textMuted }]}>
                    {formatRelativeOrLocal(r.created_at)}
                  </Text>
                </View>
              </View>
            );
          }}
        />
      )}
    </AppBottomSheet>
  );
}

const styles = StyleSheet.create({
  tabRow: {
    gap: Spacing.two,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
  },
  tab: {
    minHeight: 36,
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.full,
    borderWidth: 1.5,
    justifyContent: 'center',
  },
  tabText: {
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  centerPad: {
    paddingVertical: Spacing.six,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: TextScale.sm,
    textAlign: 'center',
  },
  list: {
    maxHeight: SCREEN_H * 0.5,
  },
  listContent: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.three,
    gap: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  avatarText: {
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
  emojiBadge: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    fontSize: 13,
  },
  rowInfo: {
    flex: 1,
  },
  rowName: {
    fontSize: TextScale.base,
    fontWeight: '700',
  },
  rowTime: {
    fontSize: TextScale.xs,
    marginTop: 1,
  },
});
