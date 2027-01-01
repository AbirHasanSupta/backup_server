import * as FileSystem from 'expo-file-system/legacy';
import { getFolders, getFileTypes, getSyncHiddenFiles, FILE_TYPE_EXTENSIONS } from './settings';

function getFileExtension(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot).toLowerCase() : '';
}

const ALL_KNOWN_EXTENSIONS = new Set(
  Object.values(FILE_TYPE_EXTENSIONS).flat()
);

const SCAN_BATCH_SIZE = 16;
const METADATA_BATCH_SIZE = 8;
const SCAN_PROGRESS_INTERVAL_MS = 250;
const SCAN_PROGRESS_FILE_STEP = 100;

function safeDecodeUriPart(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function getSafName(itemUri) {
  const decoded = safeDecodeUriPart(itemUri.split('/').pop() || '');
  return decoded.substring(Math.max(decoded.lastIndexOf('/'), decoded.lastIndexOf(':')) + 1);
}

export function hasProperExtension(name) {
  return getFileExtension(name) !== '';
}

export function isDotTraversal(name) {
  return name === '.' || name === '..';
}

export function isHiddenName(name) {
  const n = typeof name === 'string' ? name : '';
  return n.startsWith('.');
}

/**
 * Returns true if any segment in `relativePath` starts with `.`.
 * Pass `ignoreRoot: true` to ignore a dot-prefixed root folder intentionally
 * chosen by the user via SAF.
 */
export function hasHiddenPathSegment(relativePath, { ignoreRoot = false } = {}) {
  if (!relativePath || typeof relativePath !== 'string') return false;
  const normalized = normalizeRelativePath(relativePath);
  const parts = normalized.split('/').filter(Boolean);
  const startIdx = ignoreRoot ? 1 : 0;
  for (let i = startIdx; i < parts.length; i += 1) {
    if (isHiddenName(parts[i])) return true;
  }
  return false;
}

export function isUploadableName(name, includeHidden = false) {
  const n = typeof name === 'string' ? name : '';
  if (!n || isDotTraversal(n)) return false;
  if (isHiddenName(n)) {
    return Boolean(includeHidden);
  }
  return hasProperExtension(n);
}

function createFileMatcher(selectedTypes, includeHidden = false) {
  const allowOthers = selectedTypes.includes('all') || selectedTypes.includes('others');
  const includeOthers = selectedTypes.includes('others');
  const selectedExtensions = new Set();

  if (!selectedTypes.includes('all')) {
    for (const type of selectedTypes) {
      if (type === 'others') continue;
      for (const ext of FILE_TYPE_EXTENSIONS[type] || []) {
        selectedExtensions.add(ext);
      }
    }
  }

  return (name, relativePath = '') => {
    if (!name || isDotTraversal(name)) return false;
    if (!includeHidden && (isHiddenName(name) || (relativePath && hasHiddenPathSegment(relativePath, { ignoreRoot: true })))) {
      return false;
    }
    if (isHiddenName(name) && includeHidden) {
      const ext = getFileExtension(name);
      if (!ext) return allowOthers;
      if (selectedTypes.includes('all')) return true;
      if (selectedExtensions.has(ext)) return true;
      return includeOthers && !ALL_KNOWN_EXTENSIONS.has(ext);
    }
    if (!hasProperExtension(name)) return false;
    if (selectedTypes.includes('all')) return true;
    const ext = getFileExtension(name);
    if (selectedExtensions.has(ext)) return true;
    return includeOthers && !ALL_KNOWN_EXTENSIONS.has(ext);
  };
}

function createScanReporter(onActivity) {
  let lastReportAt = 0;
  let lastReportFiles = 0;

  return (detail, force = false) => {
    if (!onActivity) return;
    const files = (detail.files || 0) + (detail.skipped || 0);
    const now = Date.now();
    const enoughFiles = files - lastReportFiles >= SCAN_PROGRESS_FILE_STEP;
    const enoughTime = now - lastReportAt >= SCAN_PROGRESS_INTERVAL_MS;

    if (!force && files > 0 && !enoughFiles && !enoughTime) return;

    lastReportAt = now;
    lastReportFiles = files;
    onActivity(detail);
  };
}

function createMetadataScheduler(reportActivity) {
  const queue = [];
  let active = 0;
  let completed = 0;
  let total = 0;
  let drainResolve = null;

  function pump() {
    while (active < METADATA_BATCH_SIZE && queue.length > 0) {
      const task = queue.shift();
      active++;
      task().finally(() => {
        active--;
        completed++;
        pump();
        if (active === 0 && queue.length === 0 && drainResolve) {
          drainResolve();
          drainResolve = null;
        }
      });
    }
  }

  return {
    add(file) {
      total++;
      queue.push(async () => {
        const enriched = await enrichFileMetadata(file);
        Object.assign(file, enriched);
        reportActivity({
          phase: 'scanning',
          files: total,
          metadata: completed + 1,
          totalMetadata: total,
          currentFile: file.relativePath,
        });
      });
      pump();
    },
    async drain() {
      if (active === 0 && queue.length === 0) return;
      await new Promise((resolve) => {
        drainResolve = resolve;
      });
    },
  };
}

export async function enrichFileMetadata(file) {
  if (file.metadataLoaded && file.size > 0) return file;

  let info = { size: 0, modificationTime: 0 };
  let fetchSucceeded = false;
  try {
    const infoPromise = FileSystem.getInfoAsync(file.uri, { size: true });
    const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve(null), 4000));
    const res = await Promise.race([infoPromise, timeoutPromise]);
    if (res && res.exists) {
      info = res;
      fetchSucceeded = true;
    }
  } catch {}

  const size = (info.size != null && info.size > 0) ? info.size : (file.size || 0);
  const modifiedTime = Math.floor(info.modificationTime || 0) || file.modifiedTime || 0;

  return {
    ...file,
    modifiedTime,
    size,
    metadataLoaded: fetchSucceeded || size > 0,
  };
}

