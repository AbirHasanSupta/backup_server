import { DeviceEventEmitter } from 'react-native';
import {
  getFailedUploadsRaw,
  setFailedUploadsRaw,
  clearFailedUploadsRaw,
  markUploadedBatch,
  saveScanSnapshot,
} from '../../settings';
import { enrichFileMetadata } from '../../scanner';
import { uploadFile } from '../../uploader';
import { sanitizeErrorMessage } from '@/utils/errorUtils';

export type UploadFailureReason =
  | 'network'
  | 'checksum'
  | 'permission'
  | 'too_large'
  | 'auth'
  | 'missing_local'
  | 'server'
  | 'unknown';

export type FailedUploadSource = 'sync' | 'pending' | 'manual';

export type FailedUploadFileInput = {
  uri?: string;
  relativePath?: string;
  name?: string;
  size?: number;
  modifiedTime?: number;
  id?: string;
  sha256?: string;
};

export type FailedUploadEntry = {
  key: string;
  uri: string;
  relativePath: string;
  name: string;
  size: number;
  modifiedTime: number;
  reason: UploadFailureReason;
  reasonLabel: string;
  detail: string;
  hint: string;
  attempts: number;
  firstFailedAt: number;
  lastFailedAt: number;
  source: FailedUploadSource;
};

export type FailedUploadsSummary = {
  count: number;
  totalBytes: number;
  byReason: Partial<Record<UploadFailureReason, number>>;
  updatedAt: number;
};

export type ReasonMeta = {
  label: string;
  shortLabel: string;
  hint: string;
  androidIcon: string;
  iosIcon: string;
};

export const FAILURE_REASON_META: Record<UploadFailureReason, ReasonMeta> = {
  network: {
    label: 'Network dropped',
    shortLabel: 'Network',
    hint: 'Check Wi-Fi or server reachability and retry.',
    androidIcon: 'wifi_off',
    iosIcon: 'wifi.slash',
  },
  checksum: {
    label: 'Checksum mismatch',
    shortLabel: 'Checksum',
    hint: 'File changed or corrupted in transit. Retry to re-upload.',
    androidIcon: 'gpp_bad',
    iosIcon: 'exclamationmark.shield.fill',
  },
  permission: {
    label: 'Permission revoked',
    shortLabel: 'Permission',
    hint: 'Re-grant folder access in Folders settings.',
    androidIcon: 'lock',
    iosIcon: 'lock.fill',
  },
  too_large: {
    label: 'File too large',
    shortLabel: 'Too Large',
    hint: 'Exceeds server upload limit. Check server config.',
    androidIcon: 'data_usage',
    iosIcon: 'externaldrive.badge.exclamationmark',
  },
  auth: {
    label: 'Auth rejected',
    shortLabel: 'Auth',
    hint: 'Reconnect this phone in Settings to refresh credentials.',
    androidIcon: 'key_off',
    iosIcon: 'key.slash.fill',
  },
  missing_local: {
    label: 'Local file missing',
    shortLabel: 'Missing',
    hint: 'This file was moved or deleted from your phone.',
    androidIcon: 'broken_image',
    iosIcon: 'doc.badge.ellipsis',
  },
  server: {
    label: 'Server error',
    shortLabel: 'Server',
    hint: 'The server failed to save this file. Check server logs.',
    androidIcon: 'dns',
    iosIcon: 'server.rack',
  },
  unknown: {
    label: 'Upload failed',
    shortLabel: 'Other',
    hint: 'Tap Retry or inspect the error detail below.',
    androidIcon: 'error_outline',
    iosIcon: 'exclamationmark.circle',
  },
};

export const FAILURE_REASON_ORDER: UploadFailureReason[] = [
  'network',
  'auth',
  'permission',
  'checksum',
  'too_large',
  'missing_local',
  'server',
  'unknown',
];

const MAX_FAILED_UPLOADS = 500;
const RETRY_CONCURRENCY = 2;

let _cache: FailedUploadEntry[] | null = null;
let _loadPromise: Promise<FailedUploadEntry[]> | null = null;
let _mutationChain: Promise<unknown> = Promise.resolve();

function normalizeRelPath(p: string): string {
  return (p || '').replace(/\\/g, '/');
}

function withMutationLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = _mutationChain.then(fn, fn);
  _mutationChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function entryKeyFor(file: FailedUploadFileInput): string {
  const uri = typeof file?.uri === 'string' ? file.uri.trim() : '';
  const rel = typeof file?.relativePath === 'string' ? file.relativePath.trim() : '';
  return uri || rel || String(file?.name || 'unknown');
}

function buildSummary(entries: FailedUploadEntry[]): FailedUploadsSummary {
  const byReason: Partial<Record<UploadFailureReason, number>> = {};
  let totalBytes = 0;
  for (const item of entries) {
    totalBytes += Number(item.size) || 0;
    byReason[item.reason] = (byReason[item.reason] || 0) + 1;
  }
  return {
    count: entries.length,
    totalBytes,
    byReason,
    updatedAt: Date.now(),
  };
}

function emitUpdated(entries: FailedUploadEntry[]): FailedUploadsSummary {
  const summary = buildSummary(entries);
  try {
    DeviceEventEmitter.emit('failed-uploads-updated', summary);
  } catch {}
  return summary;
}

async function ensureLoaded(): Promise<FailedUploadEntry[]> {
  if (_cache !== null) return _cache;
  if (_loadPromise) return _loadPromise;
  _loadPromise = (async () => {
    try {
      const raw = await getFailedUploadsRaw();
      if (!raw) {
        _cache = [];
        return _cache;
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        _cache = parsed.filter(
          (e): e is FailedUploadEntry => Boolean(e && typeof e === 'object' && typeof e.key === 'string'),
        );
      } else {
        _cache = [];
      }
    } catch {
      _cache = [];
    } finally {
      _loadPromise = null;
    }
    return _cache;
  })();
  return _loadPromise;
}

async function persist(entries: FailedUploadEntry[]): Promise<FailedUploadsSummary> {
  const sorted = [...entries].sort((a, b) => (b.lastFailedAt || 0) - (a.lastFailedAt || 0));
  const trimmed = sorted.length > MAX_FAILED_UPLOADS ? sorted.slice(0, MAX_FAILED_UPLOADS) : sorted;
  _cache = trimmed;
  try {
    await setFailedUploadsRaw(JSON.stringify(trimmed));
  } catch (err: any) {
    console.warn('[FailedUploads] Failed to persist queue:', err?.message);
  }
  return emitUpdated(trimmed);
}

export function classifyUploadError(
  err: unknown,
  statusCode?: number | null,
): { reason: UploadFailureReason; reasonLabel: string; hint: string; detail: string } {
  const errObj = err as { message?: string; statusCode?: number; status?: number; errorCode?: string } | null;
  const code =
    typeof statusCode === 'number'
      ? statusCode
      : typeof errObj?.statusCode === 'number'
        ? errObj.statusCode
        : typeof errObj?.status === 'number'
          ? errObj.status
          : null;
  const explicitCode = typeof errObj?.errorCode === 'string' ? errObj.errorCode : '';
  const rawMsg =
    typeof err === 'string'
      ? err
      : typeof errObj?.message === 'string'
        ? errObj.message
        : 'Upload failed';
  const detail = sanitizeErrorMessage(rawMsg) || 'Upload failed';
  const text = `${explicitCode} ${rawMsg}`.toLowerCase();

  let reason: UploadFailureReason = 'unknown';

  if (code === 413 || explicitCode === 'too_large' || /too large|exceeds.*limit|entity too large|payload too large/.test(text)) {
    reason = 'too_large';
  } else if (
    code === 401 ||
    code === 403 ||
    explicitCode === 'auth' ||
    /invalid api key|removed from the desktop|unauthorized|forbidden|not accepted|device token/.test(text)
  ) {
    reason = 'auth';
  } else if (
    explicitCode === 'checksum' ||
    /checksum|sha[-_]?256|hash mismatch|integrity/.test(text)
  ) {
    reason = 'checksum';
  } else if (
    explicitCode === 'missing_local' ||
    /enoent|no such file|does not exist|not found on device|file missing|was deleted/.test(text)
  ) {
    reason = 'missing_local';
  } else if (
    explicitCode === 'permission' ||
    /eacces|permission|securityexception|revoked|uri.*grant|read access|could not read file|cannot open/.test(text)
  ) {
    reason = 'permission';
  } else if (
    explicitCode === 'network' ||
    /timeout|timed out|network|fetch failed|econn|enotfound|offline|abort|socket|unreachable|connection reset|cannot connect|no server ip/.test(text)
  ) {
    reason = 'network';
  } else if (
    (code !== null && code >= 500 && code <= 599) ||
    explicitCode === 'server' ||
    /invalid json|server rejected|internal server error|bad gateway|service unavailable|server error|http 5\d\d/.test(text)
  ) {
    reason = 'server';
  }

  const meta = FAILURE_REASON_META[reason];
  return { reason, reasonLabel: meta.label, hint: meta.hint, detail };
}

