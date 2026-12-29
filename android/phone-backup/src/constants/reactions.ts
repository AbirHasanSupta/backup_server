import { Colors } from '@/constants/theme';
export type FeedReactionDef = {
  key: 'like' | 'heart' | 'cry' | 'angry' | 'wow' | 'celebrate';
  emoji: string;
  label: string;
  color: string;
};

/**
 * Canonical feed reaction set and display order.
 * The backend accepts any emoji string for scope="post", so this order is
 * strictly enforced on the client across Feed cards, Floating tray, and ReactorsListSheet.
 */
export const FEED_REACTIONS: readonly FeedReactionDef[] = [
  { key: 'like', emoji: '👍', label: 'Like', color: Colors.primary },
  { key: 'heart', emoji: '❤️', label: 'Heart', color: Colors.error },
  { key: 'cry', emoji: '😢', label: 'Cry', color: Colors.primaryLight },
  { key: 'angry', emoji: '😡', label: 'Angry', color: Colors.error },
  { key: 'wow', emoji: '😮', label: 'Wow', color: Colors.accentAmber },
  { key: 'celebrate', emoji: '🎉', label: 'Celebrate', color: Colors.accentPurple },
] as const;

export const FEED_REACTION_EMOJIS: readonly string[] = FEED_REACTIONS.map((r) => r.emoji);

/** Legacy emojis still readable if present in older DB rows (rendered after canonical set). */
const LEGACY_ORDER: readonly string[] = ['😂'];

const ORDER_MAP = new Map<string, number>([
  ...FEED_REACTION_EMOJIS.map((emoji, idx) => [emoji, idx] as const),
  ...LEGACY_ORDER.map((emoji, idx) => [emoji, FEED_REACTION_EMOJIS.length + idx] as const),
]);

const META_MAP = new Map<string, FeedReactionDef>(
  FEED_REACTIONS.map((def) => [def.emoji, def] as const),
);

export function getReactionMeta(emoji: string): FeedReactionDef | undefined {
  return META_MAP.get(emoji);
}

/**
 * Sort reaction emojis into canonical order; unknown/legacy emojis appear
 * deterministically after the canonical 6.
 */
export function sortReactionEmojis(emojis: Iterable<string>): string[] {
  return Array.from(new Set(emojis)).sort((a, b) => {
    const rankA = ORDER_MAP.get(a) ?? 999;
    const rankB = ORDER_MAP.get(b) ?? 999;
    if (rankA !== rankB) return rankA - rankB;
    return a.localeCompare(b);
  });
}

/**
 * Return non-zero `[emoji, count]` entries in canonical display order.
 */
export function getOrderedReactionCounts(counts?: Record<string, number>): { emoji: string; count: number }[] {
  if (!counts) return [];
  const active = Object.keys(counts).filter((emoji) => (counts[emoji] || 0) > 0);
  return sortReactionEmojis(active).map((emoji) => ({ emoji, count: counts[emoji] || 0 }));
}
