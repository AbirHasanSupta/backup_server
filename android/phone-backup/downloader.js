// ─────────────────────────────────────────────────────────────────────────────
// Fast UI In-Memory SWR Cache (Parallel Instant Navigation)
// ─────────────────────────────────────────────────────────────────────────────
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library/legacy';
import {
  getServerIp,
  getServerPort,
  getApiKey,
  getDeviceId,
  getDeviceToken,
  resolveReachableServer,
  formatHostForUrl,
  formatDisplayName,
} from './settings';
import { DeviceEventEmitter, NativeModules } from 'react-native';
import { getPairedPeers, getLocalP2PFeed, saveP2PFeedItem, getLocalPeerIdentity, deleteP2PFeedItem } from './p2pSettings';
import { sendDirectShareToPeer, sendDirectReaction, sendDirectComment } from './p2pClient';
import { isServerMode, setServerAvailable, getCachedServerAvailable } from './connectionMode';

const P2PServerModule = NativeModules.PhoneBackupP2PServer;
const DRIVE_SOURCES_KEY = 'google_drive_shared_folders_v1';
const DRIVE_API_KEY_STORAGE_KEY = 'google_drive_api_key_v1';
const DRIVE_API_KEY_SOURCE_STORAGE_KEY = 'google_drive_api_key_source_v1';
const DRIVE_EXPORT_FORMATS = {
  'application/vnd.google-apps.document': ['application/pdf', '.pdf'],
  'application/vnd.google-apps.spreadsheet': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  'application/vnd.google-apps.presentation': ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
  'application/vnd.google-apps.drawing': ['application/pdf', '.pdf'],
};
let DRIVE_API_KEY = Constants.expoConfig?.extra?.googleDriveApiKey || '';
let DRIVE_API_KEY_SOURCE = DRIVE_API_KEY ? 'build' : 'none';
let DRIVE_API_KEY_STORAGE_LOADED = false;
let _localDriveReelCache = { key: '', reels: [], expiresAt: 0 };

async function getDriveApiKey() {
  if (!DRIVE_API_KEY_STORAGE_LOADED) {
    const [savedKey, savedSource] = await Promise.all([
      AsyncStorage.getItem(DRIVE_API_KEY_STORAGE_KEY),
      AsyncStorage.getItem(DRIVE_API_KEY_SOURCE_STORAGE_KEY),
    ]);
    if (String(savedKey || '').trim()) {
      DRIVE_API_KEY = String(savedKey).trim();
      DRIVE_API_KEY_SOURCE = savedSource === 'server' ? 'server' : 'user';
    }
    DRIVE_API_KEY_STORAGE_LOADED = true;
  }
  return DRIVE_API_KEY;
}

export async function saveGoogleDriveApiKey(value, source = null) {
  const key = String(value || '').trim();
  if (!key) return '';
  const keySource = source || (
    DRIVE_API_KEY === key && DRIVE_API_KEY_SOURCE === 'server' ? 'server' : 'user'
  );
  DRIVE_API_KEY = key;
  DRIVE_API_KEY_SOURCE = keySource;
  DRIVE_API_KEY_STORAGE_LOADED = true;
  _localDriveReelCache.expiresAt = 0;
  await Promise.all([
    AsyncStorage.setItem(DRIVE_API_KEY_STORAGE_KEY, key),
    AsyncStorage.setItem(DRIVE_API_KEY_SOURCE_STORAGE_KEY, keySource),
  ]);
  return key;
}

export async function getGoogleDriveApiKey() {
  const localKey = await getDriveApiKey();
  // A key typed by the user is the phone's chosen offline key. If the only
  // local value came from the build, prefer the current server .env value when
  // online so the field reflects the effective server configuration.
  if (DRIVE_API_KEY_SOURCE === 'user' || !(await isServerMode())) return localKey;
  try {
    const result = await fetchJsonWithMeshRetry(async () => {
      const { ip, port, key, deviceId } = await getConfig();
      if (!ip || !port) throw new Error('Server not set up. Add it in Settings.');
      return {
        url: `http://${ip}:${port}/shared/google-drive/api-key?device_id=${encodeURIComponent(deviceId)}`,
        options: { headers: { Authorization: `Bearer ${key}` } },
      };
    });
    const serverKey = String(result?.api_key || '').trim();
    if (serverKey) return await saveGoogleDriveApiKey(serverKey, 'server');
  } catch {
    // The Drive-key field remains usable for a manually entered key when the
    // server is disconnected or has no key configured.
  }
  return localKey;
}

function driveFolderId(link) {
  const value = String(link || '').trim();
  if (/^[A-Za-z0-9_-]{10,}$/.test(value)) return value;
  const match = value.match(/\/folders\/([A-Za-z0-9_-]+)/);
  if (!match) throw new Error('Enter a Google Drive folder link.');
  return match[1];
}

async function driveRequest(path, params = {}) {
  const apiKey = await getDriveApiKey();
  if (!apiKey) throw new Error('To use a Drive folder without a connected server, add a Google Drive API key below.');
  const query = new URLSearchParams({ ...params, key: apiKey }).toString();
  const response = await fetch(`https://www.googleapis.com/drive/v3/${path}?${query}`);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error?.message || `Google Drive request failed (${response.status}).`);
  return body;
}

async function getLocalDriveSources() {
  try {
    const value = JSON.parse((await AsyncStorage.getItem(DRIVE_SOURCES_KEY)) || '[]');
    return Array.isArray(value) ? value.filter(s => s && typeof s.id === 'string' && typeof s.folderId === 'string') : [];
  }
  catch { return []; }
}

export async function getLocalDriveSharedSources() {
  const sources = await getLocalDriveSources();
  let changed = false;
  await Promise.all(sources.map(async source => {
    if (String(source.label || '').trim().toLowerCase() !== 'google drive folder') return;
    try {
      const metadata = await driveRequest(`files/${encodeURIComponent(source.folderId)}`, {
        fields: 'id,name,mimeType', supportsAllDrives: 'true',
      });
      if (metadata.name) {
        source.label = metadata.name;
        changed = true;
      }
    } catch {
      // Keep the saved entry visible even if Drive is temporarily unavailable.
    }
  }));
  if (changed) {
    await AsyncStorage.setItem(DRIVE_SOURCES_KEY, JSON.stringify(sources)).catch(() => {});
  }
  return sources.map(s => ({
    id: s.id, label: s.label, type: 'google_drive', local: true,
    drive_folder_id: s.folderId,
  }));
}