function buildEntry(
  existing: FailedUploadEntry | undefined,
  file: FailedUploadFileInput,
  err: unknown,
  source: FailedUploadSource,
  statusCode?: number | null,
  now: number = Date.now(),
): FailedUploadEntry {
  const key = entryKeyFor(file);
  const relativePath = String(file?.relativePath || file?.name || key);
  const name = String(file?.name || relativePath.split('/').pop() || relativePath);
  const classified = classifyUploadError(err, statusCode);
  return {
    key,
    uri: String(file?.uri || ''),
    relativePath,
    name,
    size: Number(file?.size) || existing?.size || 0,
    modifiedTime: Number(file?.modifiedTime) || existing?.modifiedTime || 0,
    reason: classified.reason,
    reasonLabel: classified.reasonLabel,
    detail: classified.detail,
    hint: classified.hint,
    attempts: (existing?.attempts || 0) + 1,
    firstFailedAt: existing?.firstFailedAt || now,
    lastFailedAt: now,
    source,
  };
}

export async function getFailedUploads(): Promise<FailedUploadEntry[]> {
  const entries = await ensureLoaded();
  return [...entries];
}

export async function getFailedUploadsSummary(): Promise<FailedUploadsSummary> {
  const entries = await ensureLoaded();
  return buildSummary(entries);
}

export async function recordFailedUpload(
  file: FailedUploadFileInput,
  err: unknown,
  source: FailedUploadSource = 'sync',
  statusCode?: number | null,
): Promise<FailedUploadsSummary> {
  return recordFailedUploadsBatch([{ file, error: err, source, statusCode }]);
}

export async function recordFailedUploadsBatch(
  items: {
    file: FailedUploadFileInput;
    error: unknown;
    source?: FailedUploadSource;
    statusCode?: number | null;
  }[],
): Promise<FailedUploadsSummary> {
  return withMutationLock(async () => {
    const existing = await ensureLoaded();
    if (!items || !items.length) return buildSummary(existing);

    const byKey = new Map<string, FailedUploadEntry>();
    for (const e of existing) byKey.set(e.key, e);

    const now = Date.now();
    for (const item of items) {
      if (!item?.file) continue;
      const key = entryKeyFor(item.file);
      const prev = byKey.get(key);
      byKey.set(key, buildEntry(prev, item.file, item.error, item.source || 'sync', item.statusCode, now));
    }

    return persist(Array.from(byKey.values()));
  });
}

export async function removeFailedUpload(key: string): Promise<FailedUploadsSummary> {
  return withMutationLock(async () => {
    const existing = await ensureLoaded();
    const next = existing.filter((e) => e.key !== key);
    if (next.length === existing.length) return buildSummary(existing);
    return persist(next);
  });
}

export async function removeFailedUploadsByUris(uris: Iterable<string>): Promise<FailedUploadsSummary> {
  return withMutationLock(async () => {
    const existing = await ensureLoaded();
    if (!existing.length) return buildSummary(existing);
    const uriSet = new Set<string>();
    const normSet = new Set<string>();
    for (const u of uris) {
      if (u) {
        uriSet.add(u);
        normSet.add(normalizeRelPath(u));
      }
    }
    if (!uriSet.size) return buildSummary(existing);
    const next = existing.filter(
      (e) =>
        !uriSet.has(e.uri) &&
        !uriSet.has(e.key) &&
        !normSet.has(normalizeRelPath(e.relativePath)),
    );
    if (next.length === existing.length) return buildSummary(existing);
    return persist(next);
  });
}

export async function clearFailedUploads(): Promise<FailedUploadsSummary> {
  return withMutationLock(async () => {
    _cache = [];
    await clearFailedUploadsRaw().catch(() => {});
    return emitUpdated([]);
  });
}

