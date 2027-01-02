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
  sort_ts?: number;
  missing_on_disk?: boolean;
  is_video?: boolean;
  uri?: string | null;
  thumb_uri?: string | null;
  duration?: number | null;
  duration_sec?: number | null;
};

export type TimelineMonthCount = {
  month_key: string;
  count: number;
  max_ts: number;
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
  label: string;
  count: number;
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
  maxTs?: number;
  loaded?: boolean;
};

export type TimelineData<T extends TimelineFileLike = TimelineFileLike> = {
  rows: TimelineRow<T>[];
  stickyHeaderIndices: number[];
  rowOffsets: number[];
  rowHeights: number[];
  rowMonthLabels: string[];
  rowMonthCounts: number[];
  rowMonthKeys: string[];
  totalHeight: number;
  estimatedTotalHeight: number;
  monthAnchors: TimelineMonthAnchor[];
  flatFiles: T[];
};

const _monthLabelCache = new Map<
  string,
  { monthKey: string; label: string; shortLabel: string; year: number; month: number }
>();

export function parseMonthKeyMeta(monthKey: string): {
  monthKey: string;
  label: string;
  shortLabel: string;
  year: number;
  month: number;
} {
  const cached = _monthLabelCache.get(monthKey);
  if (cached) return cached;
  let result: { monthKey: string; label: string; shortLabel: string; year: number; month: number };
  if (!monthKey || monthKey === 'unknown') {
    result = {
      monthKey: 'unknown',
      label: 'Unknown date',
      shortLabel: 'Unknown',
      year: 0,
      month: -1,
    };
  } else {
    const parts = monthKey.split('-');
    const year = Number(parts[0]) || 0;
    const month = (Number(parts[1]) || 1) - 1;
    if (year > 0 && month >= 0 && month < 12) {
      result = {
        monthKey,
        label: `${MONTH_NAMES[month]} ${year}`,
        shortLabel: `${SHORT_MONTH_NAMES[month]} ${year}`,
        year,
        month,
      };
    } else {
      result = {
        monthKey: 'unknown',
        label: 'Unknown date',
        shortLabel: 'Unknown',
        year: 0,
        month: -1,
      };
    }
  }
  _monthLabelCache.set(monthKey, result);
  return result;
}

/** Resolve best available timestamp in epoch milliseconds (0 if unknown). */
export function getItemTimestampMs(file: TimelineFileLike): number {
  const candidates = [file.sort_ts, file.modified_time, file.created_at, file.uploaded_time];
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
    return parseMonthKeyMeta('unknown');
  }
  const d = new Date(tsMs);
  const year = d.getFullYear();
  const month = d.getMonth();
  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  return parseMonthKeyMeta(monthKey);
}

function emptyTimelineData<T extends TimelineFileLike>(): TimelineData<T> {
  return {
    rows: [],
    stickyHeaderIndices: [],
    rowOffsets: [],
    rowHeights: [],
    rowMonthLabels: [],
    rowMonthCounts: [],
    rowMonthKeys: [],
    totalHeight: 0,
    estimatedTotalHeight: 0,
    monthAnchors: [],
    flatFiles: [],
  };
}