async function listDriveChildren(folderId) {
  const output = [];
  let pageToken;
  do {
    const page = await driveRequest('files', {
      q: `'${folderId}' in parents and trashed = false`,
      fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,webContentLink,thumbnailLink)',
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      ...(pageToken ? { pageToken } : {}),
    });
    output.push(...(page.files || []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return output;
}

const _uiMemoryCache = {
  feed: null,
  feedBySort: {},
  reelsFeed: {},
  browse: {},
  browseShared: {},
  timeline: {},
  recentMemories: {},
  todaysMemories: null,
  /** YYYY-MM-DD of the phone calendar when memories cache was filled. */
  _memoriesDateKey: null,
  placeClusters: null,
  placeItems: {},
  quizRound: null,
  roulette: null,
  wrapped: {},
  trips: {},
  tripMedia: {},
};

const PLACES_DISK_KEY = 'places_trips_cache_v1:clusters';
const PLACE_ITEMS_DISK_PREFIX = 'places_trips_cache_v1:items:';
const TRIPS_DISK_PREFIX = 'places_trips_cache_v1:trips:';
const TRIP_MEDIA_DISK_PREFIX = 'places_trips_cache_v1:trip_media:';
const FEED_DISK_CACHE_PREFIX = 'feed_disk_cache_v1:';
const TIMELINE_DISK_CACHE_PREFIX = 'timeline_disk_cache_v1:';
const TIMELINE_DISK_CACHE_LIMIT = 150;

let _cachedConfig = null;

let _placesTripsHydratePromise = null;
let _placesTripsHydrateGen = 0;

function _persistJson(key, value) {
  AsyncStorage.setItem(key, JSON.stringify(value)).catch(() => {});
}

function _removeDiskKey(key) {
  AsyncStorage.removeItem(key).catch(() => {});
}

async function _readJson(key) {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function _clearDiskByPrefixes(prefixes, exactKeys = []) {
  try {
    const allKeys = await AsyncStorage.getAllKeys();
    const toRemove = allKeys.filter(
      (k) => exactKeys.includes(k) || prefixes.some((p) => k.startsWith(p)),
    );
    if (toRemove.length) await AsyncStorage.multiRemove(toRemove);
  } catch {
    for (const k of exactKeys) _removeDiskKey(k);
  }
}

/**
 * Hydrate places/trips memory cache from AsyncStorage (survives app restart).
 * Safe to call repeatedly; only one disk load runs at a time.
 * Invalidate bumps the generation so an in-flight hydrate cannot restore stale data.
 */
export function hydratePlacesTripsCache() {
  if (_placesTripsHydratePromise) return _placesTripsHydratePromise;
  const gen = _placesTripsHydrateGen;
  _placesTripsHydratePromise = (async () => {
    try {
      const clusters = await _readJson(PLACES_DISK_KEY);
      if (gen !== _placesTripsHydrateGen) return null;
      if (clusters && Array.isArray(clusters.places) && !_uiMemoryCache.placeClusters) {
        _uiMemoryCache.placeClusters = clusters;
      }

      const allKeys = await AsyncStorage.getAllKeys().catch(() => []);
      if (gen !== _placesTripsHydrateGen) return null;

      const itemKeys = allKeys.filter((k) => k.startsWith(PLACE_ITEMS_DISK_PREFIX));
      const tripKeys = allKeys.filter((k) => k.startsWith(TRIPS_DISK_PREFIX));
      const mediaKeys = allKeys.filter((k) => k.startsWith(TRIP_MEDIA_DISK_PREFIX));

      if (itemKeys.length) {
        const pairs = await AsyncStorage.multiGet(itemKeys);
        if (gen !== _placesTripsHydrateGen) return null;
        for (const [key, raw] of pairs) {
          if (!raw) continue;
          try {
            const clusterKey = key.slice(PLACE_ITEMS_DISK_PREFIX.length);
            if (!_uiMemoryCache.placeItems[clusterKey]) {
              _uiMemoryCache.placeItems[clusterKey] = JSON.parse(raw);
            }
          } catch { /* ignore corrupt entries */ }
        }
      }

      if (tripKeys.length) {
        const pairs = await AsyncStorage.multiGet(tripKeys);
        if (gen !== _placesTripsHydrateGen) return null;
        for (const [key, raw] of pairs) {
          if (!raw) continue;
          try {
            let sourceId = key.slice(TRIPS_DISK_PREFIX.length);
            if (sourceId === '_default') sourceId = '';
            const parsed = JSON.parse(raw);
            if (!_uiMemoryCache.trips[sourceId]) {
              _uiMemoryCache.trips[sourceId] = parsed;
            }
            if (sourceId && !_uiMemoryCache.trips['']) {
              _uiMemoryCache.trips[''] = parsed;
            }
          } catch { /* ignore */ }
        }
      }

      if (mediaKeys.length) {
        const pairs = await AsyncStorage.multiGet(mediaKeys);
        if (gen !== _placesTripsHydrateGen) return null;
        for (const [key, raw] of pairs) {
          if (!raw) continue;
          try {
            const tripId = key.slice(TRIP_MEDIA_DISK_PREFIX.length);
            if (!_uiMemoryCache.tripMedia[tripId]) {
              _uiMemoryCache.tripMedia[tripId] = JSON.parse(raw);
            }
          } catch { /* ignore */ }
        }
      }
    } catch (err) {
      console.warn('[Downloader] Places/trips cache hydrate failed:', err);
    }
    if (gen !== _placesTripsHydrateGen) return null;
    return {
      placeClusters: _uiMemoryCache.placeClusters,
      trips: _uiMemoryCache.trips[''] || Object.values(_uiMemoryCache.trips)[0] || null,
    };
  })();
  return _placesTripsHydratePromise;
}

/** Clear detail caches only (keep list caches). Used after a successful list refresh. */
export async function invalidatePlacesTripsDetailCache() {
  _uiMemoryCache.placeItems = {};
  _uiMemoryCache.tripMedia = {};
  await _clearDiskByPrefixes([PLACE_ITEMS_DISK_PREFIX, TRIP_MEDIA_DISK_PREFIX]);
}

/** Clear in-memory + disk places/trips caches. */
export async function invalidatePlacesTripsCache() {
  _placesTripsHydrateGen += 1;
  _placesTripsHydratePromise = null;
  _uiMemoryCache.placeClusters = null;
  _uiMemoryCache.placeItems = {};
  _uiMemoryCache.trips = {};
  _uiMemoryCache.tripMedia = {};
  await _clearDiskByPrefixes(
    [PLACE_ITEMS_DISK_PREFIX, TRIPS_DISK_PREFIX, TRIP_MEDIA_DISK_PREFIX],
    [PLACES_DISK_KEY],
  );
}

/**
 * @param {string | null} [sortBy=null]
 * @param {string | null} [sortDir=null]
 */
export function getCachedFeed(sortBy = null, sortDir = null) {
  const knownAvailable = getCachedServerAvailable();
  const expectedMode = knownAvailable === null ? null : (knownAvailable ? 'server' : 'p2p');
  if (sortBy && sortDir) {
    const key = `${sortBy}:${sortDir}`;
    const entry = _uiMemoryCache.feedBySort[key] || null;
    if (!entry) return null;
    if (expectedMode && entry.mode && entry.mode !== expectedMode) return null;
    return entry;
  }
  const entry = _uiMemoryCache.feed;
  if (!entry) return null;
  if (expectedMode && entry.mode && entry.mode !== expectedMode) return null;
  return entry;
}

/**
 * Hydrate page-0 server feed cache from AsyncStorage for a specific sort order.
 * Returns null immediately when already known to be in offline/P2P mode so dead
 * server image URLs never flash during offline cold starts.
 * @param {string} [sortBy='date']
 * @param {string} [sortDir='desc']
 * @returns {Promise<{items: Array<any>, has_more: boolean, total: number, mode?: string} | null>}
 */
export async function hydrateFeedCache(sortBy = 'date', sortDir = 'desc') {
  if (getCachedServerAvailable() === false) {
    return null;
  }
  const safeSortBy = sortBy || 'date';
  const safeSortDir = sortDir || 'desc';
  const key = `${safeSortBy}:${safeSortDir}`;
  const mem = _uiMemoryCache.feedBySort[key];
  if (mem && (!mem.mode || mem.mode === 'server')) {
    return mem;
  }
  const disk = await _readJson(`${FEED_DISK_CACHE_PREFIX}${key}`);
  if (disk && Array.isArray(disk.items)) {
    const tagged = { ...disk, mode: 'server' };
    _uiMemoryCache.feedBySort[key] = tagged;
    if (!_uiMemoryCache.feed || _uiMemoryCache.feed.mode === 'server') {
      _uiMemoryCache.feed = tagged;
    }
    return tagged;
  }
  return null;
}

/**
 * Hydrate local P2P feed items directly (0ms, zero network) for offline/P2P cold starts.
 * @returns {Promise<{items: Array<any>, has_more: boolean, total: number, is_p2p: boolean, mode: string}>}
 */
export async function hydrateP2PFeedCache() {
  const p2pPosts = await getLocalP2PFeedDisplayItems();
  return {
    items: p2pPosts,
    has_more: false,
    total: p2pPosts.length,
    is_p2p: true,
    mode: 'p2p',
  };
}

export function invalidateFeedCache() {
  _uiMemoryCache.feed = null;
  _uiMemoryCache.feedBySort = {};
  _uiMemoryCache.reelsFeed = {};
  void _clearDiskByPrefixes([FEED_DISK_CACHE_PREFIX]);
}

/**
 * Surgically update reaction/comment counts in cached feed snapshots without
 * evicting the cache (keeps cold starts instant and accurate after likes/comments).
 * @param {number | string} mediaId
 * @param {{ counts?: Record<string, number>, user_reactions?: string[], comment_count?: number, comment_delta?: number }} patch
 */
export function patchFeedCacheSocial(mediaId, patch) {
  if (mediaId == null || !patch) return;
  const targetStr = String(mediaId);
  const applyToEntry = (entry) => {
    if (!entry || !Array.isArray(entry.items)) return false;
    let changed = false;
    const nextItems = entry.items.map((it) => {
      const idMatch =
        String(it?.media_id ?? '') === targetStr ||
        String(it?.group_id ?? '') === targetStr ||
        String(it?.share_id ?? '') === targetStr;
      if (!idMatch) return it;
      changed = true;
      const next = { ...it };
      if (patch.counts && typeof patch.counts === 'object') {
        next.reaction_counts = patch.counts;
      }
      if (Array.isArray(patch.user_reactions)) {
        next.user_reactions = patch.user_reactions;
      }
      if (typeof patch.comment_count === 'number' && patch.comment_count >= 0) {
        next.comment_count = patch.comment_count;
      } else if (typeof patch.comment_delta === 'number') {
        next.comment_count = Math.max(0, (Number(it.comment_count) || 0) + patch.comment_delta);
      }
      return next;
    });
    if (changed) {
      entry.items = nextItems;
    }
    return changed;
  };

  applyToEntry(_uiMemoryCache.feed);
  for (const [sortKey, entry] of Object.entries(_uiMemoryCache.feedBySort)) {
    const changed = applyToEntry(entry);
    if (changed && (!entry.mode || entry.mode === 'server')) {
      _persistJson(`${FEED_DISK_CACHE_PREFIX}${sortKey}`, {
        items: entry.items,
        has_more: Boolean(entry.has_more),
        total: Number(entry.total ?? entry.items.length),
      });
    }
  }
}

export function getCachedReelsFeed(section = 'for-you') {
  return _uiMemoryCache.reelsFeed[section] || null;
}

export function getCachedBrowseFiles(prefix = '') {
  return _uiMemoryCache.browse[prefix] || null;
}

export function invalidateBrowseCache() {
  _uiMemoryCache.browse = {};
  _uiMemoryCache.timeline = {};
  void _clearDiskByPrefixes([TIMELINE_DISK_CACHE_PREFIX]);
}

export function getCachedTimeline(sourceKey) {
  if (!sourceKey) return null;
  return _uiMemoryCache.timeline[sourceKey] || null;
}

export async function hydrateTimelineCache(sourceKey) {
  if (!sourceKey) return null;
  const mem = _uiMemoryCache.timeline[sourceKey];
  if (mem) return mem;
  const disk = await _readJson(`${TIMELINE_DISK_CACHE_PREFIX}${sourceKey}`);
  if (disk && Array.isArray(disk.files)) {
    _uiMemoryCache.timeline[sourceKey] = disk;
    return disk;
  }
  return null;
}

export function saveTimelineCache(sourceKey, payload) {
  if (!sourceKey || !payload || !Array.isArray(payload.files)) return;
  const compact = {
    files: payload.files.slice(0, TIMELINE_DISK_CACHE_LIMIT),
    has_more: Boolean(payload.has_more || payload.files.length > TIMELINE_DISK_CACHE_LIMIT),
    next_cursor: payload.next_cursor || null,
    month_counts: Array.isArray(payload.month_counts) ? payload.month_counts : [],
    total: Number(payload.total ?? payload.files.length),
  };
  _uiMemoryCache.timeline[sourceKey] = compact;
  _persistJson(`${TIMELINE_DISK_CACHE_PREFIX}${sourceKey}`, compact);
}

/**
 * @param {string | null} [sourceKey=null]
 */
export function invalidateTimelineCache(sourceKey = null) {
  if (sourceKey) {
    delete _uiMemoryCache.timeline[sourceKey];
    _removeDiskKey(`${TIMELINE_DISK_CACHE_PREFIX}${sourceKey}`);
    return;
  }
  _uiMemoryCache.timeline = {};
  void _clearDiskByPrefixes([TIMELINE_DISK_CACHE_PREFIX]);
}

export function getCachedBrowseSharedFiles(sourceId, prefix = '') {
  const key = `${sourceId}:${prefix}`;
  return _uiMemoryCache.browseShared[key] || null;
}

export function getCachedRecentMemories(days = 7) {
  _ensureMemoriesCacheFresh();
  return _uiMemoryCache.recentMemories[days] || null;
}

export function getCachedTodaysMemories() {
  _ensureMemoriesCacheFresh();
  return _uiMemoryCache.todaysMemories;
}

export function invalidateMemoriesCache() {
  _uiMemoryCache.recentMemories = {};
  _uiMemoryCache.todaysMemories = null;
  _uiMemoryCache._memoriesDateKey = null;
}

function _localDateKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Query params so Docker (often UTC) resolves On-This-Day on the phone's calendar. */
function _clientCalendarQuery() {
  const localDate = _localDateKey();
  const tzOffset = new Date().getTimezoneOffset();
  return `local_date=${encodeURIComponent(localDate)}&tz_offset_minutes=${encodeURIComponent(tzOffset)}`;
}

function _ensureMemoriesCacheFresh() {
  const key = _localDateKey();
  if (_uiMemoryCache._memoriesDateKey !== key) {
    // Drop yesterday's payload, but do NOT stamp the new date key until a
    // successful fetch — otherwise a failed midnight refresh looks "fresh"
    // with an empty cache and silent focus reloads stop retrying meaningfully.
    _uiMemoryCache.recentMemories = {};
    _uiMemoryCache.todaysMemories = null;
  }
}

export function getCachedPlaceClusters() {
  return _uiMemoryCache.placeClusters;
}

export function getCachedPlaceItems(clusterKey) {
  return _uiMemoryCache.placeItems[clusterKey] || null;
}

export function getCachedQuizRound() {
  return _uiMemoryCache.quizRound;
}

export function getCachedRouletteItem() {
  return _uiMemoryCache.roulette;
}

export function getCachedYearWrapped(year) {
  return _uiMemoryCache.wrapped[year] || null;
}

export function getCachedTrips(sourceId = '') {
  return _uiMemoryCache.trips[sourceId] || null;
}

export function getCachedTripMedia(tripId) {
  return _uiMemoryCache.tripMedia[tripId] || _uiMemoryCache.tripMedia[String(tripId)] || null;
}

/**
 * Return the most recently loaded server config synchronously (or null before first load).
 * @returns {{ ip: string, rawIp: string, port: string, key: string, deviceId: string } | null}
 */
export function getCachedConfig() {
  return _cachedConfig;
}

export async function getConfig() {
  const [rawIp, port, apiKey, deviceId, deviceToken] = await Promise.all([
    getServerIp(), getServerPort(), getApiKey(), getDeviceId(), getDeviceToken(),
  ]);
  const ip = formatHostForUrl(rawIp);
  const cfg = { ip, rawIp, port, key: deviceToken || apiKey, deviceId };
  _cachedConfig = cfg;
  return cfg;
}

export function buildPreviewUrl(config, relativePath, sourceMode, sourceId) {
  if (sourceMode === 'shared' && isLocalDriveSource(sourceId)) {
    const fileId = String(relativePath).split('/')[0];
    return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(DRIVE_API_KEY)}`;
  }
  if (!config || !config.ip || !config.port) return '';
  const host = formatHostForUrl(config.ip);
  if (sourceMode === 'shared' && sourceId) {
    return `http://${host}:${config.port}/shared/${encodeURIComponent(sourceId)}/download?relative_path=${encodeURIComponent(relativePath)}&device_id=${encodeURIComponent(config.deviceId)}&token=${encodeURIComponent(config.key)}`;
  }
  return `http://${host}:${config.port}/files/download?relative_path=${encodeURIComponent(relativePath)}&device_id=${encodeURIComponent(config.deviceId)}&token=${encodeURIComponent(config.key)}`;
}

export function buildVideoPreviewUrl(config, relativePath, sourceMode, sourceId) {
  if (sourceMode === 'shared' && isLocalDriveSource(sourceId)) {
    const fileId = String(relativePath).split('/')[0];
    return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(DRIVE_API_KEY)}`;
  }
  if (!config || !config.ip || !config.port) return '';
  const host = formatHostForUrl(config.ip);
  if (sourceMode === 'shared' && sourceId) {
    return `http://${host}:${config.port}/shared/${encodeURIComponent(sourceId)}/preview?relative_path=${encodeURIComponent(relativePath)}&device_id=${encodeURIComponent(config.deviceId)}&token=${encodeURIComponent(config.key)}`;
  }
  return `http://${host}:${config.port}/files/preview?relative_path=${encodeURIComponent(relativePath)}&device_id=${encodeURIComponent(config.deviceId)}&token=${encodeURIComponent(config.key)}`;
}

/**
 * @param {any} config
 * @param {string} relativePath
 * @param {string} sourceMode
 * @param {string | null | undefined} sourceId
 * @param {'grid' | 'feed' | null} [size=null]
 */
export function buildThumbnailUrl(config, relativePath, sourceMode, sourceId, size = null) {
  if (sourceMode === 'shared' && isLocalDriveSource(sourceId)) {
    const fileId = String(relativePath).split('/')[0];
    const sz = size === 'grid' ? 'w320' : size === 'feed' ? 'w1280' : 'w640';
    return `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=${sz}`;
  }
  if (!config || !config.ip || !config.port) return '';
  const host = formatHostForUrl(config.ip);
  const sizeParam = size === 'grid' || size === 'feed' ? `&size=${size}` : '';
  if (sourceMode === 'shared' && sourceId) {
    return `http://${host}:${config.port}/shared/${encodeURIComponent(sourceId)}/thumbnail?relative_path=${encodeURIComponent(relativePath)}&device_id=${encodeURIComponent(config.deviceId)}&token=${encodeURIComponent(config.key)}${sizeParam}`;
  }
  return `http://${host}:${config.port}/files/thumbnail?relative_path=${encodeURIComponent(relativePath)}&device_id=${encodeURIComponent(config.deviceId)}&token=${encodeURIComponent(config.key)}${sizeParam}`;
}

// Device-to-device share serving — addressed by share_id (no relative_path exposed).
export function buildShareDownloadUrl(config, shareId) {
  if (!config || !config.ip || !config.port) return '';
  const host = formatHostForUrl(config.ip);
  return `http://${host}:${config.port}/share/${encodeURIComponent(shareId)}/download?device_id=${encodeURIComponent(config.deviceId)}&token=${encodeURIComponent(config.key)}`;
}

export function buildSharePreviewUrl(config, shareId) {
  if (typeof shareId === 'string' && (shareId.startsWith('file:') || shareId.startsWith('content:') || shareId.startsWith('http:') || shareId.startsWith('https:'))) {
    return shareId;
  }
  if (!config || !config.ip || !config.port) return '';
  const host = formatHostForUrl(config.ip);
  return `http://${host}:${config.port}/share/${encodeURIComponent(shareId)}/preview?device_id=${encodeURIComponent(config.deviceId)}&token=${encodeURIComponent(config.key)}`;
}

/**
 * @param {any} config
 * @param {string | number | null | undefined} shareId
 * @param {string | null} [size=null]
 */
export function buildShareThumbnailUrl(config, shareId, size = null) {
  if (typeof shareId === 'string' && (shareId.startsWith('file:') || shareId.startsWith('content:') || shareId.startsWith('http:') || shareId.startsWith('https:'))) {
    return shareId;
  }
  if (!config || !config.ip || !config.port) return '';
  const host = formatHostForUrl(config.ip);
  const sizeParam = size === 'feed' ? '&size=feed' : '';
  return `http://${host}:${config.port}/share/${encodeURIComponent(shareId)}/thumbnail?device_id=${encodeURIComponent(config.deviceId)}&token=${encodeURIComponent(config.key)}${sizeParam}`;
}

export async function warmVideoPreviews(relativePaths, sourceMode, sourceId) {
  if (!relativePaths || relativePaths.length === 0) return { ok: true, scheduled: 0 };
  if (sourceMode === 'shared' && isLocalDriveSource(sourceId)) return { ok: true, scheduled: 0 };
  const { ip, port, key, deviceId } = await getConfig();

  const basePath = (sourceMode === 'shared' && sourceId)
    ? `/shared/${encodeURIComponent(sourceId)}/warm_previews`
    : `/files/warm_previews`;

  const url = `http://${ip}:${port}${basePath}?device_id=${encodeURIComponent(deviceId)}&token=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ relative_paths: relativePaths }),
  });

  // Endpoint schedules work in background and should return quickly.
  try {
    return await res.json();
  } catch {
    return { ok: res.ok, scheduled: 0 };
  }
}


function isNetworkFailure(err) {
  // AbortError covers both explicit aborts and our timeout-triggered aborts.
  if (err?.name === 'AbortError') return true;
  const msg = String(err?.message || err || '').toLowerCase();
  return msg.includes('network') || msg.includes('fetch failed') || msg.includes('failed to fetch')
    || msg.includes('unknownhost') || msg.includes('econnrefused') || msg.includes('enotfound')
    || msg.includes('connection abort') || msg.includes('timeout') || msg.includes('timed out');
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`Request failed (${res.status})`);
    return await res.json();
  } catch (err) {
    clearTimeout(timer);
    if (err?.name === 'AbortError') throw new Error('Request timed out — server is busy, try again.');
    if (isNetworkFailure(err)) throw new Error("Can't reach the server. Check it's running and you're on the right network.");
    throw err;
  }
}

/**
 * Mesh-aware fetch wrapper.
 * On a network-level failure (not an HTTP error), attempts multi-pass mesh
 * re-discovery and retries with the newly resolved IP.
 *
 * @param {() => Promise<{url: string, options?: object}>} buildRequest
 *   Async factory that reads the CURRENT config and returns { url, options }.
 *   Called on each attempt so the URL always uses the most-recently committed IP.
 * @param {number} [timeoutMs=15000]
 * @returns {Promise<any>} — parsed JSON
 */
async function fetchJsonWithMeshRetry(buildRequest, timeoutMs = 15000) {
  const attempt = async () => {
    const { url, options = {} } = await buildRequest();
    return fetchJsonWithTimeout(url, options, timeoutMs);
  };

  try {
    return await attempt();
  } catch (firstErr) {
    if (!isNetworkFailure(firstErr)) throw firstErr;

    // Pass 1: Quick mesh failover resolution
    console.log('[Downloader] Network failure. Attempting mesh failover resolution (pass 1)...');
    await new Promise((r) => setTimeout(r, 300));
    let resolved = await resolveReachableServer({ timeoutMs: 2000 }).catch(() => ({ ok: false }));
    if (resolved.ok) {
      try {
        return await attempt();
      } catch (retryErr) {
        if (!isNetworkFailure(retryErr)) throw retryErr;
      }
    }

    // Pass 2: Forced mesh failover resolution with sweep
    console.log('[Downloader] Attempting forced mesh failover resolution (pass 2)...');
    await new Promise((r) => setTimeout(r, 800));
    resolved = await resolveReachableServer({ force: true, timeoutMs: 2500, subnetSweep: true }).catch(() => ({ ok: false }));
    if (resolved.ok) {
      return await attempt();
    }

    throw firstErr;
  }
}

export async function withDownloadMeshRetry(downloadAttempt) {
  try {
    return await downloadAttempt();
  } catch (err) {
    if (isNetworkFailure(err)) {
      await new Promise((r) => setTimeout(r, 300));
      let resolved = await resolveReachableServer({ timeoutMs: 2000 }).catch(() => ({ ok: false }));
      if (resolved.ok) {
        try {
          return await downloadAttempt();
        } catch (retryErr) {
          if (!isNetworkFailure(retryErr)) throw retryErr;
        }
      }

      await new Promise((r) => setTimeout(r, 800));
      resolved = await resolveReachableServer({ force: true, timeoutMs: 2500, subnetSweep: true }).catch(() => ({ ok: false }));
      if (resolved.ok) {
        return await downloadAttempt();
      }
    }
    throw err;
  }
}

export async function listSharedSources() {
  const localSources = await getLocalDriveSources();
  const localEntries = localSources.map(s => ({ id: s.id, label: s.label, type: 'google_drive', local: true }));
  if (!(await isServerMode())) return localEntries;
  if (!(await getServerIp())) return localEntries;
  try {
    const remote = await fetchJsonWithMeshRetry(async () => {
      const { ip, port, key, deviceId } = await getConfig();
      return {
        url: `http://${ip}:${port}/shared/list?device_id=${encodeURIComponent(deviceId)}`,
        options: { headers: { Authorization: `Bearer ${key}` } },
      };
    });
    const remoteSources = remote.sources ?? [];
    for (const source of remoteSources) {
      if (source.type !== 'google_drive' || !source.drive_folder_id || !source.drive_link) continue;
      if (!localSources.some(local => local.folderId === source.drive_folder_id)) {
        localSources.push({
          id: `local_drive_${source.drive_folder_id}`,
          folderId: source.drive_folder_id,
          link: source.drive_link,
          label: source.label || 'Google Drive Folder',
        });
      }
    }
    await AsyncStorage.setItem(DRIVE_SOURCES_KEY, JSON.stringify(localSources)).catch(() => {});
    const remoteIds = new Set(remoteSources.map(s => s.id));
    const remoteDriveIds = new Set(remoteSources.map(s => s.drive_folder_id).filter(Boolean));
    return [...remoteSources, ...localEntries.filter(s => !remoteIds.has(s.id) && !remoteDriveIds.has(localSources.find(local => local.id === s.id)?.folderId))];
  } catch {
    if (localEntries.length) return localEntries;
    throw new Error('Could not load shared folders. Check that the server is running and try again.');
  }
}

export async function addGoogleDriveSource(link, label = '', apiKey = '') {
  const folderId = driveFolderId(link);
  if (apiKey.trim()) {
    await saveGoogleDriveApiKey(apiKey);
  }
  if (await isServerMode()) {
    try {
      const saved = await fetchJsonWithMeshRetry(async () => {
        const { ip, port, key, deviceId } = await getConfig();
        return {
          url: `http://${ip}:${port}/shared/google-drive/add?device_id=${encodeURIComponent(deviceId)}`,
          options: {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ link: String(link).trim(), label: String(label).trim() || 'Google Drive Folder' }),
          },
        };
      });
      const resolvedLabel = saved.entry.label || String(label).trim() || 'Google Drive Folder';
      const sources = await getLocalDriveSources();
      if (!sources.some(s => s.folderId === folderId)) {
        sources.push({ id: `local_drive_${folderId}`, folderId, link: String(link).trim(), label: resolvedLabel });
        await AsyncStorage.setItem(DRIVE_SOURCES_KEY, JSON.stringify(sources));
      }
      return { id: saved.entry.id, label: resolvedLabel, type: 'google_drive' };
    } catch {
      // A disconnected server or a server without a Drive key still allows
      // the app to use this folder directly in offline/P2P mode.
    }
  }
  const folder = await driveRequest(`files/${encodeURIComponent(folderId)}`, {
    fields: 'id,name,mimeType', supportsAllDrives: 'true',
  });
  if (folder.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('That link is not a Google Drive folder. Paste a folder link.');
  }
  await listDriveChildren(folderId); // Validate public access before saving it.
  const sources = await getLocalDriveSources();
  const id = `local_drive_${folderId}`;
  const existing = sources.find(s => s.id === id);
  if (existing) {
    if (String(existing.label || '').trim().toLowerCase() === 'google drive folder' && folder.name) {
      existing.label = folder.name;
      await AsyncStorage.setItem(DRIVE_SOURCES_KEY, JSON.stringify(sources));
    }
    return { id, label: existing.label, type: 'google_drive', local: true };
  }
  const resolvedLabel = String(label).trim() || folder.name || 'Google Drive Folder';
  sources.push({ id, folderId, link: String(link).trim(), label: resolvedLabel });
  await AsyncStorage.setItem(DRIVE_SOURCES_KEY, JSON.stringify(sources));
  return { id, label: resolvedLabel, type: 'google_drive', local: true };
}

export async function removeGoogleDriveSource(sourceId) {
  const sources = await getLocalDriveSources();
  const next = sources.filter(source => source.id !== sourceId);
  await AsyncStorage.setItem(DRIVE_SOURCES_KEY, JSON.stringify(next));
  return next.length !== sources.length;
}

function isLocalDriveSource(sourceId) {
  return String(sourceId || '').startsWith('local_drive_');
}

export function isGoogleDriveUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return /^https:\/\/(?:www\.googleapis\.com\/drive\/v3\/files\/|drive\.google\.com\/|docs\.google\.com\/)/i.test(url);
}

export function extractDriveFileId(sourceUrl, relativePath) {
  if (typeof sourceUrl === 'string' && sourceUrl) {
    const apiMatch = sourceUrl.match(/googleapis\.com\/drive\/v3\/files\/([A-Za-z0-9_-]+)/i);
    if (apiMatch) return apiMatch[1];
    const queryMatch = sourceUrl.match(/[?&]id=([A-Za-z0-9_-]+)/i);
    if (queryMatch) return queryMatch[1];
  }
  const firstSegment = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '').split('/')[0];
  if (/^[A-Za-z0-9_-]{10,}$/.test(firstSegment)) return firstSegment;
  return '';
}