function addFile(uri, relativePath, name, result, shouldInclude, reportActivity, counters, metadataScheduler, snapshotCache, options = {}) {
  if (!shouldInclude(name, relativePath)) return;

  const normalizedPath = normalizeRelativePath(relativePath);
  const cached = snapshotCache ? snapshotCache.get(normalizedPath) : null;

  if (options.incremental && cached) {
    counters.skippedFromSnapshot = (counters.skippedFromSnapshot || 0) + 1;
    reportActivity({
      phase: 'scanning',
      files: counters.files,
      skipped: counters.skippedFromSnapshot,
      currentFile: relativePath,
    });
    return;
  }

  const file = {
    uri,
    relativePath,
    modifiedTime: cached ? cached.mtime : 0,
    size: cached ? cached.size : 0,
    name,
    id: uri,
    metadataLoaded: Boolean(cached && cached.size > 0),
  };
  result.push(file);
  counters.files++;
  if (cached) {
    counters.snapshotHits = (counters.snapshotHits || 0) + 1;
  } else if (!options.noMetadata) {
    metadataScheduler.add(file);
  }
  reportActivity({ phase: 'scanning', files: counters.files, currentFile: relativePath });
}

async function walk(uri, base, result, shouldInclude, reportActivity, counters, metadataScheduler, knownItems = null, snapshotCache = null, options = {}) {
  if (options.shouldStop?.()) {
    options.stopped = true;
    return;
  }

  let items = knownItems;
  try {
    if (!items) {
      items = await FileSystem.StorageAccessFramework.readDirectoryAsync(uri);
    }
  } catch {
    const name = getSafName(uri);
    addFile(uri, base, name, result, shouldInclude, reportActivity, counters, metadataScheduler, snapshotCache, options);
    return;
  }

  async function processItem(itemUri) {
    if (options.shouldStop?.()) {
      options.stopped = true;
      return;
    }

    const name = getSafName(itemUri);
    if (!name || isDotTraversal(name)) return;
    if (!options.includeHidden && isHiddenName(name)) {
      return;
    }
    const newBase = `${base}/${name}`;
    const normalizedBase = normalizeRelativePath(newBase);

    if (options.incremental && snapshotCache?.has(normalizedBase) && shouldInclude(name, newBase)) {
      counters.skippedFromSnapshot = (counters.skippedFromSnapshot || 0) + 1;
      reportActivity({
        phase: 'scanning',
        files: counters.files,
        skipped: counters.skippedFromSnapshot,
        currentFile: newBase,
      });
      return;
    }

    // Fast-path: files with valid extensions are never subdirectories, avoiding expensive native SAF exceptions
    if (hasProperExtension(name)) {
      addFile(itemUri, newBase, name, result, shouldInclude, reportActivity, counters, metadataScheduler, snapshotCache, options);
      return;
    }

    let childItems = null;
    try {
      childItems = await FileSystem.StorageAccessFramework.readDirectoryAsync(itemUri);
    } catch {
      childItems = null;
    }

    if (childItems) {
      await walk(itemUri, newBase, result, shouldInclude, reportActivity, counters, metadataScheduler, childItems, snapshotCache, options);
    } else {
      addFile(itemUri, newBase, name, result, shouldInclude, reportActivity, counters, metadataScheduler, snapshotCache, options);
    }
  }

  for (let i = 0; i < items.length; i += SCAN_BATCH_SIZE) {
    if (options.shouldStop?.()) {
      options.stopped = true;
      return;
    }
    await Promise.all(items.slice(i, i + SCAN_BATCH_SIZE).map(processItem));
  }
}

