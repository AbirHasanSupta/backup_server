export const TIMELINE_COLUMNS = 3;
export const TIMELINE_GAP = 2;
export const TIMELINE_HEADER_HEIGHT = 40;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const SHORT_MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

export type TimelineFileLike = {
  path: string;
  size: number;
  modified_time: number;
  uploaded_time?: number;
  created_at?: number;
  missing_on_disk?: boolean;
  is_video?: boolean;
  uri?: string | null;
  thumb_uri?: string | null;
  duration?: number | null;
  duration_sec?: number | null;
};

export type TimelineHeaderRow = {
  type: 'header';
  key: string;
  monthKey: string;
  label: string;
  shortLabel: string;
  count: number;
  year: number;
  month: number; // 0-11, -1 for unknown
  paths: string[];
};

export type TimelineTilesRow<T extends TimelineFileLike = TimelineFileLike> = {
  type: 'tiles';
  key: string;
  monthKey: string;
  items: T[];
  startIndex: number;
};

export type TimelineRow<T extends TimelineFileLike = TimelineFileLike> =
  | TimelineHeaderRow
  | TimelineTilesRow<T>;

export type TimelineMonthAnchor = {
  monthKey: string;
  label: string;
  shortLabel: string;
  rowIndex: number;
  offsetY: number;
  ratio: number; // 0..1 across scrollable height
};

export type TimelineData<T extends TimelineFileLike = TimelineFileLike> = {
  rows: TimelineRow<T>[];
  stickyHeaderIndices: number[];
  rowOffsets: number[];
  rowHeights: number[];
  totalHeight: number;
  monthAnchors: TimelineMonthAnchor[];
  flatFiles: T[];
};

/** Resolve best available timestamp in epoch milliseconds (0 if unknown). */
export function getItemTimestampMs(file: TimelineFileLike): number {
  const candidates = [file.modified_time, file.created_at, file.uploaded_time];
  for (const raw of candidates) {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      return num < 1e12 ? num * 1000 : num;
    }
  }
  return 0;
}

/** Local calendar month bucket key (`YYYY-MM` or `'unknown'`). */
function getMonthMeta(tsMs: number): { monthKey: string; label: string; shortLabel: string; year: number; month: number } {
  if (tsMs <= 0) {
    return {
      monthKey: 'unknown',
      label: 'Unknown date',
      shortLabel: 'Unknown',
      year: 0,
      month: -1,
    };
  }
  const d = new Date(tsMs);
  const year = d.getFullYear();
  const month = d.getMonth();
  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  return {
    monthKey,
    label: `${MONTH_NAMES[month]} ${year}`,
    shortLabel: `${SHORT_MONTH_NAMES[month]} ${year}`,
    year,
    month,
  };
}

/**
 * Builds a single flattened timeline list with sticky Month/Year headers,
 * precomputed O(1) row offsets for `getItemLayout`, and scrubber anchors.
 */
export function buildTimelineRows<T extends TimelineFileLike>(
  files: T[],
  columns: number = TIMELINE_COLUMNS,
  tileHeight: number = 120,
): TimelineData<T> {
  if (!files.length) {
    return {
      rows: [],
      stickyHeaderIndices: [],
      rowOffsets: [],
      rowHeights: [],
      totalHeight: 0,
      monthAnchors: [],
      flatFiles: [],
    };
  }

  // Dedupe by path so FlatList tile keys and month selection counts stay exact.
  const seenPaths = new Set<string>();
  const uniqueFiles: T[] = [];
  for (const file of files) {
    if (!file?.path || seenPaths.has(file.path)) continue;
    seenPaths.add(file.path);
    uniqueFiles.push(file);
  }
  if (!uniqueFiles.length) {
    return {
      rows: [],
      stickyHeaderIndices: [],
      rowOffsets: [],
      rowHeights: [],
      totalHeight: 0,
      monthAnchors: [],
      flatFiles: [],
    };
  }

  // Sort newest first; items with unknown date (0) sink to the bottom.
  const decorated = uniqueFiles.map((file) => ({ file, ts: getItemTimestampMs(file) }));
  decorated.sort((a, b) => {
    if (a.ts === b.ts) return a.file.path.localeCompare(b.file.path);
    if (a.ts <= 0) return 1;
    if (b.ts <= 0) return -1;
    return b.ts - a.ts;
  });

  const flatFiles: T[] = decorated.map((d) => d.file);
  const groups = new Map<
    string,
    { label: string; shortLabel: string; year: number; month: number; items: T[] }
  >();

  for (const entry of decorated) {
    const meta = getMonthMeta(entry.ts);
    let group = groups.get(meta.monthKey);
    if (!group) {
      group = {
        label: meta.label,
        shortLabel: meta.shortLabel,
        year: meta.year,
        month: meta.month,
        items: [],
      };
      groups.set(meta.monthKey, group);
    }
    group.items.push(entry.file);
  }

  const rows: TimelineRow<T>[] = [];
  const stickyHeaderIndices: number[] = [];
  const rowOffsets: number[] = [];
  const rowHeights: number[] = [];
  const rawAnchors: { monthKey: string; label: string; shortLabel: string; rowIndex: number; offsetY: number }[] = [];

  const rowTileHeight = Math.max(40, Math.round(tileHeight) + TIMELINE_GAP);
  let offset = 0;
  let flatIdx = 0;

  for (const [monthKey, group] of groups.entries()) {
    const headerIndex = rows.length;
    stickyHeaderIndices.push(headerIndex);
    rowOffsets.push(offset);
    rowHeights.push(TIMELINE_HEADER_HEIGHT);
    rawAnchors.push({
      monthKey,
      label: group.label,
      shortLabel: group.shortLabel,
      rowIndex: headerIndex,
      offsetY: offset,
    });
    rows.push({
      type: 'header',
      key: `hdr:${monthKey}`,
      monthKey,
      label: group.label,
      shortLabel: group.shortLabel,
      count: group.items.length,
      year: group.year,
      month: group.month,
      paths: group.items.map((f) => f.path),
    });
    offset += TIMELINE_HEADER_HEIGHT;

    for (let i = 0; i < group.items.length; i += columns) {
      const slice = group.items.slice(i, i + columns);
      rowOffsets.push(offset);
      rowHeights.push(rowTileHeight);
      rows.push({
        type: 'tiles',
        key: `row:${monthKey}:${i}`,
        monthKey,
        items: slice,
        startIndex: flatIdx,
      });
      offset += rowTileHeight;
      flatIdx += slice.length;
    }
  }

  const denom = Math.max(1, offset);
  const monthAnchors: TimelineMonthAnchor[] = rawAnchors.map((a) => ({
    ...a,
    ratio: Math.min(1, Math.max(0, a.offsetY / denom)),
  }));

  return {
    rows,
    stickyHeaderIndices,
    rowOffsets,
    rowHeights,
    totalHeight: offset,
    monthAnchors,
    flatFiles,
  };
}

/** Binary-search nearest month anchor for a normalized [0..1] scrubber ratio. */
export function findAnchorAtRatio(
  anchors: TimelineMonthAnchor[],
  ratio: number,
): TimelineMonthAnchor | null {
  if (!anchors.length) return null;
  if (anchors.length === 1) return anchors[0];
  const clamped = Math.min(1, Math.max(0, ratio));

  let lo = 0;
  let hi = anchors.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (anchors[mid].ratio <= clamped) lo = mid;
    else hi = mid - 1;
  }
  return anchors[lo];
}