async function driveContentUrls(fileId) {
  const key = await getDriveApiKey();
  const metadata = await driveRequest(`files/${encodeURIComponent(fileId)}`, {
    fields: 'mimeType,webContentLink,exportLinks', supportsAllDrives: 'true',
  });
  const candidates = [];
  const push = (url) => {
    if (url && !candidates.includes(url)) candidates.push(url);
  };
  const exportFormat = DRIVE_EXPORT_FORMATS[metadata.mimeType];
  if (exportFormat) {
    push(metadata.exportLinks?.[exportFormat[0]]);
    if (key) {
      push(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportFormat[0])}&key=${encodeURIComponent(key)}`);
    }
    return candidates;
  }
  if (key) {
    push(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(key)}`);
  }
  push(metadata.webContentLink);
  return candidates;
}

async function driveContentUrl(fileId) {
  const urls = await driveContentUrls(fileId);
  if (!urls.length) throw new Error('Could not resolve a Google Drive download URL.');
  return urls[0];
}

/**
 * @param {string} fileId
 * @param {string} destUri
 * @param {((written: number, total: number) => void) | undefined} [onProgress]
 * @param {string | null} [fallbackUrl]
 */
export async function downloadDriveFileById(fileId, destUri, onProgress, fallbackUrl = null) {
  const candidates = [];
  const push = (url) => {
    if (url && !candidates.includes(url)) candidates.push(url);
  };
  let metadataError = null;
  try {
    const urls = await driveContentUrls(fileId);
    for (const url of urls) push(url);
  } catch (err) {
    metadataError = err;
  }
  const key = await getDriveApiKey().catch(() => '');
  if (key) {
    push(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(key)}`);
  }
  if (fallbackUrl && isGoogleDriveUrl(fallbackUrl)) {
    push(fallbackUrl);
  }
  if (!candidates.length) {
    throw metadataError || new Error('Google Drive download URL is unavailable.');
  }
  let lastError = null;
  for (const url of candidates) {
    try {
      const result = await FileSystem.createDownloadResumable(url, destUri, {}, progress => {
        onProgress?.(progress.totalBytesWritten, progress.totalBytesExpectedToWrite);
      }).downloadAsync();
      if (!result || result.status < 200 || result.status >= 300) {
        await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => undefined);
        lastError = new Error(`Google Drive download failed (${result?.status || 'unknown'}).`);
        continue;
      }
      const contentType = String(result.headers?.['Content-Type'] || result.headers?.['content-type'] || result.mimeType || '').toLowerCase();
      if (contentType.startsWith('text/html') && !/\.html?$/i.test(String(destUri || ''))) {
        await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => undefined);
        lastError = new Error('Google Drive returned a confirmation page instead of the file.');
        continue;
      }
      return result;
    } catch (err) {
      await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => undefined);
      lastError = err;
    }
  }
  throw lastError || metadataError || new Error('Google Drive download failed.');
}

function driveFilePath(item, parentPath = '') {
  const name = driveDisplayName(item.name || 'file', item.mimeType);
  const relativePath = parentPath ? `${parentPath}/${name}` : name;
  return `${item.id}/${relativePath}`;
}

function driveDisplayName(name, mimeType) {
  const format = DRIVE_EXPORT_FORMATS[mimeType];
  return format && !String(name).toLowerCase().endsWith(format[1]) ? `${name}${format[1]}` : name;
}

function driveTimestamp(value) {
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

async function driveFilesForFolder(folderId, basePath = '') {
  const result = [];
  const queue = [{ id: folderId, parentPath: String(basePath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') }];
  while (queue.length) {
    const { id: current, parentPath } = queue.pop();
    const children = await listDriveChildren(current);
    for (const item of children) {
      const relativePath = parentPath ? `${parentPath}/${item.name}` : item.name;
      if (item.mimeType === 'application/vnd.google-apps.folder') queue.push({ id: item.id, parentPath: relativePath });
      else result.push({
        path: driveFilePath(item, parentPath),
        name: driveDisplayName(item.name, item.mimeType),
        drive_id: item.id,
        mime_type: item.mimeType,
        web_content_link: item.webContentLink || null,
        thumbnail_link: item.thumbnailLink || null,
        size: Number(item.size || 0),
        modified_time: driveTimestamp(item.modifiedTime),
      });
    }
  }
  return result;
}

export async function listSharedFiles(sourceId, prefix = '') {
  if (isLocalDriveSource(sourceId)) {
    const normPrefix = String(prefix || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const slashIdx = normPrefix.indexOf('/');
    const folderId = normPrefix
      ? (slashIdx >= 0 ? normPrefix.slice(0, slashIdx) : normPrefix)
      : sourceId.slice('local_drive_'.length);
    const basePath = slashIdx >= 0 ? normPrefix.slice(slashIdx + 1) : '';
    return driveFilesForFolder(folderId, basePath);
  }
  const query = prefix ? `&prefix=${encodeURIComponent(prefix)}` : '';
  const data = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/shared/${encodeURIComponent(sourceId)}/files?device_id=${encodeURIComponent(deviceId)}${query}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  }, 30000);
  if (data.warning) console.warn('[SharedDir]', data.warning);
  return data.files ?? [];
}

export async function listServerFiles(prefix = '', options = {}) {
  const missingOnly = Boolean(options?.missingOnly);
  const data = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/files/list?device_id=${encodeURIComponent(deviceId)}${prefix ? `&prefix=${encodeURIComponent(prefix)}` : ''}${missingOnly ? '&missing_only=true' : ''}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  }, 30000);
  return data.files ?? [];
}

/**
 * Fetch one keyset-paginated slice of newest-first timeline files.
 * Falls back cleanly on older servers that do not expose /timeline (HTTP 404).
 * @param {{
 *   sourceMode?: 'phone' | 'shared',
 *   sourceId?: string | null,
 *   limit?: number,
 *   beforeTs?: number | null,
 *   beforePath?: string | null,
 *   includeMonths?: boolean,
 *   missingOnly?: boolean,
 * }} [options]
 */
export async function listTimelinePage(options = {}) {
  const sourceMode = options?.sourceMode === 'shared' ? 'shared' : 'phone';
  const sourceId = options?.sourceId || '';
  const limit = Math.max(1, Math.min(Number(options?.limit || 150), 500));
  const includeMonths = Boolean(options?.includeMonths);
  const missingOnly = Boolean(options?.missingOnly);
  const hasBeforeTs = options?.beforeTs !== null && options?.beforeTs !== undefined;
  const beforeTs = hasBeforeTs ? Number(options.beforeTs) : null;
  const beforePath = options?.beforePath ? String(options.beforePath) : '';

  const qs = new URLSearchParams();
  qs.set('limit', String(limit));
  if (hasBeforeTs && Number.isFinite(beforeTs)) qs.set('before_ts', String(Math.floor(beforeTs)));
  if (beforePath) qs.set('before_path', beforePath);
  if (includeMonths) {
    qs.set('include_months', 'true');
    qs.set('tz_offset_minutes', String(new Date().getTimezoneOffset()));
  }
  if (sourceMode === 'phone' && missingOnly) qs.set('missing_only', 'true');

  try {
    const data = await fetchJsonWithMeshRetry(async () => {
      const { ip, port, key, deviceId } = await getConfig();
      qs.set('device_id', deviceId);
      const basePath = sourceMode === 'shared' && sourceId
        ? `/shared/${encodeURIComponent(sourceId)}/timeline`
        : '/files/timeline';
      return {
        url: `http://${ip}:${port}${basePath}?${qs.toString()}`,
        options: { headers: { Authorization: `Bearer ${key}` } },
      };
    }, 20000);
    return {
      files: Array.isArray(data?.files) ? data.files : [],
      has_more: Boolean(data?.has_more),
      next_cursor: data?.next_cursor || null,
      month_counts: Array.isArray(data?.month_counts) ? data.month_counts : undefined,
      total: typeof data?.total === 'number' ? data.total : undefined,
      paginated: true,
    };
  } catch (err) {
    // Backwards-compatibility: if talking to an older server without /timeline,
    // gracefully fall back to the full list endpoint when loading the first page.
    if (!hasBeforeTs && String(err?.message || '').includes('(404)')) {
      const all = sourceMode === 'shared' && sourceId
        ? await listSharedFiles(sourceId)
        : await listServerFiles('', { missingOnly });
      return {
        files: Array.isArray(all) ? all : [],
        has_more: false,
        next_cursor: null,
        month_counts: undefined,
        total: Array.isArray(all) ? all.length : 0,
        paginated: false,
      };
    }
    throw err;
  }
}

export async function searchFiles(query, options = {}) {
  const missingOnly = Boolean(options?.missingOnly);
  const data = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/files/search?device_id=${encodeURIComponent(deviceId)}&q=${encodeURIComponent(query)}${missingOnly ? '&missing_only=true' : ''}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  }, 15000);
  return data.files ?? [];
}

export async function searchSharedFiles(sourceId, query) {
  if (isLocalDriveSource(sourceId)) {
    const all = await listSharedFiles(sourceId);
    return all.filter(f => f.name.toLowerCase().includes(String(query || '').toLowerCase()));
  }
  const data = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/shared/${encodeURIComponent(sourceId)}/search?q=${encodeURIComponent(query)}&device_id=${encodeURIComponent(deviceId)}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  }, 15000);
  return data.files ?? [];
}

export async function browseFiles(prefix = '', options = {}) {
  const missingOnly = Boolean(options?.missingOnly);
  const isServer = await isServerMode();
  if (!isServer) {
    return { folders: [], files: [] };
  }
  try {
    const res = await fetchJsonWithMeshRetry(async () => {
      const { ip, port, key, deviceId } = await getConfig();
      return {
        url: `http://${ip}:${port}/files/browse?device_id=${encodeURIComponent(deviceId)}&prefix=${encodeURIComponent(prefix)}${missingOnly ? '&missing_only=true' : ''}`,
        options: { headers: { Authorization: `Bearer ${key}` } },
      };
    });
    // Keep normal browse cache isolated from filtered missing-only views.
    if (!missingOnly && res && (Array.isArray(res.folders) || Array.isArray(res.files))) {
      _uiMemoryCache.browse[prefix] = res;
    }
    return res;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
    }
    throw err;
  }
}

async function _manageServerFiles(endpoint, paths = [], options = {}) {
  const isServer = await isServerMode();
  if (!isServer) {
    throw new Error('Server is offline. Connect to the backup server to manage backed-up files.');
  }
  const normalizedPaths = Array.isArray(paths) ? paths.filter(Boolean) : [];
  const normalizedFolders = Array.isArray(options?.folders) ? options.folders.filter(Boolean) : [];
  const missingOnly = Boolean(options?.missingOnly);
  try {
    const res = await fetchJsonWithMeshRetry(async () => {
      const { ip, port, key, deviceId } = await getConfig();
      return {
        url: `http://${ip}:${port}${endpoint}`,
        options: {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            device_id: deviceId,
            paths: normalizedPaths,
            folders: normalizedFolders,
            missing_only: missingOnly,
          }),
        },
      };
    }, 60000);
    invalidateBrowseCache();
    invalidateMemoriesCache();
    return res;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
    }
    throw err;
  }
}

/**
 * Remove selected Phone backup entries from the server DB only (keeps disk files intact).
 * Re-uploading the same file adds it back on the next backup sync.
 */
export async function removeServerFiles(paths = [], options = {}) {
  return _manageServerFiles('/files/remove', paths, options);
}

/**
 * Permanently delete selected Phone backup files from both server disk and DB.
 * Re-uploading the same file adds it back on the next backup sync.
 */
export async function deleteServerFiles(paths = [], options = {}) {
  return _manageServerFiles('/files/delete', paths, options);
}

export async function browseSharedFiles(sourceId, prefix = '') {
  if (isLocalDriveSource(sourceId)) {
    const folderId = prefix ? prefix.split('/')[0] : sourceId.slice('local_drive_'.length);
    const parentPath = prefix ? prefix.split('/').slice(1).join('/') : '';
    const children = await listDriveChildren(folderId);
    return {
      folders: children.filter(f => f.mimeType === 'application/vnd.google-apps.folder').map(f => ({ name: f.name, path: `${f.id}/${parentPath ? `${parentPath}/` : ''}${f.name}` })),
      files: children.filter(f => f.mimeType !== 'application/vnd.google-apps.folder').map(f => ({ name: driveDisplayName(f.name, f.mimeType), path: driveFilePath(f, parentPath), size: Number(f.size || 0), modified_time: driveTimestamp(f.modifiedTime) })),
    };
  }
  const isServer = await isServerMode();
  if (!isServer) {
    return { folders: [], files: [] };
  }
  try {
    const res = await fetchJsonWithMeshRetry(async () => {
      const { ip, port, key, deviceId } = await getConfig();
      return {
        url: `http://${ip}:${port}/shared/${encodeURIComponent(sourceId)}/browse?device_id=${encodeURIComponent(deviceId)}&prefix=${encodeURIComponent(prefix)}`,
        options: { headers: { Authorization: `Bearer ${key}` } },
      };
    });
    if (res && (Array.isArray(res.folders) || Array.isArray(res.files))) {
      _uiMemoryCache.browseShared[`${sourceId}:${prefix}`] = res;
    }
    return res;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
    }
    throw err;
  }
}


async function _assertDownloadOk(result, destUri) {
  if (!result || typeof result.status !== 'number' || result.status < 200 || result.status >= 300) {
    if (destUri) {
      await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => undefined);
    }
    throw new Error(`Download failed (${result?.status ?? 'unknown'})`);
  }
  return result;
}

/**
 * Download a single file from the server.
 * @param {string} relativePath  — the path key as stored in the server DB
 * @param {string} destUri       — local file URI to write into
 * @param {(written: number, total: number) => void} [onProgress]
 * @returns {Promise<FileSystem.FileSystemDownloadResult>}
 */
export async function downloadFile(relativePath, destUri, onProgress) {
  return withDownloadMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    const url =
      `http://${ip}:${port}/files/download` +
      `?relative_path=${encodeURIComponent(relativePath)}` +
      `&device_id=${encodeURIComponent(deviceId)}`;

    const downloadResumable = FileSystem.createDownloadResumable(
      url,
      destUri,
      { headers: { Authorization: `Bearer ${key}` } },
      (progress) => {
        onProgress?.(progress.totalBytesWritten, progress.totalBytesExpectedToWrite);
      },
    );
    const result = await downloadResumable.downloadAsync();
    return _assertDownloadOk(result, destUri);
  });
}

function localDriveVideoUrl(file, apiKeyOverride = '') {
  const apiKey = apiKeyOverride || DRIVE_API_KEY;
  if (apiKey) {
    return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.drive_id)}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(apiKey)}`;
  }
  return file.web_content_link || '';
}

function localDriveReelId(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) || 1;
}

async function getLocalDriveVideoReels() {
  const sources = await getLocalDriveSources();
  const cacheKey = sources.map(source => `${source.id}:${source.label || ''}`).sort().join('|');
  if (_localDriveReelCache.key === cacheKey && _localDriveReelCache.expiresAt > Date.now()) {
    return _localDriveReelCache.reels;
  }
  const apiKey = await getDriveApiKey();
  const folders = await Promise.all(sources.map(async source => {
    try {
      const files = await driveFilesForFolder(source.folderId);
      return files
        .filter(file => String(file.mime_type || '').toLowerCase().startsWith('video/') || /\.(mp4|mov|avi|mkv|webm|3gp|m4v|wmv)$/i.test(file.name || file.path))
        .map(file => {
          const identity = `${source.folderId}:${file.drive_id}`;
          const uri = localDriveVideoUrl(file, apiKey);
          return {
            reel_id: `local-drive:${identity}`,
            share_id: localDriveReelId(identity),
            path: file.path,
            shared_by: source.label || 'Shared folder',
            shared_by_device_id: `local:${source.id}`,
            is_repost: false,
            user_has_reposted: false,
            original_author: { device_id: `local:${source.id}`, name: source.label || 'Shared folder', display_name: source.label || 'Shared folder' },
            reposted_by: null,
            caption: null,
            created_at: file.modified_time || 0,
            reaction_counts: {},
            user_reactions: [],
            comment_count: 0,
            repost_count: 0,
            view_count: 0,
            duration: 0,
            quality_score: 0,
            tokens: [],
            size: file.size || 0,
            is_own_post: false,
            is_saved: false,
            is_unseen: false,
            group_id: null,
            uri,
            thumb_uri: file.thumbnail_link || uri,
            library_source: 'reel_shared',
            source_type: 'shared',
            source_key: source.id,
            is_local_drive: true,
          };
        });
    } catch (error) {
      console.warn(`[SharedReels] Could not list local Drive folder ${source.id}:`, error?.message || error);
      return [];
    }
  }));
  const reels = folders.flat().sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  _localDriveReelCache = { key: cacheKey, reels, expiresAt: Date.now() + 30000 };
  return reels;
}

async function getOfflineSharedReels(offset, limit, cachedResponse = null) {
  const driveReels = await getLocalDriveVideoReels();
  const cachedReels = Array.isArray(cachedResponse?.reels) ? cachedResponse.reels : [];
  const drivePaths = new Set(driveReels.map(reel => reel.path));
  const combined = [
    ...driveReels,
    ...cachedReels.filter(reel => !drivePaths.has(reel.path)),
  ].sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  return {
    reels: combined.slice(offset, offset + limit),
    has_more: offset + limit < combined.length || Boolean(cachedResponse?.has_more),
    total: combined.length,
    next_offset: Math.min(offset + limit, combined.length),
  };
}

/**
 * Build the full authenticated URL for a file — used by the preview modal
 * to pass directly to expo-video (video) or FileSystem.downloadAsync (images).
 *
 * @param {string} relativePath — the path key as stored in the server DB
 * @returns {Promise<string>}   — a fully-qualified http:// URL with auth baked-in
 *                                 NOTE: auth is sent via query param as a fallback
 *                                 because expo-video does not support custom headers on
 *                                 Android. The server must accept ?token= as well.
 */
export async function getFilePreviewUrl(relativePath) {
  const { ip, port, key, deviceId } = await getConfig();
  return (
    `http://${ip}:${port}/files/download` +
    `?relative_path=${encodeURIComponent(relativePath)}` +
    `&device_id=${encodeURIComponent(deviceId)}` +
    `&token=${encodeURIComponent(key)}`
  );
}