export async function scan(onActivity, targetFolderUri, snapshotCache = null, options = {}) {
  const [folders, selectedTypes, storedIncludeHidden] = await Promise.all([
    getFolders(),
    getFileTypes(),
    getSyncHiddenFiles(),
  ]);
  const includeHidden = typeof options.includeHidden === 'boolean' ? options.includeHidden : storedIncludeHidden;
  const shouldInclude = createFileMatcher(selectedTypes, includeHidden);
  const reportActivity = createScanReporter(onActivity);
  const scanOptions = { ...options, includeHidden, stopped: false };

  const foldersToScan = targetFolderUri
    ? folders.filter((f) => f.uri === targetFolderUri)
    : folders;

  const result = [];
  const counters = { files: 0, snapshotHits: 0, skippedFromSnapshot: 0 };
  const metadataScheduler = createMetadataScheduler(reportActivity);
  for (const folder of foldersToScan) {
    if (scanOptions.shouldStop?.()) {
      scanOptions.stopped = true;
      break;
    }
    reportActivity({ phase: 'scanning', currentFile: folder.name, files: counters.files }, true);
    await walk(folder.uri, folder.name, result, shouldInclude, reportActivity, counters, metadataScheduler, null, snapshotCache, scanOptions);
    if (scanOptions.stopped) break;
  }
  if (!scanOptions.stopped && !scanOptions.noMetadata) {
    await metadataScheduler.drain();
  }
  reportActivity({
    phase: 'scanning',
    currentFile: '',
    files: counters.files,
    skipped: counters.skippedFromSnapshot,
  }, true);
  result.snapshotHits = counters.snapshotHits;
  result.skippedFromSnapshot = counters.skippedFromSnapshot;
  result.stopped = !!scanOptions.stopped;
  result.includeHidden = includeHidden;
  return result;
}

/** Key used by upload cache + pending detection. */
export function normalizeRelativePath(path) {
  return (path || '').replace(/\\/g, '/');
}

export function pendingFileKey(file) {
  return `${normalizeRelativePath(file.relativePath)}|${file.modifiedTime}|${file.size || 0}`;
}

/**
 * Incremental scan path shared with Sync Now — skips snapshot-known paths and
 * only walks folders far enough to discover new/changed files.
 */
export async function scanIncrementalBackup(onActivity, snapshotCache, options = {}) {
  const scanned = await scan(onActivity, options.targetFolderUri || null, snapshotCache, {
    incremental: options.incremental !== false,
    noMetadata: options.noMetadata === true,
    includeHidden: options.includeHidden,
    shouldStop: options.shouldStop,
  });

  const includeHidden = Boolean(scanned.includeHidden);
  const files = scanned.filter((file) => isUploadableName(file.name, includeHidden));
  return {
    files,
    snapshotSkipped: scanned.skippedFromSnapshot || 0,
    stopped: !!scanned.stopped,
  };
}

/** Enrich metadata for newly discovered files only (snapshot hits with valid size are skipped). */
export async function enrichFilesBatch(files, options = {}) {
  const { shouldStop, concurrency = METADATA_BATCH_SIZE } = options;
  const targets = files.filter((file) => !file.metadataLoaded || !file.size || file.size <= 0);
  if (!targets.length) return files;

  let nextIndex = 0;
  const workers = Math.min(concurrency, targets.length);

  async function worker() {
    while (nextIndex < targets.length) {
      if (shouldStop?.()) break;
      const index = nextIndex++;
      const file = targets[index];
      if (!file) break;
      Object.assign(file, await enrichFileMetadata(file));
    }
  }

  await Promise.all(Array.from({ length: workers }, () => worker()));
  return files;
}