function finalizeAnchors(
  rawAnchors: { monthKey: string; label: string; shortLabel: string; rowIndex: number; offsetY: number }[],
  totalHeight: number,
  monthCounts?: TimelineMonthCount[],
  columns: number = TIMELINE_COLUMNS,
  rowTileHeight: number = 122,
): { anchors: TimelineMonthAnchor[]; estimatedTotalHeight: number } {
  if (monthCounts && monthCounts.length > 0) {
    // Map loaded months to their exact row indices/offsets so scrubbing within
    // loaded data jumps smoothly without refetching, while unloaded older months
    // expose maxTs so the caller can jump straight via server cursor query.
    const loadedByKey = new Map(rawAnchors.map((a) => [a.monthKey, a]));
    let estHeight = 0;
    const estList: { mc: TimelineMonthCount; estOffset: number }[] = [];
    for (const mc of monthCounts) {
      estList.push({ mc, estOffset: estHeight });
      const rowsInMonth = Math.ceil(Math.max(1, mc.count) / Math.max(1, columns));
      estHeight += TIMELINE_HEADER_HEIGHT + rowsInMonth * rowTileHeight;
    }
    const denom = Math.max(1, estHeight);
    return {
      estimatedTotalHeight: Math.max(totalHeight, estHeight),
      anchors: estList.map(({ mc, estOffset }) => {
        const meta = parseMonthKeyMeta(mc.month_key);
        const loaded = loadedByKey.get(mc.month_key);
        return {
          monthKey: mc.month_key,
          label: meta.label,
          shortLabel: meta.shortLabel,
          rowIndex: loaded ? loaded.rowIndex : -1,
          offsetY: loaded ? loaded.offsetY : estOffset,
          ratio: Math.min(1, Math.max(0, estOffset / denom)),
          maxTs: mc.max_ts,
          loaded: Boolean(loaded),
        };
      }),
    };
  }

  const denom = Math.max(1, totalHeight);
  return {
    estimatedTotalHeight: totalHeight,
    anchors: rawAnchors.map((a) => ({
      ...a,
      ratio: Math.min(1, Math.max(0, a.offsetY / denom)),
      loaded: true,
    })),
  };
}

/**
 * O(N) zero-sort timeline builder for server-paginated, newest-first files.
 * No sorting, no localeCompare, no wrapper allocations.
 */
export function buildTimelineRowsPresorted<T extends TimelineFileLike>(
  files: T[],
  columns: number = TIMELINE_COLUMNS,
  tileHeight: number = 120,
  monthCounts?: TimelineMonthCount[],
): TimelineData<T> {
  if (!files.length) return emptyTimelineData<T>();

  const rows: TimelineRow<T>[] = [];
  const stickyHeaderIndices: number[] = [];
  const rowOffsets: number[] = [];
  const rowHeights: number[] = [];
  const rowMonthLabels: string[] = [];
  const rowMonthCounts: number[] = [];
  const rowMonthKeys: string[] = [];
  const rawAnchors: { monthKey: string; label: string; shortLabel: string; rowIndex: number; offsetY: number }[] = [];
  const flatFiles: T[] = [];
  const seenPaths = new Set<string>();

  const serverCountByMonth = monthCounts && monthCounts.length > 0
    ? new Map(monthCounts.map((mc) => [mc.month_key, mc.count]))
    : null;

  const seenHeaderKeys = new Set<string>();
  const rowTileHeight = Math.max(40, Math.round(tileHeight) + TIMELINE_GAP);
  let offset = 0;

  let currentMonthKey = '';
  let currentHeaderRow: TimelineHeaderRow | null = null;
  let currentBucket: T[] = [];
  let currentMeta = parseMonthKeyMeta('unknown');
  let currentTileRows: TimelineTilesRow<T>[] = [];

  const flushCurrentMonth = () => {
    if (!currentHeaderRow || !currentBucket.length) return;
    const loadedCount = currentBucket.length;
    const displayCount = serverCountByMonth?.get(currentMonthKey) ?? loadedCount;
    currentHeaderRow.count = displayCount;
    currentHeaderRow.paths = currentBucket.map((f) => f.path);

    // Backfill display count into every row belonging to this month
    const startRowIdx = currentTileRows.length > 0 ? rows.length - currentTileRows.length : rows.length;
    for (let i = startRowIdx - 1; i < rows.length; i++) {
      if (i >= 0) rowMonthCounts[i] = displayCount;
    }
    for (const tr of currentTileRows) {
      tr.count = displayCount;
    }
    currentBucket = [];
    currentTileRows = [];
    currentHeaderRow = null;
  };

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!file?.path || seenPaths.has(file.path)) continue;
    seenPaths.add(file.path);

    const meta = getMonthMeta(getItemTimestampMs(file));
    if (meta.monthKey !== currentMonthKey || !currentHeaderRow) {
      flushCurrentMonth();
      currentMonthKey = meta.monthKey;
      currentMeta = meta;
      const headerIndex = rows.length;
      stickyHeaderIndices.push(headerIndex);
      rowOffsets.push(offset);
      rowHeights.push(TIMELINE_HEADER_HEIGHT);
      rowMonthLabels.push(meta.label);
      rowMonthCounts.push(0);
      rowMonthKeys.push(meta.monthKey);
      rawAnchors.push({
        monthKey: meta.monthKey,
        label: meta.label,
        shortLabel: meta.shortLabel,
        rowIndex: headerIndex,
        offsetY: offset,
      });
      const headerKey = seenHeaderKeys.has(meta.monthKey)
        ? `hdr:${meta.monthKey}:${headerIndex}`
        : `hdr:${meta.monthKey}`;
      seenHeaderKeys.add(meta.monthKey);
      currentHeaderRow = {
        type: 'header',
        key: headerKey,
        monthKey: meta.monthKey,
        label: meta.label,
        shortLabel: meta.shortLabel,
        count: 0,
        year: meta.year,
        month: meta.month,
        paths: [],
      };
      rows.push(currentHeaderRow);
      offset += TIMELINE_HEADER_HEIGHT;
    }

    const flatIdx = flatFiles.length;
    flatFiles.push(file);
    currentBucket.push(file);

    const inMonthIdx = currentBucket.length - 1;
    const colIdx = inMonthIdx % columns;
    if (colIdx === 0) {
      const tileRow: TimelineTilesRow<T> = {
        type: 'tiles',
        key: `row:${currentMonthKey}:${inMonthIdx}`,
        monthKey: currentMonthKey,
        label: currentMeta.label,
        count: 0,
        items: [file],
        startIndex: flatIdx,
      };
      rows.push(tileRow);
      currentTileRows.push(tileRow);
      rowOffsets.push(offset);
      rowHeights.push(rowTileHeight);
      rowMonthLabels.push(currentMeta.label);
      rowMonthCounts.push(0);
      rowMonthKeys.push(currentMonthKey);
      offset += rowTileHeight;
    } else {
      currentTileRows[currentTileRows.length - 1].items.push(file);
    }
  }
  flushCurrentMonth();

  const finalized = finalizeAnchors(rawAnchors, offset, monthCounts, columns, rowTileHeight);

  return {
    rows,
    stickyHeaderIndices,
    rowOffsets,
    rowHeights,
    rowMonthLabels,
    rowMonthCounts,
    rowMonthKeys,
    totalHeight: offset,
    estimatedTotalHeight: finalized.estimatedTotalHeight,
    monthAnchors: finalized.anchors,
    flatFiles,
  };
}