// ─────────────────────────────────────────────────────────────────────────────
// Shared Directories  (read-only folders configured in the Desktop app)
// ─────────────────────────────────────────────────────────────────────────────


/**
 * Download a file from a shared directory.
 * @param {string} sourceId      — the source id
 * @param {string} relativePath  — path relative to the shared dir root
 * @param {string} destUri       — local file URI to write into
 * @param {(written: number, total: number) => void} [onProgress]
 */
export async function downloadSharedFile(sourceId, relativePath, destUri, onProgress) {
  if (isLocalDriveSource(sourceId)) {
    const fileId = String(relativePath).split('/')[0];
    return downloadDriveFileById(fileId, destUri, onProgress);
  }
  return withDownloadMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    const url =
      `http://${ip}:${port}/shared/${encodeURIComponent(sourceId)}/download` +
      `?relative_path=${encodeURIComponent(relativePath)}` +
      `&device_id=${encodeURIComponent(deviceId)}`;

    const downloadResumable = FileSystem.createDownloadResumable(
      url,
      destUri,
      { headers: { Authorization: `Bearer ${key}` } },
      (progress) => {
        onProgress?.(progress.totalBytesWritten, progress.totalBytesExpectedToWrite);
      },
    );
    const result = await downloadResumable.downloadAsync();
    return _assertDownloadOk(result, destUri);
  });
}

/**
 * Download a device-to-device shared file by share_id.
 * @param {number} shareId
 * @param {string} destUri - Local file URI to save to
 * @param {(bytesWritten: number, totalBytes: number) => void} [onProgress]
 * @returns {Promise<FileSystem.FileSystemDownloadResult>}
 */
export async function downloadShareFile(shareId, destUri, onProgress) {
  const isP2P = typeof shareId === 'string' && shareId.startsWith('p2p_');
  if (isP2P) {
    try {
      const feed = await getLocalP2PFeed();
      const targetPost = (feed || []).find(p => String(p.id) === String(shareId) || (p.files || []).some(f => String(f.id) === String(shareId)));
      const file = (targetPost?.files || []).find(f => f.uri) || (targetPost?.uri ? targetPost : null);
      if (file?.uri) {
        await FileSystem.copyAsync({ from: file.uri, to: destUri });
        onProgress?.(1, 1);
        return { uri: destUri, status: 200, headers: {}, mimeType: null };
      }
    } catch (err) {
      console.warn('[Downloader] P2P downloadShareFile copy failed:', err?.message);
    }
  }

  return withDownloadMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    const url =
      `http://${ip}:${port}/share/${encodeURIComponent(shareId)}/download` +
      `?device_id=${encodeURIComponent(deviceId)}` +
      `&token=${encodeURIComponent(key)}`;
    const downloadResumable = FileSystem.createDownloadResumable(
      url,
      destUri,
      { headers: { Authorization: `Bearer ${key}` } },
      (progress) => {
        onProgress?.(progress.totalBytesWritten, progress.totalBytesExpectedToWrite);
      },
    );
    const result = await downloadResumable.downloadAsync();
    return _assertDownloadOk(result, destUri);
  });
}


/**
 * Build the full authenticated URL for a shared file preview
 * (auth via ?token= query param since expo-video doesn't support custom headers on Android).
 * @param {string} sourceId
 * @param {string} relativePath
 * @returns {Promise<string>}
 */
export async function getSharedFilePreviewUrl(sourceId, relativePath) {
  if (isLocalDriveSource(sourceId)) {
    const fileId = String(relativePath).split('/')[0];
    return driveContentUrl(fileId);
  }
  const { ip, port, key, deviceId } = await getConfig();
  return (
    `http://${ip}:${port}/shared/${encodeURIComponent(sourceId)}/download` +
    `?relative_path=${encodeURIComponent(relativePath)}` +
    `&device_id=${encodeURIComponent(deviceId)}` +
    `&token=${encodeURIComponent(key)}`
  );
}

/**
 * Fetch today's memories from the server.
 * @returns {Promise<{today: {month: number, day: number}, groups: Array<{year: number, years_ago: number, items: Array<any>}>}>}
 */
export async function getTodaysMemories() {
  _ensureMemoriesCacheFresh();
  const res = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/memories/today?device_id=${encodeURIComponent(deviceId)}&${_clientCalendarQuery()}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
  _uiMemoryCache.todaysMemories = res;
  _uiMemoryCache._memoriesDateKey = _localDateKey();
  return res;
}

/**
 * Fetch memories for today and the previous 6 days from the server.
 * @returns {Promise<{days: Array<{date: {month: number, day: number, year: number}, days_ago: number, is_today: boolean, groups: Array<{year: number, years_ago: number, items: Array<any>}>}>}>}
 */
export async function getRecentMemories(days = 7) {
  _ensureMemoriesCacheFresh();
  const res = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/memories/recent?device_id=${encodeURIComponent(deviceId)}&days=${encodeURIComponent(days)}&${_clientCalendarQuery()}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
  _uiMemoryCache.recentMemories[days] = res;
  _uiMemoryCache._memoriesDateKey = _localDateKey();
  return res;
}

/**
 * Parse JSON body; treat empty / literal null as null (flashback & roulette).
 * @param {Response} res
 */
export async function readJsonOrNull(res) {
  const text = await res.text();
  if (!text || text === 'null') return null;
  return JSON.parse(text);
}

/**
 * Fetch a round of "Guess the Year" quiz items built from backed-up photos.
 * @param {number} [count=10]
 * @param {{ mediaType?: 'all'|'photo'|'video' }} [opts]
 * @returns {Promise<{items: Array<{source_type: string, source_id: string, relative_path: string, correct_year: number, is_video?: boolean, options: number[]}>}>}
 */
export async function getQuizRound(count = 10, opts = {}) {
  const params = [`count=${encodeURIComponent(count)}`];
  if (opts?.mediaType && opts.mediaType !== 'all') {
    params.push(`media_type=${encodeURIComponent(opts.mediaType)}`);
  }
  const res = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/memories/quiz?device_id=${encodeURIComponent(deviceId)}&${params.join('&')}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
  _uiMemoryCache.quizRound = res;
  return res;
}

/**
 * Fetch a single random backed-up photo/video for Photo Roulette.
 * @param {{ mediaType?: 'all'|'photo'|'video', year?: number|null }} [opts]
 * @returns {Promise<null | {source_type: string, source_id: string, source_label: string, relative_path: string, size: number, capture_time: number|null, is_video: boolean, year: number|null}>}
 */
export async function getRouletteItem(opts = {}) {
  const params = [];
  if (opts?.mediaType && opts.mediaType !== 'all') {
    params.push(`media_type=${encodeURIComponent(opts.mediaType)}`);
  }
  if (opts?.year != null && Number.isFinite(Number(opts.year))) {
    params.push(`year=${encodeURIComponent(String(opts.year))}`);
  }
  const suffix = params.length > 0 ? `&${params.join('&')}` : '';
  const res = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/memories/roulette?device_id=${encodeURIComponent(deviceId)}${suffix}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
  _uiMemoryCache.roulette = res;
  return res;
}

/**
 * Fetch clustered "Memories from this place" groups (GPS EXIF-derived).
 * @param {{ force?: boolean }} [opts] - force=true bypasses client + server cache.
 */
export async function getPlaceClusters(opts = {}) {
  const force = !!opts?.force;
  if (!force && _uiMemoryCache.placeClusters) {
    return _uiMemoryCache.placeClusters;
  }
  const res = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    const refresh = force ? '&refresh=1' : '';
    return {
      url: `http://${ip}:${port}/memories/places?device_id=${encodeURIComponent(deviceId)}${refresh}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
  _uiMemoryCache.placeClusters = res;
  _persistJson(PLACES_DISK_KEY, res);
  return res;
}

/**
 * Fetch all items within a single place cluster.
 * @param {string} clusterKey
 * @param {{ force?: boolean }} [opts]
 */
export async function getPlaceItems(clusterKey, opts = {}) {
  const force = !!opts?.force;
  if (!force && _uiMemoryCache.placeItems[clusterKey]) {
    return _uiMemoryCache.placeItems[clusterKey];
  }
  const res = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    const refresh = force ? '&refresh=1' : '';
    return {
      url: `http://${ip}:${port}/memories/places/${encodeURIComponent(clusterKey)}?device_id=${encodeURIComponent(deviceId)}${refresh}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
  _uiMemoryCache.placeItems[clusterKey] = res;
  _persistJson(PLACE_ITEMS_DISK_PREFIX + clusterKey, res);
  return res;
}

/**
 * Trigger media reindexing on the server.
 * Also clears local places/trips caches so the next visit refetches after reindex.
 */
export async function triggerMemoriesReindex() {
  const result = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/memories/reindex?device_id=${encodeURIComponent(deviceId)}`,
      options: {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
      },
    };
  });
  await invalidatePlacesTripsCache().catch(() => {});
  return result;
}

/**
 * Fetch a single weighted-random flashback memory ("N years ago this week").
 * @returns {Promise<null | {source_type: string, source_id: string, source_label: string, relative_path: string, size: number, capture_time: number|null, is_video: boolean, year: number, years_ago: number}>}
 */
export async function getRandomFlashback() {
  return fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/memories/flashback?device_id=${encodeURIComponent(deviceId)}&${_clientCalendarQuery()}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
}

/**
 * Fetch aggregate "year in review" stats for a given year.
 * @param {number} year
 */
export async function getYearWrapped(year) {
  const res = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/memories/wrapped?device_id=${encodeURIComponent(deviceId)}&year=${encodeURIComponent(year)}&${_clientCalendarQuery()}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
  _uiMemoryCache.wrapped[year] = res;
  return res;
}

/**
 * Kick off server-side Rewind Reel generation for a year (optionally scoped to a month).
 * @param {number} year
 * @param {number} [month]
 */
export async function generateRewindReel(year, month) {
  return fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    const params = new URLSearchParams({ device_id: deviceId, year: String(year) });
    if (month) params.set('month', String(month));
    return {
      url: `http://${ip}:${port}/memories/rewind/generate?${params.toString()}`,
      options: { method: 'POST', headers: { Authorization: `Bearer ${key}` } },
    };
  });
}

/**
 * Poll Rewind Reel build status for a year (optionally scoped to a month).
 * @param {number} year
 * @param {number} [month]
 * @returns {Promise<{status: string, ready: boolean}>}
 */
export async function getRewindReelStatus(year, month) {
  return fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    const params = new URLSearchParams({ device_id: deviceId, year: String(year) });
    if (month) params.set('month', String(month));
    return {
      url: `http://${ip}:${port}/memories/rewind/status?${params.toString()}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
}

/**
 * Build the authenticated streaming URL for a ready Rewind Reel.
 * @param {ServerConfig} config
 * @param {number} year
 * @param {number} [month]
 */
export function buildRewindReelStreamUrl(config, year, month) {
  if (!config || !config.ip || !config.port) return '';
  const host = formatHostForUrl(config.ip);
  const params = new URLSearchParams({
    device_id: config.deviceId,
    year: String(year),
    token: config.key,
  });
  if (month) params.set('month', String(month));
  return `http://${host}:${config.port}/memories/rewind/stream?${params.toString()}`;
}

/**
 * Download a ready Rewind Reel to local storage (e.g. to save to the device gallery).
 * @param {number} year
 * @param {number|undefined} month
 * @param {string} destUri
 * @param {(written: number, total: number) => void} [onProgress]
 */
export async function downloadRewindReel(year, month, destUri, onProgress) {
  return withDownloadMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    const params = new URLSearchParams({ device_id: deviceId, year: String(year), token: key });
    if (month) params.set('month', String(month));
    const url = `http://${ip}:${port}/memories/rewind/stream?${params.toString()}`;

    const downloadResumable = FileSystem.createDownloadResumable(
      url,
      destUri,
      {},
      (progress) => {
        onProgress?.(progress.totalBytesWritten, progress.totalBytesExpectedToWrite);
      },
    );
    const result = await downloadResumable.downloadAsync();
    return _assertDownloadOk(result, destUri);
  });
}

/**
 * Fetch auto-generated trip albums for the current or specified source.
 * @param {string} [sourceId]
 * @param {{ force?: boolean }} [opts]
 * @returns {Promise<{trips: Array<{id: number, source_id: string, title: string, start_time: number, end_time: number, center_lat: number, center_lon: number, media_count: number, cover_media_id: number|null, cover: any}>}>}
 */
export async function getTrips(sourceId, opts = {}) {
  // Support legacy call signature getTrips(opts) when first arg is options object.
  let targetSourceId = sourceId;
  let force = !!opts?.force;
  if (sourceId && typeof sourceId === 'object') {
    force = !!sourceId.force;
    targetSourceId = undefined;
  }

  const cacheKey = targetSourceId || '';
  if (!force && _uiMemoryCache.trips[cacheKey]) {
    return _uiMemoryCache.trips[cacheKey];
  }

  const res = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    const target = targetSourceId || deviceId;
    const refresh = force ? '&refresh=1' : '';
    return {
      url: `http://${ip}:${port}/api/trips?source_id=${encodeURIComponent(target)}${refresh}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
  _uiMemoryCache.trips[cacheKey] = res;
  // Also mirror under '' so getCachedTrips() without args works after a device-scoped fetch.
  if (cacheKey) {
    _uiMemoryCache.trips[''] = res;
  }
  _persistJson(TRIPS_DISK_PREFIX + (cacheKey || '_default'), res);
  return res;
}

/**
 * Fetch all media items in a specific trip.
 * @param {number} tripId
 * @param {{ force?: boolean }} [opts]
 * @returns {Promise<{trip: any, media: Array<any>}>}
 */
export async function getTripMedia(tripId, opts = {}) {
  const force = !!opts?.force;
  const idKey = String(tripId);
  if (!force && (_uiMemoryCache.tripMedia[idKey] || _uiMemoryCache.tripMedia[tripId])) {
    return _uiMemoryCache.tripMedia[idKey] || _uiMemoryCache.tripMedia[tripId];
  }
  const res = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    const refresh = force ? '&refresh=1' : '';
    return {
      url: `http://${ip}:${port}/api/trips/${encodeURIComponent(tripId)}/media?device_id=${encodeURIComponent(deviceId)}${refresh}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
  _uiMemoryCache.tripMedia[idKey] = res;
  _uiMemoryCache.tripMedia[tripId] = res;
  _persistJson(TRIP_MEDIA_DISK_PREFIX + idKey, res);
  return res;
}

/**
 * Re-trigger trip clustering on the server for a device.
 * @param {string} [sourceId]
 */
export async function reclusterTrips(sourceId) {
  const result = await fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    const target = sourceId || deviceId;
    return {
      url: `http://${ip}:${port}/api/trips/recluster?source_id=${encodeURIComponent(target)}`,
      options: { method: 'POST', headers: { Authorization: `Bearer ${key}` } },
    };
  });
  // Server rebuilt trips — drop local trip caches so next reads refetch.
  _uiMemoryCache.trips = {};
  _uiMemoryCache.tripMedia = {};
  await _clearDiskByPrefixes([TRIPS_DISK_PREFIX, TRIP_MEDIA_DISK_PREFIX]);
  if (result?.trips) {
    const payload = { trips: result.trips };
    _uiMemoryCache.trips[''] = payload;
    _persistJson(TRIPS_DISK_PREFIX + '_default', payload);
  }
  return result;
}

/**
 * Toggle emoji reaction on a media item.
 * @param {number} mediaId
 * @param {string} emoji
 * @param {string} [scope='post']
 * @returns {Promise<{status: 'added'|'removed', media_id: number, emoji: string, scope?: string, counts: Record<string, number>, user_reactions: string[]}>}
 */
async function handleLocalP2PReaction(mediaId, emoji) {
  const feed = await getLocalP2PFeed();
  const localIdentity = await getLocalPeerIdentity().catch(() => ({
    deviceId: '',
    username: '',
    deviceName: 'Nearby Device',
  }));
  const idStr = String(mediaId || '');
  const targetPost = feed.find((p) => p.id === idStr || String(p.group_id) === idStr || (p.files || []).some((f) => f.name === idStr || f.fileName === idStr));

  const currentReactions = Array.isArray(targetPost?.user_reactions) ? targetPost.user_reactions : [];
  const hasReacted = currentReactions.includes(emoji);
  const updatedReactions = hasReacted
    ? currentReactions.filter((e) => e !== emoji)
    : [...currentReactions, emoji];

  const currentCounts = { ...(targetPost?.reaction_counts || {}) };
  const updatedCounts = {
    ...currentCounts,
    [emoji]: Math.max(0, (currentCounts[emoji] || 0) + (hasReacted ? -1 : 1)),
  };

  if (targetPost) {
    targetPost.user_reactions = updatedReactions;
    targetPost.reaction_counts = updatedCounts;
    const reactors = (Array.isArray(targetPost.reactors) ? targetPost.reactors : [])
      .filter((reactor) => typeof reactor === 'string' || (reactor && typeof reactor === 'object'))
      .map((reactor, index) => {
        if (typeof reactor !== 'string') return reactor;
        return {
          id: `${localIdentity.deviceId}:${reactor}:${index}`,
          media_id: targetPost.id,
          source_id: localIdentity.deviceId,
          emoji: reactor,
          created_at: targetPost.created_at || Date.now(),
          display_name: localIdentity.username || localIdentity.deviceName || 'You',
        };
      });
    const existingOwn = reactors.filter((r) => r.source_id === localIdentity.deviceId);
    const legacyOwn = currentReactions
      .filter((e) => !existingOwn.some((r) => r.emoji === e))
      .map((e) => ({
        id: `${localIdentity.deviceId}:${e}`,
        media_id: targetPost.id,
        source_id: localIdentity.deviceId,
        emoji: e,
        created_at: targetPost.created_at || Date.now(),
        display_name: localIdentity.username || localIdentity.deviceName || 'You',
        is_own: true,
      }));
    const normalizedReactors = [...reactors, ...legacyOwn];
    targetPost.reactors = hasReacted
      ? normalizedReactors.filter((r) => !(r.source_id === localIdentity.deviceId && r.emoji === emoji))
      : [
          ...normalizedReactors.filter((r) => !(r.source_id === localIdentity.deviceId && r.emoji === emoji)),
          {
            id: `${localIdentity.deviceId}:${emoji}`,
            media_id: targetPost.id,
            source_id: localIdentity.deviceId,
            emoji,
            created_at: Date.now(),
            display_name: localIdentity.username || localIdentity.deviceName || 'You',
            is_own: true,
          },
        ];
    await saveP2PFeedItem(targetPost);
  }

  // Broadcast reaction to paired peers
  try {
    const peers = await getPairedPeers();
    for (const peer of peers || []) {
      if (peer.ip && peer.port) {
        sendDirectReaction(peer.ip, peer.port, {
          share_id: targetPost ? targetPost.id : idStr,
          emoji,
          action: hasReacted ? 'remove' : 'add',
          reactor_device_id: localIdentity.deviceId,
          reactor_name: localIdentity.username || localIdentity.deviceName,
        }).catch(() => {});
      }
    }
  } catch {}

  DeviceEventEmitter.emit('reel-reaction-changed', {
    mediaId,
    reelId: String(mediaId),
    counts: updatedCounts,
    userReactions: updatedReactions,
  });

  // Also notify the feed tab so reaction counts update reactively
  DeviceEventEmitter.emit('feed_updated', { mediaId, source: 'p2p_reaction' });

  return {
    status: hasReacted ? 'removed' : 'added',
    media_id: mediaId,
    emoji,
    scope: 'post',
    counts: updatedCounts,
    user_reactions: updatedReactions,
  };
}