export async function retryFailedUploads(
  entries: FailedUploadEntry[],
  options: {
    onProgress?: (done: number, total: number, entry: FailedUploadEntry) => void;
    shouldStop?: () => boolean;
  } = {},
): Promise<{
  succeeded: FailedUploadEntry[];
  failed: { file: FailedUploadEntry; error: unknown; statusCode?: number | null }[];
  abortedByAuth: boolean;
}> {
  const { onProgress, shouldStop } = options;
  if (!entries.length) {
    return { succeeded: [], failed: [], abortedByAuth: false };
  }

  const succeeded: FailedUploadEntry[] = [];
  const skippedEntries: FailedUploadEntry[] = [];
  const succeededFiles: {
    uri: string;
    relativePath: string;
    name: string;
    size: number;
    modifiedTime: number;
  }[] = [];
  const failed: { file: FailedUploadEntry; error: unknown; statusCode?: number | null }[] = [];
  let abortedByAuth = false;
  let nextIndex = 0;
  let completed = 0;

  async function worker() {
    while (nextIndex < entries.length) {
      if (shouldStop?.() || abortedByAuth) break;

      try {
        // Lazy require avoids circular dependency with backgroundTask.js.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { readUIPriorityMode } = require('../../backgroundTask');
        while (await readUIPriorityMode()) {
          if (shouldStop?.() || abortedByAuth) break;
          await new Promise((r) => setTimeout(r, 1200));
        }
      } catch {
        // Continue without UI priority gating if unavailable.
      }
      if (shouldStop?.() || abortedByAuth) break;

      const idx = nextIndex++;
      const entry = entries[idx];
      if (!entry) break;

      try {
        if (!entry.uri) {
          const missingErr = new Error('Local file reference is missing. Re-scan folders to retry.') as Error & {
            errorCode?: string;
          };
          missingErr.errorCode = 'missing_local';
          failed.push({ file: entry, error: missingErr, statusCode: null });
          continue;
        }
        const baseFile = {
          uri: entry.uri,
          relativePath: entry.relativePath,
          name: entry.name,
          size: entry.size,
          modifiedTime: entry.modifiedTime,
        };
        const enriched = await enrichFileMetadata(baseFile);
        if (shouldStop?.() || abortedByAuth) break;

        const res = await uploadFile(enriched, undefined, { verifyDisk: false });
        if (res?.success) {
          if (res.status === 'skipped') {
            skippedEntries.push(entry);
          } else {
            succeeded.push(entry);
            succeededFiles.push(enriched);
          }
        } else {
          const statusCode = typeof (res as any)?.statusCode === 'number' ? (res as any).statusCode : null;
          const rejectErr = new Error((res as any)?.error || 'Server rejected the file. Check server logs.');
          failed.push({
            file: entry,
            error: rejectErr,
            statusCode,
          });
          if (classifyUploadError(rejectErr, statusCode).reason === 'auth') {
            abortedByAuth = true;
          }
        }
      } catch (err: any) {
        const statusCode =
          typeof err?.statusCode === 'number'
            ? err.statusCode
            : typeof err?.status === 'number'
              ? err.status
              : null;
        failed.push({ file: entry, error: err, statusCode });
        if (classifyUploadError(err, statusCode).reason === 'auth') {
          abortedByAuth = true;
        }
      } finally {
        completed += 1;
        onProgress?.(completed, entries.length, entry);
      }
    }
  }

  const workers = Math.min(RETRY_CONCURRENCY, entries.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));

  if (succeededFiles.length > 0) {
    await markUploadedBatch(succeededFiles).catch(() => {});
    await saveScanSnapshot(succeededFiles, { merge: true }).catch(() => {});
    const resolvedKeys = succeeded.flatMap((e) => [e.uri, e.key, e.relativePath].filter(Boolean));
    await removeFailedUploadsByUris(resolvedKeys);
    try {
      // Lazy require avoids circular dependency with pendingBackup.js.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { removeUploadedFromPendingCache } = require('../../pendingBackup');
      await removeUploadedFromPendingCache?.(resolvedKeys);
    } catch {
      // Non-fatal: Pending tab will refresh on next scan.
    }
  }

  if (skippedEntries.length > 0) {
    const skippedKeys = skippedEntries.flatMap((e) => [e.uri, e.key, e.relativePath].filter(Boolean));
    await removeFailedUploadsByUris(skippedKeys);
  }

  if (failed.length > 0) {
    await recordFailedUploadsBatch(
      failed.map((f) => ({
        file: f.file,
        error: f.error,
        source: 'manual',
        statusCode: f.statusCode,
      })),
    );
  }

  return { succeeded, failed, abortedByAuth };
}