/**
 * Builds a single flattened timeline list with Month/Year headers,
 * precomputed O(1) row offsets for `getItemLayout`, and scrubber anchors.
 * Used when items are NOT pre-sorted by the server (e.g. local search results).
 */
export function buildTimelineRows<T extends TimelineFileLike>(
  files: T[],
  columns: number = TIMELINE_COLUMNS,
  tileHeight: number = 120,
): TimelineData<T> {
  if (!files.length) return emptyTimelineData<T>();

  const seenPaths = new Set<string>();
  const uniqueFiles: T[] = [];
  for (const file of files) {
    if (!file?.path || seenPaths.has(file.path)) continue;
    seenPaths.add(file.path);
    uniqueFiles.push(file);
  }
  if (!uniqueFiles.length) return emptyTimelineData<T>();

  // Sort newest first; items with unknown date (0) sink to the bottom.
  const decorated = uniqueFiles.map((file) => ({ file, ts: getItemTimestampMs(file) }));
  decorated.sort((a, b) => {
    if (a.ts === b.ts) return a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0;
    if (a.ts <= 0) return 1;
    if (b.ts <= 0) return -1;
    return b.ts - a.ts;
  });

  const sortedFiles = decorated.map((d) => d.file);
  return buildTimelineRowsPresorted(sortedFiles, columns, tileHeight);
}

/** Binary-search nearest row index for a scroll offsetY (relative to content top). */
export function findRowIndexAtOffset(rowOffsets: number[], offsetY: number): number {
  const n = rowOffsets.length;
  if (n === 0) return -1;
  if (offsetY <= 0) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (rowOffsets[mid] <= offsetY) lo = mid;
    else hi = mid - 1;
  }
  return lo;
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