/**
 * React to a media or reel item.
 * @param {number|string} mediaId
 * @param {string} emoji
 * @param {string} [scope='post']
 */
export async function reactToMedia(mediaId, emoji, scope = 'post') {
  const isServer = await isServerMode();
  const isP2P = !mediaId || String(mediaId).startsWith('p2p_');

  if (!isServer || isP2P) {
    return handleLocalP2PReaction(mediaId, emoji);
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    const result = await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/media/${encodeURIComponent(mediaId)}/react`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ source_id: deviceId, emoji, scope }),
      },
      3000
    );
    if (scope === 'post' && result?.counts && Array.isArray(result?.user_reactions)) {
      patchFeedCacheSocial(mediaId, {
        counts: result.counts,
        user_reactions: result.user_reactions,
      });
    }
    return result;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      return handleLocalP2PReaction(mediaId, emoji);
    }
    throw err;
  }
}

/**
 * Fetch reactions for a media item.
 * @param {number|string} mediaId
 * @param {string} [scope='post']
 */
function getP2PReactors(targetPost, deviceId, mediaId) {
  const storedReactors = (Array.isArray(targetPost?.reactors) ? targetPost.reactors : [])
    .filter((reactor) => typeof reactor === 'string' || (reactor && typeof reactor === 'object'));
  const reactors = storedReactors.map((reactor, index) => {
    if (typeof reactor === 'string') {
      return {
        id: `${deviceId}:${reactor}:${index}`,
        media_id: targetPost?.id || mediaId,
        source_id: deviceId,
        emoji: reactor,
        created_at: targetPost?.created_at || Date.now(),
        display_name: 'You',
      };
    }
    const sourceId = reactor?.source_id || deviceId;
    return {
      ...reactor,
      id: reactor?.id ?? `${sourceId}:${reactor?.emoji || ''}:${index}`,
      media_id: reactor?.media_id ?? targetPost?.id ?? mediaId,
      source_id: sourceId,
      created_at: reactor?.created_at ?? targetPost?.created_at ?? Date.now(),
      display_name: reactor?.display_name || (sourceId === deviceId ? 'You' : 'Nearby Peer'),
      is_own: reactor?.is_own ?? sourceId === deviceId,
    };
  });
  const knownOwnEmojis = new Set(
    reactors.filter((reactor) => reactor.source_id === deviceId).map((reactor) => reactor.emoji)
  );
  for (const emoji of Array.isArray(targetPost?.user_reactions) ? targetPost.user_reactions : []) {
    if (knownOwnEmojis.has(emoji)) continue;
    reactors.push({
      id: `${deviceId}:${emoji}`,
      media_id: targetPost?.id || mediaId,
      source_id: deviceId,
      emoji,
      created_at: targetPost?.created_at || Date.now(),
      display_name: 'You',
    });
    knownOwnEmojis.add(emoji);
  }
  return reactors;
}

export async function getMediaReactions(mediaId, scope = 'post') {
  const isServer = await isServerMode();
  const isP2P = !mediaId || String(mediaId).startsWith('p2p_');

  if (!isServer || isP2P) {
    const feed = await getLocalP2PFeed();
    const { deviceId } = await getLocalPeerIdentity().catch(() => ({ deviceId: '' }));
    const idStr = String(mediaId || '');
    const targetPost = feed.find((p) => p.id === idStr || String(p.group_id) === idStr);
    const counts = targetPost?.reaction_counts || {};
    const reactors = getP2PReactors(targetPost, deviceId, mediaId);
    return {
      media_id: mediaId,
      counts,
      reactions: reactors,
    };
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    return await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/media/${encodeURIComponent(mediaId)}/reactions?device_id=${encodeURIComponent(deviceId)}&scope=${encodeURIComponent(scope)}`,
      { headers: { Authorization: `Bearer ${key}` } },
      3000
    );
  } catch (_err) {
    const feed = await getLocalP2PFeed();
    const { deviceId } = await getLocalPeerIdentity().catch(() => ({ deviceId: '' }));
    const idStr = String(mediaId || '');
    const targetPost = feed.find((p) => p.id === idStr || String(p.group_id) === idStr);
    const counts = targetPost?.reaction_counts || {};
    const reactors = getP2PReactors(targetPost, deviceId, mediaId);
    return {
      media_id: mediaId,
      counts,
      reactions: reactors,
    };
  }
}

/**
 * Fetch chronological media feed with reactions for a shared folder.
 * @param {string} sourceId
 */
export async function getSharedFeed(sourceId) {
  return fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/shared/${encodeURIComponent(sourceId)}/feed?device_id=${encodeURIComponent(deviceId)}`,
      options: { headers: { Authorization: `Bearer ${key}` } },
    };
  });
}

/**
 * Push this device's username to the server (idempotent, safe to call on save or reconnect).
 * @param {string} username
 */
export async function updateUsernameOnServer(username) {
  return fetchJsonWithMeshRetry(async () => {
    const { ip, port, key, deviceId } = await getConfig();
    return {
      url: `http://${ip}:${port}/devices/${encodeURIComponent(deviceId)}/username`,
      options: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ username: username || null }),
      },
    };
  });
}

/** Canonical id of the desktop/main server — never a share recipient. */
export const DESKTOP_SHARE_DEVICE_ID = 'desktop-server';

/**
 * Local device ids plus the desktop server that must never appear in recipient lists.
 * @param {string[] | Set<string> | null | undefined} extraExcludeIds
 * @returns {Promise<Set<string>>}
 */
export async function resolveExcludedShareRecipientIds(extraExcludeIds = []) {
  const excluded = new Set([DESKTOP_SHARE_DEVICE_ID]);
  const extras = extraExcludeIds instanceof Set ? extraExcludeIds : extraExcludeIds || [];
  for (const id of extras) {
    if (id) excluded.add(id);
  }
  try {
    const { deviceId } = await getConfig();
    if (deviceId) excluded.add(deviceId);
  } catch {}
  try {
    const ident = await getLocalPeerIdentity();
    if (ident?.deviceId) excluded.add(ident.deviceId);
  } catch {}
  return excluded;
}

/**
 * Drop the current device and desktop/main server from a recipient/device list.
 * @template {{device_id?: string, target_device_id?: string}} T
 * @param {T[]} devices
 * @param {Set<string> | string[] | null | undefined} excludedIds
 * @returns {T[]}
 */
export function filterShareRecipientDevices(devices, excludedIds) {
  const excluded = new Set(excludedIds || []);
  excluded.add(DESKTOP_SHARE_DEVICE_ID);
  return (Array.isArray(devices) ? devices : []).filter((d) => {
    const id = d && (d.device_id || d.target_device_id);
    return Boolean(id) && !excluded.has(id);
  });
}

async function withShareRecipientFilter(devices, extraExcludeIds) {
  const excluded = await resolveExcludedShareRecipientIds(extraExcludeIds);
  return filterShareRecipientDevices(devices, excluded);
}

/**
 * List accepted devices this device can share to (safe fields only — never a token).
 * Mutual exclusivity: returns Server devices when in Server Mode, P2P peers when in P2P Mode.
 * Always omits the current device and the desktop/main server.
 * @returns {Promise<{devices: {device_id: string, device_name: string, device_model: string}[]}>}
 */
export async function listShareTargetDevices() {
  const isServer = await isServerMode();

  if (isServer) {
    try {
      const { ip, port, key, deviceId } = await getConfig();
      if (ip && port) {
        const res = await fetchJsonWithTimeout(
          `http://${ip}:${port}/api/share/devices?device_id=${encodeURIComponent(deviceId)}`,
          { headers: { Authorization: `Bearer ${key}` } },
          3000
        );
        if (Array.isArray(res?.devices)) {
          return { devices: await withShareRecipientFilter(res.devices) };
        }
      }
    } catch (err) {
      if (isNetworkFailure(err)) {
        await setServerAvailable(false);
      }
    }
  }

  // P2P MODE ONLY: Instantly return paired P2P peers (0ms). Zero server queries!
  let p2pDevices = [];
  try {
    const paired = await getPairedPeers();
    p2pDevices = (paired || []).map((p) => ({
      device_id: p.peerId,
      device_name: p.deviceName || 'Nearby Peer',
      device_model: 'P2P Wi-Fi Peer',
      username: p.username || '',
      display_name: formatDisplayName(p.username, p.deviceName) || p.deviceName || 'Nearby Peer',
      is_p2p: true,
      ip: p.ip,
      port: p.port,
    }));
  } catch {}

  return { devices: await withShareRecipientFilter(p2pDevices) };
}

/**
 * Share files with one or more devices on the network.
 * In Server Mode, routes to central server.
 * In P2P Mode, routes directly to peer phones over local Wi-Fi.
 * @param {string[]} targetDeviceIds
 * @param {string} caption
 * @param {{source_type: string, source_key: string, relative_path: string, size?: number, modified_time?: number, uri?: string}[]} items
 */
export async function createDeviceShare(targetDeviceIds, caption, items, options = {}) {
  const isServer = await isServerMode();

  if (isServer) {
    try {
      const { ip, port, key, deviceId } = await getConfig();
      const serverResult = await fetchJsonWithTimeout(
        `http://${ip}:${port}/api/share/create`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            shared_by_device_id: deviceId,
            target_device_ids: targetDeviceIds,
            caption: caption || null,
            items,
            post_kind: options.postKind || null,
            post_title: options.postTitle || null,
          }),
        },
        8000
      );
      invalidateFeedCache();
      return serverResult || { ok: true, count: items.length };
    } catch (err) {
      if (isNetworkFailure(err)) {
        await setServerAvailable(false);
      } else {
        throw err;
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // P2P MODE ONLY: DIRECT PHONE-TO-PHONE SHARE
  // ═══════════════════════════════════════════════════════════════════════
  let p2pTargets = [];
  try {
    const paired = await getPairedPeers();
    p2pTargets = (paired || []).filter((p) => targetDeviceIds.includes(p.peerId));
  } catch {}

  if (p2pTargets.length === 0) {
    throw new Error('No paired P2P devices selected.');
  }

  const filesPayload = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const fileName = it.relative_path ? it.relative_path.split(/[\\/]/).pop() : `file_${i + 1}`;
    filesPayload.push({
      name: fileName,
      uri: it.uri || null,
      size: it.size || 0,
      modifiedTime: it.modified_time || Date.now(),
    });
  }

  const shareId = `p2p_share_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  let p2pSuccessCount = 0;

  for (const peer of p2pTargets) {
    if (peer.ip && peer.port) {
      try {
        await sendDirectShareToPeer(peer.ip, peer.port, {
          shareId,
          caption: caption || '',
          files: filesPayload,
        });
        p2pSuccessCount++;
      } catch (err) {
        console.warn(`[Downloader] createDeviceShare P2P send to ${peer.peerId} failed:`, err?.message);
      }
    }
  }

  const localIdentity = await getLocalPeerIdentity();
  const ownPost = {
    id: shareId,
    shared_by_device_id: localIdentity.deviceId,
    shared_by_device_name: localIdentity.deviceName,
    shared_by_username: localIdentity.username,
    caption: caption || '',
    post_kind: options.postKind || 'direct_post',
    created_at: Date.now(),
    files: filesPayload.map((f) => ({
      ...f,
      thumbUri: f.thumbUri || f.thumb_uri || f.uri,
      thumb_uri: f.thumb_uri || f.thumbUri || f.uri,
    })),
    target_device_ids: targetDeviceIds,
    targets: p2pTargets.map((p) => ({
      device_id: p.peerId,
      target_device_id: p.peerId,
      device_name: p.deviceName || p.username || 'Peer Device',
    })),
    is_p2p: true,
    is_own_post: true,
    reaction_counts: {},
    user_reactions: [],
  };

  await saveP2PFeedItem(ownPost);
  invalidateFeedCache();
  DeviceEventEmitter.emit('p2p-feed-updated');
  DeviceEventEmitter.emit('feed_updated', ownPost);

  return { ok: true, count: items.length, p2p_sent: p2pSuccessCount, post: ownPost };
}

/**
 * Share a completed Guess-the-Year round to the device feed.
 * @param {string[]} targetDeviceIds
 * @param {string} caption
 * @param {number} score
 * @param {number} total
 * @param {{items: Array<any>}} quizData
 * @param {string[]} imageUris local file URIs (score card first, then each question)
 */
export async function createQuizShare(targetDeviceIds, caption, score, total, quizData, imageUris) {
  const isServer = await isServerMode();

  if (isServer) {
    const imagesBase64 = await Promise.all(
      imageUris.map(async (uri) => {
        const cleanUri = uri.startsWith('file://') ? uri : `file://${uri}`;
        return await FileSystem.readAsStringAsync(cleanUri, {
          encoding: FileSystem.EncodingType?.Base64 || 'base64',
        });
      })
    );

    try {
      const { ip, port, key, deviceId } = await getConfig();
      const result = await fetchJsonWithTimeout(
        `http://${ip}:${port}/api/share/quiz/create`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            shared_by_device_id: deviceId,
            target_device_ids: targetDeviceIds,
            caption: caption || '',
            score,
            total,
            quiz_data: quizData,
            images_base64: imagesBase64,
          }),
        },
        15000
      );
      invalidateFeedCache();
      return result || { ok: true };
    } catch (err) {
      if (isNetworkFailure(err)) {
        await setServerAvailable(false);
      } else {
        throw err;
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // P2P MODE ONLY
  // ═══════════════════════════════════════════════════════════════════════
  let p2pTargets = [];
  try {
    const paired = await getPairedPeers();
    p2pTargets = (paired || []).filter((p) => targetDeviceIds.includes(p.peerId));
  } catch {}

  if (p2pTargets.length === 0) {
    throw new Error('No paired P2P devices selected.');
  }

  const filesPayload = [];
  for (let i = 0; i < imageUris.length; i++) {
    filesPayload.push({
      name: i === 0 ? 'scorecard.jpg' : `question_${i}.jpg`,
      uri: imageUris[i],
      size: 0,
      modifiedTime: Date.now(),
    });
  }

  const shareId = `p2p_quiz_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const postTitle = `Guess the Year · ${score}/${total} points`;
  let p2pSuccessCount = 0;

  for (const peer of p2pTargets) {
    if (peer.ip && peer.port) {
      try {
        await sendDirectShareToPeer(peer.ip, peer.port, {
          shareId,
          caption: caption || '',
          postKind: 'quiz',
          files: filesPayload,
        });
        p2pSuccessCount++;
      } catch (err) {
        console.warn(`[Downloader] createQuizShare P2P send to ${peer.peerId} failed:`, err?.message);
      }
    }
  }

  const localIdentity = await getLocalPeerIdentity();
  const ownPost = {
    id: shareId,
    shared_by_device_id: localIdentity.deviceId,
    shared_by_device_name: localIdentity.deviceName,
    shared_by_username: localIdentity.username,
    caption: caption || '',
    post_kind: 'quiz',
    post_title: postTitle,
    quiz_data: quizData,
    created_at: Date.now(),
    files: filesPayload.map((f) => ({
      ...f,
      thumbUri: f.thumbUri || f.uri,
      thumb_uri: f.thumb_uri || f.uri,
    })),
    target_device_ids: targetDeviceIds,
    targets: p2pTargets.map((p) => ({
      device_id: p.peerId,
      target_device_id: p.peerId,
      device_name: p.deviceName || p.username || 'Peer Device',
    })),
    is_p2p: true,
    is_own_post: true,
    reaction_counts: {},
    user_reactions: [],
  };

  await saveP2PFeedItem(ownPost);
  invalidateFeedCache();
  DeviceEventEmitter.emit('p2p-feed-updated');
  DeviceEventEmitter.emit('feed_updated', ownPost);

  return { ok: true, p2p_sent: p2pSuccessCount, post: ownPost };
}

export const DIRECT_POST_MAX_FILES = 300;
export const MAX_SHARE_POST_FILES = 300;
export const DIRECT_POST_MAX_FILE_BYTES = 100 * 1024 * 1024;

/**
 * Upload files from the device file manager and create a feed post.
 * Files are stored in server app-data and deleted when the post is removed.
 * @param {string[]} targetDeviceIds
 * @param {string} caption
 * @param {{uri: string, name: string, size?: number, modifiedTime?: number}[]} files
 * @param {(statusText: string) => void} [onProgress]
 */
function normalizeUploadName(file) {
  const baseName = file.name || 'file';
  if (!file.edit?.editedUri) return baseName;
  const dot = baseName.lastIndexOf('.');
  return dot > 0 ? `${baseName.slice(0, dot)}.jpg` : `${baseName}.jpg`;
}

export async function createDirectPostShare(targetDeviceIds, caption, files, onProgress) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('No files selected');
  }
  if (!Array.isArray(targetDeviceIds) || targetDeviceIds.length === 0) {
    throw new Error('Select at least one target device');
  }
  if (files.length > DIRECT_POST_MAX_FILES) {
    throw new Error(`Too many files (max ${DIRECT_POST_MAX_FILES})`);
  }
  for (const file of files) {
    const effSize = file.edit?.editedSize ?? file.size ?? 0;
    if (effSize > DIRECT_POST_MAX_FILE_BYTES) {
      throw new Error(`${file.name || 'File'} exceeds the 100 MB limit`);
    }
  }

  const isServer = await isServerMode();

  if (!isServer) {
    // ═══════════════════════════════════════════════════════════════════════
    // P2P MODE: DIRECT PHONE-TO-PHONE OVER WI-FI (ZERO SERVER OVERHEAD)
    // ═══════════════════════════════════════════════════════════════════════
    let p2pTargets = [];
    try {
      const paired = await getPairedPeers();
      p2pTargets = (paired || []).filter((p) => targetDeviceIds.includes(p.peerId));
    } catch {}

    if (p2pTargets.length === 0) {
      throw new Error('No paired P2P devices selected. Pair a nearby phone first.');
    }

    if (onProgress) onProgress('Preparing files for direct Wi-Fi transfer…');

    const filesPayload = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const p2pRawUri = file.edit?.editedUri || file.uri;
      const cleanUri = p2pRawUri?.startsWith('file://') || p2pRawUri?.startsWith('content://')
        ? p2pRawUri
        : `file://${p2pRawUri}`;

      const isVideo = /\.(mp4|mov|avi|mkv|webm|3gp|m4v)$/i.test(file.name || '') || /\.(mp4|mov|avi|mkv|webm|3gp|m4v)$/i.test(cleanUri);
      let thumbUri = null;
      if (isVideo && P2PServerModule?.getVideoThumbnail) {
        try {
          thumbUri = await P2PServerModule.getVideoThumbnail(cleanUri);
        } catch {}
      }

      filesPayload.push({
        name: normalizeUploadName(file) || `file_${i + 1}`,
        uri: cleanUri,
        thumbUri: thumbUri || cleanUri,
        thumb_uri: thumbUri || cleanUri,
        size: file.edit?.editedSize ?? file.size ?? 0,
        modifiedTime: file.modifiedTime || Date.now(),
      });
    }

    const shareId = `p2p_post_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let p2pSuccessCount = 0;

    for (const peer of p2pTargets) {
      if (peer.ip && peer.port) {
        try {
          if (onProgress) onProgress(`Sending directly to ${peer.deviceName || peer.username}…`);
          await sendDirectShareToPeer(peer.ip, peer.port, {
            shareId,
            peerId: peer.peerId,
            caption: caption || '',
            files: filesPayload,
          }, onProgress);
          p2pSuccessCount++;
        } catch (err) {
          console.warn(`[Downloader] Direct P2P send to ${peer.peerId} failed:`, err?.message);
        }
      }
    }

    if (p2pSuccessCount === 0) {
      throw new Error('Could not reach target phone over Wi-Fi. Ensure both phones are on the same Wi-Fi network.');
    }

    // Save to sender's own local feed immediately
    const localIdentity = await getLocalPeerIdentity();
    const ownPost = {
      id: shareId,
      shared_by_device_id: localIdentity.deviceId,
      shared_by_device_name: localIdentity.deviceName,
      shared_by_username: localIdentity.username,
      caption: caption || '',
      post_kind: 'direct_post',
      created_at: Date.now(),
      files: filesPayload.map((f) => ({
        name: f.name,
        fileName: f.name,
        uri: f.uri,
        thumbUri: f.thumbUri || f.uri,
        thumb_uri: f.thumb_uri || f.uri,
        size: f.size,
      })),
      target_device_ids: targetDeviceIds,
      targets: p2pTargets.map((p) => ({
        device_id: p.peerId,
        target_device_id: p.peerId,
        device_name: p.deviceName || p.username || 'Peer Device',
      })),
      is_p2p: true,
      is_own_post: true,
      reaction_counts: {},
      user_reactions: [],
    };

    await saveP2PFeedItem(ownPost);
    invalidateFeedCache();

    // Trigger instant feed update events
    DeviceEventEmitter.emit('p2p-feed-updated');
    DeviceEventEmitter.emit('feed_updated', ownPost);

    return { ok: true, p2p_sent: p2pSuccessCount, shareId, post: ownPost };
  }

  // ═══════════════════════════════════════════════════════════════════════
  // SERVER MODE: UPLOAD TO SERVER APP-DATA DIRECT POST
  // ═══════════════════════════════════════════════════════════════════════
  const config = await getConfig();
  const { ip, port, key, deviceId } = config;

  const filesPayload = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (onProgress) {
      onProgress(`Reading file ${i + 1} of ${files.length}…`);
    }
    const rawUri = file.edit?.editedUri || file.uri;
    const cleanUri = rawUri?.startsWith('file://') || rawUri?.startsWith('content://')
      ? rawUri
      : `file://${rawUri}`;
    let base64Data;
    try {
      base64Data = await FileSystem.readAsStringAsync(cleanUri, {
        encoding: FileSystem.EncodingType?.Base64 || 'base64',
      });
    } catch (_readErr) {
      const tempCacheUri = `${FileSystem.cacheDirectory}direct_post_${Date.now()}_${i}_${(file.name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      try {
        if (cleanUri.startsWith('content://')) {
          await FileSystem.StorageAccessFramework.copyAsync({ from: cleanUri, to: tempCacheUri });
        } else {
          await FileSystem.copyAsync({ from: cleanUri, to: tempCacheUri });
        }
        base64Data = await FileSystem.readAsStringAsync(tempCacheUri, {
          encoding: FileSystem.EncodingType?.Base64 || 'base64',
        });
      } catch (_copyErr) {
        throw new Error(`Could not read file "${file.name || `file_${i + 1}`}".`);
      } finally {
        await FileSystem.deleteAsync(tempCacheUri, { idempotent: true }).catch(() => {});
      }
    }
    const uploadName = normalizeUploadName(file) || `file_${i + 1}`;
    const entry = {
      name: uploadName,
      size: file.edit?.editedSize ?? file.size ?? 0,
      modifiedTime: file.modifiedTime || Date.now(),
      base64: base64Data,
    };
    const isVid = /\.(mp4|mov|avi|mkv|webm|3gp|m4v)$/i.test(uploadName);
    if (isVid && file.edit?.trimStart != null && file.edit?.trimEnd != null && file.edit.trimEnd > file.edit.trimStart) {
      entry.trim_start = file.edit.trimStart;
      entry.trim_end = file.edit.trimEnd;
    }
    filesPayload.push(entry);
  }

  if (onProgress) onProgress('Creating feed post on server…');
  const res = await fetch(`http://${ip}:${port}/api/share/direct-post/create`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      shared_by_device_id: deviceId,
      target_device_ids: targetDeviceIds,
      caption: caption || '',
      files: filesPayload,
    }),
  });

  if (!res.ok) {
    let detail = '';
    try {
      const body = await res.json();
      if (body?.detail) {
        detail = typeof body.detail === 'string' ? `: ${body.detail}` : `: ${JSON.stringify(body.detail)}`;
      }
    } catch {}
    throw new Error(`Failed to create post (${res.status})${detail}`);
  }

  const serverResult = await res.json();
  invalidateFeedCache();
  return serverResult || { ok: true };
}

async function getLocalP2PFeedDisplayItems() {
  try {
    const [localFeed, localIdentity] = await Promise.all([
      getLocalP2PFeed(),
      getLocalPeerIdentity(),
    ]);
    return (localFeed || []).map((p2pItem) => {
      const isOwn = p2pItem.shared_by_device_id === localIdentity.deviceId || Boolean(p2pItem.is_own_post);
      const files = Array.isArray(p2pItem.files) ? p2pItem.files : [];
      const firstFile = files[0] || {};
      const firstCleanUri = firstFile.uri || null;
      const firstThumbUri = firstFile.thumb_uri || firstFile.thumbUri || firstCleanUri;
      return {
        kind: 'share',
        group_id: p2pItem.id,
        id: p2pItem.id,
        media_id: p2pItem.id,
        share_id: p2pItem.id,
        caption: p2pItem.caption || '',
        shared_by: isOwn
          ? (localIdentity.username || localIdentity.deviceName || 'You')
          : (p2pItem.shared_by_username || p2pItem.shared_by_device_name || 'Nearby Peer'),
        shared_by_device_id: p2pItem.shared_by_device_id,
        created_at: p2pItem.created_at || Date.now(),
        is_own_post: isOwn,
        is_p2p: true,
        post_kind: p2pItem.post_kind || 'direct_post',
        uri: firstCleanUri,
        thumb_uri: firstThumbUri,
        targets: p2pItem.targets || [],
        target_device_ids: p2pItem.target_device_ids || [],
        items: files.map((f, idx) => ({
          share_id: f.id || `${p2pItem.id}_${idx}`,
          media_id: f.id || `${p2pItem.id}_${idx}`,
          path: f.name || f.fileName,
          uri: f.uri,
          thumb_uri: f.thumb_uri || f.thumbUri || f.uri,
          size: f.size || 0,
          is_video: /\.(mp4|mov|avi|mkv|webm|3gp|m4v)$/i.test(f.name || f.fileName || ''),
          is_p2p: true,
        })),
        reaction_counts: p2pItem.reaction_counts || {},
        user_reactions: p2pItem.user_reactions || [],
        comment_count: p2pItem.comment_count || (p2pItem.comments?.length || 0),
      };
    });
  } catch {
    return [];
  }
}

async function getLocalP2PReels() {
  try {
    const localFeed = await getLocalP2PFeed();
    const p2pReels = [];
    for (const post of localFeed || []) {
      for (const f of post.files || []) {
        const isVideo = /\.(mp4|mov|avi|mkv|webm|3gp|m4v)$/i.test(f.name || f.fileName || '');
        if (isVideo) {
          p2pReels.push({
            // Use post.id directly (already has p2p_ prefix) to avoid double-prefixing (p2p_p2p_...)
            reel_id: String(post.id ? post.id : `p2p_${f.id || Math.random().toString(36).slice(2)}`),
            share_id: post.id,
            media_id: post.id,
            path: f.name || f.fileName || 'video.mp4',
            uri: f.uri,
            thumb_uri: f.thumb_uri || f.thumbUri || f.uri,
            caption: post.caption || '',
            shared_by: post.shared_by_username || post.shared_by_device_name || 'Nearby Peer',
            shared_by_device_id: post.shared_by_device_id || '',
            created_at: post.created_at || Date.now(),
            reaction_counts: post.reaction_counts || {},
            user_reactions: post.user_reactions || [],
            comment_count: post.comment_count || (post.comments?.length || 0),
            is_own_post: Boolean(post.is_own_post),
            is_p2p: true,
          });
        }
      }
    }
    return p2pReels;
  } catch {
    return [];
  }
}

/**
 * Fetch the feed: device-to-device shares (received + own sent), grouped by post.
 * In Server Mode: queries central backup server exclusively.
 * In P2P Mode: loads directly and instantly from local P2P feed (0ms).
 * Either Server or P2P is used — never both at the same time.
 * @param {number} [offset=0] - Pagination offset
 * @param {number} [limit=15] - Max posts per page
 * @param {string} [sortBy='date'] - Sort field ('date' | 'name' | 'type' | 'size')
 * @param {string} [sortDir='desc'] - Sort direction ('asc' | 'desc')
 * @returns {Promise<{items: Array<any>, has_more: boolean, total: number, is_p2p?: boolean, error?: boolean}>}
 */
export async function getFeed(offset = 0, limit = 15, sortBy = 'date', sortDir = 'desc') {
  const isServer = await isServerMode();
  const safeSortBy = sortBy || 'date';
  const safeSortDir = sortDir || 'desc';
  const sortKey = `${safeSortBy}:${safeSortDir}`;

  if (isServer) {
    try {
      const { ip, port, key, deviceId } = await getConfig();
      if (!ip || !port) return { items: [], has_more: false, total: 0, error: true };
      const serverFeed = await fetchJsonWithTimeout(
        `http://${ip}:${port}/api/feed?device_id=${encodeURIComponent(deviceId)}&offset=${offset}&limit=${limit}&sort_by=${encodeURIComponent(safeSortBy)}&sort_dir=${encodeURIComponent(safeSortDir)}`,
        { headers: { Authorization: `Bearer ${key}` } },
        8000
      );
      if (offset === 0 && Array.isArray(serverFeed?.items)) {
        const snapshot = {
          items: serverFeed.items,
          has_more: Boolean(serverFeed.has_more),
          total: Number(serverFeed.total ?? serverFeed.items.length),
          mode: 'server',
        };
        _uiMemoryCache.feed = snapshot;
        _uiMemoryCache.feedBySort[sortKey] = snapshot;
        // Persist a compact page-0 snapshot per sort order for instant cold start.
        if (limit <= 50) {
          _persistJson(`${FEED_DISK_CACHE_PREFIX}${sortKey}`, {
            items: snapshot.items,
            has_more: snapshot.has_more,
            total: snapshot.total,
          });
        }
      }
      return serverFeed || { items: [], has_more: false, total: 0 };
    } catch (err) {
      if (isNetworkFailure(err)) {
        // Desktop server became unreachable: immediately activate P2P mode
        await setServerAvailable(false);
      } else {
        return { items: [], has_more: false, total: 0, error: true };
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // P2P MODE ONLY: ZERO SERVER WAITS, INSTANT LOCAL P2P FEED
  // ═══════════════════════════════════════════════════════════════════════
  const p2pPosts = await getLocalP2PFeedDisplayItems();
  const result = {
    items: p2pPosts,
    has_more: false,
    total: p2pPosts.length,
    is_p2p: true,
    mode: 'p2p',
  };

  if (offset === 0) {
    _uiMemoryCache.feed = result;
    _uiMemoryCache.feedBySort[sortKey] = result;
  }
  return result;
}

/**
 * Fetch randomized reels feed.
 * In Server Mode: queries central server exclusively.
 * In P2P Mode: extracts shared video reels from local P2P feed instantly.
 * @param {number} [offset=0]
 * @param {number} [limit=30]
 * @returns {Promise<{reels: Array<any>, has_more: boolean, total: number}>}
 */
export async function getReelsFeed(offset = 0, limit = 30, seed = 0) {
  const isServer = await isServerMode();

  if (isServer) {
    try {
      const { ip, port, key, deviceId } = await getConfig();
      if (!ip || !port) return { reels: [], has_more: false, total: 0 };
      const serverReels = await fetchJsonWithTimeout(
        `http://${ip}:${port}/api/reels?device_id=${encodeURIComponent(deviceId)}&offset=${offset}&limit=${limit}&seed=${seed}`,
        { headers: { Authorization: `Bearer ${key}` } },
        3500
      );
      if (offset === 0 && Array.isArray(serverReels?.reels)) {
        _uiMemoryCache.reelsFeed['for-you'] = serverReels;
      }
      return serverReels || { reels: [], has_more: false, total: 0 };
    } catch (err) {
      if (isNetworkFailure(err)) {
        await setServerAvailable(false);
      } else {
        return { reels: [], has_more: false, total: 0 };
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // P2P MODE ONLY: INSTANT LOCAL P2P REELS (0ms)
  // ═══════════════════════════════════════════════════════════════════════
  const p2pReels = await getLocalP2PReels();
  const result = {
    reels: p2pReels,
    has_more: false,
    total: p2pReels.length,
  };

  if (offset === 0) {
    _uiMemoryCache.reelsFeed['for-you'] = result;
  }
  return result;
}

/**
 * Send batch playback telemetry to the server (fire-and-forget).
 * @param {Array<any>} events
 * @returns {Promise<{ok: boolean, recorded?: number}>}
 */
export async function sendReelTelemetry(events) {
  if (!events || events.length === 0) return { ok: true, recorded: 0 };
  try {
    const { ip, port, key, deviceId } = await getConfig();
    if (!ip || !port || !deviceId) return { ok: false };
    const res = await fetch(`http://${ip}:${port}/api/reels/telemetry`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        device_id: deviceId,
        events,
      }),
    });
    if (!res.ok) return { ok: false };
    return await res.json();
  } catch {
    return { ok: false };
  }
}


/**
 * Repost an existing reel to selected devices with access control.
 * @param {number} shareId
 * @param {string[]} targetDeviceIds
 * @param {string} [caption]
 * @returns {Promise<{ok: boolean, share_id: number, group_id: string}>}
 */
export async function repostReel(shareId, targetDeviceIds, caption = '') {
  const isServer = await isServerMode();

  if (isServer) {
    try {
      const { ip, port, key, deviceId } = await getConfig();
      if (!ip || !port) throw new Error('Server not set up. Add it in Settings.');
      const result = await fetchJsonWithTimeout(
        `http://${ip}:${port}/api/reels/repost`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            device_id: deviceId,
            share_id: shareId,
            target_device_ids: targetDeviceIds,
            caption: caption || null,
          }),
        },
        8000
      );
      invalidateFeedCache();
      return result;
    } catch (err) {
      if (isNetworkFailure(err)) {
        await setServerAvailable(false);
      } else {
        throw err;
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // P2P MODE ONLY
  // ═══════════════════════════════════════════════════════════════════════
  let p2pTargets = [];
  try {
    const paired = await getPairedPeers();
    p2pTargets = (paired || []).filter((p) => targetDeviceIds.includes(p.peerId));
  } catch {}

  if (p2pTargets.length === 0) {
    throw new Error('No paired P2P devices selected.');
  }

  const feed = await getLocalP2PFeed();
  const idStr = String(shareId);
  const post = feed.find((p) => p.id === idStr || String(p.group_id) === idStr);
  const videoFile = (post?.files || []).find((f) => /\.(mp4|mov|avi|mkv|webm|3gp|m4v)$/i.test(f.name || f.fileName || ''));

  let p2pSuccessCount = 0;
  if (videoFile) {
    const repostShareId = `p2p_repost_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    for (const peer of p2pTargets) {
      if (peer.ip && peer.port) {
        try {
          await sendDirectShareToPeer(peer.ip, peer.port, {
            shareId: repostShareId,
            caption: caption || post?.caption || '',
            files: [videoFile],
          });
          p2pSuccessCount++;
        } catch {}
      }
    }

    const localIdentity = await getLocalPeerIdentity();
    const ownPost = {
      id: repostShareId,
      shared_by_device_id: localIdentity.deviceId,
      shared_by_device_name: localIdentity.deviceName,
      shared_by_username: localIdentity.username,
      caption: caption || post?.caption || '',
      post_kind: 'direct_post',
      created_at: Date.now(),
      files: [{
        ...videoFile,
        thumbUri: videoFile.thumbUri || videoFile.thumb_uri || videoFile.uri,
        thumb_uri: videoFile.thumb_uri || videoFile.thumbUri || videoFile.uri,
      }],
      target_device_ids: targetDeviceIds,
      targets: p2pTargets.map((p) => ({
        device_id: p.peerId,
        target_device_id: p.peerId,
        device_name: p.deviceName || p.username || 'Peer Device',
      })),
      is_p2p: true,
      is_own_post: true,
      reaction_counts: {},
      user_reactions: [],
    };
    await saveP2PFeedItem(ownPost);
    DeviceEventEmitter.emit('p2p-feed-updated');
    DeviceEventEmitter.emit('feed_updated', ownPost);
  }

  invalidateFeedCache();
  return { ok: true, share_id: shareId, p2p_sent: p2pSuccessCount };
}

/**
 * Cancel / undo a user's repost of a reel.
 * @param {number} shareId
 * @returns {Promise<{ok: boolean, share_id: number}>}
 */
export async function cancelRepostReel(shareId) {
  const isServer = await isServerMode();
  const isP2P = typeof shareId === 'string' && shareId.startsWith('p2p_');
  if (!isServer || isP2P) {
    try {
      await deleteP2PFeedItem(shareId);
      DeviceEventEmitter.emit('reel-repost-changed', { shareId, isReposted: false });
      DeviceEventEmitter.emit('p2p-feed-updated');
      DeviceEventEmitter.emit('feed_updated');
    } catch {}
    return { ok: true, share_id: shareId };
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    if (!ip || !port) return { ok: false, error: 'No server config' };
    const res = await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/reels/repost/cancel`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          device_id: deviceId,
          share_id: shareId,
        }),
      },
      3000
    );
    return res;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      return { ok: true, share_id: shareId };
    }
    throw err;
  }
}

/**
 * Toggle bookmark/save state for a reel.
 * @param {string} reelId
 * @param {number} shareId
 * @param {number} [mediaId]
 * @returns {Promise<{ok: boolean, saved: boolean, reel_id: string}>}
 */
export async function toggleSaveReel(reelId, shareId, mediaId = null) {
  const isServer = await isServerMode();
  const isP2P = (typeof shareId === 'string' && shareId.startsWith('p2p_')) || (typeof reelId === 'string' && reelId.startsWith('p2p_'));
  if (!isServer || isP2P) {
    try {
      const feed = await getLocalP2PFeed();
      const targetPost = (feed || []).find((p) => String(p.id) === String(shareId) || String(p.id) === String(reelId) || (p.files || []).some(f => String(f.id) === String(shareId)));
      if (targetPost) {
        targetPost.is_saved = !targetPost.is_saved;
        await saveP2PFeedItem(targetPost);
        DeviceEventEmitter.emit('reel-save-changed', {
          reelId: String(reelId),
          shareId,
          isSaved: Boolean(targetPost.is_saved),
        });
        return { ok: true, saved: Boolean(targetPost.is_saved), reel_id: String(reelId) };
      }
    } catch {}
    return { ok: true, saved: true, reel_id: String(reelId) };
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    if (!ip || !port) throw new Error('Server not set up. Add it in Settings.');
    return await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/reels/save`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          device_id: deviceId,
          reel_id: String(reelId),
          share_id: shareId,
          media_id: mediaId,
        }),
      },
      3000
    );
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      return { ok: true, saved: true, reel_id: String(reelId) };
    }
    throw err;
  }
}

/**
 * Fetch saved/bookmarked reels for this device.
 * @param {number} [offset=0]
 * @param {number} [limit=50]
 * @returns {Promise<{reels: Array<any>, has_more: boolean, total: number}>}
 */
export async function getSavedReels(offset = 0, limit = 50) {
  const isServer = await isServerMode();
  if (!isServer) {
    try {
      const p2pReels = await getLocalP2PReels();
      const saved = p2pReels.filter(r => r.is_saved);
      return { reels: saved, has_more: false, total: saved.length };
    } catch {
      return { reels: [], has_more: false, total: 0 };
    }
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    if (!ip || !port) return { reels: [], has_more: false, total: 0 };
    return await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/reels/saved?device_id=${encodeURIComponent(deviceId)}&offset=${offset}&limit=${limit}`,
      { headers: { Authorization: `Bearer ${key}` } },
      3500
    );
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      const p2pReels = await getLocalP2PReels();
      const saved = p2pReels.filter(r => r.is_saved);
      return { reels: saved, has_more: false, total: saved.length };
    }
    return { reels: [], has_more: false, total: 0 };
  }
}

/**
 * Fetch liked reels for this device.
 * @param {number} [offset=0]
 * @param {number} [limit=50]
 * @returns {Promise<{reels: Array<any>, has_more: boolean, total: number}>}
 */
export async function getLikedReels(offset = 0, limit = 50) {
  const isServer = await isServerMode();
  if (!isServer) {
    try {
      const p2pReels = await getLocalP2PReels();
      const liked = p2pReels.filter(r => Array.isArray(r.user_reactions) && r.user_reactions.length > 0);
      return { reels: liked, has_more: false, total: liked.length };
    } catch {
      return { reels: [], has_more: false, total: 0 };
    }
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    if (!ip || !port) return { reels: [], has_more: false, total: 0 };
    return await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/reels/liked?device_id=${encodeURIComponent(deviceId)}&offset=${offset}&limit=${limit}`,
      { headers: { Authorization: `Bearer ${key}` } },
      3500
    );
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      const p2pReels = await getLocalP2PReels();
      const liked = p2pReels.filter(r => Array.isArray(r.user_reactions) && r.user_reactions.length > 0);
      return { reels: liked, has_more: false, total: liked.length };
    }
    return { reels: [], has_more: false, total: 0 };
  }
}

/**
 * Fetch reposted reels created by this device.
 * @param {number} [offset=0]
 * @param {number} [limit=50]
 * @returns {Promise<{reels: Array<any>, has_more: boolean, total: number}>}
 */
export async function getRepostedReels(offset = 0, limit = 50) {
  const isServer = await isServerMode();
  if (!isServer) {
    try {
      const p2pReels = await getLocalP2PReels();
      const reposted = p2pReels.filter(r => r.is_repost || r.is_own_post);
      return { reels: reposted, has_more: false, total: reposted.length };
    } catch {
      return { reels: [], has_more: false, total: 0 };
    }
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    if (!ip || !port) return { reels: [], has_more: false, total: 0 };
    return await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/reels/reposted?device_id=${encodeURIComponent(deviceId)}&offset=${offset}&limit=${limit}`,
      { headers: { Authorization: `Bearer ${key}` } },
      3500
    );
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      const p2pReels = await getLocalP2PReels();
      const reposted = p2pReels.filter(r => r.is_repost || r.is_own_post);
      return { reels: reposted, has_more: false, total: reposted.length };
    }
    return { reels: [], has_more: false, total: 0 };
  }
}

const REELS_WATCH_HISTORY_STORAGE_KEY = 'reels_watch_history_cache_v1';

/**
 * Record a watched reel into watch history.
 * Non-blocking, fails silently on error to prevent any UI or playback lag.
 * @param {{reel_id: string, share_id: number, media_id?: number|null, watch_time_sec: number, duration_sec: number}} data
 * @returns {Promise<{ok: boolean}>}
 */
export async function recordWatchHistory(data) {
  if (!data || (!data.share_id && !data.reel_id)) return { ok: false };
  const shareId = Number(data.share_id) || 0;
  const reelId = String(data.reel_id || data.share_id || '');
  if (!reelId && !shareId) return { ok: false };

  try {
    const isServer = await isServerMode();
    if (isServer) {
      const { ip, port, key, deviceId } = await getConfig();
      if (ip && port && deviceId) {
        // Fire-and-forget background fetch
        fetch(`http://${ip}:${port}/api/reels/history`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            device_id: deviceId,
            reel_id: reelId,
            share_id: shareId,
            media_id: data.media_id != null ? Number(data.media_id) : null,
            watch_time_sec: Number(data.watch_time_sec || 0),
            duration_sec: Number(data.duration_sec || 0),
          }),
        }).catch(() => {});
      }
    }

    // Also update local cache for instant offline and P2P access
    try {
      const cached = await AsyncStorage.getItem(REELS_WATCH_HISTORY_STORAGE_KEY);
      let list = cached ? JSON.parse(cached) : [];
      if (!Array.isArray(list)) list = [];
      list = list.filter(item => {
        const matchReel = reelId && String(item.reel_id) === reelId;
        const matchShare = shareId > 0 && Number(item.share_id) === shareId;
        return !matchReel && !matchShare;
      });
      list.unshift({
        ...data,
        reel_id: reelId,
        share_id: shareId,
        watched_at: Math.floor(Date.now() / 1000),
      });
      if (list.length > 200) list = list.slice(0, 200);
      await AsyncStorage.setItem(REELS_WATCH_HISTORY_STORAGE_KEY, JSON.stringify(list));
    } catch {}

    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/**
 * Fetch watch history for this device.
 * @param {number} [offset=0]
 * @param {number} [limit=50]
 * @returns {Promise<{reels: Array<any>, has_more: boolean, total: number}>}
 */
export async function getWatchHistory(offset = 0, limit = 50) {
  const isServer = await isServerMode();
  if (!isServer) {
    try {
      const cached = await AsyncStorage.getItem(REELS_WATCH_HISTORY_STORAGE_KEY);
      const list = cached ? JSON.parse(cached) : [];
      const slice = list.slice(offset, offset + limit);
      return { reels: slice, has_more: offset + limit < list.length, total: list.length };
    } catch {
      return { reels: [], has_more: false, total: 0 };
    }
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    if (!ip || !port) return { reels: [], has_more: false, total: 0 };
    const res = await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/reels/history?device_id=${encodeURIComponent(deviceId)}&offset=${offset}&limit=${limit}`,
      { headers: { Authorization: `Bearer ${key}` } },
      3500
    );
    if (res && Array.isArray(res.reels)) {
      try {
        if (offset === 0) {
          await AsyncStorage.setItem(REELS_WATCH_HISTORY_STORAGE_KEY, JSON.stringify(res.reels));
        }
      } catch {}
      return res;
    }
    return { reels: [], has_more: false, total: 0 };
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      try {
        const cached = await AsyncStorage.getItem(REELS_WATCH_HISTORY_STORAGE_KEY);
        const list = cached ? JSON.parse(cached) : [];
        const slice = list.slice(offset, offset + limit);
        return { reels: slice, has_more: offset + limit < list.length, total: list.length };
      } catch {
        return { reels: [], has_more: false, total: 0 };
      }
    }
    return { reels: [], has_more: false, total: 0 };
  }
}

/**
 * Remove an item from watch history.
 * @param {number|string} shareId
 * @param {string} [reelId]
 * @returns {Promise<{ok: boolean}>}
 */
export async function deleteWatchHistoryItem(shareId, reelId = null) {
  const targetReelId = reelId ? String(reelId) : String(shareId);
  const targetShareId = shareId != null ? String(shareId) : '';
  try {
    const cached = await AsyncStorage.getItem(REELS_WATCH_HISTORY_STORAGE_KEY);
    if (cached) {
      let list = JSON.parse(cached);
      if (Array.isArray(list)) {
        list = list.filter(item => {
          const matchReel = targetReelId && String(item.reel_id) === targetReelId;
          const matchShare = targetShareId && String(item.share_id) === targetShareId;
          return !matchReel && !matchShare;
        });
        await AsyncStorage.setItem(REELS_WATCH_HISTORY_STORAGE_KEY, JSON.stringify(list));
      }
    }
  } catch {}

  const isServer = await isServerMode();
  if (isServer) {
    try {
      const { ip, port, key, deviceId } = await getConfig();
      if (ip && port && deviceId) {
        const queryParams = new URLSearchParams({ device_id: deviceId });
        if (shareId != null) queryParams.append('share_id', String(shareId));
        await fetch(`http://${ip}:${port}/api/reels/history/${encodeURIComponent(targetReelId)}?${queryParams.toString()}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${key}` },
        });
      }
    } catch {}
  }
  return { ok: true };
}

/**
 * Post groups shared to this device that it hasn't been notified about yet.
 * @returns {Promise<{posts: Array<{group_id: string, shared_by: string, caption?: string, post_title?: string, item_count: number, created_at: number}>}>}
 */
export async function getPendingShareNotifications() {
  const isServer = await isServerMode();
  if (!isServer) return { posts: [] };

  try {
    const { ip, port, key, deviceId } = await getConfig();
    if (!ip || !port) return { posts: [] };
    return await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/notifications/pending?device_id=${encodeURIComponent(deviceId)}`,
      { headers: { Authorization: `Bearer ${key}` } },
      3000
    );
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
    }
    return { posts: [] };
  }
}

/**
 * Mark post groups as seen so they are not notified about again.
 * @param {string[]} groupIds
 */
export async function markShareNotificationsSeen(groupIds) {
  const isServer = await isServerMode();
  if (!isServer) return { ok: true };

  try {
    const { ip, port, key, deviceId } = await getConfig();
    if (!ip || !port) return { ok: true };
    return await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/notifications/seen`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ device_id: deviceId, group_ids: groupIds }),
      },
      3000
    );
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
    }
    return { ok: true };
  }
}

/**
 * Get the list of target devices for a share group (owner only).
 * @param {string} groupId
 * @returns {Promise<{targets: {target_device_id: string, device_name: string, device_model: string}[]}>}
 */
export async function getShareGroupTargets(groupId) {
  const isServer = await isServerMode();
  const isP2P = typeof groupId === 'string' && groupId.startsWith('p2p_');
  if (!isServer || isP2P) {
    try {
      const feed = await getLocalP2PFeed();
      const post = (feed || []).find((p) => String(p.id) === String(groupId) || String(p.group_id) === String(groupId));
      if (post && Array.isArray(post.targets) && post.targets.length > 0) {
        return {
          targets: post.targets.map((t) => ({
            target_device_id: t.device_id || t.target_device_id,
            device_name: t.device_name || t.target_device_id,
            device_model: t.device_model || '',
          })),
        };
      }
      if (post && Array.isArray(post.target_device_ids) && post.target_device_ids.length > 0) {
        const paired = await getPairedPeers();
        const targets = post.target_device_ids.map((id) => {
          const p = (paired || []).find((peer) => peer.peerId === id);
          return {
            target_device_id: id,
            device_name: p ? (p.deviceName || p.username || id) : id,
            device_model: '',
          };
        });
        return { targets };
      }
    } catch {}
    return { targets: [] };
  }

  try {
    return await fetchJsonWithMeshRetry(async () => {
      const { ip, port, key, deviceId } = await getConfig();
      return {
        url: `http://${ip}:${port}/api/share/group/${encodeURIComponent(groupId)}/targets?device_id=${encodeURIComponent(deviceId)}`,
        options: { headers: { Authorization: `Bearer ${key}` } },
      };
    }, 4000);
  } catch (err) {
    if (isNetworkFailure(err)) {
      try {
        const feed = await getLocalP2PFeed();
        const post = (feed || []).find((p) => String(p.id) === String(groupId) || String(p.group_id) === String(groupId));
        if (post && (post.targets || post.target_device_ids)) {
          return {
            targets: (post.targets || []).map((t) => ({
              target_device_id: t.device_id || t.target_device_id,
              device_name: t.device_name || t.target_device_id,
              device_model: t.device_model || '',
            })),
          };
        }
      } catch {}
    }
    throw err;
  }
}

/**
 * Fetch all accepted devices (for recipient management in Manage Post).
 * Same source as share-target lists so own device and the desktop/main server
 * are never offered as recipients.
 * @returns {Promise<{devices: {device_id: string, device_name: string, display_name: string}[]}>}
 */
export async function getAllDevices() {
  return listShareTargetDevices();
}

/**
 * Add a device as a recipient of a share group (owner only).
 * @param {string} groupId
 * @param {string} targetDeviceId
 */
export async function addShareGroupTarget(groupId, targetDeviceId) {
  const isServer = await isServerMode();
  const isP2P = typeof groupId === 'string' && groupId.startsWith('p2p_');
  if (!isServer || isP2P) {
    try {
      const feed = await getLocalP2PFeed();
      const post = (feed || []).find((p) => String(p.id) === String(groupId) || String(p.group_id) === String(groupId));
      if (post) {
        post.target_device_ids = post.target_device_ids || [];
        if (!post.target_device_ids.includes(targetDeviceId)) {
          post.target_device_ids.push(targetDeviceId);
        }
        post.targets = post.targets || [];
        if (!post.targets.some((t) => (t.device_id || t.target_device_id) === targetDeviceId)) {
          post.targets.push({ device_id: targetDeviceId, target_device_id: targetDeviceId });
        }
        await saveP2PFeedItem(post);
      }
    } catch {}
    return { ok: true };
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    return await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/share/group/${encodeURIComponent(groupId)}/add_target?device_id=${encodeURIComponent(deviceId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ device_id: targetDeviceId }),
      },
      3000
    );
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      return { ok: true };
    }
    throw err;
  }
}

/**
 * Edit the caption of a share group (owner only).
 * @param {string} groupId
 * @param {string|null} caption
 */
export async function editShareGroupCaption(groupId, caption) {
  const isServer = await isServerMode();
  const isP2P = typeof groupId === 'string' && groupId.startsWith('p2p_');
  if (!isServer || isP2P) {
    try {
      const feed = await getLocalP2PFeed();
      const post = (feed || []).find((p) => String(p.id) === String(groupId) || String(p.group_id) === String(groupId));
      if (post) {
        post.caption = caption ?? '';
        await saveP2PFeedItem(post);
      }
    } catch {}
    invalidateFeedCache();
    return { ok: true };
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    const result = await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/share/group/${encodeURIComponent(groupId)}/edit_caption?device_id=${encodeURIComponent(deviceId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ caption: caption ?? null }),
      },
      3000
    );
    invalidateFeedCache();
    return result;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      return { ok: true };
    }
    throw err;
  }
}

/**
 * Delete a share group (owner only — removes post from all recipients' feeds).
 * @param {string} groupId
 */
export async function deleteShareGroup(groupId) {
  const isServer = await isServerMode();
  const isP2P = typeof groupId === 'string' && groupId.startsWith('p2p_');

  if (!isServer || isP2P) {
    await deleteP2PFeedItem(groupId);
    invalidateFeedCache();
    DeviceEventEmitter.emit('p2p-feed-updated', { source: 'delete_group', groupId });
    DeviceEventEmitter.emit('feed_updated', { source: 'p2p_delete_group', groupId });
    return { ok: true };
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    const result = await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/share/group/${encodeURIComponent(groupId)}/delete?device_id=${encodeURIComponent(deviceId)}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
      },
      3000
    );
    invalidateFeedCache();
    return result;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      await deleteP2PFeedItem(groupId);
      invalidateFeedCache();
      DeviceEventEmitter.emit('p2p-feed-updated', { source: 'delete_group', groupId });
      DeviceEventEmitter.emit('feed_updated', { source: 'p2p_delete_group', groupId });
      return { ok: true };
    }
    throw err;
  }
}

/**
 * Delete a single share by its share_id (owner only).
 * @param {number|string} shareId
 */
export async function deleteShare(shareId) {
  const isServer = await isServerMode();
  const isP2P = typeof shareId === 'string' && shareId.startsWith('p2p_');

  if (!isServer || isP2P) {
    await deleteP2PFeedItem(shareId);
    invalidateFeedCache();
    DeviceEventEmitter.emit('p2p-feed-updated', { source: 'delete_share', shareId });
    DeviceEventEmitter.emit('feed_updated', { source: 'p2p_delete_share', shareId });
    return { ok: true };
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    const result = await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/share/${encodeURIComponent(shareId)}/delete?device_id=${encodeURIComponent(deviceId)}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
      },
      3000
    );
    invalidateFeedCache();
    return result;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      await deleteP2PFeedItem(shareId);
      invalidateFeedCache();
      DeviceEventEmitter.emit('p2p-feed-updated', { source: 'delete_share', shareId });
      DeviceEventEmitter.emit('feed_updated', { source: 'p2p_delete_share', shareId });
      return { ok: true };
    }
    throw err;
  }
}

/**
 * Remove a specific target device from a share group.
 * Sharer or recipient self-removal (hide).
 * @param {string} groupId
 * @param {string} targetDeviceId - The device_id to remove access for
 */
export async function removeShareTarget(groupId, targetDeviceId) {
  const isServer = await isServerMode();
  const isP2P = typeof groupId === 'string' && groupId.startsWith('p2p_');
  if (!isServer || isP2P) {
    try {
      const feed = await getLocalP2PFeed();
      const post = (feed || []).find((p) => String(p.id) === String(groupId) || String(p.group_id) === String(groupId));
      if (post) {
        if (Array.isArray(post.target_device_ids)) {
          post.target_device_ids = post.target_device_ids.filter((id) => id !== targetDeviceId);
        }
        if (Array.isArray(post.targets)) {
          post.targets = post.targets.filter((t) => (t.device_id || t.target_device_id) !== targetDeviceId);
        }
        await saveP2PFeedItem(post);
      }
    } catch {}
    invalidateFeedCache();
    return { ok: true };
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    const result = await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/share/group/${encodeURIComponent(groupId)}/remove_target?device_id=${encodeURIComponent(deviceId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ device_id: targetDeviceId }),
      },
      3000
    );
    invalidateFeedCache();
    return result;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      return { ok: true };
    }
    throw err;
  }
}

/**
 * Remove a specific target device from a share by share_id.
 * @param {number} shareId
 * @param {string} targetDeviceId
 */
export async function removeShareTargetByShareId(shareId, targetDeviceId) {
  const isServer = await isServerMode();
  const isP2P = typeof shareId === 'string' && shareId.startsWith('p2p_');
  if (!isServer || isP2P) {
    // In P2P mode, "hide" means remove the item from the local feed entirely
    try {
      await deleteP2PFeedItem(shareId);
      invalidateFeedCache();
      DeviceEventEmitter.emit('p2p-feed-updated', { source: 'hide_share', shareId });
      DeviceEventEmitter.emit('feed_updated', { source: 'p2p_hide_share', shareId });
    } catch {}
    return { ok: true };
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    const result = await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/share/${encodeURIComponent(shareId)}/remove_target?device_id=${encodeURIComponent(deviceId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ device_id: targetDeviceId }),
      },
      3000
    );
    invalidateFeedCache();
    return result;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      return { ok: true };
    }
    throw err;
  }
}

/**
 * Fetch comments for a media item.
 * Uses mesh-aware retry for resilience against mid-session mesh roaming.
 * @param {number|string} mediaId
 * @param {string} [scope='post']
 */
export async function getComments(mediaId, scope = 'post') {
  const isServer = await isServerMode();
  const isP2P = !mediaId || String(mediaId).startsWith('p2p_');

  if (!isServer || isP2P) {
    const feed = await getLocalP2PFeed();
    const idStr = String(mediaId || '');
    const targetPost = feed.find((p) => p.id === idStr || String(p.group_id) === idStr);
    const rawComments = targetPost?.comments || [];
    const normalizedComments = rawComments.map((c) => ({
      ...c,
      display_name: c.display_name || c.author_name || c.device_name || c.author_device_name || 'Nearby Peer',
      device_name: c.device_name || c.author_device_name || c.display_name || 'Nearby Peer',
      author_name: c.author_name || c.display_name || c.device_name || 'Nearby Peer',
      author_device_name: c.author_device_name || c.device_name || c.display_name || 'Nearby Peer',
    }));
    return {
      comments: normalizedComments,
      total: normalizedComments.length,
      media_id: mediaId,
    };
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    return await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/media/${encodeURIComponent(mediaId)}/comments?device_id=${encodeURIComponent(deviceId)}&scope=${encodeURIComponent(scope)}`,
      { headers: { Authorization: `Bearer ${key}` } },
      3000
    );
  } catch (_err) {
    const feed = await getLocalP2PFeed();
    const idStr = String(mediaId || '');
    const targetPost = feed.find((p) => p.id === idStr || String(p.group_id) === idStr);
    const rawComments = targetPost?.comments || [];
    const normalizedComments = rawComments.map((c) => ({
      ...c,
      display_name: c.display_name || c.author_name || c.device_name || c.author_device_name || 'Nearby Peer',
      device_name: c.device_name || c.author_device_name || c.display_name || 'Nearby Peer',
      author_name: c.author_name || c.display_name || c.device_name || 'Nearby Peer',
      author_device_name: c.author_device_name || c.device_name || c.display_name || 'Nearby Peer',
    }));
    return {
      comments: normalizedComments,
      total: normalizedComments.length,
      media_id: mediaId,
    };
  }
}

async function handleLocalP2PAddComment(mediaId, text) {
  const [localIdentity, peers, feed] = await Promise.all([
    getLocalPeerIdentity(),
    getPairedPeers(),
    getLocalP2PFeed(),
  ]);

  const idStr = String(mediaId || '');
  const targetPost = feed.find((p) => p.id === idStr || String(p.group_id) === idStr);
  const displayName = localIdentity.username || localIdentity.deviceName || 'You';

  const commentId = `p2p_c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const newComment = {
    id: commentId,
    comment_id: commentId,
    media_id: mediaId,
    source_id: localIdentity.deviceId,
    display_name: displayName,
    device_name: localIdentity.deviceName || displayName,
    author_name: displayName,
    author_device_name: localIdentity.deviceName || displayName,
    text,
    created_at: Date.now(),
    is_own: true,
  };

  if (targetPost) {
    if (!Array.isArray(targetPost.comments)) targetPost.comments = [];
    targetPost.comments.push(newComment);
    targetPost.comment_count = targetPost.comments.length;
    await saveP2PFeedItem(targetPost);
    // Notify reel cards so their comment count badge updates immediately
    DeviceEventEmitter.emit('reel-comment-changed', {
      reelId: String(targetPost.id),
      mediaId,
      delta: 1,
    });
  }

  for (const peer of peers || []) {
    if (peer.ip && peer.port) {
      sendDirectComment(peer.ip, peer.port, {
        share_id: targetPost ? targetPost.id : idStr,
        comment: newComment,
        action: 'add',
      }).catch(() => {});
    }
  }

  return newComment;
}

/**
 * Add a comment to a media or reel item.
 * @param {number|string} mediaId
 * @param {string} text
 * @param {string} [scope='post']
 * @param {{ parentCommentId?: number|string|null, disableP2PFallback?: boolean }} [options]
 */
export async function addComment(mediaId, text, scope = 'post', options = {}) {
  const isServer = await isServerMode();
  const isP2P = !mediaId || String(mediaId).startsWith('p2p_');
  if (isP2P || (!isServer && !options?.disableP2PFallback)) {
    return handleLocalP2PAddComment(mediaId, text);
  }
  if (!isServer && options?.disableP2PFallback) {
    throw new Error('Offline — check connection and retry');
  }

  const payload = { source_id: '', text, scope };
  if (options && options.parentCommentId != null) {
    const parsedParent = Number(options.parentCommentId);
    if (Number.isInteger(parsedParent) && parsedParent > 0) {
      payload.parent_comment_id = parsedParent;
    }
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    payload.source_id = deviceId;
    return await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/media/${encodeURIComponent(mediaId)}/comments`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(payload),
      },
      5000
    );
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      if (options?.disableP2PFallback) {
        throw new Error('Network error — tap Retry to send');
      }
      return handleLocalP2PAddComment(mediaId, text);
    }
    throw err;
  }
}

async function handleLocalP2PDeleteComment(commentId) {
  const [peers, feed] = await Promise.all([
    getPairedPeers(),
    getLocalP2PFeed(),
  ]);

  for (const post of feed) {
    if (Array.isArray(post.comments)) {
      const idx = post.comments.findIndex((c) => c.id === commentId || c.comment_id === commentId);
      if (idx >= 0) {
        post.comments.splice(idx, 1);
        post.comment_count = post.comments.length;
        await saveP2PFeedItem(post);
        // Notify reel cards so their comment count badge updates immediately
        DeviceEventEmitter.emit('reel-comment-changed', {
          reelId: String(post.id),
          mediaId: post.id,
          delta: -1,
        });
        for (const peer of peers || []) {
          if (peer.ip && peer.port) {
            sendDirectComment(peer.ip, peer.port, {
              share_id: post.id,
              comment_id: commentId,
              action: 'delete',
            }).catch(() => {});
          }
        }
        break;
      }
    }
  }
  return { ok: true, comment_id: commentId };
}

const _metadataCache = new Map();
const MAX_METADATA_CACHE = 50;

/**
 * Fetch enriched EXIF / video / backup-verification metadata for a media item.
 * Cached in an in-memory 50-entry LRU map for instant swipe-up drawer opens.
 *
 * @param {{ path: string, deviceId?: string | null, sourceId?: string | null }} params
 */
export async function getFileMetadata({ path, deviceId = null, sourceId = null }) {
  if (!path) return null;
  const cacheKey = `${sourceId || 'phone'}:${deviceId || ''}:${path}`;
  if (_metadataCache.has(cacheKey)) {
    const cached = _metadataCache.get(cacheKey);
    _metadataCache.delete(cacheKey);
    _metadataCache.set(cacheKey, cached);
    return cached;
  }

  const isServer = await isServerMode();
  if (!isServer) return null;

  try {
    const cfg = await getConfig();
    if (!cfg?.ip || !cfg?.port) return null;
    const host = formatHostForUrl(cfg.ip);
    const params = new URLSearchParams({ relative_path: path });
    const devId = deviceId || cfg.deviceId;
    if (devId) params.set('device_id', devId);
    if (sourceId && sourceId !== 'phone') params.set('source_id', sourceId);
    const res = await fetchJsonWithTimeout(
      `http://${host}:${cfg.port}/api/files/metadata?${params.toString()}`,
      { headers: { Authorization: `Bearer ${cfg.key}` } },
      5000
    );
    const meta = res?.metadata || null;
    if (meta) {
      if (_metadataCache.size >= MAX_METADATA_CACHE) {
        const oldestKey = _metadataCache.keys().next().value;
        if (oldestKey !== undefined) _metadataCache.delete(oldestKey);
      }
      _metadataCache.set(cacheKey, meta);
    }
    return meta;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
    }
    return null;
  }
}

/**
 * Delete a comment.
 * @param {number|string} commentId
 */
export async function deleteComment(commentId) {
  const isServer = await isServerMode();
  const isP2P = !commentId || String(commentId).startsWith('p2p_c_');
  if (!isServer || isP2P) {
    return handleLocalP2PDeleteComment(commentId);
  }

  try {
    const { ip, port, key, deviceId } = await getConfig();
    return await fetchJsonWithTimeout(
      `http://${ip}:${port}/api/comments/${encodeURIComponent(commentId)}/delete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ source_id: deviceId }),
      },
      3000
    );
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      return handleLocalP2PDeleteComment(commentId);
    }
    throw err;
  }
}

/**
 * Fetch one private reel catalogue. Backup videos and videos from desktop
 * folders shared with this device deliberately remain separate from each other
 * and from the incoming-share feed.
 * @param {'backups' | 'shared'} source
 * @param {number} [offset=0] Zero-based page offset.
 * @param {number} [limit=30] Maximum number of reels to fetch.
 * @param {number} [seed=0] Session seed used for deterministic ordering.
 */
export async function getLibraryReels(source, offset = 0, limit = 30, seed = 0) {
  if (source !== 'backups' && source !== 'shared') {
    throw new Error('Invalid reel library source.');
  }

  // In P2P mode the desktop server is not available; return empty gracefully
  const isServer = await isServerMode();
  if (!isServer) {
    const cached = _uiMemoryCache.reelsFeed[source];
    if (source === 'shared') return getOfflineSharedReels(offset, limit, cached);
    if (cached) return cached;
    return { reels: [], has_more: false, total: 0 };
  }

  try {
    const res = await fetchJsonWithMeshRetry(async () => {
      const { ip, port, key, deviceId } = await getConfig();
      if (!ip || !port) throw new Error('Server not set up. Add it in Settings.');
      return {
        url: `http://${ip}:${port}/api/reels/shared-backups?device_id=${encodeURIComponent(deviceId)}&source=${source}&offset=${offset}&limit=${limit}&seed=${seed}`,
        options: { headers: { Authorization: `Bearer ${key}` } },
      };
    });
    // Persist device-authorized Drive sources returned with the shelf so the
    // next server-off session can use them without a second network request.
    if (source === 'shared' && Array.isArray(res?.drive_sources) && res.drive_sources.length) {
      const localSources = await getLocalDriveSources();
      let changed = false;
      for (const remote of res.drive_sources) {
        if (!remote?.drive_folder_id || !remote?.drive_link) continue;
        const existing = localSources.find(item => item.folderId === remote.drive_folder_id);
        if (existing) {
          if (remote.label && existing.label !== remote.label) {
            existing.label = remote.label;
            changed = true;
          }
          if (existing.link !== remote.drive_link) {
            existing.link = remote.drive_link;
            changed = true;
          }
        } else {
          localSources.push({
            id: `local_drive_${remote.drive_folder_id}`,
            folderId: remote.drive_folder_id,
            link: remote.drive_link,
            label: remote.label || 'Shared folder',
          });
          changed = true;
        }
      }
      if (changed) await AsyncStorage.setItem(DRIVE_SOURCES_KEY, JSON.stringify(localSources)).catch(() => {});
    }
    if (source === 'shared' && offset === 0) {
      void getGoogleDriveApiKey().catch(() => {});
    }
    if (offset === 0 && res && Array.isArray(res.reels)) {
      _uiMemoryCache.reelsFeed[source] = res;
    }
    return res;
  } catch (err) {
    if (isNetworkFailure(err)) {
      await setServerAvailable(false);
      const cached = _uiMemoryCache.reelsFeed[source];
      if (source === 'shared') return getOfflineSharedReels(offset, limit, cached);
      if (cached) return cached;
      return { reels: [], has_more: false, total: 0 };
    }
    throw err;
  }
}

/**
 * Save a shared reel to device photo/video library.
 * @param {number} shareId
 * @param {string} relativePath
 * @param {(progress: number) => void} [onProgress]
 */
/**
 * @param {number|string} shareId
 * @param {string} relativePath
 * @param {(progress: number) => void} [onProgress]
 * @param {string|null} [sourceUrl]
 */
export async function saveReelToDevice(shareId, relativePath, onProgress, sourceUrl = null, options = {}) {
  const { status } = await MediaLibrary.requestPermissionsAsync();
  if (status !== 'granted') {
    throw new Error('Media permission denied. Enable photo/video access in device settings.');
  }

  const isServer = await isServerMode();
  const isP2P = typeof shareId === 'string' && shareId.startsWith('p2p_');
  if (!isServer || isP2P) {
    try {
      const feed = await getLocalP2PFeed();
      const targetPost = (feed || []).find(p => String(p.id) === String(shareId) || (p.files || []).some(f => String(f.id) === String(shareId)));
      const file = (targetPost?.files || []).find(f => f.uri) || (targetPost?.uri ? targetPost : null);
      if (file?.uri) {
        await MediaLibrary.saveToLibraryAsync(file.uri);
        return true;
      }
    } catch {}
  }

  if (sourceUrl && (sourceUrl.startsWith('file:') || sourceUrl.startsWith('content:'))) {
    await MediaLibrary.saveToLibraryAsync(sourceUrl);
    return true;
  }

  const sourceKey = String(options?.sourceKey || '');
  const isDriveHint = Boolean(
    options?.isLocalDrive ||
    isLocalDriveSource(sourceKey) ||
    sourceKey.startsWith('drive_') ||
    isGoogleDriveUrl(sourceUrl)
  );
  const driveFileId = isDriveHint ? extractDriveFileId(sourceUrl, relativePath) : '';

  const ext = (relativePath || '').split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
  const filename = `reel_${shareId}_${Date.now()}.${ext}`;
  const tmpUri = `${FileSystem.cacheDirectory}${filename}`;

  try {
    const progress = (written, total) => {
      if (total > 0) onProgress?.(written / total);
    };
    let result = null;
    if (driveFileId && (!isServer || options?.isLocalDrive || isGoogleDriveUrl(sourceUrl))) {
      result = await downloadDriveFileById(driveFileId, tmpUri, progress, sourceUrl);
    } else if (sourceUrl) {
      try {
        result = await FileSystem.createDownloadResumable(sourceUrl, tmpUri, {}, ({ totalBytesWritten, totalBytesExpectedToWrite }) => {
          progress(totalBytesWritten, totalBytesExpectedToWrite);
        }).downloadAsync();
        if (result && result.status >= 400) {
          throw new Error(`Download failed with server status ${result.status}`);
        }
      } catch (err) {
        if (driveFileId) {
          await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
          result = await downloadDriveFileById(driveFileId, tmpUri, progress);
        } else {
          throw err;
        }
      }
    } else {
      result = await downloadShareFile(shareId, tmpUri, progress);
    }
    if (!result || result.status < 200 || result.status >= 300) {
      throw new Error(`Download failed with server status ${result?.status ?? 'unknown'}`);
    }
    const info = await FileSystem.getInfoAsync(tmpUri);
    if (!info.exists || info.size === 0) {
      throw new Error('Downloaded video is empty or missing');
    }
    await MediaLibrary.saveToLibraryAsync(tmpUri);
    return true;
  } finally {
    await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
  }
}

