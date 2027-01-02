import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  Alert,
  TouchableOpacity,
  StatusBar,
  ActivityIndicator,
  Dimensions,
  RefreshControl,
  BackHandler,
  ScrollView,
  AppState,
  DeviceEventEmitter,
} from 'react-native';

import ReAnimated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter, useNavigation, useLocalSearchParams } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getPairedPeers, deleteP2PFeedItem } from '../../../p2pSettings';
import { setUIPriorityMode, getCurrentSyncState } from '../../../backgroundTask';
import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library/legacy';
import { Colors, AppColors, Spacing, Radius, TextScale, BottomTabInset, Shadows } from '@/constants/theme';
import { FeedCard, ManageShareSheet } from '@/features/feed';
import {
  SourceSelector,
  LibraryFilterBar,
  TreeNodeRow,
  GridTile,
  TimelineView,
  TimelineMonthAnchor,
  TimelineMonthCount,
  SelectionBar,
  SourceMode,
  SharedSource,
  SortField,
  SortDir,
} from '@/features/library';
import {
  MetaRow,
  VideoPreviewPlayer,
  VideoPreviewPreloader,
  AudioPlayer,
  pvStyles,
} from '@/features/library/MediaPreviewPlayers';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet, ConfirmDialog, FeedSkeletonCard, Skeleton, useToast } from '@/components/ui';
import { ShareModal } from '@/components/ShareModal';
import { CommentsSheet } from '@/components/CommentsSheet';
import { MediaLightbox, LightboxMediaItem } from '@/components/MediaLightbox';
import { formatCaptureDateTime } from '@/utils/dateFormat';
import { ReactorsListSheet } from '@/components/ReactorsListSheet';
import { DirectPostModal, DeviceFileItem } from '@/components/DirectPostModal';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { ActivityBellButton } from '@/components/ActivityBellButton';
import { setCustomReelsSession } from '@/utils/customReelsQueue';
import {
  startDownloadProgress,
  updateDownloadProgress,
  finishDownloadProgress,
  dismissDownloadProgress,
} from '@/utils/downloadProgressStore';
import { ReelItem } from '@/utils/reelEngine';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useCollapsibleHeader } from '@/hooks/useCollapsibleHeader';
import {
  downloadFile,
  listSharedSources,
  getLocalDriveSharedSources,
  getGoogleDriveApiKey,
  addGoogleDriveSource,
  removeGoogleDriveSource,
  downloadSharedFile,
  getConfig,
  getCachedConfig,
  buildPreviewUrl,
  buildThumbnailUrl,
  buildVideoPreviewUrl,
  getTodaysMemories,
  browseFiles,
  browseSharedFiles,
  searchFiles,
  searchSharedFiles,
  listServerFiles,
  listSharedFiles,
  listTimelinePage,
  getCachedTimeline,
  hydrateTimelineCache,
  saveTimelineCache,
  invalidateTimelineCache,
  removeServerFiles,
  deleteServerFiles,
  reactToMedia,
  patchFeedCacheSocial,
  getFeed,
  getCachedFeed,
  hydrateFeedCache,
  hydrateP2PFeedCache,
  getCachedBrowseFiles,
  getCachedBrowseSharedFiles,
  createDeviceShare,
  createDirectPostShare,
  DIRECT_POST_MAX_FILES,
  MAX_SHARE_POST_FILES,
  DIRECT_POST_MAX_FILE_BYTES,
  removeShareTarget,
  buildShareThumbnailUrl,
  buildSharePreviewUrl,
  buildShareDownloadUrl,
  downloadShareFile,
  getFileMetadata,
} from '../../../downloader';
import { getServerIp } from '../../../settings';
import { checkServerReachable, setServerAvailable, getCachedServerAvailable } from '../../../connectionMode';
import { sanitizeErrorMessage } from '@/utils/errorUtils';
import { hapticSelection, hapticLongPress, hapticSuccess, hapticError, hapticLight } from '@/utils/haptics';

const { width: SCREEN_W } = Dimensions.get('window');

const getCurrentTimestamp = (): number => Date.now();

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type RemoteFile = {
  path: string;
  size: number;
  modified_time: number;
  sha256?: string;
  uploaded_time?: number;
  media_id?: number;
  reaction_counts?: Record<string, number>;
  user_reactions?: string[];
  is_video?: boolean;
  missing_on_disk?: boolean;
  // Feed-only fields (device-to-device shares)
  kind?: 'share' | 'shared';
  is_device_share?: boolean;
  share_id?: number | string;
  source_id?: string;
  caption?: string | null;
  shared_by?: string;
  shared_by_device_id?: string;
  comment_count?: number;
  created_at?: number;
  id?: string | number;
  group_id?: string;
  group_caption?: string | null;
  group_items?: RemoteFile[];
  is_own_post?: boolean;
  post_kind?: string | null;
  post_title?: string | null;
  uri?: string | null;
  thumb_uri?: string | null;
  is_p2p?: boolean;
  download_uri?: string | null;
  duration?: number | null;
  duration_sec?: number | null;
  targets?: { target_device_id?: string; device_id?: string; device_name?: string; device_model?: string }[];
  target_device_ids?: string[];
};

type ServerConfig = { ip: string; port: string; key: string; deviceId: string } | null;

/** A node in the recursive folder tree */
type TreeNode = {
  name: string;
  key: string;
  isFolder: boolean;
  file?: RemoteFile;
  children: TreeNode[];
  totalSize: number;
  fileCount: number;
  filePaths: string[];
  loaded?: boolean;
  loading?: boolean;
};

type FlatRow = { node: TreeNode; depth: number };

type SortPreference = { field: SortField; dir: SortDir };

type FileCategory = 'image' | 'video' | 'audio' | 'other';

const RESTORE_SORT_PREFERENCE_KEY = 'restore_sort_preference_v1';
const FEED_SORT_PREFERENCE_KEY = 'feed_sort_preference_v1';
const FEED_PAGE_SIZE = 15;
const TIMELINE_PAGE_SIZE = 150;

function parseSortPreference(raw: string | null): SortPreference | null {
  if (!raw) return null;
  try {
    const preference: unknown = JSON.parse(raw);
    if (
      typeof preference === 'object' &&
      preference !== null &&
      ['name', 'date', 'type', 'size'].includes((preference as SortPreference).field) &&
      ['asc', 'desc'].includes((preference as SortPreference).dir)
    ) {
      return preference as SortPreference;
    }
  } catch {
    // Ignore malformed preferences and use the date default instead.
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// File-type helpers
// ─────────────────────────────────────────────────────────────────────────────

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tiff', 'tif', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'avi', 'mkv', 'webm', '3gp', 'm4v', 'wmv', 'flv', 'ts', 'mts']);
const AUDIO_EXTS = new Set(['mp3', 'aac', 'wav', 'flac', 'ogg', 'm4a', 'opus', 'wma', 'aiff']);

function getExt(name: string): string {
  return (name.split('.').pop() ?? '').toLowerCase();
}

function getFileCategory(name: string): FileCategory {
  const ext = getExt(name);
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  return 'other';
}

function isMediaExtension(ext: string): boolean {
  return IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext);
}

/** Identity check for two RemoteFile-shaped records: prefer share_id when both have one, else path. */
function isSameRemoteFile(a: { share_id?: number | string | null; path: string } | null | undefined, b: { share_id?: number | string | null; path: string } | null | undefined): boolean {
  if (!a || !b) return false;
  return a.share_id != null && b.share_id != null ? a.share_id === b.share_id : a.path === b.path;
}

/** Returns a color/icon for a file category to use in the metadata card */
function categoryMeta(cat: FileCategory): { icon: string; iosIcon: string; label: string } {
  switch (cat) {
    case 'image': return { icon: 'image', iosIcon: 'photo', label: 'Image' };
    case 'video': return { icon: 'videocam', iosIcon: 'video', label: 'Video' };
    case 'audio': return { icon: 'music_note', iosIcon: 'music.note', label: 'Audio' };
    default:      return { icon: 'insert_drive_file', iosIcon: 'doc', label: 'File' };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Format helpers
// ─────────────────────────────────────────────────────────────────────────────

function formatSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function formatDate(ts: number | undefined): string {
  if (!ts) return '—';
  return formatCaptureDateTime(ts) || '—';
}

function sanitizeRelativePath(raw: string): string {
  const normalised = raw.replace(/\\/g, '/');
  const match = normalised.match(/^([^/]+):(.+)$/);
  if (!match) return normalised;
  const [, volume, rest] = match;
  if (volume.toLowerCase() === 'primary') return rest;
  return `${volume}/${rest}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Tree construction & helpers
// ─────────────────────────────────────────────────────────────────────────────

function nodeFromBrowseFolder(entry: { name: string; path: string; file_count?: number; total_size?: number }): TreeNode {
  return {
    name: entry.name,
    key: entry.path,
    isFolder: true,
    children: [],
    totalSize: entry.total_size ?? 0,
    fileCount: entry.file_count ?? 0,
    filePaths: [],
    loaded: false,
  };
}

function nodeFromBrowseFile(file: RemoteFile): TreeNode {
  const name = sanitizeRelativePath(file.path).split('/').pop() ?? file.path;
  return {
    name,
    key: file.path,
    isFolder: false,
    file,
    children: [],
    totalSize: file.size,
    fileCount: 1,
    filePaths: [file.path],
  };
}

function buildRootFromBrowse(data: { folders: any[]; files: RemoteFile[] }): TreeNode {
  const children: TreeNode[] = [
    ...data.folders.map(nodeFromBrowseFolder),
    ...data.files.map(nodeFromBrowseFile),
  ];
  return { name: '__root__', key: '__root__', isFolder: true, children, totalSize: 0, fileCount: 0, filePaths: [], loaded: true };
}

function mergeTreeRoots(oldTree: TreeNode | null, newRoot: TreeNode): TreeNode {
  if (!oldTree) return newRoot;
  const oldMap = new Map<string, TreeNode>();
  for (const c of oldTree.children) {
    oldMap.set(c.key, c);
  }

  const mergedChildren: TreeNode[] = newRoot.children.map(newChild => {
    const oldChild = oldMap.get(newChild.key);
    if (!oldChild || !oldChild.isFolder) {
      return newChild;
    }
    if (oldChild.loaded) {
      const mergedSub = mergeTreeRoots(oldChild, { ...newChild, children: oldChild.children });
      return {
        ...newChild,
        loaded: true,
        loading: false,
        children: mergedSub.children,
        fileCount: oldChild.fileCount || newChild.fileCount,
        totalSize: oldChild.totalSize || newChild.totalSize,
        filePaths: oldChild.filePaths?.length ? oldChild.filePaths : newChild.filePaths,
      };
    }
    if (oldChild.filePaths?.length) {
      return {
        ...newChild,
        filePaths: oldChild.filePaths,
      };
    }
    return newChild;
  });

  return {
    ...newRoot,
    children: mergedChildren,
  };
}

function replaceNodeChildren(node: TreeNode, targetKey: string, children: TreeNode[]): TreeNode {
  if (node.key === targetKey) return { ...node, children, loaded: true, loading: false };
  if (!node.children.length) return node;
  return { ...node, children: node.children.map(c => replaceNodeChildren(c, targetKey, children)) };
}

function setNodeFilePaths(node: TreeNode, targetKey: string, filePaths: string[]): TreeNode {
  if (node.key === targetKey) return { ...node, filePaths };
  if (!node.children.length) return node;
  return { ...node, children: node.children.map(c => setNodeFilePaths(c, targetKey, filePaths)) };
}

function driveDisplayPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const slashIdx = normalized.indexOf('/');
  return slashIdx >= 0 ? normalized.slice(slashIdx + 1) : '';
}

function markNodeLoading(node: TreeNode, targetKey: string, loading: boolean): TreeNode {
  if (node.key === targetKey) return { ...node, loading };
  if (!node.children.length) return node;
  return { ...node, children: node.children.map(c => markNodeLoading(c, targetKey, loading)) };
}

function collectSubtreePaths(node: TreeNode): string[] {
  if (!node.isFolder) {
    return node.file ? [node.file.path] : [node.key];
  }
  const result: string[] = [];
  for (const child of node.children) {
    result.push(...collectSubtreePaths(child));
  }
  return result;
}

function collectSubtreeFiles(node: TreeNode): RemoteFile[] {
  if (!node.isFolder) {
    return node.file ? [node.file] : [];
  }
  const result: RemoteFile[] = [];
  for (const child of node.children) {
    result.push(...collectSubtreeFiles(child));
  }
  return result;
}

function isSubtreeFullyLoaded(node: TreeNode): boolean {
  if (!node.isFolder) return true;
  if (!node.loaded) return false;
  return node.children.every(isSubtreeFullyLoaded);
}

function folderSelectionState(node: TreeNode, selectedPaths: Set<string>, isDrive = false): 'none' | 'partial' | 'all' {
  if (selectedPaths.size === 0) return 'none';
  if (isSubtreeFullyLoaded(node)) {
    const loadedPaths = collectSubtreePaths(node);
    if (loadedPaths.length === 0) return 'none';
    let selected = 0;
    for (const p of loadedPaths) {
      if (selectedPaths.has(p)) selected++;
    }
    if (selected === 0) return 'none';
    if (selected === loadedPaths.length) return 'all';
    return 'partial';
  }
  if (isDrive) {
    if (node.filePaths && node.filePaths.length > 0) {
      let selected = 0;
      for (const p of node.filePaths) {
        if (selectedPaths.has(p)) selected++;
      }
      if (selected === 0) return 'none';
      if (selected === node.filePaths.length) return 'all';
      return 'partial';
    }
    if (node.loaded && node.children.length > 0) {
      let anySelected = false;
      let anyUnselected = false;
      for (const child of node.children) {
        const st = child.isFolder
          ? folderSelectionState(child, selectedPaths, true)
          : (selectedPaths.has(child.key) ? 'all' : 'none');
        if (st === 'all') {
          anySelected = true;
        } else if (st === 'partial') {
          anySelected = true;
          anyUnselected = true;
        } else {
          anyUnselected = true;
        }
        if (anySelected && anyUnselected) return 'partial';
      }
      return anySelected ? 'all' : 'none';
    }
    const relPrefix = driveDisplayPath(node.key);
    if (relPrefix) {
      const normalizedPrefix = relPrefix.endsWith('/') ? relPrefix : `${relPrefix}/`;
      let matching = 0;
      for (const p of selectedPaths) {
        const fileRel = driveDisplayPath(p);
        if (fileRel.startsWith(normalizedPrefix)) matching++;
      }
      if (matching === 0) return 'none';
      if ((node.fileCount > 0 && matching >= node.fileCount) || (node.fileCount <= 0 && matching > 0)) return 'all';
      return 'partial';
    }
  }
  const prefix = node.key.endsWith('/') ? node.key : `${node.key}/`;
  let matching = 0;
  for (const p of selectedPaths) {
    if (p.startsWith(prefix) || p === node.key) matching++;
  }
  if (matching === 0) return 'none';
  if ((node.fileCount > 0 && matching >= node.fileCount) || (node.fileCount <= 0 && matching > 0)) return 'all';
  return 'partial';
}

function flattenVisibleRows(nodes: TreeNode[], depth: number, expandedKeys: Set<string>, out: FlatRow[]): void {
  for (const node of nodes) {
    out.push({ node, depth });
    if (node.isFolder && expandedKeys.has(node.key)) {
      if (node.loading) {
        // Insert a synthetic loading placeholder node so the spinner is visible
        const loadingPlaceholder: TreeNode = {
          name: '__loading__',
          key: `__loading__:${node.key}`,
          isFolder: false,
          children: [],
          totalSize: 0,
          fileCount: 0,
          filePaths: [],
          loading: true,
        };
        out.push({ node: loadingPlaceholder, depth: depth + 1 });
      } else if (node.children.length > 0) {
        flattenVisibleRows(node.children, depth + 1, expandedKeys, out);
      }
    }
  }
}

type GridBreadcrumb = { key: string; label: string; depth: number };

const ROOT_BREADCRUMB: GridBreadcrumb = { key: '__root__', label: 'All', depth: 0 };

function resolveValidGridPath(root: TreeNode | null, gridPath: string[]): string[] {
  if (!root || gridPath.length === 0) return [];
  const valid: string[] = [];
  let current = root;
  for (const key of gridPath) {
    const child = current.children.find(entry => entry.key === key && entry.isFolder);
    if (!child) return valid;
    valid.push(key);
    current = child;
  }
  return valid;
}

function resolveGridBreadcrumbs(root: TreeNode | null, gridPath: string[]): GridBreadcrumb[] {
  if (!root) return [ROOT_BREADCRUMB];
  const crumbs: GridBreadcrumb[] = [ROOT_BREADCRUMB];
  let current = root;
  for (let i = 0; i < gridPath.length; i++) {
    const key = gridPath[i];
    const child = current.children.find(entry => entry.key === key && entry.isFolder);
    if (!child) return crumbs;
    crumbs.push({ key: child.key, label: child.name, depth: i + 1 });
    current = child;
  }
  return crumbs;
}

function resolveGridFolder(root: TreeNode | null, gridPath: string[]): TreeNode | null {
  if (!root) return null;
  let current = root;
  for (const key of gridPath) {
    const child = current.children.find(entry => entry.key === key && entry.isFolder);
    if (!child) return current;
    current = child;
  }
  return current;
}

// ─────────────────────────────────────────────────────────────────────────────
// Sort helpers
// ─────────────────────────────────────────────────────────────────────────────

function sortTreeChildren(node: TreeNode, field: SortField, dir: SortDir): TreeNode {
  if (!node.isFolder) return node;
  const sorted = [...node.children].sort((a, b) => {
    if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;

    let cmp = 0;
    if (field === 'name') {
      cmp = a.name.localeCompare(b.name);
    } else if (field === 'size') {
      cmp = a.totalSize - b.totalSize;
    } else if (field === 'date') {
      const ta = a.file?.uploaded_time ?? a.file?.modified_time ?? 0;
      const tb = b.file?.uploaded_time ?? b.file?.modified_time ?? 0;
      cmp = ta - tb;
    } else if (field === 'type') {
      const ea = getExt(a.name);
      const eb = getExt(b.name);
      cmp = ea.localeCompare(eb);
      if (cmp === 0) cmp = a.name.localeCompare(b.name);
    }
    return dir === 'asc' ? cmp : -cmp;
  });
  return { ...node, children: sorted.map(c => sortTreeChildren(c, field, dir)) };
}

function compareRemoteFiles(a: RemoteFile, b: RemoteFile, field: SortField, dir: SortDir): number {
  const nameA = a.path.split(/[/\\]/).pop() ?? a.path;
  const nameB = b.path.split(/[/\\]/).pop() ?? b.path;
  let cmp = 0;
  if (field === 'name') {
    cmp = nameA.localeCompare(nameB);
  } else if (field === 'size') {
    cmp = (a.size ?? 0) - (b.size ?? 0);
  } else if (field === 'date') {
    const ta = a.created_at ?? a.uploaded_time ?? a.modified_time ?? 0;
    const tb = b.created_at ?? b.uploaded_time ?? b.modified_time ?? 0;
    cmp = ta - tb;
  } else if (field === 'type') {
    cmp = getExt(a.path).localeCompare(getExt(b.path));
    if (cmp === 0) cmp = nameA.localeCompare(nameB);
  }
  return dir === 'asc' ? cmp : -cmp;
}

// Normalize one raw item from GET /api/feed or a raw P2P post event into a RemoteFile.
function mapFeedItem(f: any): RemoteFile {
  const rawSubItems = f.items || f.group_items || f.files || [];
  const isP2PPost = Boolean(f.is_p2p || (typeof f.id === 'string' && f.id.startsWith('p2p_')));
  const resolvedGroupId = f.group_id ?? (typeof f.id === 'string' ? f.id : undefined);
  const items: RemoteFile[] = rawSubItems.map((it: any, index: number) => {
    const itemPath = it.path || it.name || it.fileName || '';
    return {
      path: itemPath,
      size: it.size ?? 0,
      modified_time: it.modified_time ?? 0,
      media_id: it.media_id ?? it.id,
      share_id: it.share_id ?? (isP2PPost ? (it.id || `${resolvedGroupId}_${index}`) : undefined),
      is_video: it.is_video ?? /\.(mp4|mov|avi|mkv|webm|3gp|m4v|wmv)$/i.test(itemPath),
      kind: 'share' as const,
      is_device_share: true,
      created_at: it.created_at ?? f.created_at,
      uploaded_time: it.uploaded_time ?? f.created_at,
      shared_by: it.shared_by ?? f.shared_by ?? f.shared_by_username ?? f.shared_by_device_name,
      shared_by_device_id: it.shared_by_device_id ?? f.shared_by_device_id,
      group_id: it.group_id ?? resolvedGroupId,
      group_caption: it.group_caption ?? f.caption,
      caption: it.caption ?? f.caption,
      is_own_post: it.is_own_post ?? f.is_own_post,
      source_id: it.source_id ?? f.source_id,
      uri: it.uri || (index === 0 ? f.uri : null) || null,
      download_uri: it.uri || (index === 0 ? f.uri : null) || null,
      thumb_uri: it.thumb_uri || it.thumbUri || it.uri || (index === 0 ? (f.thumb_uri || f.thumbUri || f.uri) : null) || null,
      is_p2p: it.is_p2p ?? isP2PPost,
      duration: it.duration ?? f.duration ?? null,
      duration_sec: it.duration_sec ?? f.duration_sec ?? null,
    };
  });
  const firstItem = items[0] || {};
  return {
    path: firstItem.path || f.path || f.name || f.fileName || '',
    size: items.length > 0 ? items.reduce((acc, it) => acc + (it.size || 0), 0) : (f.size || 0),
    modified_time: firstItem.modified_time ?? f.modified_time ?? 0,
    media_id: f.media_id ?? firstItem.media_id ?? (isP2PPost ? f.id : undefined),
    reaction_counts: f.reaction_counts,
    user_reactions: f.user_reactions,
    is_video: firstItem.is_video ?? f.is_video,
    kind: 'share',
    is_device_share: true,
    share_id: firstItem.share_id ?? f.share_id ?? (isP2PPost ? f.id : undefined),
    source_id: f.source_id,
    caption: f.caption,
    group_caption: f.group_caption ?? f.caption,
    group_id: resolvedGroupId,
    group_items: items.length > 0 ? items : undefined,
    shared_by: f.shared_by ?? f.shared_by_username ?? f.shared_by_device_name,
    shared_by_device_id: f.shared_by_device_id,
    comment_count: f.comment_count ?? (Array.isArray(f.comments) ? f.comments.length : undefined),
    created_at: f.created_at,
    uploaded_time: f.uploaded_time ?? f.created_at,
    is_own_post: f.is_own_post,
    post_kind: f.post_kind,
    post_title: f.post_title,
    uri: firstItem.uri || f.uri || null,
    thumb_uri: firstItem.thumb_uri || f.thumb_uri || f.thumbUri || firstItem.uri || f.uri || null,
    is_p2p: isP2PPost,
    duration: firstItem.duration ?? f.duration ?? null,
    duration_sec: firstItem.duration_sec ?? f.duration_sec ?? null,
    targets: f.targets,
    target_device_ids: f.target_device_ids,
  };
}

function isRenderableFeedPostPayload(payload: any): boolean {
  if (!payload || typeof payload !== 'object') return false;
  if (!(payload.id || payload.group_id)) return false;
  return Array.isArray(payload.items) || Array.isArray(payload.group_items) || Array.isArray(payload.files);
}

// Sort already-mapped feed items: unreacted on top, reacted at bottom.
function sortFeedItems(mapped: RemoteFile[], field: SortField, dir: SortDir): RemoteFile[] {
  const hasReacted = (f: RemoteFile) => (f.user_reactions?.length ?? 0) > 0;
  const unreacted = mapped.filter(f => !hasReacted(f));
  const reacted = mapped.filter(f => hasReacted(f));
  const sortGroup = (g: RemoteFile[]) => g.slice().sort((x, y) => compareRemoteFiles(x, y, field, dir));
  return [...sortGroup(unreacted), ...sortGroup(reacted)];
}

// Normalize raw API feed items and group unreacted on top, reacted at bottom.
function buildFeedDisplayList(rawItems: any[], field: SortField, dir: SortDir): RemoteFile[] {
  return sortFeedItems((rawItems || []).map(mapFeedItem), field, dir);
}

function feedItemIdentity(f: RemoteFile): string {
  return f.group_id != null
    ? `group:${f.group_id}`
    : f.share_id != null
      ? `share:${f.share_id}`
      : `shared:${f.source_id ?? ''}:${f.path}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Preview Modal
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// Main Restore Screen Component
// ─────────────────────────────────────────────────────────────────────────────

export default function RestoreScreen({ variant = 'library' }: { variant?: 'library' | 'feed' } = {}) {
  const { colors, isDark } = useAppTheme();
  const { showToast } = useToast();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const router = useRouter();
  const isFeedMode = variant === 'feed';

  // Memories availability state
  const [hasMemories, setHasMemories] = useState(false);

  useFocusEffect(
    useCallback(() => {
      setUIPriorityMode(true);
      let active = true;
      getTodaysMemories()
        .then(res => {
          if (active && res && Array.isArray(res.groups) && res.groups.length > 0) {
            setHasMemories(true);
          } else if (active) {
            setHasMemories(false);
          }
        })
        .catch(() => {
          if (active) setHasMemories(false);
        });
      return () => {
        setUIPriorityMode(false);
        active = false;
      };
    }, [])
  );

  // Source mode state. The Feed tab (variant 'feed') sources its data from the
  // unified /api/feed endpoint independent of sourceMode, so it starts in
  // 'phone' mode and hides the source picker entirely.
  const [sourceMode, setSourceMode] = useState<SourceMode>('phone');
  const [sharedSources, setSharedSources] = useState<SharedSource[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [isLoadingSources, setIsLoadingSources] = useState(false);

  // Feed pagination and management state
  const [feedOffset, setFeedOffset] = useState(0);
  const feedOffsetRef = useRef(0);
  feedOffsetRef.current = feedOffset;
  const [feedHasMore, setFeedHasMore] = useState(false);
  const [feedLoadingMore, setFeedLoadingMore] = useState(false);
  const [manageGroupItem, setManageGroupItem] = useState<RemoteFile | null>(null);
  const [feedDeviceFilter, setFeedDeviceFilter] = useState<{ id: string; name: string } | null>(null);
  const [newPostsPending, setNewPostsPending] = useState(false);
  const feedDeviceFilterRef = useRef(feedDeviceFilter);
  feedDeviceFilterRef.current = feedDeviceFilter;
  const reactionSeqRef = useRef<Map<string, number>>(new Map());
  const reactionInFlightRef = useRef<Set<string>>(new Set());
  const feedRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollYRef = useRef(0);

  const openDeviceFeed = useCallback((deviceId: string, deviceName: string) => {
    if (!deviceId) return;
    setFeedDeviceFilter({ id: deviceId, name: deviceName });
  }, []);

  const closeDeviceFeed = useCallback(() => setFeedDeviceFilter(null), []);

  useFocusEffect(useCallback(() => {
    if (!isFeedMode) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (feedDeviceFilter) {
        setFeedDeviceFilter(null);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [isFeedMode, feedDeviceFilter]));

  // Server Config cache (initialized synchronously so frame-1 feed cards have URLs)
  const [serverConfig, setServerConfig] = useState<ServerConfig>(() => getCachedConfig());

  const loadServerConfig = useCallback(async () => {
    try {
      const cfg = await getConfig();
      setServerConfig(cfg);
    } catch {
      setServerConfig(null);
    }
  }, []);

  useEffect(() => {
    let active = true;
    getConfig()
      .then(cfg => { if (active) setServerConfig(cfg); })
      .catch(() => { if (active) setServerConfig(null); });
    return () => { active = false; };
  }, []);

  // File list & tree state
  const [files, setFiles] = useState<RemoteFile[]>([]);
  const filesRef = useRef<RemoteFile[]>(files);
  filesRef.current = files;
  const feedFilesCountRef = useRef(files.length);
  feedFilesCountRef.current = files.length;
  const feedKeysRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    feedKeysRef.current = new Set(isFeedMode ? files.map(feedItemIdentity) : []);
  }, [files, isFeedMode]);
  const [tree, setTree] = useState<TreeNode | null>(null);
  const [libraryViewMode, setLibraryViewMode] = useState<'list' | 'grid' | 'timeline'>('list');
  const [timelineFiles, setTimelineFiles] = useState<RemoteFile[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineLoadingMore, setTimelineLoadingMore] = useState(false);
  const [timelineHasMore, setTimelineHasMore] = useState(false);
  const [timelinePresorted, setTimelinePresorted] = useState(false);
  const [timelineMonthCounts, setTimelineMonthCounts] = useState<TimelineMonthCount[] | undefined>(undefined);
  const [timelineJumped, setTimelineJumped] = useState(false);
  const [timelineResetSignal, setTimelineResetSignal] = useState(0);
  const [timelineLoadedKey, setTimelineLoadedKey] = useState<string>('');
  const timelineKeyRef = useRef<string>('');
  const timelineGenRef = useRef(0);
  const timelineCursorRef = useRef<{ before_ts: number; before_path: string } | null>(null);
  const timelineLoadingMoreRef = useRef(false);
  const timelineFilesRef = useRef<RemoteFile[]>(timelineFiles);
  timelineFilesRef.current = timelineFiles;
  const timelineHasMoreRef = useRef(timelineHasMore);
  timelineHasMoreRef.current = timelineHasMore;
  const [gridPath, setGridPath] = useState<string[]>([]);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const selectedPathsRef = useRef(selectedPaths);
  selectedPathsRef.current = selectedPaths;
  const [isFetching, setIsFetching] = useState(isFeedMode);
  const [isDownloading, setIsDownloading] = useState(false);
  const [serverStatus, setServerStatus] = useState<'connected' | 'disconnected' | 'unknown' | 'checking'>('unknown');
  const serverStatusRef = useRef(serverStatus);
  serverStatusRef.current = serverStatus;
  const [pairedPeers, setPairedPeers] = useState<any[]>([]);
  const downloadActiveRef = useRef(false);
  const activeProgressIdRef = useRef<number | null>(null);
  const navigation = useNavigation();
  const listRef = useRef<FlatList<any>>(null);
  const fetchingRef = useRef(false);
  const restoreMountedRef = useRef(true);

  // Sort state
  const [sortField, setSortField] = useState<SortField>('date');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  // In Feed mode, wait for AsyncStorage sort preference before the first fetch
  // so a non-default sort order never flashes default ordering on initial load.
  const [sortLoaded, setSortLoaded] = useState(!isFeedMode);
  const sortLoadedRef = useRef(!isFeedMode);
  // Mirrors of the sort state so async fetches, focus hooks, and polls always
  // read the latest sort order synchronously.
  const sortFieldRef = useRef(sortField);
  const sortDirRef = useRef(sortDir);
  useEffect(() => {
    sortFieldRef.current = sortField;
    sortDirRef.current = sortDir;
  }, [sortField, sortDir]);

  useEffect(() => {
    getPairedPeers().then(setPairedPeers).catch(() => {});
    const peersSub = DeviceEventEmitter.addListener('p2p-peers-updated', (p) => setPairedPeers(p || []));
    return () => { peersSub.remove(); };
  }, []);

  useEffect(() => {
    let active = true;
    const sortKey = variant === 'feed' ? FEED_SORT_PREFERENCE_KEY : RESTORE_SORT_PREFERENCE_KEY;
    AsyncStorage.getItem(sortKey)
      .then(async (raw) => {
        if (!active) return;
        const preference = parseSortPreference(raw);
        const effField = preference?.field ?? 'date';
        const effDir = preference?.dir ?? 'desc';
        if (preference) {
          sortFieldRef.current = effField;
          sortDirRef.current = effDir;
          setSortField(effField);
          setSortDir(effDir);
        }
        // Hydrate the matching sort's cache before the first fetch so cold starts
        // paint immediately in the exact saved sort order for the active mode.
        if (variant === 'feed') {
          const cached = getCachedServerAvailable() === false
            ? await hydrateP2PFeedCache().catch(() => null)
            : await hydrateFeedCache(effField, effDir).catch(() => null);
          if (active && cached && Array.isArray(cached.items) && cached.items.length > 0 && feedFilesCountRef.current === 0) {
            setFiles(buildFeedDisplayList(cached.items, effField, effDir));
            feedOffsetRef.current = cached.items.length;
            setFeedOffset(cached.items.length);
            setFeedHasMore(Boolean(cached.has_more));
            setIsFetching(false);
          }
        }
      })
      .catch(() => {
        // Storage failures should not prevent the screen from working.
      })
      .finally(() => {
        if (!active) return;
        sortLoadedRef.current = true;
        setSortLoaded(true);
      });
    return () => { active = false; };
  }, [variant]);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem('restore_library_view_mode_v1')
      .then(value => {
        if (active && (value === 'grid' || value === 'list' || value === 'timeline')) setLibraryViewMode(value);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const handleLibraryViewMode = useCallback((mode: 'list' | 'grid' | 'timeline') => {
    setLibraryViewMode(mode);
    AsyncStorage.setItem('restore_library_view_mode_v1', mode).catch(() => {});
  }, []);

  // Selection mode state
  const [selectionMode, setSelectionMode] = useState(false);
  const [missingOnly, setMissingOnly] = useState(false);
  const missingOnlyRef = useRef(missingOnly);
  missingOnlyRef.current = missingOnly;
  const [manageMenuVisible, setManageMenuVisible] = useState(false);
  const [isManagingFiles, setIsManagingFiles] = useState(false);
  const [manageFeedback, setManageFeedback] = useState<string | null>(null);
  const manageFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<RemoteFile[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchGenRef = useRef(0);
  const libraryFetchGenRef = useRef(0);
  const [refreshing, setRefreshing] = useState(false);

  // Feed interaction / sharing modals
  const routeParams = useLocalSearchParams<{
    groupId?: string;
    mediaId?: string;
    openComments?: string;
    commentId?: string;
    parentCommentId?: string;
    focusTs?: string;
  }>();
  const [commentsItem, setCommentsItem] = useState<RemoteFile | null>(null);
  const [commentsHighlightId, setCommentsHighlightId] = useState<string | null>(null);
  const [highlightedPostKey, setHighlightedPostKey] = useState<string | null>(null);
  const handledFeedTargetRef = useRef<string | null>(null);
  const highlightPostTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deepLinkScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deepLinkFetchAttemptedRef = useRef<string | null>(null);
  const deepLinkMorePagesRef = useRef<{ key: string; count: number }>({ key: '', count: 0 });
  const [reactorsItem, setReactorsItem] = useState<RemoteFile | null>(null);
  const [hidePostTarget, setHidePostTarget] = useState<RemoteFile | null>(null);
  const [driveRemoveTarget, setDriveRemoveTarget] = useState<SharedSource | null>(null);
  const [manageConfirmDisk, setManageConfirmDisk] = useState<boolean | null>(null);
  const [missingFileTarget, setMissingFileTarget] = useState<RemoteFile | null>(null);
  const [shareModalVisible, setShareModalVisible] = useState(false);
  const [singleShareFile, setSingleShareFile] = useState<RemoteFile | null>(null);

  // Direct post from phone storage (Feed-only)
  const [directPostVisible, setDirectPostVisible] = useState(false);
  const [directPostFiles, setDirectPostFiles] = useState<DeviceFileItem[]>([]);
  const [isOpeningFolder, setIsOpeningFolder] = useState(false);

  // Preview state
  const [previewFile, setPreviewFile] = useState<RemoteFile | null>(null);
  const [previewIndex, setPreviewIndex] = useState<number>(0);
  const [warmPreviewFile, setWarmPreviewFile] = useState<RemoteFile | null>(null);
  const [feedPreviewItems, setFeedPreviewItems] = useState<RemoteFile[] | null>(null);
  const [previewFollowsTimeline, setPreviewFollowsTimeline] = useState(false);

  const headerHeight = 100;
  const {
    containerPaddingTop,
    onScroll: onListScroll,
    onScrollEndDrag: onListScrollEndDrag,
    onMomentumScrollEnd: onListMomentumScrollEnd,
    headerAnimatedStyle,
    scrollAreaStyle,
    statusBarFillStyle,
    onHeaderLayout,
    expandHeader,
  } = useCollapsibleHeader({
    headerHeight,
    topInset: insets.top,
  });

  useEffect(() => {
    // Keep the collapsible header expanded around downloads and selection mode
    expandHeader();
  }, [isDownloading, selectionMode, expandHeader]);

  useEffect(() => {
    restoreMountedRef.current = true;
    return () => {
      restoreMountedRef.current = false;
      downloadActiveRef.current = false;
      if (activeProgressIdRef.current != null) {
        dismissDownloadProgress(activeProgressIdRef.current, { dismissNotification: true });
        activeProgressIdRef.current = null;
      }
    };
  }, []);

  const sourceModeRef = useRef(sourceMode);
  const sharedSourcesRef = useRef(sharedSources);
  const sharedSourcesGen = useRef(0);
  useEffect(() => {
    sourceModeRef.current = sourceMode;
  }, [sourceMode]);
  useEffect(() => {
    sharedSourcesRef.current = sharedSources;
  }, [sharedSources]);

  // Load shared sources — invoke when not offline (connected or checking)
  const loadSharedSources = useCallback(async () => {
    const generation = ++sharedSourcesGen.current;
    setIsLoadingSources(true);
    try {
      const sources: SharedSource[] = await listSharedSources();
      if (generation !== sharedSourcesGen.current || !restoreMountedRef.current) return;
      if (sourceModeRef.current !== 'shared') return;
      setSharedSources(sources);
      setSelectedSourceId(prev => {
        if (sources.length === 0) return null;
        if (!prev) return sources[0].id;
        if (!sources.some(s => s.id === prev)) return sources[0].id;
        return prev;
      });
    } catch (e: any) {
      if (generation !== sharedSourcesGen.current || !restoreMountedRef.current) return;
      if (sourceModeRef.current === 'shared') {
        showToast({
          type: 'error',
          message: sanitizeErrorMessage(e, 'Server unreachable — check that the desktop server is running.'),
        });
      }
      setSharedSources([]);
      setSelectedSourceId(null);
    } finally {
      if (generation === sharedSourcesGen.current && restoreMountedRef.current) {
        setIsLoadingSources(false);
      }
    }
  }, [showToast]);

  const handleAddDriveFolder = useCallback(async (link: string, apiKey: string) => {
    const source = await addGoogleDriveSource(link, '', apiKey);
    libraryFetchGenRef.current += 1;
    expandingFoldersRef.current.clear();
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchGenRef.current += 1;
    setSharedSources(prev => [...prev.filter(s => s.id !== source.id), source]);
    setSelectedSourceId(source.id);
    setGridPath([]);
    setFiles([]);
    setTree(null);
    setExpandedKeys(new Set());
    setSelectedPaths(new Set());
    setSelectionMode(false);
    setSearchQuery('');
    setSearchResults([]);
    setIsSearching(false);
  }, []);

  const handleRemoveDriveFolder = useCallback((source: SharedSource) => {
    setDriveRemoveTarget(source);
  }, []);

  const executeRemoveDriveFolder = useCallback((source: SharedSource) => {
    void removeGoogleDriveSource(source.id).then(() => {
      const remaining = sharedSourcesRef.current.filter(item => item.id !== source.id);
      setSharedSources(remaining);
      if (selectedSourceId === source.id) {
        libraryFetchGenRef.current += 1;
        expandingFoldersRef.current.clear();
        if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
        searchGenRef.current += 1;
        setSelectedSourceId(remaining[0]?.id ?? null);
        setGridPath([]);
        setFiles([]);
        setTree(null);
        setExpandedKeys(new Set());
        setSelectedPaths(new Set());
        setSelectionMode(false);
        setSearchQuery('');
        setSearchResults([]);
        setIsSearching(false);
      }
      showToast({ type: 'info', message: `Removed "${source.label}"` });
    }).catch(() => showToast({ type: 'error', message: 'Could not remove folder. Please try again.' }));
  }, [selectedSourceId, showToast]);

  // Server connection check: fast probe (≤1500ms) with mutual exclusivity (server vs p2p)
  const checkServer = useCallback(async (alive?: () => boolean) => {
    const stillAlive = alive ?? (() => true);
    const showOfflineDriveSources = async () => {
      if (sourceModeRef.current !== 'shared') return;
      const localSources: SharedSource[] = await getLocalDriveSharedSources();
      if (!stillAlive() || !restoreMountedRef.current) return;
      setSharedSources(localSources);
      setSelectedSourceId(prev => {
        if (!localSources.length) return null;
        const previous = sharedSourcesRef.current.find(source => source.id === prev);
        const matching = previous?.drive_folder_id
          ? localSources.find(source => source.drive_folder_id === previous.drive_folder_id)
          : null;
        return matching?.id || (localSources.some(source => source.id === prev) ? prev : localSources[0].id);
      });
    };
    const ip = await getServerIp();
    if (!stillAlive()) return;
    if (!ip) {
      sharedSourcesGen.current += 1;
      setIsLoadingSources(false);
      setServerStatus('disconnected');
      await setServerAvailable(false);
      await showOfflineDriveSources();
      return;
    }

    const snapshot = await getCurrentSyncState().catch(() => null);
    if (!stillAlive()) return;
    if (snapshot?.active) {
      setServerStatus('connected');
      await setServerAvailable(true);
      loadServerConfig();
      if (sourceModeRef.current === 'shared') {
        void loadSharedSources();
      }
      return;
    }

    const reachable = await checkServerReachable({ timeoutMs: 1500 });
    if (!stillAlive()) return;

    if (reachable) {
      setServerStatus('connected');
      loadServerConfig();
      if (sourceModeRef.current === 'shared') {
        void loadSharedSources();
      }
    } else {
      sharedSourcesGen.current += 1;
      setIsLoadingSources(false);
      setServerStatus('disconnected');
      await setServerAvailable(false);
      await showOfflineDriveSources();
    }
  }, [loadServerConfig, loadSharedSources]);

  useFocusEffect(useCallback(() => {
    let alive = true;
    checkServer(() => alive);
    return () => { alive = false; };
  }, [checkServer]));

  // True offline only — "checking" stays fully interactive like before.
  const isOffline = serverStatus === 'disconnected' || serverStatus === 'unknown';
  const isLocalDriveSelection = sourceMode === 'shared' && String(selectedSourceId || '').startsWith('local_drive_');
  const isSelectedSourceDrive = useMemo(() => {
    if (sourceMode !== 'shared' || !selectedSourceId) return false;
    if (selectedSourceId.startsWith('local_drive_') || selectedSourceId.startsWith('drive_')) return true;
    const src = sharedSources.find(s => s.id === selectedSourceId);
    return Boolean(src && (src.local || src.drive_folder_id || src.type === 'google_drive' || src.type === 'drive'));
  }, [sourceMode, selectedSourceId, sharedSources]);
  const localDriveSourceId = useMemo(() => {
    if (!isSelectedSourceDrive || !selectedSourceId) return null;
    if (selectedSourceId.startsWith('local_drive_')) return selectedSourceId;
    const src = sharedSources.find(s => s.id === selectedSourceId);
    if (src?.drive_folder_id) return `local_drive_${src.drive_folder_id}`;
    if (selectedSourceId.startsWith('drive_')) return `local_drive_${selectedSourceId.slice('drive_'.length)}`;
    return null;
  }, [isSelectedSourceDrive, selectedSourceId, sharedSources]);
  const effectiveSharedSourceId = useMemo(() => {
    if (sourceMode !== 'shared') return selectedSourceId;
    if (isOffline && localDriveSourceId) return localDriveSourceId;
    return selectedSourceId;
  }, [sourceMode, isOffline, localDriveSourceId, selectedSourceId]);

  const useLazyDriveTimeline = sourceMode === 'shared' && (isLocalDriveSelection || (isOffline && isSelectedSourceDrive));

  const expectedTimelineKey = useMemo(() => {
    if (useLazyDriveTimeline) {
      return `drive:${effectiveSharedSourceId || ''}`;
    }
    return `${sourceMode}:${sourceMode === 'shared' ? (effectiveSharedSourceId || '') : 'phone'}:${missingOnly ? 'missing' : 'all'}`;
  }, [useLazyDriveTimeline, sourceMode, effectiveSharedSourceId, missingOnly]);

  const loadTimelineFiles = useCallback(async (force = false) => {
    if (isFeedMode) return;
    if (sourceMode === 'shared' && !effectiveSharedSourceId) {
      timelineGenRef.current += 1;
      timelineKeyRef.current = '';
      timelineCursorRef.current = null;
      timelineLoadingMoreRef.current = false;
      setTimelineLoadedKey('');
      setTimelineFiles([]);
      setTimelineHasMore(false);
      setTimelinePresorted(false);
      setTimelineMonthCounts(undefined);
      setTimelineJumped(false);
      setTimelineLoading(false);
      setTimelineLoadingMore(false);
      return;
    }
    if (useLazyDriveTimeline) {
      // Offline/local Drive folders are loaded lazily per folder — display currently loaded items.
      const driveKey = `drive:${effectiveSharedSourceId || ''}`;
      timelineKeyRef.current = driveKey;
      timelineCursorRef.current = null;
      timelineLoadingMoreRef.current = false;
      setTimelineLoadedKey(driveKey);
      setTimelineFiles(filesRef.current);
      setTimelineHasMore(false);
      setTimelinePresorted(false);
      setTimelineMonthCounts(undefined);
      setTimelineJumped(false);
      setTimelineLoading(false);
      setTimelineLoadingMore(false);
      return;
    }
    if (!force && serverStatusRef.current === 'disconnected') return;
    const sourceKey = `${sourceMode}:${sourceMode === 'shared' ? (effectiveSharedSourceId || '') : 'phone'}:${missingOnly ? 'missing' : 'all'}`;
    if (!force && timelineKeyRef.current === sourceKey) return;

    const switchingSource = timelineKeyRef.current !== sourceKey;
    const gen = ++timelineGenRef.current;
    timelineCursorRef.current = null;
    timelineLoadingMoreRef.current = false;
    setTimelineLoadingMore(false);
    setTimelineJumped(false);

    // Prevent an async disk-cache read from overwriting a faster network response.
    let networkFinished = false;

    // SWR: paint cached page 1 instantaneously (0ms) before refreshing from server.
    let paintedFromCache = false;
    if (!force) {
      const mem = getCachedTimeline(sourceKey);
      if (mem && Array.isArray(mem.files) && mem.files.length > 0) {
        paintedFromCache = true;
        setTimelineLoadedKey(sourceKey);
        setTimelineFiles(mem.files);
        setTimelineHasMore(Boolean(mem.has_more));
        setTimelinePresorted(true);
        setTimelineMonthCounts(Array.isArray(mem.month_counts) ? mem.month_counts : undefined);
        timelineCursorRef.current = mem.next_cursor || null;
        setTimelineLoading(false);
      } else {
        if (switchingSource) {
          setTimelineLoadedKey('');
          setTimelineFiles([]);
          setTimelineHasMore(false);
          setTimelineMonthCounts(undefined);
        }
        setTimelineLoading(true);
        hydrateTimelineCache(sourceKey)
          .then((disk) => {
            if (networkFinished || gen !== timelineGenRef.current || !disk || !Array.isArray(disk.files) || !disk.files.length) return;
            setTimelineLoadedKey(sourceKey);
            setTimelineFiles(disk.files);
            setTimelineHasMore(Boolean(disk.has_more));
            setTimelinePresorted(true);
            setTimelineMonthCounts(Array.isArray(disk.month_counts) ? disk.month_counts : undefined);
            timelineCursorRef.current = disk.next_cursor || null;
            setTimelineLoading(false);
          })
          .catch(() => {});
      }
    } else if (switchingSource) {
      setTimelineLoadedKey('');
      setTimelineFiles([]);
      setTimelineHasMore(false);
      setTimelineMonthCounts(undefined);
      setTimelineLoading(true);
    }

    if (!paintedFromCache && !force && !switchingSource) {
      setTimelineLoading(true);
    }

    try {
      const res: any = await listTimelinePage({
        sourceMode,
        sourceId: sourceMode === 'shared' ? effectiveSharedSourceId : null,
        limit: TIMELINE_PAGE_SIZE,
        includeMonths: true,
        missingOnly: sourceMode === 'phone' && missingOnly,
      });
      if (gen !== timelineGenRef.current) return;
      networkFinished = true;
      const rawList: RemoteFile[] = Array.isArray(res?.files) ? res.files : [];
      const seenInit = new Set<string>();
      const list: RemoteFile[] = [];
      for (const item of rawList) {
        if (item?.path && !seenInit.has(item.path)) {
          seenInit.add(item.path);
          list.push(item);
        }
      }
      const isPaginated = Boolean(res?.paginated);
      timelineKeyRef.current = sourceKey;
      timelineCursorRef.current = res?.next_cursor || null;
      setTimelineLoadedKey(sourceKey);
      setTimelineFiles(list);
      setTimelineHasMore(Boolean(res?.has_more && res?.next_cursor));
      setTimelinePresorted(isPaginated);
      setTimelineMonthCounts(Array.isArray(res?.month_counts) ? res.month_counts : undefined);
      if (isPaginated) {
        if (list.length > 0) saveTimelineCache(sourceKey, res);
        else invalidateTimelineCache(sourceKey);
      }
    } catch {
      networkFinished = true;
      if (gen === timelineGenRef.current && !paintedFromCache && (switchingSource || timelineFilesRef.current.length === 0)) {
        setTimelineLoadedKey('');
        setTimelinePresorted(false);
        setTimelineHasMore(false);
        setTimelineFiles(filesRef.current);
      }
    } finally {
      if (gen === timelineGenRef.current) {
        setTimelineLoading(false);
      }
    }
  }, [isFeedMode, sourceMode, useLazyDriveTimeline, effectiveSharedSourceId, missingOnly]);

  const loadMoreTimeline = useCallback(async () => {
    if (isFeedMode || useLazyDriveTimeline) return;
    if (timelineLoadingMoreRef.current || !timelineHasMoreRef.current) return;
    const cursor = timelineCursorRef.current;
    if (!cursor) return;

    const gen = timelineGenRef.current;
    timelineLoadingMoreRef.current = true;
    setTimelineLoadingMore(true);
    try {
      const res: any = await listTimelinePage({
        sourceMode,
        sourceId: sourceMode === 'shared' ? effectiveSharedSourceId : null,
        limit: TIMELINE_PAGE_SIZE,
        beforeTs: cursor.before_ts,
        beforePath: cursor.before_path,
        includeMonths: false,
        missingOnly: sourceMode === 'phone' && missingOnly,
      });
      if (gen !== timelineGenRef.current) return;
      const nextItems: RemoteFile[] = Array.isArray(res?.files) ? res.files : [];
      timelineCursorRef.current = res?.next_cursor || null;
      setTimelineHasMore(Boolean(res?.has_more && res?.next_cursor));
      if (nextItems.length > 0) {
        setTimelineFiles((prev) => {
          const seen = new Set(prev.map((f) => f.path));
          const merged = prev.slice();
          for (const item of nextItems) {
            if (item?.path && !seen.has(item.path)) {
              seen.add(item.path);
              merged.push(item);
            }
          }
          return merged;
        });
      }
    } catch {
      // Keep existing loaded items; next scroll near bottom will retry cleanly.
    } finally {
      if (gen === timelineGenRef.current) {
        timelineLoadingMoreRef.current = false;
        setTimelineLoadingMore(false);
      }
    }
  }, [isFeedMode, useLazyDriveTimeline, sourceMode, effectiveSharedSourceId, missingOnly]);

  const jumpToTimelineMonth = useCallback(async (anchor: TimelineMonthAnchor) => {
    if (isFeedMode || useLazyDriveTimeline || !anchor) return;
    const isUnknown = anchor.monthKey === 'unknown';
    const targetTs = isUnknown ? 0 : Number(anchor.maxTs ?? 0);
    if (!isUnknown && (!Number.isFinite(targetTs) || targetTs <= 0)) return;

    const gen = ++timelineGenRef.current;
    timelineCursorRef.current = null;
    timelineLoadingMoreRef.current = false;
    setTimelineLoadingMore(false);
    setTimelineLoading(true);
    try {
      const res: any = await listTimelinePage({
        sourceMode,
        sourceId: sourceMode === 'shared' ? effectiveSharedSourceId : null,
        limit: TIMELINE_PAGE_SIZE,
        beforeTs: targetTs,
        includeMonths: false,
        missingOnly: sourceMode === 'phone' && missingOnly,
      });
      if (gen !== timelineGenRef.current) return;
      const rawList: RemoteFile[] = Array.isArray(res?.files) ? res.files : [];
      const seenJump = new Set<string>();
      const list: RemoteFile[] = [];
      for (const item of rawList) {
        if (item?.path && !seenJump.has(item.path)) {
          seenJump.add(item.path);
          list.push(item);
        }
      }
      timelineCursorRef.current = res?.next_cursor || null;
      setTimelineHasMore(Boolean(res?.has_more && res?.next_cursor));
      setTimelinePresorted(true);
      setTimelineFiles(list);
      setTimelineJumped(true);
      setTimelineResetSignal((n) => n + 1);
      expandHeader(0);
    } catch {
      // Leave current slice intact if jump fails
    } finally {
      if (gen === timelineGenRef.current) {
        setTimelineLoading(false);
      }
    }
  }, [isFeedMode, useLazyDriveTimeline, sourceMode, effectiveSharedSourceId, missingOnly, expandHeader]);

  const handleBackToLatestTimeline = useCallback(() => {
    setTimelineJumped(false);
    setTimelineResetSignal((n) => n + 1);
    expandHeader(0);
    void loadTimelineFiles(true);
  }, [expandHeader, loadTimelineFiles]);

  useEffect(() => {
    if (!isFeedMode && libraryViewMode === 'timeline') {
      void loadTimelineFiles(false);
    }
  }, [isFeedMode, libraryViewMode, sourceMode, effectiveSharedSourceId, missingOnly, serverStatus, loadTimelineFiles]);

  useEffect(() => {
    if (!isFeedMode && libraryViewMode === 'timeline' && useLazyDriveTimeline) {
      setTimelineFiles(files);
    }
  }, [isFeedMode, libraryViewMode, useLazyDriveTimeline, files]);
  useEffect(() => {
    if (localDriveSourceId) {
      void getGoogleDriveApiKey().catch(() => {});
    }
  }, [localDriveSourceId]);
  const getFolderSelectionState = useCallback(
    (node: TreeNode, sel: Set<string>) => folderSelectionState(node, sel, isSelectedSourceDrive),
    [isSelectedSourceDrive],
  );

  const isPhoneBackupMode = !isFeedMode && sourceMode === 'phone';

  const handleModeChange = useCallback((mode: SourceMode) => {
    if (mode === sourceModeRef.current) return;
    libraryFetchGenRef.current += 1;
    expandingFoldersRef.current.clear();
    setGridPath([]);
    setSourceMode(mode);
    if (mode !== 'phone') {
      setMissingOnly(false);
      missingOnlyRef.current = false;
    }
    setManageMenuVisible(false);
    setFiles([]);
    setTree(null);
    setExpandedKeys(new Set());
    setSelectedPaths(new Set());
    setSelectionMode(false);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchGenRef.current += 1;
    setSearchQuery('');
    setSearchResults([]);
    setIsSearching(false);
    if (mode !== 'shared') {
      sharedSourcesGen.current += 1;
      setIsLoadingSources(false);
      setSharedSources([]);
      setSelectedSourceId(null);
      return;
    }
    // The picker merges the server sources with locally saved public Drive
    // sources, so it remains useful while offline and in P2P mode.
    void loadSharedSources();
  }, [loadSharedSources]);

  const handleSourceSelect = useCallback((source: SharedSource) => {
    if (source.id === selectedSourceId) return;
    libraryFetchGenRef.current += 1;
    expandingFoldersRef.current.clear();
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchGenRef.current += 1;
    setSelectedSourceId(source.id);
    setGridPath([]);
    setFiles([]);
    setTree(null);
    setExpandedKeys(new Set());
    setSelectedPaths(new Set());
    setSelectionMode(false);
    setSearchQuery('');
    setSearchResults([]);
    setIsSearching(false);
  }, [selectedSourceId]);

  // Sorted tree — only recomputed when the file list or sort choice changes,
  // never on folder expand/collapse.
  const sortedTree = useMemo(() => {
    if (!tree) return null;
    return sortTreeChildren(tree, sortField, sortDir);
  }, [tree, sortField, sortDir]);

  const visibleRows = useMemo<FlatRow[]>(() => {
    if (!sortedTree) return [];
    const out: FlatRow[] = [];
    flattenVisibleRows(sortedTree.children, 0, expandedKeys, out);
    return out;
  }, [sortedTree, expandedKeys]);

  const isFiltering = searchQuery.trim().length > 0;
  const isFilteringRef = useRef(isFiltering);
  isFilteringRef.current = isFiltering;

  const baseFeedFiles = useMemo(() => {
    if (!isFeedMode || !feedDeviceFilter) return files;
    return files.filter(f => (f.shared_by_device_id || '') === feedDeviceFilter.id);
  }, [isFeedMode, files, feedDeviceFilter]);

  const filteredFiles = useMemo(() => {
    if (!isFiltering) return baseFeedFiles;
    if (isFeedMode) {
      const q = searchQuery.trim().toLowerCase();
      const matched = baseFeedFiles.filter(f => {
        // 1. Device name & ID
        const deviceName = (f.shared_by || '').toLowerCase();
        const deviceId = (f.shared_by_device_id || '').toLowerCase();
        if (deviceName.includes(q) || deviceId.includes(q)) return true;

        // 2. Post caption & group caption
        const caption = (f.caption || f.group_caption || '').toLowerCase();
        if (caption.includes(q)) return true;

        // 3. File name & folder names (main path)
        const mainPath = (f.path || '').toLowerCase();
        if (mainPath.includes(q)) return true;

        // 4. File names & folder names (group items)
        if (f.group_items && f.group_items.length > 0) {
          return f.group_items.some(it => (it.path || '').toLowerCase().includes(q));
        }

        return false;
      });
      return matched.sort((a, b) => compareRemoteFiles(a, b, sortField, sortDir));
    }
    return [...searchResults].sort((a, b) => compareRemoteFiles(a, b, sortField, sortDir));
  }, [isFiltering, isFeedMode, searchQuery, baseFeedFiles, sortField, sortDir, searchResults]);

  const runSearch = useCallback((query: string, missingOnlyOverride?: boolean) => {
    if (isFeedMode) return;
    const trimmed = query.trim();
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    if (!trimmed) {
      searchGenRef.current += 1;
      setSearchResults([]);
      setIsSearching(false);
      return;
    }
    const useMissingOnly = missingOnlyOverride ?? missingOnlyRef.current;
    searchDebounceRef.current = setTimeout(async () => {
      const generation = ++searchGenRef.current;
      setIsSearching(true);
      try {
        const results: RemoteFile[] = sourceMode === 'shared' && effectiveSharedSourceId
          ? await searchSharedFiles(effectiveSharedSourceId, trimmed)
          : await searchFiles(trimmed, { missingOnly: sourceMode === 'phone' && useMissingOnly });
        if (generation !== searchGenRef.current || !restoreMountedRef.current) return;
        setSearchResults(results);
      } catch (err: any) {
        if (generation !== searchGenRef.current || !restoreMountedRef.current) return;
        setSearchResults([]);
        showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not search files on server.') });
      } finally {
        if (generation === searchGenRef.current && restoreMountedRef.current) setIsSearching(false);
      }
    }, 350);
  }, [isFeedMode, sourceMode, effectiveSharedSourceId, showToast]);

  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      if (manageFeedbackTimerRef.current) clearTimeout(manageFeedbackTimerRef.current);
    };
  }, []);

  const listRows = useMemo<FlatRow[]>(() => {
    if (!isFiltering) return visibleRows;
    return filteredFiles.map(file => {
      const name = file.path.split(/[/\\]/).pop() ?? file.path;
      return {
        depth: 0,
        node: {
          name,
          key: file.path,
          isFolder: false,
          file,
          children: [],
          totalSize: file.size,
          fileCount: 1,
          filePaths: [file.path],
        },
      };
    });
  }, [isFiltering, visibleRows, filteredFiles]);

  const breadcrumbScrollRef = useRef<ScrollView>(null);

  const gridFolder = useMemo(() => resolveGridFolder(sortedTree, gridPath), [sortedTree, gridPath]);
  const gridBreadcrumbs = useMemo(() => resolveGridBreadcrumbs(sortedTree, gridPath), [sortedTree, gridPath]);

  useEffect(() => {
    if (!tree || isFetching || fetchingRef.current || gridPath.length === 0) return;
    const valid = resolveValidGridPath(tree, gridPath);
    if (valid.length !== gridPath.length) {
      setGridPath(valid);
    }
  }, [tree, gridPath, isFetching]);

  const gridNodes = useMemo(() => {
    if (isFiltering) return listRows.map(row => row.node);
    return gridFolder?.children ?? [];
  }, [isFiltering, listRows, gridFolder]);

  // Reaction handler (sequence-guarded against rapid double-taps / emoji switches)
  const handleToggleReaction = useCallback(async (file: RemoteFile, emoji: string) => {
    const isP2PGroup = String(file.group_id || '').startsWith('p2p_');
    const targetId = file.media_id ?? (isP2PGroup ? file.group_id : undefined) ?? file.share_id ?? file.group_id ?? (file as any).id;
    if (!targetId) return;
    const targetKey = String(targetId);
    const seq = (reactionSeqRef.current.get(targetKey) ?? 0) + 1;
    reactionSeqRef.current.set(targetKey, seq);
    reactionInFlightRef.current.add(targetKey);
    hapticSelection();

    const sameMedia = (f: RemoteFile) => {
      if (file.media_id != null && f.media_id != null) return f.media_id === file.media_id;
      if (file.group_id != null && f.group_id != null) return f.group_id === file.group_id;
      if (file.share_id != null && f.share_id != null) return f.share_id === file.share_id;
      return f.path === file.path;
    };

    // Derive snapshot synchronously via filesRef so the state updater stays pure
    // and safe under React 19 concurrent rendering.
    const currentMatch = filesRef.current.find(sameMedia) ?? file;
    const prevReactions: string[] = currentMatch.user_reactions || [];
    const prevCounts: Record<string, number> = { ...(currentMatch.reaction_counts || {}) };
    setFiles(list =>
      list.map(f => {
        if (!sameMedia(f)) return f;
        const curReacts = f.user_reactions || [];
        const curCounts = { ...(f.reaction_counts || {}) };
        const hasReacted = curReacts.includes(emoji);
        const updatedReactions = hasReacted
          ? curReacts.filter(e => e !== emoji)
          : [...curReacts, emoji];
        const updatedCounts = {
          ...curCounts,
          [emoji]: Math.max(0, (curCounts[emoji] || 0) + (hasReacted ? -1 : 1)),
        };
        return { ...f, user_reactions: updatedReactions, reaction_counts: updatedCounts };
      })
    );

    try {
      const res = await reactToMedia(targetId, emoji);
      if (reactionSeqRef.current.get(targetKey) !== seq) return;
      if (res?.counts && Array.isArray(res?.user_reactions)) {
        setFiles(list =>
          list.map(f =>
            sameMedia(f)
              ? { ...f, user_reactions: res.user_reactions, reaction_counts: res.counts }
              : f
          )
        );
      }
    } catch (err) {
      console.warn('[Restore] reaction error:', err);
      if (reactionSeqRef.current.get(targetKey) !== seq) return;
      setFiles(list =>
        list.map(f =>
          sameMedia(f)
            ? { ...f, user_reactions: prevReactions, reaction_counts: prevCounts }
            : f
        )
      );
    } finally {
      if (reactionSeqRef.current.get(targetKey) === seq) {
        reactionInFlightRef.current.delete(targetKey);
      }
    }
  }, []);

  // Keep a feed card's comment count in sync after add/delete inside the
  // CommentsModal, without refetching the whole feed (snapshot ordering holds).
  const handleCommentCountChange = useCallback((mediaId: number | string, delta: number) => {
    patchFeedCacheSocial(mediaId, { comment_delta: delta });
    setFiles(list => {
      let changed = false;
      const next = list.map(f => {
        const slideMatch = Array.isArray(f.group_items) && f.group_items.some(it => it.media_id === mediaId);
        const matches = f.media_id === mediaId || f.group_id === mediaId || f.share_id === mediaId || slideMatch;
        if (!matches) return f;
        changed = true;
        return {
          ...f,
          comment_count: Math.max(0, (f.comment_count || 0) + delta),
          ...(slideMatch && Array.isArray(f.group_items)
            ? {
                group_items: f.group_items.map(it =>
                  it.media_id === mediaId
                    ? { ...it, comment_count: Math.max(0, (it.comment_count || 0) + delta) }
                    : it,
                ),
              }
            : {}),
        };
      });
      return changed ? next : list;
    });
  }, []);

  // Silently refresh reaction counts and comment counts from the server without
  // disrupting scroll position. Called every 45 s while the Feed tab is focused.
  const handleSilentFeedUpdate = useCallback(async () => {
    if (!isFeedMode || fetchingRef.current || isOffline || !sortLoadedRef.current) return;
    try {
      const limit = Math.min(200, Math.max(FEED_PAGE_SIZE, feedFilesCountRef.current));
      const feedData = await getFeed(0, limit, sortFieldRef.current, sortDirRef.current);
      if (!restoreMountedRef.current || feedData?.error) return;
      const freshByKey = new Map<string, RemoteFile>();
      for (const raw of feedData.items || []) {
        const mapped = mapFeedItem(raw);
        freshByKey.set(feedItemIdentity(mapped), mapped);
      }
      if (freshByKey.size === 0) return;
      setFiles(prev => {
        if (!prev.length) return prev;
        let changed = false;
        const next = prev.map(existing => {
          const updated = freshByKey.get(feedItemIdentity(existing));
          if (!updated) return existing;
          const rKey = String(existing.media_id ?? existing.group_id ?? existing.share_id ?? '');
          const skipReaction = Boolean(rKey && reactionInFlightRef.current.has(rKey));
          const nextCounts = skipReaction ? existing.reaction_counts : (updated.reaction_counts ?? existing.reaction_counts);
          const nextUserReacts = skipReaction ? existing.user_reactions : (updated.user_reactions ?? existing.user_reactions);
          const nextCommentCount = updated.comment_count ?? existing.comment_count;
          const sameComments = nextCommentCount === existing.comment_count;
          const sameUser = JSON.stringify(nextUserReacts ?? []) === JSON.stringify(existing.user_reactions ?? []);
          const sameCounts = JSON.stringify(nextCounts ?? {}) === JSON.stringify(existing.reaction_counts ?? {});
          if (sameComments && sameUser && sameCounts) return existing;
          changed = true;
          return {
            ...existing,
            reaction_counts: nextCounts,
            user_reactions: nextUserReacts,
            comment_count: nextCommentCount,
          };
        });
        return changed ? next : prev;
      });
    } catch {
      // Silent errors — polling is best-effort
    }
  }, [isFeedMode, isOffline]);

  // Flat ordered list of previewable files
  const previewableFiles = useMemo<RemoteFile[]>(() => {
    if (isFeedMode) {
      const sourceList = isFiltering ? filteredFiles : files;
      const flattened: RemoteFile[] = [];
      for (const f of sourceList) {
        if (f.group_items && f.group_items.length > 0) {
          flattened.push(...f.group_items);
        } else {
          flattened.push(f);
        }
      }
      return flattened;
    }
    if (isFiltering) return filteredFiles;
    const result: RemoteFile[] = [];
    function collect(node: TreeNode) {
      if (!node.isFolder && node.file) {
        result.push(node.file);
      } else {
        node.children.forEach(collect);
      }
    }
    if (sortedTree) sortedTree.children.forEach(collect);
    return result;
  }, [isFeedMode, isFiltering, filteredFiles, files, sortedTree]);

  const filesByPath = useMemo(() => {
    const map = new Map<string, RemoteFile>();
    for (const f of files) {
      if (f?.path) map.set(f.path, f);
    }
    for (const f of timelineFiles) {
      if (f?.path && !map.has(f.path)) map.set(f.path, f);
    }
    for (const f of searchResults) {
      if (f?.path && !map.has(f.path)) map.set(f.path, f);
    }
    for (const f of previewableFiles) {
      if (f?.path && !map.has(f.path)) map.set(f.path, f);
    }
    return map;
  }, [files, timelineFiles, searchResults, previewableFiles]);

  // Device-to-device share: build items from the current selection (or single previewed file)
  // and post them. source_type/source_key are derived from the active Library section
  // (phone-backup vs a specific shared folder) so both sections can share.
  const handleShareSubmit = useCallback(async (targetIds: string[], caption: string) => {
    if (targetIds.length === 0) return;
    const sourceType = sourceMode === 'shared' ? 'shared' : 'phone';
    const defaultSourceKey = sourceMode === 'shared' ? (singleShareFile?.source_id ?? selectedSourceId) : serverConfig?.deviceId;
    if (!defaultSourceKey) {
      hapticError();
      showToast({ type: 'error', message: 'Could not determine where the selected files come from.' });
      return;
    }
    const targetFiles: RemoteFile[] = singleShareFile
      ? [singleShareFile]
      : Array.from(selectedPaths).map(path => filesByPath.get(path)).filter(Boolean) as RemoteFile[];

    const items = targetFiles.map(f => ({
      source_type: f.kind === 'shared' || sourceMode === 'shared' ? 'shared' : sourceType,
      source_key: f.source_id ?? defaultSourceKey,
      relative_path: f.path,
      size: f.size ?? 0,
      modified_time: f.modified_time ?? 0,
    }));
    if (items.length === 0) {
      showToast({ type: 'warning', message: 'Select at least one file first.' });
      return;
    }
    try {
      const res = await createDeviceShare(targetIds, caption, items);
      const shared = res?.count ?? items.length;
      setShareModalVisible(false);
      setSingleShareFile(null);
      if (!singleShareFile) {
        setSelectedPaths(new Set());
        setSelectionMode(false);
      }
      hapticSuccess();
      showToast({
        type: 'success',
        message: `Sent ${shared} ${shared === 1 ? 'file' : 'files'} to ${targetIds.length} ${targetIds.length === 1 ? 'device' : 'devices'}.`,
      });
    } catch (err) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not share the selected files.') });
    }
  }, [sourceMode, selectedSourceId, serverConfig, singleShareFile, selectedPaths, filesByPath, showToast]);

  // Fetch files from server
  const handleFetch = useCallback(async (opts?: { quiet?: boolean; ignoreOffline?: boolean; preserveSelection?: boolean; showEmptyFeedSkeleton?: boolean; missingOnly?: boolean; force?: boolean; sortOverride?: SortPreference; mergeTopOnly?: boolean }) => {
    if (isDownloading) return;
    if (isFeedMode && !sortLoadedRef.current && !opts?.sortOverride) return;
    if (fetchingRef.current && !opts?.force) return;
    if (!opts?.ignoreOffline && isOffline && !isFeedMode && !localDriveSourceId) return;
    if (sourceMode === 'shared' && !effectiveSharedSourceId) {
      if (!opts?.quiet) showToast({ type: 'warning', message: 'Select a shared folder first.' });
      return;
    }
    const activeSortField = opts?.sortOverride?.field ?? sortFieldRef.current;
    const activeSortDir = opts?.sortOverride?.dir ?? sortDirRef.current;
    fetchingRef.current = true;
    const fetchGen = ++libraryFetchGenRef.current;
    const useMissingOnly = !isFeedMode && sourceMode === 'phone' && (opts?.missingOnly ?? missingOnlyRef.current);

    // SWR Fast Rendering: check in-memory cache to render instantly without blocking spinner
    let hasCachedData = false;
    if (isFeedMode) {
      if (opts?.mergeTopOnly && feedFilesCountRef.current > 0) {
        hasCachedData = true;
      } else {
        const cached: any = getCachedFeed(activeSortField, activeSortDir);
        if (cached && Array.isArray(cached.items) && cached.items.length > 0) {
          setFiles(buildFeedDisplayList(cached.items, activeSortField, activeSortDir));
          feedOffsetRef.current = cached.items.length;
          setFeedOffset(cached.items.length);
          setFeedHasMore(Boolean(cached.has_more));
          setTree(null);
          hasCachedData = true;
        }
      }
    } else if (!useMissingOnly) {
      const cachedBrowse: any = sourceMode === 'shared'
        ? (effectiveSharedSourceId ? getCachedBrowseSharedFiles(effectiveSharedSourceId, '') : null)
        : getCachedBrowseFiles('');
      if (cachedBrowse && (Array.isArray(cachedBrowse.folders) || Array.isArray(cachedBrowse.files))) {
        const rootFiles: RemoteFile[] = (cachedBrowse.files || []).map((f: any) => ({
          path: f.path,
          size: f.size,
          modified_time: f.modified_time,
          sha256: f.sha256,
          uploaded_time: f.uploaded_time,
          media_id: f.media_id,
          reaction_counts: f.reaction_counts,
          user_reactions: f.user_reactions,
          is_video: f.is_video,
          missing_on_disk: Boolean(f.missing_on_disk),
        }));
        const newRoot = buildRootFromBrowse(cachedBrowse);
        if (opts?.preserveSelection) {
          setTree(prev => mergeTreeRoots(prev, newRoot));
          setFiles(prev => {
            if (prev.length === 0) return rootFiles;
            const rootPaths = new Set(rootFiles.map(f => f.path));
            const extraFiles = prev.filter(f => !rootPaths.has(f.path));
            return [...rootFiles, ...extraFiles];
          });
        } else {
          setTree(newRoot);
          setFiles(rootFiles);
        }
        hasCachedData = true;
      }
    }

    // Initial quiet feed loads need a placeholder when nothing can render yet.
    // Live post events and background refreshes stay quiet even for the first
    // post, so they never replace the event-driven update with a loading UI.
    if (!hasCachedData && (!opts?.quiet || (opts?.showEmptyFeedSkeleton && isFeedMode && serverStatusRef.current !== 'disconnected' && feedFilesCountRef.current === 0))) {
      setIsFetching(true);
    }
    try {
      await loadServerConfig();
      if (isFeedMode) {
        const feedData = await getFeed(0, FEED_PAGE_SIZE, activeSortField, activeSortDir);
        if (!restoreMountedRef.current || fetchGen !== libraryFetchGenRef.current) return;
        // Do not wipe visible feed posts on a transient non-network HTTP error.
        if (feedData?.error) {
          if (!opts?.quiet) {
            showToast({ type: 'error', message: 'Could not refresh feed right now.' });
          }
          return;
        }
        const feedItems = feedData.items || [];
        const isP2PResponse = Boolean(feedData?.is_p2p);
        const shouldMerge = Boolean(
          !isP2PResponse &&
          serverStatusRef.current !== 'disconnected' &&
          opts?.mergeTopOnly &&
          feedFilesCountRef.current > FEED_PAGE_SIZE,
        );
        if (shouldMerge) {
          const freshMapped = feedItems.map(mapFeedItem);
          const freshMap = new Map<string, RemoteFile>();
          for (const item of freshMapped) freshMap.set(feedItemIdentity(item), item);
          const isScrolledDown = scrollYRef.current > 240;
          const brandNewKeysCount = freshMapped.filter(it => !feedKeysRef.current.has(feedItemIdentity(it))).length;
          if (brandNewKeysCount > 0 && isScrolledDown && !isFilteringRef.current && !feedDeviceFilterRef.current) {
            setNewPostsPending(true);
          }
          setFiles(prev => {
            const seen = new Set<string>();
            const updatedExisting = prev.map(existing => {
              const key = feedItemIdentity(existing);
              seen.add(key);
              const fresh = freshMap.get(key);
              if (!fresh) return existing;
              const rKey = String(existing.media_id ?? existing.group_id ?? existing.share_id ?? '');
              if (rKey && reactionInFlightRef.current.has(rKey)) {
                return {
                  ...existing,
                  ...fresh,
                  reaction_counts: existing.reaction_counts,
                  user_reactions: existing.user_reactions,
                };
              }
              return { ...existing, ...fresh };
            });
            if (isScrolledDown) {
              return updatedExisting;
            }
            const brandNew = freshMapped.filter(it => !seen.has(feedItemIdentity(it)));
            const merged = brandNew.length > 0 ? [...brandNew, ...updatedExisting] : updatedExisting;
            return sortFeedItems(merged, activeSortField, activeSortDir);
          });
          if (!isScrolledDown && brandNewKeysCount > 0) {
            feedOffsetRef.current += brandNewKeysCount;
            setFeedOffset(feedOffsetRef.current);
          }
          setFeedHasMore(Boolean(feedData.has_more || feedFilesCountRef.current < Number(feedData.total ?? 0)));
        } else {
          setNewPostsPending(false);
          setFiles(buildFeedDisplayList(feedItems, activeSortField, activeSortDir));
          feedOffsetRef.current = feedItems.length;
          setFeedOffset(feedItems.length);
          setFeedHasMore(Boolean(feedData.has_more));
        }
        setTree(null);
      } else {
        const data = sourceMode === 'shared'
          ? await browseSharedFiles(effectiveSharedSourceId!)
          : await browseFiles('', { missingOnly: useMissingOnly });
        if (!restoreMountedRef.current || fetchGen !== libraryFetchGenRef.current) return;
        if (!localDriveSourceId && !isLocalDriveSelection && serverStatusRef.current !== 'connected') {
          setServerStatus('connected');
        }

        const rootFiles: RemoteFile[] = (data.files || []).map((f: any) => ({
          path: f.path,
          size: f.size,
          modified_time: f.modified_time,
          sha256: f.sha256,
          uploaded_time: f.uploaded_time,
          media_id: f.media_id,
          reaction_counts: f.reaction_counts,
          user_reactions: f.user_reactions,
          is_video: f.is_video,
          missing_on_disk: Boolean(f.missing_on_disk),
        }));
        const newRoot = buildRootFromBrowse(data);
        if (opts?.preserveSelection) {
          setTree(prev => mergeTreeRoots(prev, newRoot));
          setFiles(prev => {
            const rootPaths = new Set(rootFiles.map(f => f.path));
            const extraFiles = prev.filter(f => !rootPaths.has(f.path));
            return [...rootFiles, ...extraFiles];
          });
        } else {
          setTree(newRoot);
          setFiles(rootFiles);
        }
      }

      if (opts?.preserveSelection) {
        setSelectedPaths(prev => {
          const next = new Set([...prev]);
          if (next.size === 0) setSelectionMode(false);
          return next;
        });
      } else {
        setExpandedKeys(new Set());
        setGridPath([]);
        setSelectedPaths(new Set());
        setSelectionMode(false);
      }
    } catch (error: any) {
      if (restoreMountedRef.current && !opts?.quiet) {
        showToast({ type: 'error', message: sanitizeErrorMessage(error, 'Could not fetch files from server.') });
      }
    } finally {
      if (fetchGen === libraryFetchGenRef.current) {
        fetchingRef.current = false;
        if (restoreMountedRef.current) setIsFetching(false);
      }
    }
  }, [isOffline, isDownloading, sourceMode, effectiveSharedSourceId, localDriveSourceId, isFeedMode, loadServerConfig, isLocalDriveSelection, showToast]);

  // Real-time listener: refresh feed and update social metrics live
  useEffect(() => {
    const scheduleFeedRefresh = (opts: { force?: boolean; mergeTopOnly?: boolean }) => {
      if (feedRefreshTimerRef.current) {
        clearTimeout(feedRefreshTimerRef.current);
      }
      // Coalesce burst events (e.g. new_share + new_post, or multi-event P2P
      // emissions) into a single network/storage read.
      feedRefreshTimerRef.current = setTimeout(() => {
        feedRefreshTimerRef.current = null;
        if (!restoreMountedRef.current) return;
        fetchingRef.current = false;
        void handleFetch({ quiet: true, ignoreOffline: true, preserveSelection: true, ...opts });
      }, 250);
    };

    const feedSub = DeviceEventEmitter.addListener('feed_updated', (newPost?: any) => {
      if (isFeedMode && restoreMountedRef.current) {
        const isScrolledDown = scrollYRef.current > 240;
        const incomingIsP2P = Boolean(newPost?.is_p2p || (typeof newPost?.id === 'string' && newPost.id.startsWith('p2p_')));
        const allowOptimistic =
          isRenderableFeedPostPayload(newPost) &&
          !(incomingIsP2P && serverStatusRef.current === 'connected');
        if (allowOptimistic) {
          const mapped = mapFeedItem(newPost);
          const targetId = mapped.group_id || mapped.id;
          const alreadyExists = feedKeysRef.current.has(feedItemIdentity(mapped));
          const activeFilter = feedDeviceFilterRef.current;
          const matchesDeviceFilter = !activeFilter || (mapped.shared_by_device_id || '') === activeFilter.id;
          if (isScrolledDown && !alreadyExists) {
            if (!isFilteringRef.current && matchesDeviceFilter) {
              setNewPostsPending(true);
            }
          } else {
            setFiles((prev) => {
              const existingIdx = prev.findIndex((f) => (f.group_id || f.id) === targetId);
              if (existingIdx >= 0) {
                const updated = [...prev];
                updated[existingIdx] = { ...updated[existingIdx], ...mapped };
                return updated;
              }
              return sortFeedItems([mapped, ...prev], sortFieldRef.current, sortDirRef.current);
            });
          }
        }
        scheduleFeedRefresh({ mergeTopOnly: true });
      }
    });

    const p2pFeedSub = DeviceEventEmitter.addListener('p2p-feed-updated', () => {
      if (isFeedMode && restoreMountedRef.current) {
        if (serverStatusRef.current === 'connected') return;
        scheduleFeedRefresh({ force: true });
      }
    });

    const p2pShareSub = DeviceEventEmitter.addListener('p2p-share-received', (newPost?: any) => {
      if (isFeedMode && restoreMountedRef.current) {
        if (serverStatusRef.current === 'connected') return;
        const isScrolledDown = scrollYRef.current > 240;
        if (isRenderableFeedPostPayload(newPost)) {
          const mapped = mapFeedItem(newPost);
          const targetId = mapped.group_id || mapped.id;
          const alreadyExists = feedKeysRef.current.has(feedItemIdentity(mapped));
          const activeFilter = feedDeviceFilterRef.current;
          const matchesDeviceFilter = !activeFilter || (mapped.shared_by_device_id || '') === activeFilter.id;
          if (isScrolledDown && !alreadyExists) {
            if (!isFilteringRef.current && matchesDeviceFilter) {
              setNewPostsPending(true);
            }
          } else {
            setFiles((prev) => {
              const existingIdx = prev.findIndex((f) => (f.group_id || f.id) === targetId);
              if (existingIdx >= 0) {
                const updated = [...prev];
                updated[existingIdx] = { ...updated[existingIdx], ...mapped };
                return updated;
              }
              return sortFeedItems([mapped, ...prev], sortFieldRef.current, sortDirRef.current);
            });
          }
        }
        scheduleFeedRefresh({ force: true });
      }
    });

    const modeSub = DeviceEventEmitter.addListener('app_mode_changed', ({ mode }: { mode: string }) => {
      if (isFeedMode && restoreMountedRef.current) {
        if (feedRefreshTimerRef.current) {
          clearTimeout(feedRefreshTimerRef.current);
          feedRefreshTimerRef.current = null;
        }
        setServerStatus(mode === 'server' ? 'connected' : 'disconnected');
        fetchingRef.current = false;
        // Replace cleanly on Server <-> P2P mode switch so the two modes never mix.
        void handleFetch({ quiet: true, ignoreOffline: true, preserveSelection: true, force: true });
      }
    });

    const socialSub = DeviceEventEmitter.addListener('social_updated', (data: any) => {
      if (!restoreMountedRef.current || !data?.media_id) return;
      // Only apply Feed-scoped social events (never let Reels likes/comments overwrite Feed posts).
      if (data.scope && data.scope !== 'post') return;
      const hasCounts = data.counts && typeof data.counts === 'object';
      const hasCommentTotal = typeof data.total_comments === 'number' && data.total_comments >= 0;
      if (!hasCounts && !hasCommentTotal) return;
      const targetKey = String(data.media_id);
      const skipReaction = reactionInFlightRef.current.has(targetKey);
      if (hasCounts && !skipReaction) {
        patchFeedCacheSocial(data.media_id, { counts: data.counts });
      }
      if (hasCommentTotal) {
        patchFeedCacheSocial(data.media_id, { comment_count: data.total_comments });
      }
      setFiles((prev) => {
        let changed = false;
        const next = prev.map((f) => {
          const slideMatch = Array.isArray(f.group_items) && f.group_items.some((it) => it.media_id === data.media_id);
          if (f.media_id === data.media_id || slideMatch) {
            const nextCounts = hasCounts && !skipReaction ? data.counts : f.reaction_counts;
            const nextCommentCount = hasCommentTotal ? data.total_comments : f.comment_count;
            if (!slideMatch && nextCounts === f.reaction_counts && nextCommentCount === f.comment_count) return f;
            changed = true;
            return {
              ...f,
              reaction_counts: nextCounts,
              comment_count: nextCommentCount,
              ...(slideMatch && Array.isArray(f.group_items)
                ? {
                    group_items: f.group_items.map((it) =>
                      it.media_id === data.media_id
                        ? {
                            ...it,
                            reaction_counts: hasCounts && !skipReaction ? data.counts : it.reaction_counts,
                            comment_count: hasCommentTotal ? data.total_comments : it.comment_count,
                          }
                        : it,
                    ),
                  }
                : {}),
            };
          }
          return f;
        });
        return changed ? next : prev;
      });
    });

    return () => {
      if (feedRefreshTimerRef.current) {
        clearTimeout(feedRefreshTimerRef.current);
        feedRefreshTimerRef.current = null;
      }
      feedSub.remove();
      p2pFeedSub.remove();
      p2pShareSub.remove();
      modeSub.remove();
      socialSub.remove();
    };
  }, [isFeedMode, handleFetch]);

  const handleLoadMoreFeed = useCallback(async () => {
    if (feedLoadingMore || !feedHasMore || isFetching || isOffline || isDownloading || !sortLoadedRef.current) return;
    const reqSortField = sortFieldRef.current;
    const reqSortDir = sortDirRef.current;
    const reqOffset = feedOffsetRef.current;
    const loadGen = libraryFetchGenRef.current;
    setFeedLoadingMore(true);
    try {
      const feedData = await getFeed(reqOffset, FEED_PAGE_SIZE, reqSortField, reqSortDir);
      if (!restoreMountedRef.current || loadGen !== libraryFetchGenRef.current || feedData?.error) return;
      const newItems = (feedData.items || []).map(mapFeedItem);
      feedOffsetRef.current = Math.max(0, feedOffsetRef.current + newItems.length);
      setFeedOffset(feedOffsetRef.current);
      setFeedHasMore(Boolean(feedData.has_more));
      if (newItems.length > 0) {
        setFiles(prev => {
          const seen = new Set(prev.map(feedItemIdentity));
          const unique = newItems.filter(f => {
            const key = feedItemIdentity(f);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          if (!unique.length) return prev;
          // Append server-sorted page items without re-sorting already visible rows,
          // so posts the user just liked never jump out of view while scrolling.
          return [...prev, ...unique];
        });
      }
    } catch {
      // Ignore load more errors
    } finally {
      if (restoreMountedRef.current) setFeedLoadingMore(false);
    }
  }, [feedLoadingMore, feedHasMore, isFetching, isOffline, isDownloading]);

  const buildDirectPostFileItems = useCallback(async (uris: { uri: string; name: string; size?: number | null }[]) => {
    const items: DeviceFileItem[] = [];
    for (const asset of uris) {
      const fileName = (asset.name || '').trim();
      if (!fileName || fileName.startsWith('.')) continue;

      let size = asset.size || 0;
      let modifiedTime = Math.floor(Date.now() / 1000);
      try {
        const info = await FileSystem.getInfoAsync(asset.uri);
        if (!info.exists || info.isDirectory) continue;
        size = info.size || size || 0;
        if (info.modificationTime) {
          modifiedTime = Math.floor(info.modificationTime);
        }
      } catch {
        if (!size) continue;
      }

      items.push({
        uri: asset.uri,
        name: fileName,
        size,
        modifiedTime,
        selected: true,
      });
    }
    return items;
  }, []);

  const pickDirectPostFiles = useCallback(async (append = false) => {
    if (isOffline && pairedPeers.length === 0) {
      showToast({ type: 'warning', message: 'Connect to the server or pair a nearby phone first.' });
      return;
    }

    setIsOpeningFolder(true);
    try {
      let DocumentPicker: typeof import('expo-document-picker');
      try {
        /* eslint-disable-next-line @typescript-eslint/no-require-imports */
        DocumentPicker = require('expo-document-picker');
      } catch {
        Alert.alert(
          'Update required',
          'File picker support needs a newer app build. Run npm install in the phone-backup project, then rebuild the app.'
        );
        return;
      }

      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;

      const assets = (result.assets || []).map((asset) => ({
        uri: asset.uri,
        name: asset.name || 'file',
        size: asset.size ?? null,
      }));
      if (!assets.length) {
        showToast({ type: 'warning', message: 'Choose one or more files from your device to post.' });
        return;
      }

      const items = await buildDirectPostFileItems(assets);
      if (items.length === 0) {
        showToast({ type: 'warning', message: 'Could not read the selected files.' });
        return;
      }

      const oversized = items.find((f) => (f.size || 0) > DIRECT_POST_MAX_FILE_BYTES);
      if (oversized) {
        showToast({ type: 'error', message: `${oversized.name} exceeds the 100 MB limit.` });
        return;
      }

      if (append) {
        setDirectPostFiles((prev) => {
          const seen = new Set(prev.map((f) => f.uri));
          const merged = [...prev, ...items.filter((f) => !seen.has(f.uri))];
          if (merged.length > DIRECT_POST_MAX_FILES) {
            showToast({ type: 'warning', message: `You can post up to ${DIRECT_POST_MAX_FILES} files at once.` });
            return prev;
          }
          return merged;
        });
        setDirectPostVisible(true);
      } else {
        if (items.length > DIRECT_POST_MAX_FILES) {
          showToast({ type: 'warning', message: `You can post up to ${DIRECT_POST_MAX_FILES} files at once.` });
          return;
        }
        setDirectPostFiles(items);
        setDirectPostVisible(true);
      }
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not open the file picker.') });
    } finally {
      setIsOpeningFolder(false);
    }
  }, [isOffline, pairedPeers.length, buildDirectPostFileItems, showToast]);

  const handleOpenDirectPost = useCallback(async () => {
    await pickDirectPostFiles(false);
  }, [pickDirectPostFiles]);

  const handleAddDirectPostFiles = useCallback(async () => {
    await pickDirectPostFiles(true);
  }, [pickDirectPostFiles]);

  // Upload selected files and create feed post (stored in server app-data, deleted with post)
  const handleDirectPostSubmit = useCallback(
    async (
      selectedFiles: DeviceFileItem[],
      targetIds: string[],
      caption: string,
      onProgress?: (statusText: string) => void
    ) => {
      if (isOffline) {
        const hasP2P = targetIds.some((id) => (pairedPeers || []).some((p) => p.peerId === id));
        if (!hasP2P) {
          throw new Error('Server is offline. Connect to the backup server or select a nearby peer.');
        }
      }
      if (!targetIds.length) {
        throw new Error('Select at least one target device.');
      }
      if (!selectedFiles.length) {
        throw new Error('Select at least one file to post.');
      }
      if (selectedFiles.length > DIRECT_POST_MAX_FILES) {
        throw new Error(`Too many files (max ${DIRECT_POST_MAX_FILES}).`);
      }
      const oversized = selectedFiles.find((f) => ((f.edit?.editedSize ?? f.size) || 0) > DIRECT_POST_MAX_FILE_BYTES);
      if (oversized) {
        throw new Error(`${oversized.name} exceeds the 100 MB limit.`);
      }

      if (onProgress) {
        onProgress(`Uploading ${selectedFiles.length} file${selectedFiles.length === 1 ? '' : 's'}…`);
      }

      const shareRes = await createDirectPostShare(targetIds, caption, selectedFiles, onProgress);
      hapticSuccess();
      setDirectPostFiles([]);

      if (shareRes?.post) {
        setFiles((prev) => {
          const mapped = mapFeedItem(shareRes.post);
          const targetId = mapped.group_id || mapped.id;
          if (prev.some((f) => (f.group_id || f.id) === targetId)) return prev;
          return sortFeedItems([mapped, ...prev], sortFieldRef.current, sortDirRef.current);
        });
      }

      fetchingRef.current = false;
      void handleFetch({ quiet: false, ignoreOffline: true, preserveSelection: true });
      hapticSuccess();
      showToast({
        type: 'success',
        message: `Published ${selectedFiles.length} ${selectedFiles.length === 1 ? 'file' : 'files'} to the feed.`,
      });
    },
    [handleFetch, isOffline, pairedPeers, showToast]
  );

  const handleHidePost = useCallback((file: RemoteFile) => {
    setHidePostTarget(file);
  }, []);

  const executeHidePost = useCallback(async () => {
    const file = hidePostTarget;
    if (!file) return;
    setHidePostTarget(null);
    try {
      const isP2PItem =
        file.is_p2p ||
        (typeof file.group_id === 'string' && file.group_id.startsWith('p2p_')) ||
        (file.share_id != null && String(file.share_id).startsWith('p2p_'));

      if (isP2PItem) {
        const localId = file.group_id || String(file.share_id ?? '');
        if (localId) {
          await deleteP2PFeedItem(localId);
        }
      } else if (file.group_id && serverConfig?.deviceId) {
        await removeShareTarget(file.group_id, serverConfig.deviceId);
      } else if (file.share_id != null && serverConfig?.deviceId) {
        await removeShareTarget(String(file.share_id), serverConfig.deviceId);
      }
      setFiles(prev => prev.filter(f => f.group_id ? f.group_id !== file.group_id : f.share_id !== file.share_id));
      feedOffsetRef.current = Math.max(0, feedOffsetRef.current - 1);
      setFeedOffset(feedOffsetRef.current);
      hapticSuccess();
      showToast({ type: 'info', message: 'Post hidden from your feed' });
    } catch {
      hapticError();
      showToast({ type: 'error', message: 'Could not hide this post. Please try again.' });
    }
  }, [hidePostTarget, serverConfig, showToast]);

  useEffect(() => {
    if (isDownloading) return;
    if (isFeedMode && !sortLoaded) return;
    if (isOffline && !isFeedMode && !isLocalDriveSelection) return;
    // Feed sources from /api/feed (no shared source needed); shared mode requires selectedSourceId.
    if (!isFeedMode && sourceMode === 'shared' && !selectedSourceId) return;
    queueMicrotask(() => {
      void handleFetch({ quiet: true, preserveSelection: true, showEmptyFeedSkeleton: isFeedMode });
    });
  }, [isFeedMode, sortLoaded, sourceMode, selectedSourceId, isOffline, isDownloading, handleFetch, isLocalDriveSelection]);

  useFocusEffect(useCallback(() => {
    if (isDownloading) return;
    if (isFeedMode && !sortLoaded) return;
    if (isOffline && !isFeedMode && !isLocalDriveSelection) return;
    if (!isFeedMode && sourceMode === 'shared' && !selectedSourceId) return;

    // If a notification tap flagged a forced refresh, bypass any in-flight guard
    // so the newest post is always visible when the feed screen opens.
    if (isFeedMode) {
      void AsyncStorage.getItem('feed_force_refresh').then((flag) => {
        if (flag === '1') {
          void AsyncStorage.removeItem('feed_force_refresh');
          fetchingRef.current = false; // reset guard so handleFetch won't be skipped
          void handleFetch({ quiet: true, preserveSelection: true, showEmptyFeedSkeleton: true, force: true });
          return;
        }
        void handleFetch({ quiet: true, preserveSelection: true, showEmptyFeedSkeleton: true, mergeTopOnly: true });
      });
      return;
    }

    void handleFetch({ quiet: true, preserveSelection: true });
  }, [isFeedMode, sortLoaded, sourceMode, selectedSourceId, isOffline, isDownloading, handleFetch, isLocalDriveSelection]));

  // If the feed is empty when it loses focus, prepare its loading state before
  // the next focused render so the empty message cannot flash ahead of fetch.
  useFocusEffect(useCallback(() => {
    if (!isFeedMode) return;
    return () => {
      if (feedFilesCountRef.current === 0) setIsFetching(true);
    };
  }, [isFeedMode]));

  // Poll reactions/comments every 45 s while Feed tab is in focus, app is active, and server is online.
  useFocusEffect(useCallback(() => {
    if (!isFeedMode || isOffline) return;
    let active = AppState.currentState === 'active';
    let timerId: ReturnType<typeof setInterval> | null = null;

    if (active) {
      timerId = setInterval(() => {
        if (!isOffline && !isDownloading && AppState.currentState === 'active') {
          void handleSilentFeedUpdate();
        }
      }, 45_000);
    }

    const sub = AppState.addEventListener('change', (state) => {
      active = state === 'active';
      if (!active && timerId) {
        clearInterval(timerId);
        timerId = null;
      } else if (active && !timerId) {
        timerId = setInterval(() => {
          if (!isOffline && !isDownloading && AppState.currentState === 'active') {
            void handleSilentFeedUpdate();
          }
        }, 45_000);
      }
    });

    return () => {
      sub.remove();
      if (timerId) clearInterval(timerId);
    };
  }, [isFeedMode, isOffline, isDownloading, handleSilentFeedUpdate]));

  // Deep-link from notifications & activity inbox directly to a specific post
  // (and optionally open its comment sheet focused on an exact comment/reply).
  // Tap listeners live centrally in `_layout.tsx` so notifications never double-navigate.
  useEffect(() => {
    if (!isFeedMode) return;
    const targetGroupId = typeof routeParams.groupId === 'string' ? routeParams.groupId.trim() : '';
    const targetMediaId = typeof routeParams.mediaId === 'string' ? routeParams.mediaId.trim() : '';
    if (!targetGroupId && !targetMediaId) return;
    const shouldOpenComments = routeParams.openComments === '1';
    const targetCommentId = typeof routeParams.commentId === 'string' ? routeParams.commentId.trim() : '';
    const targetKey = `${targetGroupId}|${targetMediaId}|${shouldOpenComments ? '1' : '0'}|${targetCommentId}|${routeParams.focusTs || ''}`;
    if (handledFeedTargetRef.current === targetKey) return;

    if (feedDeviceFilter) setFeedDeviceFilter(null);
    if (searchQuery.trim()) setSearchQuery('');

    const idx = files.findIndex((f) => {
      if (targetGroupId) {
        if (String(f.group_id ?? '') === targetGroupId) return true;
        if (String(f.share_id ?? '') === targetGroupId) return true;
        if (String((f as any).id ?? '') === targetGroupId) return true;
      }
      if (targetMediaId) {
        if (String(f.media_id ?? '') === targetMediaId) return true;
        if (Array.isArray(f.group_items) && f.group_items.some((it) => String(it.media_id ?? '') === targetMediaId)) {
          return true;
        }
      }
      return false;
    });

    if (idx < 0) {
      // Trigger one forced fresh fetch so newly created posts are visible.
      if (!isFetching && !fetchingRef.current && deepLinkFetchAttemptedRef.current !== targetKey) {
        deepLinkFetchAttemptedRef.current = targetKey;
        deepLinkMorePagesRef.current = { key: targetKey, count: 0 };
        void handleFetch({ quiet: true, ignoreOffline: true, preserveSelection: true, force: true });
        return;
      }
      // If the targeted post is older than page 0, load up to 3 additional pages to locate it.
      if (
        !isFetching &&
        !fetchingRef.current &&
        !feedLoadingMore &&
        feedHasMore &&
        deepLinkMorePagesRef.current.key === targetKey &&
        deepLinkMorePagesRef.current.count < 3
      ) {
        deepLinkMorePagesRef.current.count += 1;
        void handleLoadMoreFeed();
      }
      return;
    }

    handledFeedTargetRef.current = targetKey;
    const matchedPost = files[idx];
    const postKey = matchedPost.group_id != null
      ? `group:${matchedPost.group_id}`
      : matchedPost.share_id != null
        ? `share:${matchedPost.share_id}`
        : `path:${matchedPost.path}`;

    setHighlightedPostKey(postKey);
    if (highlightPostTimerRef.current) clearTimeout(highlightPostTimerRef.current);
    highlightPostTimerRef.current = setTimeout(() => {
      setHighlightedPostKey((cur) => (cur === postKey ? null : cur));
    }, 2800);

    if (deepLinkScrollTimerRef.current) clearTimeout(deepLinkScrollTimerRef.current);
    deepLinkScrollTimerRef.current = setTimeout(() => {
      try {
        listRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.1 });
      } catch {}
    }, 180);

    if (shouldOpenComments) {
      const matchedSlide = targetMediaId && Array.isArray(matchedPost.group_items)
        ? matchedPost.group_items.find((it) => String(it.media_id ?? '') === targetMediaId)
        : undefined;
      setCommentsHighlightId(targetCommentId || null);
      setCommentsItem(matchedSlide ? { ...matchedPost, media_id: matchedSlide.media_id } : matchedPost);
    }
  }, [
    isFeedMode,
    routeParams.groupId,
    routeParams.mediaId,
    routeParams.openComments,
    routeParams.commentId,
    routeParams.focusTs,
    files,
    isFetching,
    feedDeviceFilter,
    searchQuery,
    feedLoadingMore,
    feedHasMore,
    handleFetch,
    handleLoadMoreFeed,
  ]);

  useEffect(() => {
    return () => {
      if (highlightPostTimerRef.current) clearTimeout(highlightPostTimerRef.current);
      if (deepLinkScrollTimerRef.current) clearTimeout(deepLinkScrollTimerRef.current);
      if (scrollRetryTimerRef.current) clearTimeout(scrollRetryTimerRef.current);
    };
  }, []);

  const onRefreshLibrary = useCallback(async () => {
    if (isDownloading) return;
    expandHeader(0);
    setRefreshing(true);
    try {
      await checkServer();
      await handleFetch({ quiet: true, ignoreOffline: true, preserveSelection: true });
    } finally {
      if (restoreMountedRef.current) setRefreshing(false);
    }
  }, [checkServer, handleFetch, isDownloading, expandHeader]);

  // Tab press listener: when the user is already on the Feed tab and taps the Feed tab icon again,
  // scroll smoothly to top and refresh the feed with the newest posts.
  useEffect(() => {
    if (!isFeedMode) return;
    // Expo Router's TypeScript types don't expose `addListener` on the navigation
    // object even though it is present at runtime for tab navigators.
    return (navigation as any)?.addListener?.('tabPress', () => {
      const isFocused = navigation.isFocused();
      if (isFocused) {
        hapticLight();
        expandHeader();
        listRef.current?.scrollToOffset({ offset: 0, animated: true });
        void onRefreshLibrary();
      }
    });
  }, [isFeedMode, navigation, expandHeader, onRefreshLibrary]);

  // Sort handler
  const handleSortChange = useCallback((field: SortField, dir: SortDir) => {
    sortFieldRef.current = field;
    sortDirRef.current = dir;
    sortLoadedRef.current = true;
    setSortField(field);
    setSortDir(dir);
    setSortLoaded(true);
    const sortKey = variant === 'feed' ? FEED_SORT_PREFERENCE_KEY : RESTORE_SORT_PREFERENCE_KEY;
    void AsyncStorage.setItem(sortKey, JSON.stringify({ field, dir }))
      .catch(() => {
        // Keep the in-memory choice when the device cannot persist it.
      });
    // The feed is an explicitly-ordered list, so re-rank immediately AND
    // refetch page 0 from the server so global pagination order matches.
    if (variant === 'feed') {
      setFiles(prev => sortFeedItems(prev, field, dir));
      feedOffsetRef.current = 0;
      setFeedOffset(0);
      fetchingRef.current = false;
      void handleFetch({
        quiet: true,
        force: true,
        preserveSelection: true,
        sortOverride: { field, dir },
      });
    }
  }, [variant, handleFetch]);

  const handleShareFromPreview = useCallback((file: RemoteFile) => {
    setSingleShareFile(file);
    setShareModalVisible(true);
  }, []);

  // Preview handlers
  const openPreview = useCallback((file: RemoteFile, postItems?: RemoteFile[], index?: number) => {
    const activeList = postItems ?? (isFeedMode ? [file] : previewableFiles);
    const idx = index !== undefined
      ? index
      : activeList.findIndex(f => isSameRemoteFile(f, file));
    setPreviewIndex(idx >= 0 ? idx : 0);
    setPreviewFile(file);
  }, [isFeedMode, previewableFiles]);

  const handlePreview = useCallback((file: RemoteFile, postItems?: RemoteFile[], index?: number) => {
    if (!isFeedMode && file.missing_on_disk) {
      hapticLight();
      setMissingFileTarget(file);
      return;
    }
    // Clear preloader immediately so Preloader and VideoPreviewPlayer never
    // compete for the exact same Media3 cache key simultaneously.
    setWarmPreviewFile(null);
    if (postItems && postItems.length > 0) {
      setFeedPreviewItems(postItems);
      openPreview(file, postItems, index);
    } else {
      setFeedPreviewItems(null);
      openPreview(file, undefined, index);
    }
  }, [isFeedMode, openPreview]);

  const handleWarmPreview = useCallback((file: RemoteFile) => {
    if (getFileCategory(file.path) === 'video') {
      setWarmPreviewFile(file);
    }
  }, []);

  // The hidden warm-preview player exists only to give the real player a
  // head start before the user finishes their tap. Once the real preview is
  // actually open for that same file, the real player owns buffering — keep
  // the hidden preloader running too and it just double-buffers the same
  // URL, fighting the real player for bandwidth (this was actively making
  // the startup stutter worse, not better). And if a warm target is never
  // opened at all (finger lands on a thumbnail, then the user scrolls away
  // or long-presses into selection instead), nothing ever cleared it, so it
  // sat there re-buffering that clip in the background indefinitely.
  useEffect(() => {
    if (!warmPreviewFile) return;
    if (previewFile && isSameRemoteFile(previewFile, warmPreviewFile)) {
      setWarmPreviewFile(null);
      return;
    }
    const timer = setTimeout(() => {
      setWarmPreviewFile(prev => (prev && isSameRemoteFile(prev, warmPreviewFile) ? null : prev));
    }, 8000);
    return () => clearTimeout(timer);
  }, [warmPreviewFile, previewFile]);

  const handlePreviewNavigate = useCallback((newIndex: number) => {
    const activeList = previewFollowsTimeline
      ? timelineFilesRef.current
      : feedPreviewItems && feedPreviewItems.length > 0
        ? feedPreviewItems
        : previewableFiles;
    if (newIndex < 0 || newIndex >= activeList.length) return;
    setPreviewIndex(newIndex);
    setPreviewFile(activeList[newIndex]);
    if (previewFollowsTimeline && timelineHasMoreRef.current && newIndex >= activeList.length - 6) {
      void loadMoreTimeline();
    }
  }, [previewFollowsTimeline, feedPreviewItems, previewableFiles, loadMoreTimeline]);

  const closePreview = useCallback(() => {
    setPreviewFile(null);
    setFeedPreviewItems(null);
    setPreviewFollowsTimeline(false);
    setWarmPreviewFile(null);
  }, []);

  const expandingFoldersRef = useRef<Set<string>>(new Set());

  const handleToggleExpand = useCallback(async (nodeKey: string, forceExpand = false) => {
    const isExpanding = !expandedKeys.has(nodeKey);
    if (!isExpanding && !forceExpand) {
      setExpandedKeys(prev => {
        const next = new Set(prev);
        next.delete(nodeKey);
        return next;
      });
      return true;
    }

    // Prevent duplicate concurrent fetches for the same folder key
    if (expandingFoldersRef.current.has(nodeKey)) return false;

    let targetNode: TreeNode | null = null;
    function findNode(nodes: TreeNode[]): TreeNode | null {
      for (const n of nodes) {
        if (n.key === nodeKey) return n;
        const found = findNode(n.children);
        if (found) return found;
      }
      return null;
    }
    if (tree) targetNode = findNode(tree.children);

    if (targetNode && !targetNode.loaded && (!targetNode.loading || !expandingFoldersRef.current.has(nodeKey))) {
      expandingFoldersRef.current.add(nodeKey);
      // Mark loading AND expand key immediately so the loading indicator row is visible
      setTree(prev => prev ? markNodeLoading(prev, nodeKey, true) : prev);
      setExpandedKeys(prev => {
        const next = new Set(prev);
        next.add(nodeKey);
        return next;
      });
      const missingSnap = missingOnlyRef.current;
      const sourceSnap = sourceModeRef.current;
      const expandGen = libraryFetchGenRef.current;
      try {
        const data = sourceMode === 'shared'
          ? await browseSharedFiles(effectiveSharedSourceId!, nodeKey)
          : await browseFiles(nodeKey, { missingOnly: sourceMode === 'phone' && missingSnap });
        if (
          !restoreMountedRef.current ||
          missingOnlyRef.current !== missingSnap ||
          sourceModeRef.current !== sourceSnap ||
          libraryFetchGenRef.current !== expandGen
        ) {
          // Always clear loading flag if this expand was superseded so the folder
          // can never stay permanently locked in loading: true.
          if (restoreMountedRef.current && sourceModeRef.current === sourceSnap) {
            setTree(prev => prev ? markNodeLoading(prev, nodeKey, false) : prev);
            setExpandedKeys(prev => {
              if (!prev.has(nodeKey)) return prev;
              const next = new Set(prev);
              next.delete(nodeKey);
              return next;
            });
          }
          return false;
        }
        const childNodes: TreeNode[] = [
          ...(data.folders || []).map(nodeFromBrowseFolder),
          ...(data.files || []).map((f: any) => nodeFromBrowseFile({
            path: f.path, size: f.size, modified_time: f.modified_time,
            sha256: f.sha256, uploaded_time: f.uploaded_time,
            missing_on_disk: Boolean(f.missing_on_disk),
          })),
        ];
        setTree(prev => prev ? replaceNodeChildren(prev, nodeKey, childNodes) : prev);
        setFiles(prev => {
          const existing = new Set(prev.map(f => f.path));
          const additions = childNodes.filter(n => !n.isFolder && n.file && !existing.has(n.file.path)).map(n => n.file!);
          return additions.length ? [...prev, ...additions] : prev;
        });
      } catch (err: any) {
        // On failure: clear loading state and collapse the folder (revert the early expand)
        setTree(prev => prev ? markNodeLoading(prev, nodeKey, false) : prev);
        setExpandedKeys(prev => {
          const next = new Set(prev);
          next.delete(nodeKey);
          return next;
        });
        showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not load this folder.') });
        return false;
      } finally {
        expandingFoldersRef.current.delete(nodeKey);
      }
      return true;
    }

    // Already loaded (or already loading from a previous attempt) — just expand the key
    setExpandedKeys(prev => {
      const next = new Set(prev);
      next.add(nodeKey);
      return next;
    });
    return true;
  }, [expandedKeys, tree, sourceMode, effectiveSharedSourceId, showToast]);

  const handleGridOpenFolder = useCallback(async (node: TreeNode) => {
    if (!node.isFolder) return;
    const appendValidPath = () => {
      setGridPath(prev => {
        const valid = resolveValidGridPath(sortedTree, prev);
        return valid[valid.length - 1] === node.key ? valid : [...valid, node.key];
      });
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
    };
    if (node.loaded) {
      setExpandedKeys(prev => {
        if (prev.has(node.key)) return prev;
        const next = new Set(prev);
        next.add(node.key);
        return next;
      });
      appendValidPath();
      return;
    }
    if (await handleToggleExpand(node.key, true)) {
      appendValidPath();
    }
  }, [handleToggleExpand, sortedTree]);

  // Loading state for folder selection fetching
  const [loadingNodeKeys, setLoadingNodeKeys] = useState<Set<string>>(new Set());
  const loadingNodeKeysRef = useRef<Set<string>>(loadingNodeKeys);
  loadingNodeKeysRef.current = loadingNodeKeys;

  const getOrFetchNodeFiles = useCallback(async (node: TreeNode): Promise<{ files: RemoteFile[]; paths: string[] }> => {
    if (!node.isFolder) {
      const f = node.file ?? { path: node.key, size: node.totalSize, modified_time: 0 };
      return { files: [f], paths: [node.key] };
    }

    if (isSubtreeFullyLoaded(node)) {
      const subtreeFiles = collectSubtreeFiles(node);
      const subtreePaths = collectSubtreePaths(node);
      if (subtreePaths.length > 0) {
        return { files: subtreeFiles, paths: subtreePaths };
      }
    }

    // Fetch all descendant files under this folder prefix from server
    try {
      let fetched: RemoteFile[] = [];
      if (sourceModeRef.current === 'shared' && effectiveSharedSourceId) {
        fetched = await listSharedFiles(effectiveSharedSourceId, node.key);
      } else {
        fetched = await listServerFiles(node.key, {
          missingOnly: sourceModeRef.current === 'phone' && missingOnlyRef.current,
        });
      }
      if (fetched.length > 0) {
        const fetchedPaths = fetched.map(f => f.path);
        setFiles(prev => {
          const existing = new Set(prev.map(f => f.path));
          const toAdd = fetched.filter(f => !existing.has(f.path));
          return toAdd.length ? [...prev, ...toAdd] : prev;
        });
        setTree(prev => prev ? setNodeFilePaths(prev, node.key, fetchedPaths) : prev);
        return { files: fetched, paths: fetchedPaths };
      }
    } catch (e) {
      console.warn('Failed to fetch folder files for selection:', e);
    }

    const subtreeFiles = collectSubtreeFiles(node);
    const subtreePaths = collectSubtreePaths(node);
    return { files: subtreeFiles, paths: subtreePaths };
  }, [effectiveSharedSourceId]);

  // Selection mode handlers
  const handleEnterSelectionMode = useCallback(async (node: TreeNode) => {
    if (loadingNodeKeysRef.current.has(node.key)) return;
    hapticLongPress();
    setSelectionMode(true);

    if (node.isFolder && !isSubtreeFullyLoaded(node)) {
      loadingNodeKeysRef.current = new Set(loadingNodeKeysRef.current).add(node.key);
      setLoadingNodeKeys(loadingNodeKeysRef.current);
    }

    try {
      const { paths } = await getOrFetchNodeFiles(node);
      if (paths.length === 0) {
        if (selectedPathsRef.current.size === 0) setSelectionMode(false);
        return;
      }

      setSelectedPaths(prev => {
        const next = new Set(prev);
        const allSelected = paths.every(p => next.has(p));
        if (allSelected) paths.forEach(p => next.delete(p));
        else paths.forEach(p => next.add(p));
        return next;
      });
    } finally {
      if (loadingNodeKeysRef.current.has(node.key)) {
        const next = new Set(loadingNodeKeysRef.current);
        next.delete(node.key);
        loadingNodeKeysRef.current = next;
        setLoadingNodeKeys(next);
      }
    }
  }, [getOrFetchNodeFiles]);

  const handleToggleNode = useCallback(async (node: TreeNode) => {
    if (loadingNodeKeysRef.current.has(node.key)) return;
    hapticSelection();

    if (node.isFolder && !isSubtreeFullyLoaded(node)) {
      loadingNodeKeysRef.current = new Set(loadingNodeKeysRef.current).add(node.key);
      setLoadingNodeKeys(loadingNodeKeysRef.current);
    }

    try {
      const { paths } = await getOrFetchNodeFiles(node);
      if (paths.length === 0) return;

      setSelectedPaths(prev => {
        const next = new Set(prev);
        const allSelected = paths.every(p => next.has(p));
        if (allSelected) paths.forEach(p => next.delete(p));
        else paths.forEach(p => next.add(p));
        if (next.size === 0) setSelectionMode(false);
        return next;
      });
    } finally {
      if (loadingNodeKeysRef.current.has(node.key)) {
        const next = new Set(loadingNodeKeysRef.current);
        next.delete(node.key);
        loadingNodeKeysRef.current = next;
        setLoadingNodeKeys(next);
      }
    }
  }, [getOrFetchNodeFiles]);

  const selectAll = useCallback(async () => {
    if (isFiltering) {
      const target = filteredFiles;
      if (target.length === 0) return;
      const allVisibleSelected = target.every(f => selectedPaths.has(f.path));
      setSelectedPaths(prev => {
        const next = new Set(prev);
        if (allVisibleSelected) {
          target.forEach(f => next.delete(f.path));
        } else {
          target.forEach(f => next.add(f.path));
        }
        if (next.size === 0) setSelectionMode(false);
        else setSelectionMode(true);
        return next;
      });
      return;
    }

    try {
      let allFiles = files;
      if (sourceModeRef.current === 'shared' && effectiveSharedSourceId) {
        allFiles = await listSharedFiles(effectiveSharedSourceId);
      } else {
        allFiles = await listServerFiles('', {
          missingOnly: sourceModeRef.current === 'phone' && missingOnlyRef.current,
        });
      }
      if (allFiles.length > 0) {
        setFiles(allFiles);
      }
      const target = allFiles.length > 0 ? allFiles : files;
      if (target.length === 0) return;

      const allSelected = target.every(f => selectedPaths.has(f.path));
      if (allSelected) {
        setSelectedPaths(new Set());
        setSelectionMode(false);
      } else {
        setSelectedPaths(new Set(target.map(f => f.path)));
        setSelectionMode(true);
      }
    } catch {
      if (files.length === 0) return;
      const allSelected = files.every(f => selectedPaths.has(f.path));
      if (allSelected) {
        setSelectedPaths(new Set());
        setSelectionMode(false);
      } else {
        setSelectedPaths(new Set(files.map(f => f.path)));
        setSelectionMode(true);
      }
    }
  }, [isFiltering, filteredFiles, selectedPaths, files, effectiveSharedSourceId]);

  // Download files (non-blocking: keeps user inside preview / post items modal
  // and mirrors progress to the floating pill + Android notification bar).
  const handleDownloadFiles = useCallback(async (
    pathSet: Set<string>,
    explicitFiles?: RemoteFile[],
    options?: { isPost?: boolean; clearSelection?: boolean },
  ) => {
    const isPost = Boolean(options?.isPost ?? (explicitFiles && explicitFiles.length > 0 && isFeedMode));
    const clearSelection = options?.clearSelection ?? !explicitFiles;
    const entries = explicitFiles
      ? explicitFiles.filter(file => Boolean(file.path)).map(file => ({ path: file.path, file }))
      : Array.from(pathSet).filter(Boolean).map(path => ({ path, file: filesByPath.get(path) }));
    const pathsToDownload = entries.map(entry => entry.path);
    if (pathsToDownload.length === 0) return;
    if (downloadActiveRef.current) {
      showToast({ type: 'info', message: 'A download is already in progress.' });
      return;
    }
    const hasOnlyLocalFiles = entries.every(entry => Boolean(entry.file?.uri));
    const isDriveSource = !isPost && sourceMode === 'shared' && Boolean(localDriveSourceId);
    const serverCurrentlyOffline = serverStatusRef.current === 'disconnected' || serverStatusRef.current === 'unknown';
    if (!hasOnlyLocalFiles && !isDriveSource && serverCurrentlyOffline) {
      const reachableNow = await checkServerReachable({ timeoutMs: 2000 }).catch(() => false);
      if (!restoreMountedRef.current || downloadActiveRef.current) return;
      if (reachableNow) {
        setServerStatus('connected');
      } else {
        showToast({ type: 'warning', message: 'Connect to a server before downloading files.' });
        return;
      }
    }
    downloadActiveRef.current = true;
    const total = pathsToDownload.length;
    const progressId = startDownloadProgress({
      total,
      fileName: total === 1 ? (pathsToDownload[0].split(/[/\\]/).pop() ?? pathsToDownload[0]) : 'Preparing…',
      message: total > 1 ? `Preparing ${total} items…` : 'Preparing download…',
    });
    activeProgressIdRef.current = progressId;
    setIsDownloading(true);

    let saved = 0;
    let savedToGalleryCount = 0;
    let skipped = 0;
    let failed = 0;

    const publishProgress = (
      current: number,
      fileName: string,
      bytesWritten: number,
      bytesTotal: number,
    ) => {
      if (!downloadActiveRef.current) return;
      updateDownloadProgress(progressId, {
        current,
        total,
        fileName,
        bytesWritten,
        bytesTotal,
      });
    };

    try {
      const { status } = await MediaLibrary.requestPermissionsAsync().catch(error => {
        if (!isPost) throw error;
        return { status: 'denied' as const };
      });
      if (!downloadActiveRef.current) return;
      const canSaveToGallery = status === 'granted';

      let completed = 0;

      for (const entry of entries) {
        if (!downloadActiveRef.current) return;

        const { path, file: fileInfo } = entry;
        const displayName = path.split(/[/\\]/).pop() ?? path;
        const knownSize = fileInfo?.size || 0;
        const safePath = sanitizeRelativePath(path);
        const isDriveFile = !isPost && (isSelectedSourceDrive || String(selectedSourceId || '').startsWith('local_drive_') || sharedSources.some(s => s.id === selectedSourceId && s.type === 'google_drive'));
        const downloadSourceId = isPost
          ? fileInfo?.source_id
          : (sourceMode === 'shared'
            ? (serverCurrentlyOffline && localDriveSourceId ? localDriveSourceId : selectedSourceId)
            : null);
        const relativePath = isDriveFile ? safePath.split('/').slice(1).join('/') : safePath;
        const postFolder = isPost ? `PostDownloads/${String(fileInfo?.share_id ?? completed).replace(/[^a-zA-Z0-9_-]/g, '_')}/` : '';
        const localPath = `${postFolder}${relativePath}`;
        const category = getFileCategory(path);
        const useGallery = canSaveToGallery && (isPost ? category === 'image' || category === 'video' : isMediaExtension(relativePath.split('.').pop()?.toLowerCase() ?? ''));
        publishProgress(completed, displayName, 0, knownSize);

        try {
          // If file has a local uri already (from P2P received post/reel)
          const localUri = (fileInfo as any)?.uri;
          if (localUri) {
            if (isPost ? useGallery : canSaveToGallery) {
              if (isPost && !localUri.startsWith('file://') && FileSystem.cacheDirectory) {
                const tmpUri = `${FileSystem.cacheDirectory}restore_local_${getCurrentTimestamp()}_${completed}_${displayName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
                try {
                  await FileSystem.copyAsync({ from: localUri, to: tmpUri });
                  await MediaLibrary.saveToLibraryAsync(tmpUri);
                } finally {
                  await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => undefined);
                }
              } else {
                await MediaLibrary.saveToLibraryAsync(localUri);
              }
              saved++;
              savedToGalleryCount++;
            } else if (FileSystem.documentDirectory) {
              const destUri = FileSystem.documentDirectory + localPath;
              const folderUri = destUri.substring(0, destUri.lastIndexOf('/'));
              const folderInfo = await FileSystem.getInfoAsync(folderUri);
              if (!folderInfo.exists) await FileSystem.makeDirectoryAsync(folderUri, { intermediates: true });
              await FileSystem.copyAsync({ from: localUri, to: destUri });
              saved++;
            } else if (isPost) {
              failed++;
            }
            completed++;
            publishProgress(completed, displayName, 0, 0);
            continue;
          }
          if (!FileSystem.cacheDirectory && (!isPost || useGallery)) {
            failed++;
            completed++;
            publishProgress(completed, displayName, 0, 0);
            continue;
          }

          const onFileProgress = (written: number, totalBytes: number) => {
            if (!downloadActiveRef.current) return;
            updateDownloadProgress(progressId, {
              current: completed,
              total,
              fileName: displayName,
              bytesWritten: written,
              bytesTotal: totalBytes > 0 ? totalBytes : knownSize,
            });
          };

          if (useGallery) {
            const safeTmpName = displayName.replace(/[^a-zA-Z0-9._-]/g, '_') || `file_${completed}`;
            const tmpUri = `${FileSystem.cacheDirectory}restore_tmp_${getCurrentTimestamp()}_${completed}_${safeTmpName}`;
            try {
              if (fileInfo?.share_id != null) {
                await downloadShareFile(fileInfo.share_id as any, tmpUri, onFileProgress);
              } else if (downloadSourceId) {
                await downloadSharedFile(downloadSourceId, path, tmpUri, onFileProgress);
              } else {
                await downloadFile(path, tmpUri, onFileProgress);
              }
            } catch (error) {
              if (isPost) await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => undefined);
              throw error;
            }
            if (!downloadActiveRef.current) {
              await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => undefined);
              return;
            }
            try {
              await MediaLibrary.saveToLibraryAsync(tmpUri);
              saved++;
              savedToGalleryCount++;
            } finally {
              await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => undefined);
            }
            completed++;
            publishProgress(completed, displayName, 0, 0);
            continue;
          }

          if (!FileSystem.documentDirectory) {
            failed++;
            completed++;
            publishProgress(completed, displayName, 0, 0);
            continue;
          }
          const destUri = FileSystem.documentDirectory + localPath;
          const folderUri = destUri.substring(0, destUri.lastIndexOf('/'));
          const folderInfo = await FileSystem.getInfoAsync(folderUri);
          if (!folderInfo.exists) await FileSystem.makeDirectoryAsync(folderUri, { intermediates: true });

          const existingInfo = await FileSystem.getInfoAsync(destUri);
          // expo-file-system types omit `.size` on the info object even though
          // it is present at runtime when `exists` is true — cast is required.
          if (existingInfo.exists && fileInfo?.size && (existingInfo as any).size === fileInfo.size) {
            skipped++;
            completed++;
            publishProgress(completed, displayName, 0, 0);
            continue;
          }

          if (fileInfo?.share_id != null) {
            await downloadShareFile(fileInfo.share_id as any, destUri, onFileProgress);
          } else if (downloadSourceId) {
            await downloadSharedFile(downloadSourceId, path, destUri, onFileProgress);
          } else {
            await downloadFile(path, destUri, onFileProgress);
          }
          if (!downloadActiveRef.current) return;
          saved++;
          completed++;
          publishProgress(completed, displayName, 0, 0);
        } catch (e) {
          console.warn(`Failed to restore ${path}:`, e);
          failed++;
          completed++;
          publishProgress(completed, displayName, 0, 0);
        }
      }

      if (!downloadActiveRef.current) return;

      const parts: string[] = [];
      if (saved > 0) {
        parts.push(
          total === 1
            ? (savedToGalleryCount > 0 ? 'Saved to your gallery' : 'Saved to device')
            : `${saved} saved`,
        );
      }
      if (skipped > 0) parts.push(`${skipped} already present`);
      if (failed > 0) parts.push(`${failed} failed`);
      if (saved > 0) hapticSuccess();
      else if (failed > 0) hapticError();
      finishDownloadProgress(progressId, {
        status: failed > 0 ? (saved > 0 ? 'warning' : 'error') : saved > 0 ? 'success' : 'info',
        message: parts.join(' · ') || 'Nothing was downloaded.',
      });
      if (clearSelection) {
        setSelectedPaths(new Set());
        setSelectionMode(false);
      }
    } catch (e) {
      if (!downloadActiveRef.current || !restoreMountedRef.current) return;
      console.warn('Restore download aborted:', e);
      hapticError();
      finishDownloadProgress(progressId, {
        status: 'error',
        message: sanitizeErrorMessage(e, 'Could not complete the download.'),
      });
    } finally {
      downloadActiveRef.current = false;
      activeProgressIdRef.current = null;
      if (restoreMountedRef.current) {
        setIsDownloading(false);
      }
    }
  }, [filesByPath, isFeedMode, sourceMode, selectedSourceId, sharedSources, isSelectedSourceDrive, localDriveSourceId, showToast]);

  const handleDownloadSingle = useCallback((file: RemoteFile) => {
    hapticLight();
    void handleDownloadFiles(new Set([file.path]), [file], {
      isPost: isFeedMode,
      clearSelection: false,
    });
  }, [handleDownloadFiles, isFeedMode]);

  const handleDownloadPost = useCallback((postItems: RemoteFile[]) => {
    void handleDownloadFiles(
      new Set(),
      postItems.map(file => ({
        ...file,
        uri: file.download_uri === undefined ? file.uri : file.download_uri,
      })),
      { isPost: true, clearSelection: false },
    );
  }, [handleDownloadFiles]);

  const handleDownload = useCallback(() => {
    hapticLight();
    void handleDownloadFiles(selectedPathsRef.current);
  }, [handleDownloadFiles]);

  const showManageFeedback = useCallback((message: string) => {
    if (manageFeedbackTimerRef.current) clearTimeout(manageFeedbackTimerRef.current);
    setManageFeedback(message);
    manageFeedbackTimerRef.current = setTimeout(() => {
      if (restoreMountedRef.current) setManageFeedback(null);
    }, 3200);
  }, []);

  const handleToggleMissingOnly = useCallback(async () => {
    if (!isPhoneBackupMode || isDownloading || isManagingFiles) return;
    hapticSelection();
    fetchingRef.current = false;
    libraryFetchGenRef.current += 1;
    expandingFoldersRef.current.clear();
    const next = !missingOnlyRef.current;
    missingOnlyRef.current = next;
    setMissingOnly(next);
    setManageMenuVisible(false);
    setGridPath([]);
    setExpandedKeys(new Set());
    setSelectedPaths(new Set());
    setSelectionMode(false);
    setSearchResults([]);
    await handleFetch({ quiet: false, missingOnly: next });
    if (searchQuery.trim()) {
      runSearch(searchQuery, next);
    }
  }, [isPhoneBackupMode, isDownloading, isManagingFiles, handleFetch, searchQuery, runSearch]);

  const executeManageSelectedFiles = useCallback(async (deleteDisk: boolean) => {
    if (!isPhoneBackupMode || isManagingFiles || selectedPaths.size === 0) return;
    const paths = Array.from(selectedPaths);
    const useMissingOnly = missingOnlyRef.current;
    setIsManagingFiles(true);
    try {
      const res = deleteDisk
        ? await deleteServerFiles(paths, { missingOnly: useMissingOnly })
        : await removeServerFiles(paths, { missingOnly: useMissingOnly });

      if (!restoreMountedRef.current) return;

      const failedDiskPaths: string[] = Array.isArray(res?.failed_disk_paths) ? res.failed_disk_paths : [];
      const removedDb = Number(res?.removed_from_db ?? 0);
      const deletedDiskCount = Number(res?.deleted_from_disk ?? 0);

      setSelectedPaths(new Set());
      setSelectionMode(false);
      setGridPath([]);
      {
        const removedSet = new Set(paths);
        const failedSet = new Set(failedDiskPaths);
        setTimelineFiles(prev => prev.filter(item => !removedSet.has(item.path) || failedSet.has(item.path)));
        invalidateTimelineCache(timelineKeyRef.current || null);
        timelineKeyRef.current = '';
      }

      if (searchQuery.trim()) {
        const removedSet = new Set(paths);
        const failedSet = new Set(failedDiskPaths);
        setSearchResults(prev => prev.filter(item => !removedSet.has(item.path) || failedSet.has(item.path)));
        try {
          const freshSearch = await searchFiles(searchQuery.trim(), { missingOnly: useMissingOnly });
          if (restoreMountedRef.current) setSearchResults(freshSearch);
        } catch {
          // Keep optimistically filtered results if immediate re-search fails
        }
      }

      fetchingRef.current = false;
      await handleFetch({ quiet: true, missingOnly: useMissingOnly });

      if (failedDiskPaths.length > 0) {
        hapticError();
        showToast({
          type: 'warning',
          message: `Removed ${removedDb}, deleted ${deletedDiskCount}, ${failedDiskPaths.length} failed.`,
        });
      } else {
        hapticSuccess();
        const affected = deleteDisk ? (deletedDiskCount || removedDb) : removedDb;
        showManageFeedback(
          deleteDisk
            ? `Deleted ${affected} ${affected === 1 ? 'file' : 'files'} from disk and list`
            : `Removed ${affected} ${affected === 1 ? 'file' : 'files'} from backup list`
        );
      }
    } catch (err: any) {
      if (!restoreMountedRef.current) return;
      hapticError();
      showToast({
        type: 'error',
        message: sanitizeErrorMessage(err, deleteDisk ? 'Could not delete selected files from disk.' : 'Could not remove selected files from the list.'),
      });
    } finally {
      if (restoreMountedRef.current) setIsManagingFiles(false);
    }
  }, [isPhoneBackupMode, isManagingFiles, selectedPaths, searchQuery, handleFetch, showManageFeedback, showToast]);

  const handleConfirmManageFiles = useCallback((deleteDisk: boolean) => {
    setManageMenuVisible(false);
    if (!isPhoneBackupMode || isManagingFiles || selectedPaths.size === 0) return;
    if (isOffline) {
      showToast({ type: 'warning', message: 'Connect to the backup server to manage files.' });
      return;
    }
    setManageConfirmDisk(deleteDisk);
  }, [isPhoneBackupMode, isManagingFiles, selectedPaths.size, isOffline, showToast]);

  const selectedVideoFiles = useMemo<RemoteFile[]>(() => {
    if (selectedPaths.size === 0) return [];
    const isVideo = (f: RemoteFile) => Boolean(f.is_video || getFileCategory(f.path) === 'video');
    const matched = previewableFiles.filter(f => selectedPaths.has(f.path) && isVideo(f));
    const matchedPaths = new Set(matched.map(f => f.path));
    const extra = files.filter(f => selectedPaths.has(f.path) && !matchedPaths.has(f.path) && isVideo(f));
    if (extra.length > 0) {
      extra.sort((a, b) => compareRemoteFiles(a, b, sortField, sortDir));
      return [...matched, ...extra];
    }
    return matched;
  }, [selectedPaths, previewableFiles, files, sortField, sortDir]);

  const handleOpenInReels = useCallback(async () => {
    if (selectedVideoFiles.length === 0) return;
    hapticSelection();

    const cfg = serverConfig || await getConfig().catch(() => null);
    const isShared = sourceMode === 'shared';
    const isAnyLocalDrive = isShared && selectedVideoFiles.some(file => {
      const sk = file.source_id ?? selectedSourceId ?? '';
      return sk.startsWith('local_drive_') || (isOffline && (sk.startsWith('drive_') || Boolean(localDriveSourceId)));
    });
    if (isAnyLocalDrive) {
      await getGoogleDriveApiKey().catch(() => '');
    }
    const reelsToPlay: ReelItem[] = selectedVideoFiles.map((file, idx) => {
      const rawSourceKey = isShared ? (file.source_id ?? selectedSourceId ?? '') : (cfg?.deviceId || '');
      const sourceEntry = isShared ? sharedSources.find(s => s.id === rawSourceKey) : null;
      const isDriveEntry = Boolean(
        isShared && (
          rawSourceKey.startsWith('local_drive_') ||
          rawSourceKey.startsWith('drive_') ||
          sourceEntry?.local ||
          sourceEntry?.drive_folder_id ||
          sourceEntry?.type === 'google_drive' ||
          sourceEntry?.type === 'drive'
        ),
      );
      const localKeyForFile = isDriveEntry
        ? (rawSourceKey.startsWith('local_drive_')
          ? rawSourceKey
          : sourceEntry?.drive_folder_id
            ? `local_drive_${sourceEntry.drive_folder_id}`
            : rawSourceKey.startsWith('drive_')
              ? `local_drive_${rawSourceKey.slice('drive_'.length)}`
              : (localDriveSourceId || rawSourceKey))
        : rawSourceKey;
      const useLocalDrive = isDriveEntry && (isOffline || rawSourceKey.startsWith('local_drive_'));
      const sourceKey = useLocalDrive ? localKeyForFile : rawSourceKey;
      let previewUri = file.uri
        ? file.uri
        : useLocalDrive
          ? buildVideoPreviewUrl(cfg, file.path, 'shared', localKeyForFile)
          : cfg
            ? buildVideoPreviewUrl(cfg, file.path, sourceMode, sourceKey)
            : '';
      let thumbUri = file.thumb_uri
        ? file.thumb_uri
        : file.uri
          ? file.uri
          : useLocalDrive
            ? buildThumbnailUrl(cfg, file.path, 'shared', localKeyForFile)
            : cfg
              ? buildThumbnailUrl(cfg, file.path, sourceMode, sourceKey)
              : '';
      let downloadUrl = file.uri
        ? file.uri
        : useLocalDrive
          ? buildPreviewUrl(cfg, file.path, 'shared', localKeyForFile)
          : cfg
            ? buildPreviewUrl(cfg, file.path, sourceMode, sourceKey)
            : '';

      if (file.kind === 'share' && file.share_id != null && cfg) {
        previewUri = file.uri || buildSharePreviewUrl(cfg, file.share_id);
        thumbUri = file.thumb_uri || file.uri || buildShareThumbnailUrl(cfg, file.share_id);
        downloadUrl = file.uri || buildShareDownloadUrl(cfg, file.share_id);
      }

      const filename = file.path.split(/[/\\]/).pop() ?? file.path;
      const authorName = isShared
        ? (sourceEntry?.label || sharedSources.find(s => s.id === rawSourceKey)?.label || 'Shared Folder')
        : (cfg?.deviceId ? 'My Backup' : 'Phone Backup');

      return {
        reel_id: `custom_selection_${sourceKey || sourceMode}_${file.path}_${idx}`,
        share_id: typeof file.share_id === 'number' ? file.share_id : (idx + 1),
        media_id: file.media_id ?? null,
        path: file.path,
        shared_by: authorName,
        shared_by_device_id: cfg?.deviceId || 'device',
        caption: file.caption || filename,
        created_at: file.modified_time || file.uploaded_time || Date.now(),
        reaction_counts: {},
        user_reactions: [],
        comment_count: 0,
        repost_count: 0,
        view_count: 0,
        duration: 0,
        size: file.size,
        is_own_post: true,
        is_saved: false,
        is_local_drive: useLocalDrive,
        uri: previewUri,
        thumb_uri: thumbUri,
        library_source: isShared ? 'reel_shared' : 'reel_backup',
        source_type: isShared ? 'shared' : 'phone',
        source_key: sourceKey,
        is_custom_selection: true,
        download_url: downloadUrl,
      } as ReelItem;
    });

    setCustomReelsSession({
      reels: reelsToPlay,
      sourceMode,
      selectedSourceId,
      timestamp: Date.now(),
    });

    router.push({
      pathname: '/reels',
      params: { custom: String(Date.now()) },
    });
  }, [selectedVideoFiles, sourceMode, selectedSourceId, serverConfig, sharedSources, isOffline, localDriveSourceId, router]);

  const handleOpenFeedItemsInReels = useCallback(async (postItems: RemoteFile[]) => {
    const videos = postItems.filter(file => Boolean(file.is_video || getFileCategory(file.path) === 'video'));
    if (!videos.length) return;
    hapticSelection();
    const cfg = serverConfig || await getConfig().catch(() => null);
    if (!cfg && videos.some(file => !file.uri)) {
      showToast({ type: 'warning', message: 'Connect to the server to play these shared videos.' });
      return;
    }
    const reels: ReelItem[] = videos.map((file, idx) => {
      const shareId = file.share_id;
      const filename = file.path.split(/[/\\]/).pop() || 'Shared video';
      return {
        reel_id: `feed_post_${file.group_id || file.share_id || 'video'}_${idx}`,
        share_id: typeof shareId === 'number' ? shareId : idx + 1,
        media_id: file.media_id ?? null,
        path: file.path,
        shared_by: file.shared_by || 'Shared post',
        shared_by_device_id: file.shared_by_device_id || 'device',
        caption: file.caption || file.group_caption || filename,
        created_at: file.created_at || file.uploaded_time || Date.now(),
        reaction_counts: {},
        user_reactions: [],
        comment_count: 0,
        repost_count: 0,
        view_count: 0,
        duration: 0,
        size: file.size,
        is_own_post: Boolean(file.is_own_post),
        is_saved: false,
        uri: file.uri || (cfg ? (shareId != null ? buildSharePreviewUrl(cfg, shareId) : buildVideoPreviewUrl(cfg, file.path, 'shared', file.source_id ?? selectedSourceId)) : ''),
        thumb_uri: file.thumb_uri || (cfg ? (shareId != null ? buildShareThumbnailUrl(cfg, shareId) : buildThumbnailUrl(cfg, file.path, 'shared', file.source_id ?? selectedSourceId)) : ''),
        library_source: 'reel_shared',
        source_type: 'shared',
        source_key: file.source_id ?? selectedSourceId ?? '',
        is_custom_selection: true,
        download_url: cfg && shareId != null ? buildShareDownloadUrl(cfg, shareId) : file.uri || '',
      } as ReelItem;
    });
    setCustomReelsSession({ reels, title: 'Post videos', sourceMode: 'phone', timestamp: Date.now() });
    router.push({ pathname: '/reels', params: { custom: String(Date.now()) } });
  }, [serverConfig, selectedSourceId, router, showToast]);


  const warmPreviewUrl = useMemo(() => {
    if (!warmPreviewFile || getFileCategory(warmPreviewFile.path) !== 'video') {
      return '';
    }
    if (!serverConfig && !(sourceMode === 'shared' && localDriveSourceId)) {
      return '';
    }
    if (warmPreviewFile.kind === 'share' && warmPreviewFile.share_id != null && serverConfig) {
      return buildSharePreviewUrl(serverConfig, warmPreviewFile.share_id);
    }
    if (warmPreviewFile.kind === 'shared') {
      return buildVideoPreviewUrl(serverConfig, warmPreviewFile.path, 'shared', warmPreviewFile.source_id ?? effectiveSharedSourceId);
    }
    return buildVideoPreviewUrl(serverConfig, warmPreviewFile.path, sourceMode, effectiveSharedSourceId);
  }, [warmPreviewFile, serverConfig, sourceMode, effectiveSharedSourceId, localDriveSourceId]);

  const fetchDisabled = isFetching || isDownloading || isManagingFiles || (isOffline && !localDriveSourceId) ||
    (sourceMode === 'shared' && !effectiveSharedSourceId);

  const treeTotalCount = useMemo(
    () => (tree?.children ?? []).reduce((sum, node) => sum + (node.fileCount || (node.isFolder ? 0 : 1)), 0),
    [tree],
  );
  const libraryDisplayTotal = Math.max(files.length, treeTotalCount);
  const hasLibraryEntries = files.length > 0 || Boolean(tree?.children.length);

  const timelineHasDriveFallback = Boolean(effectiveSharedSourceId && sourceMode === 'shared' && localDriveSourceId);

  const getTimelineThumbUrl = useCallback(
    (file: RemoteFile, cat: 'image' | 'video' | 'audio' | 'other') =>
      (cat === 'image' || cat === 'video') && (serverConfig || timelineHasDriveFallback)
        ? buildThumbnailUrl(
            serverConfig,
            file.path,
            sourceMode,
            sourceMode === 'shared' ? effectiveSharedSourceId : undefined,
            'grid',
          )
        : (file.uri || ''),
    [serverConfig, timelineHasDriveFallback, sourceMode, effectiveSharedSourceId],
  );

  const handleTimelineRefresh = useCallback(() => {
    void onRefreshLibrary();
    void loadTimelineFiles(true);
  }, [onRefreshLibrary, loadTimelineFiles]);

  const handleTimelinePressFile = useCallback(
    (file: RemoteFile, orderedFiles: RemoteFile[], flatIndex?: number) => {
      if (selectionMode) {
        setSelectedPaths(prev => {
          const next = new Set(prev);
          if (next.has(file.path)) next.delete(file.path);
          else next.add(file.path);
          if (next.size === 0) setSelectionMode(false);
          return next;
        });
      } else {
        const followTimeline = !isFiltering && timelinePresorted && timelineLoadedKey === expectedTimelineKey;
        setPreviewFollowsTimeline(followTimeline);
        handlePreview(file, orderedFiles, flatIndex);
      }
    },
    [selectionMode, isFiltering, timelinePresorted, timelineLoadedKey, expectedTimelineKey, handlePreview],
  );

  const handleTimelineLongPressFile = useCallback((file: RemoteFile) => {
    hapticLongPress();
    setSelectionMode(true);
    setSelectedPaths(prev => {
      const next = new Set(prev);
      next.add(file.path);
      return next;
    });
  }, []);

  const handleTimelineToggleMonthPaths = useCallback((paths: string[]) => {
    setSelectedPaths(prev => {
      const next = new Set(prev);
      const allSelected = paths.length > 0 && paths.every(p => next.has(p));
      if (allSelected) paths.forEach(p => next.delete(p));
      else paths.forEach(p => next.add(p));
      if (next.size === 0) setSelectionMode(false);
      return next;
    });
  }, []);

  const timelineDisplayFiles = useMemo(
    () =>
      isFiltering
        ? filteredFiles
        : timelineLoadedKey === expectedTimelineKey
          ? timelineFiles
          : timelineLoading
            ? []
            : files,
    [isFiltering, filteredFiles, timelineLoadedKey, expectedTimelineKey, timelineFiles, timelineLoading, files],
  );

  // Build LightboxMediaItem objects ONLY for a small sliding window around the
  // active index so tapping a photo in a 10k-20k timeline takes <1ms instead of
  // running 40,000 encodeURIComponent calls on the JS thread.
  const lightboxItems = useMemo<LightboxMediaItem[]>(() => {
    if (!previewFile) return [];
    const activeList = previewFollowsTimeline
      ? timelineFiles
      : feedPreviewItems && feedPreviewItems.length > 0
        ? feedPreviewItems
        : previewableFiles;
    const total = activeList.length;
    if (total === 0) return [];
    const safeIdx = Math.max(0, Math.min(previewIndex, total - 1));
    const winStart = Math.max(0, safeIdx - 6);
    const winEnd = Math.min(total - 1, safeIdx + 6);
    const canUseOfflineDrive = sourceMode === 'shared' && Boolean(localDriveSourceId) && isOffline;

    const out: LightboxMediaItem[] = new Array(total);
    for (let idx = 0; idx < total; idx++) {
      const f = activeList[idx];
      const key = f.share_id != null ? `share:${f.share_id}` : `${f.source_id ?? sourceMode}:${f.path}:${idx}`;
      if (idx < winStart || idx > winEnd) {
        out[idx] = { key, uri: '', thumbUri: '', raw: f };
        continue;
      }
      const cat = getFileCategory(f.path);
      const name = f.path.split(/[/\\]/).pop() ?? f.path;
      const isShare = f.kind === 'share' && f.share_id != null;
      const isShared = f.kind === 'shared';
      const fileSourceId = isShared ? (f.source_id ?? effectiveSharedSourceId) : effectiveSharedSourceId;
      const resolvedSourceMode = isShared ? 'shared' : sourceMode;
      const resolvedSourceId = isShared ? (canUseOfflineDrive ? localDriveSourceId : fileSourceId) : effectiveSharedSourceId;
      const ext = getExt(f.path);
      const isAnimatedOrVector = ext === 'gif' || ext === 'svg';
      const isDriveSource =
        resolvedSourceMode === 'shared'
        && (Boolean(localDriveSourceId)
          || String(resolvedSourceId || '').startsWith('drive_')
          || String(resolvedSourceId || '').startsWith('local_drive_'));
      const useFastImagePreview =
        cat === 'image'
        && !isAnimatedOrVector
        && !isShare
        && !isDriveSource
        && !(f as any).uri
        && Boolean(serverConfig);

      const uri = (f as any).uri
        ? (f as any).uri
        : (!serverConfig && !canUseOfflineDrive)
          ? ''
          : isShare
            ? (cat === 'video' ? buildSharePreviewUrl(serverConfig, f.share_id!) : buildShareDownloadUrl(serverConfig, f.share_id!))
            : cat === 'video'
              ? buildVideoPreviewUrl(serverConfig, f.path, resolvedSourceMode, resolvedSourceId)
              : useFastImagePreview
                ? buildThumbnailUrl(serverConfig, f.path, resolvedSourceMode, resolvedSourceId, 'feed')
                : buildPreviewUrl(serverConfig, f.path, resolvedSourceMode, resolvedSourceId);

      // Match the exact thumbnail URL already hot in expo-image's memory cache:
      // Timeline tiles cache 'grid' micro-thumbs; Grid/List tiles cache default 512px thumbs.
      const thumbVariant = (!isFeedMode && libraryViewMode === 'timeline') ? 'grid' : null;
      const thumbUri = (f as any).thumb_uri
        ? (f as any).thumb_uri
        : (!serverConfig && !canUseOfflineDrive)
          ? ''
          : isShare
            ? buildShareThumbnailUrl(serverConfig, f.share_id!, isFeedMode && cat === 'image' ? 'feed' : null)
            : buildThumbnailUrl(serverConfig, f.path, resolvedSourceMode, resolvedSourceId, thumbVariant);

      out[idx] = {
        key,
        uri,
        thumbUri,
        title: name,
        metaText: cat === 'video' || cat === 'audio' ? undefined : `${formatSize(f.size)} · ${formatDate(f.uploaded_time ?? f.modified_time)}`,
        isVideo: cat === 'video',
        isAudio: cat === 'audio',
        isUnsupported: cat === 'other',
        raw: f,
      };
    }
    return out;
  }, [
    previewFile,
    previewFollowsTimeline,
    timelineFiles,
    feedPreviewItems,
    previewableFiles,
    previewIndex,
    sourceMode,
    localDriveSourceId,
    isOffline,
    serverConfig,
    effectiveSharedSourceId,
    isFeedMode,
    libraryViewMode,
  ]);

  const timelinePaddingTop = containerPaddingTop + Spacing.two;
  const timelinePaddingBottom = BottomTabInset + insets.bottom + Spacing.six;

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <View style={[statusBarFillStyle, { backgroundColor: colors.bg }]} />

      {/* Page Header — always stays calm; download progress lives in the floating pill & notification bar */}
      <ReAnimated.View
          onLayout={onHeaderLayout}
          style={[
            styles.pageHeader,
            {
              paddingTop: Spacing.three,
              backgroundColor: colors.bg,
              borderBottomColor: colors.surfaceBorder,
            },
            headerAnimatedStyle,
          ]}
        >
          <View
            style={[
              styles.pageHeaderTopRow,
              isFeedMode && feedDeviceFilter && styles.pageHeaderTopRowStandalone,
            ]}
          >
          <View style={styles.pageHeaderTitleCol}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              {isFeedMode && feedDeviceFilter && (
                <TouchableOpacity onPress={closeDeviceFeed} hitSlop={10}>
                  <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} />
                </TouchableOpacity>
              )}
              <Text style={styles.pageTitle}>
                {variant === 'feed' ? (feedDeviceFilter ? feedDeviceFilter.name : 'Feed') : 'Library'}
              </Text>
              {!feedDeviceFilter && (
                <AnimatedPressable
                  onPress={() => router.push('/memories')}
                  style={styles.memoriesHeaderBtn}
                  scaleDown={0.88}
                  accessibilityLabel="Open Memories"
                >
                  <AppIcon androidName="auto_awesome" iosName="sparkles" color={colors.primary} size={18} />
                  {hasMemories && <View style={styles.memoriesBadgeDot} />}
                </AnimatedPressable>
              )}
            </View>
            <Text
              style={[styles.pageSubtitle, isPhoneBackupMode && missingOnly && { color: colors.warning }]}
              numberOfLines={1}
            >
              {isFeedMode
                ? feedDeviceFilter
                  ? `${baseFeedFiles.length} ${baseFeedFiles.length === 1 ? 'post' : 'posts'} shared by ${feedDeviceFilter.name}`
                  : isOffline
                    ? pairedPeers.length > 0
                      ? `P2P Wi-Fi Active • ${pairedPeers.length} peer${pairedPeers.length === 1 ? '' : 's'} paired`
                      : 'Standalone P2P Mode • Server offline'
                    : 'Connected to Desktop Server'
                : isPhoneBackupMode && missingOnly
                  ? isFiltering
                    ? `${filteredFiles.length.toLocaleString()} matching missing ${filteredFiles.length === 1 ? 'file' : 'files'}`
                    : libraryDisplayTotal > 0
                      ? `${libraryDisplayTotal.toLocaleString()} ${libraryDisplayTotal === 1 ? 'file' : 'files'} missing on disk`
                      : 'No missing files on server disk'
                  : hasLibraryEntries
                    ? isFiltering
                      ? `${filteredFiles.length.toLocaleString()} matching of ${libraryDisplayTotal.toLocaleString()} files`
                      : `${libraryDisplayTotal.toLocaleString()} files on server`
                    : 'Download files from server'}
            </Text>
          </View>
          <View style={styles.headerButtons}>
            {!feedDeviceFilter && <ActivityBellButton />}
            {isFeedMode && (
              <AnimatedPressable
                onPress={handleOpenDirectPost}
                style={[styles.actionBtn, (isOpeningFolder || (isOffline && pairedPeers.length === 0)) && styles.disabledBtn]}
                disabled={isOpeningFolder || (isOffline && pairedPeers.length === 0)}
                scaleDown={0.92}
                haptic
                accessibilityLabel="Add post from device files"
              >
                {isOpeningFolder ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <>
                    <AppIcon androidName="add" iosName="plus" color={(isOffline && pairedPeers.length === 0) ? colors.textMuted : colors.primary} size={17} fallback="+" />
                    <Text style={[styles.actionBtnText, { color: (isOffline && pairedPeers.length === 0) ? colors.textMuted : colors.primary }]}>Post</Text>
                  </>
                )}
              </AnimatedPressable>
            )}
            <AnimatedPressable
              onPress={() => {
                void handleFetch();
                if (!isFeedMode && libraryViewMode === 'timeline') {
                  void loadTimelineFiles(true);
                }
              }}
              style={[styles.actionBtn, fetchDisabled && styles.disabledBtn]}
              disabled={fetchDisabled}
              scaleDown={0.92}
              haptic
              accessibilityLabel="Fetch files from server"
            >
              {isFetching ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <>
                  <AppIcon androidName="sync" iosName="arrow.triangle.2.circlepath" color={fetchDisabled ? colors.textMuted : colors.primary} size={16} />
                  <Text style={[styles.actionBtnText, { color: fetchDisabled ? colors.textMuted : colors.primary }]}>Fetch</Text>
                </>
              )}
            </AnimatedPressable>
            {hasLibraryEntries && !isFeedMode && (
              <AnimatedPressable onPress={selectAll} style={[styles.actionBtn, (isOffline || isManagingFiles) && styles.disabledBtn]} disabled={isDownloading || isManagingFiles || isOffline} scaleDown={0.92} haptic>
                <AppIcon androidName="select_all" iosName="checkmark.circle" color={isOffline ? colors.textMuted : colors.primary} size={16} />
                <Text style={[styles.actionBtnText, { color: isOffline ? colors.textMuted : colors.primary }]}>
                  {isFiltering
                    ? (filteredFiles.length > 0 && filteredFiles.every(f => selectedPaths.has(f.path)) ? 'Deselect' : 'Select visible')
                    : (files.length > 0 && files.every(f => selectedPaths.has(f.path)) ? 'Deselect All' : 'Select All')}
                </Text>
              </AnimatedPressable>
            )}
          </View>
          </View>

          {variant !== 'feed' && (
            <SourceSelector
              mode={sourceMode}
              sharedSources={sharedSources}
              selectedSourceId={selectedSourceId}
              isLoadingSources={isLoadingSources}
              isOffline={isOffline}
              onModeChange={handleModeChange}
              onSourceSelect={handleSourceSelect}
              onAddDriveFolder={handleAddDriveFolder}
              onRemoveDriveFolder={handleRemoveDriveFolder}
              colors={colors}
              showModeSwitch
            />
          )}

          {!feedDeviceFilter && (
          <LibraryFilterBar
            query={searchQuery}
            onQueryChange={(q) => { setSearchQuery(q); runSearch(q); }}
            matchCount={filteredFiles.length}
            totalCount={libraryDisplayTotal}
            isFeed={isFeedMode}
            sortField={sortField}
            sortDir={sortDir}
            onSortChange={handleSortChange}
            showMissingFilter={isPhoneBackupMode}
            missingOnly={missingOnly}
            onToggleMissingOnly={() => { void handleToggleMissingOnly(); }}
            missingDisabled={isFetching || isDownloading || isManagingFiles || isOffline}
            colors={colors}
          />
          )}
          {!isFeedMode && Boolean(tree?.children.length) && (
            <View
              style={[
                styles.viewModeRow,
                libraryViewMode !== 'grid' && styles.viewModeRowEnd,
              ]}
            >
              {libraryViewMode === 'grid' && (
                <ScrollView
                  ref={breadcrumbScrollRef}
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={styles.breadcrumbScroll}
                  contentContainerStyle={styles.breadcrumbContent}
                  onContentSizeChange={() => {
                    breadcrumbScrollRef.current?.scrollToEnd({ animated: true });
                  }}
                >
                  {isFiltering ? (
                    <>
                      <TouchableOpacity
                        onPress={() => {
                          setSearchQuery('');
                          runSearch('');
                          setGridPath([]);
                          listRef.current?.scrollToOffset({ offset: 0, animated: false });
                        }}
                        style={styles.breadcrumbChip}
                        activeOpacity={0.7}
                        accessibilityRole="button"
                        accessibilityLabel="Clear search and return to library root"
                      >
                        <AppIcon androidName="folder_open" iosName="folder" color={colors.textSecondary} size={13} />
                        <Text style={[styles.breadcrumbText, { color: colors.textSecondary }]}>All</Text>
                      </TouchableOpacity>
                      <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.textMuted} size={13} />
                      <View style={[styles.breadcrumbChip, styles.breadcrumbChipActive, { backgroundColor: colors.primarySoft }]}>
                        <Text style={[styles.breadcrumbText, styles.breadcrumbTextActive, { color: colors.primary }]} numberOfLines={1}>
                          Search
                        </Text>
                      </View>
                    </>
                  ) : (
                    gridBreadcrumbs.map((crumb, index) => {
                      const isLast = index === gridBreadcrumbs.length - 1;
                      return (
                        <React.Fragment key={`${crumb.depth}:${crumb.key}`}>
                          {index > 0 && (
                            <AppIcon
                              androidName="chevron_right"
                              iosName="chevron.right"
                              color={colors.textMuted}
                              size={13}
                            />
                          )}
                          <TouchableOpacity
                            onPress={() => {
                              if (isLast) return;
                              setGridPath(prev => prev.slice(0, crumb.depth));
                              listRef.current?.scrollToOffset({ offset: 0, animated: false });
                            }}
                            disabled={isLast}
                            activeOpacity={0.7}
                            style={[
                              styles.breadcrumbChip,
                              isLast && [styles.breadcrumbChipActive, { backgroundColor: colors.primarySoft }],
                            ]}
                            accessibilityRole="button"
                            accessibilityState={{ selected: isLast }}
                            accessibilityLabel={crumb.depth === 0 ? 'Go to library root' : `Go to folder ${crumb.label}`}
                          >
                            {index === 0 && (
                              <AppIcon
                                androidName={isLast ? 'folder_open' : 'folder'}
                                iosName="folder"
                                color={isLast ? colors.primary : colors.textSecondary}
                                size={13}
                              />
                            )}
                            <Text
                              style={[
                                styles.breadcrumbText,
                                isLast
                                  ? [styles.breadcrumbTextActive, { color: colors.primary }]
                                  : { color: colors.textSecondary },
                              ]}
                              numberOfLines={1}
                            >
                              {crumb.label}
                            </Text>
                          </TouchableOpacity>
                        </React.Fragment>
                      );
                    })
                  )}
                </ScrollView>
              )}

              <View
                style={[
                  styles.viewModeTrack,
                  { backgroundColor: colors.surface, borderColor: colors.surfaceBorder },
                ]}
              >
                {(['list', 'grid', 'timeline'] as const).map(mode => {
                  const active = libraryViewMode === mode;
                  const label = mode === 'grid' ? 'Grid' : mode === 'timeline' ? 'Time' : 'List';
                  const androidIcon = mode === 'grid' ? 'grid_view' : mode === 'timeline' ? 'calendar_month' : 'view_list';
                  const iosIcon = mode === 'grid' ? 'square.grid.2x2' : mode === 'timeline' ? 'calendar' : 'list.bullet';
                  return (
                    <TouchableOpacity
                      key={mode}
                      onPress={() => handleLibraryViewMode(mode)}
                      style={[
                        styles.viewModeButton,
                        active && { backgroundColor: colors.primarySoft, borderColor: colors.primary },
                      ]}
                      activeOpacity={0.75}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={`${mode === 'grid' ? 'Grid' : mode === 'timeline' ? 'Timeline' : 'List'} view`}
                    >
                      <AppIcon
                        androidName={androidIcon}
                        iosName={iosIcon}
                        color={active ? colors.primary : colors.textMuted}
                        size={15}
                      />
                      <Text style={[styles.viewModeButtonText, { color: active ? colors.primary : colors.textSecondary }]}>
                        {label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}
          {/* Hint Bar */}
          {files.length > 0 && selectedPaths.size === 0 && !selectionMode && !isDownloading && !isFeedMode && (
            <View style={[styles.hintBar, { borderColor: colors.surfaceBorder }]}>
              <AppIcon androidName="touch_app" iosName="hand.tap" color={colors.textMuted} size={13} />
              <Text style={[styles.hintText, { color: colors.textMuted }]}>
                Tap to preview · long press to select
              </Text>
            </View>
          )}

          {/* Selection Info Bar */}
          {selectedPaths.size > 0 && !isDownloading && (
            <View style={[styles.selectionBar, { borderColor: colors.surfaceBorder }]}>
              {isManagingFiles ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <AppIcon androidName="check_circle" iosName="checkmark.circle" color={colors.primary} size={16} />
              )}
              <Text style={[styles.selectionBarText, { color: colors.primary }]} numberOfLines={1}>
                {isManagingFiles
                  ? 'Updating…'
                  : `${selectedPaths.size} ${selectedPaths.size === 1 ? 'file' : 'files'} selected`}
              </Text>
              {selectedVideoFiles.length > 0 && !isManagingFiles && !(isPhoneBackupMode && (missingOnly || Array.from(selectedPaths).every(p => Boolean(filesByPath.get(p)?.missing_on_disk)))) && (
                <TouchableOpacity
                  onPress={handleOpenInReels}
                  style={[styles.reelsSelBtn, { backgroundColor: colors.primarySoft }]}
                  activeOpacity={0.75}
                >
                  <AppIcon androidName="movie" iosName="play.rectangle" color={colors.primary} size={15} />
                  <Text style={[styles.reelsSelText, { color: colors.primary }]}>Reels</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                onPress={() => { setSelectedPaths(new Set()); setSelectionMode(false); setManageMenuVisible(false); }}
                disabled={isManagingFiles}
                style={[styles.clearSelBtn, isManagingFiles && styles.disabledBtn]}
              >
                <Text style={[styles.clearSelText, { color: colors.textSecondary }]}>Clear</Text>
              </TouchableOpacity>
              {isPhoneBackupMode && (
                <TouchableOpacity
                  onPress={() => {
                    hapticLight();
                    setManageMenuVisible(true);
                  }}
                  disabled={isOffline || isManagingFiles}
                  activeOpacity={0.75}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  style={[
                    styles.moreMenuBtn,
                    {
                      backgroundColor: manageMenuVisible ? colors.primarySoft : colors.surfaceElevated,
                      borderColor: manageMenuVisible ? colors.primary : colors.surfaceBorder,
                    },
                    (isOffline || isManagingFiles) && styles.disabledBtn,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Phone backup selection options"
                >
                  <AppIcon
                    androidName="more_vert"
                    iosName="ellipsis"
                    color={manageMenuVisible ? colors.primary : colors.text}
                    size={18}
                  />
                </TouchableOpacity>
              )}
            </View>
          )}
          {manageFeedback && (
            <View style={[styles.manageFeedbackBanner, { backgroundColor: colors.successSoft, borderColor: colors.surfaceBorder }]}>
              <AppIcon androidName="check_circle" iosName="checkmark.circle.fill" color={colors.success} size={15} />
              <Text style={[styles.manageFeedbackText, { color: colors.success }]} numberOfLines={1}>
                {manageFeedback}
              </Text>
            </View>
          )}
      </ReAnimated.View>

      <View style={scrollAreaStyle}>
      {/* File Tree, Timeline, or Shared Feed List */}
      {!isFeedMode && libraryViewMode === 'timeline' ? (
        <TimelineView<RemoteFile>
          files={timelineDisplayFiles}
          presorted={!isFiltering && timelinePresorted && timelineLoadedKey === expectedTimelineKey}
          monthCounts={!isFiltering && timelineLoadedKey === expectedTimelineKey ? timelineMonthCounts : undefined}
          loading={timelineLoading}
          loadingMore={!isFiltering && timelineLoadingMore}
          hasMore={!isFiltering && timelineHasMore}
          onLoadMore={loadMoreTimeline}
          onJumpToMonth={jumpToTimelineMonth}
          isJumped={!isFiltering && timelineJumped}
          resetScrollSignal={timelineResetSignal}
          onBackToLatest={handleBackToLatestTimeline}
          refreshing={refreshing}
          onRefresh={handleTimelineRefresh}
          paddingTop={timelinePaddingTop}
          paddingBottom={timelinePaddingBottom}
          getCategory={getFileCategory}
          getCategoryMeta={categoryMeta}
          getThumbUrl={getTimelineThumbUrl}
          selectedPaths={selectedPaths}
          selectionMode={selectionMode}
          onPressFile={handleTimelinePressFile}
          onWarmFile={handleWarmPreview}
          onLongPressFile={handleTimelineLongPressFile}
          onToggleMonthPaths={handleTimelineToggleMonthPaths}
          onScroll={onListScroll}
          onScrollEndDrag={onListScrollEndDrag}
          onMomentumScrollEnd={onListMomentumScrollEnd}
          colors={colors}
          emptyTitle={isFiltering ? 'No matching files' : 'No files yet'}
          emptySubtitle={isFiltering ? 'Try a different search query.' : 'Pull down to refresh your backup timeline.'}
        />
      ) : (
      <FlatList
        key={isFeedMode ? 'feed-list' : libraryViewMode === 'grid' ? 'library-grid' : 'library-list'}
        ref={listRef}
        style={{ flex: 1 }}
        data={isFeedMode ? (isFiltering ? filteredFiles : baseFeedFiles) : libraryViewMode === 'grid' ? (gridNodes as unknown as RemoteFile[]) : (listRows as unknown as RemoteFile[])}
        numColumns={!isFeedMode && libraryViewMode === 'grid' ? 3 : 1}
        columnWrapperStyle={!isFeedMode && libraryViewMode === 'grid' ? styles.gridRow : undefined}
        keyExtractor={(item: RemoteFile | FlatRow) =>
          isFeedMode
            ? ((item as RemoteFile).group_id != null
                ? `group:${(item as RemoteFile).group_id}`
                : (item as RemoteFile).share_id != null
                  ? `share:${(item as RemoteFile).share_id}`
                  : `shared:${(item as RemoteFile).source_id ?? ''}:${(item as RemoteFile).path}`)
            : libraryViewMode === 'grid'
              ? (item as unknown as TreeNode).key
              : (item as FlatRow).node.key
        }
        renderItem={({ item }: { item: RemoteFile | FlatRow }) =>
          isFeedMode ? (() => {
            const feedFile = item as RemoteFile;
            const postKey = feedFile.group_id != null
              ? `group:${feedFile.group_id}`
              : feedFile.share_id != null
                ? `share:${feedFile.share_id}`
                : `path:${feedFile.path}`;
            const isHighlighted = highlightedPostKey === postKey;
            return (
              <View
                style={
                  isHighlighted
                    ? {
                        borderRadius: Radius.lg,
                        borderWidth: 2,
                        borderColor: colors.primary,
                        backgroundColor: colors.primarySoft,
                      }
                    : undefined
                }
              >
                <FeedCard
                  item={feedFile}
                  serverConfig={serverConfig}
                  sourceId={selectedSourceId ?? ''}
                  getFileCategory={getFileCategory}
                  formatDate={formatDate}
                  onPreview={handlePreview}
                  onWarmPreview={handleWarmPreview}
                  onReact={handleToggleReaction}
                  onOpenComments={(target) => {
                    setCommentsHighlightId(null);
                    setCommentsItem(target);
                  }}
                  onShowReactors={setReactorsItem}
                  onManage={setManageGroupItem}
                  onHide={handleHidePost}
                  onOpenDeviceProfile={openDeviceFeed}
                  onOpenReels={handleOpenFeedItemsInReels}
                  onDownloadPost={handleDownloadPost}
                  colors={colors}
                />
              </View>
            );
          })() : libraryViewMode === 'grid' ? (() => {
            const node = item as unknown as TreeNode;
            const selState: 'none' | 'partial' | 'all' = node.isFolder
              ? getFolderSelectionState(node, selectedPaths)
              : (selectedPaths.has(node.key) ? 'all' : 'none');
            const isSelected = selState === 'all';
            const isPartial = selState === 'partial';
            const isLoadingSelection = loadingNodeKeys.has(node.key);
            const category = node.isFolder ? 'other' : getFileCategory(node.name);
            const meta = categoryMeta(category);
            const file = node.file;
            const isMissingOnDisk = Boolean(file?.missing_on_disk);
            const thumbUrl = !isMissingOnDisk && file && (category === 'image' || category === 'video') && (serverConfig || Boolean(effectiveSharedSourceId && sourceMode === 'shared' && localDriveSourceId))
              ? buildThumbnailUrl(serverConfig, file.path, sourceMode, sourceMode === 'shared' ? effectiveSharedSourceId : undefined)
              : (isMissingOnDisk ? '' : (file?.uri || ''));
            const press = () => {
              if (selectionMode) {
                void handleToggleNode(node);
              } else if (node.isFolder) {
                void handleGridOpenFolder(node);
              } else if (file) {
                handlePreview(file);
              }
            };
            return (
              <GridTile
                name={node.name}
                isFolder={node.isFolder}
                fileCount={node.fileCount}
                showFolderCount={isPhoneBackupMode}
                fileSizeText={formatSize(file?.size || 0)}
                category={category}
                categoryIcon={meta.icon}
                categoryIosIcon={meta.iosIcon}
                isMissingOnDisk={isMissingOnDisk}
                thumbUrl={thumbUrl}
                selectionMode={selectionMode}
                isSelected={isSelected}
                isPartial={isPartial}
                isLoadingSelection={isLoadingSelection}
                onPress={press}
                onPressIn={() => file && handleWarmPreview(file)}
                onLongPress={() => selectionMode ? void handleToggleNode(node) : void handleEnterSelectionMode(node)}
                styles={styles}
                colors={colors}
              />
            );
          })() : (
            <TreeNodeRow
              node={(item as FlatRow).node}
              depth={(item as FlatRow).depth}
              isExpanded={expandedKeys.has((item as FlatRow).node.key)}
              selectedPaths={selectedPaths}
              selectionMode={selectionMode}
              isLoadingSelection={loadingNodeKeys.has((item as FlatRow).node.key)}
              folderSelectionState={getFolderSelectionState}
              getCategoryMeta={(name) => categoryMeta(getFileCategory(name))}
              formatSize={formatSize}
              formatDate={formatDate}
              onToggleNode={handleToggleNode}
              onEnterSelectionMode={handleEnterSelectionMode}
              onToggleExpand={handleToggleExpand}
              onPreview={handlePreview}
              onWarmPreview={handleWarmPreview}
              styles={styles}
              colors={colors}
            />
          )
        }
        contentContainerStyle={[
          styles.listContent,
          {
            paddingTop: containerPaddingTop + Spacing.two,
            paddingBottom: BottomTabInset + insets.bottom + Spacing.six,
          },
          isFeedMode && { paddingHorizontal: 0 },
          !isFeedMode && libraryViewMode === 'grid' && styles.gridListContent,
        ]}
        showsVerticalScrollIndicator={false}
        onScroll={(e) => {
          onListScroll(e);
          if (isFeedMode) {
            const y = e?.nativeEvent?.contentOffset?.y ?? 0;
            scrollYRef.current = y;
            if (y < 120 && newPostsPending) {
              setNewPostsPending(false);
              scrollYRef.current = 0;
              void handleFetch({ quiet: true, ignoreOffline: true, preserveSelection: true, mergeTopOnly: true });
            }
          }
        }}
        onScrollEndDrag={onListScrollEndDrag}
        onMomentumScrollEnd={onListMomentumScrollEnd}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets={true}
        extraData={isFeedMode ? undefined : [selectedPaths, selectionMode, expandedKeys, loadingNodeKeys, missingOnly]}
        refreshControl={
          isDownloading ? undefined : (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefreshLibrary}
              tintColor={colors.primary}
              colors={[colors.primary]}
              progressViewOffset={containerPaddingTop}
            />
          )
        }
        removeClippedSubviews={false}
        onScrollToIndexFailed={isFeedMode ? (info) => {
          listRef.current?.scrollToOffset({
            offset: Math.max(0, info.averageItemLength * info.index),
            animated: true,
          });
          if (scrollRetryTimerRef.current) clearTimeout(scrollRetryTimerRef.current);
          scrollRetryTimerRef.current = setTimeout(() => {
            try {
              listRef.current?.scrollToIndex({ index: info.index, animated: true, viewPosition: 0.1 });
            } catch {}
          }, 160);
        } : undefined}
        onEndReached={isFeedMode && feedHasMore ? () => { void handleLoadMoreFeed(); } : undefined}
        onEndReachedThreshold={isFeedMode ? 0.6 : 0.45}
        initialNumToRender={isFeedMode ? 3 : 24}
        maxToRenderPerBatch={isFeedMode ? 3 : 24}
        updateCellsBatchingPeriod={50}
        windowSize={isFeedMode ? 5 : 9}
        ListHeaderComponent={
          isFeedMode && !feedDeviceFilter && !isFiltering ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{
                paddingHorizontal: Spacing.four,
                paddingBottom: Spacing.three,
                gap: Spacing.two,
              }}
            >
              {[
                {
                  key: 'memories',
                  label: hasMemories ? 'On This Day' : 'Memories',
                  icon: 'auto_awesome',
                  ios: 'sparkles',
                  tint: colors.accentPurple,
                  route: '/memories',
                  highlight: hasMemories,
                },
                { key: 'places', label: 'Places', icon: 'place', ios: 'mappin.and.ellipse', tint: colors.accentEmerald, route: '/places', highlight: false },
                { key: 'quiz', label: 'Quiz', icon: 'psychology', ios: 'brain', tint: colors.primary, route: '/quiz', highlight: false },
                { key: 'roulette', label: 'Roulette', icon: 'casino', ios: 'die.face.5.fill', tint: colors.accentAmber, route: '/roulette', highlight: false },
                { key: 'wrapped', label: 'Wrapped', icon: 'insights', ios: 'chart.bar.fill', tint: colors.accentPink, route: '/wrapped', highlight: false },
              ].map((chip) => (
                <TouchableOpacity
                  key={chip.key}
                  onPress={() => {
                    hapticLight();
                    router.push(chip.route as any);
                  }}
                  activeOpacity={0.78}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    paddingHorizontal: Spacing.three,
                    paddingVertical: 8,
                    borderRadius: Radius.full,
                    backgroundColor: chip.highlight ? `${chip.tint}22` : colors.surface,
                    borderWidth: 1,
                    borderColor: chip.highlight ? chip.tint : colors.surfaceBorder,
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Open ${chip.label}`}
                >
                  <AppIcon androidName={chip.icon} iosName={chip.ios} color={chip.tint} size={15} />
                  <Text
                    style={{
                      fontSize: TextScale.xs,
                      fontWeight: '700',
                      color: chip.highlight ? chip.tint : colors.text,
                    }}
                  >
                    {chip.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          ) : null
        }
        ListFooterComponent={
          isFeedMode && files.length > 0 ? (
            <View style={{ paddingVertical: Spacing.four, alignItems: 'center', justifyContent: 'center' }}>
              {feedLoadingMore ? (
                <ActivityIndicator color={colors.primary} size="small" />
              ) : feedHasMore ? (
                <TouchableOpacity
                  onPress={handleLoadMoreFeed}
                  style={{
                    paddingHorizontal: Spacing.four,
                    paddingVertical: Spacing.two + 2,
                    borderRadius: Radius.full,
                    borderWidth: 1,
                    borderColor: colors.primary,
                    backgroundColor: colors.primarySoft,
                  }}
                  activeOpacity={0.8}
                >
                  <Text style={{ color: colors.primary, fontSize: TextScale.sm, fontWeight: '700' }}>
                    Load more posts
                  </Text>
                </TouchableOpacity>
              ) : (
                <Text style={{ color: colors.textMuted, fontSize: TextScale.xs }}>
                  {"You're all caught up"}
                </Text>
              )}
            </View>
          ) : null
        }
        ListEmptyComponent={
          isFeedMode && (isFetching || !sortLoaded) && files.length === 0 && serverStatus !== 'disconnected' ? (
            <View accessibilityLabel="Loading feed" style={{ paddingHorizontal: Spacing.four, paddingTop: Spacing.three }}>
              {[0, 1, 2].map((item) => (
                <FeedSkeletonCard key={item} />
              ))}
            </View>
          ) : !isFeedMode && isFetching && files.length === 0 && serverStatus !== 'disconnected' ? (
            <View accessibilityLabel="Loading library" style={{ paddingHorizontal: Spacing.four, paddingTop: Spacing.three, gap: Spacing.three }}>
              {[0, 1, 2, 3, 4].map((idx) => (
                <View key={idx} style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.three }}>
                  <Skeleton width={48} height={48} borderRadius={Radius.md} />
                  <View style={{ flex: 1, gap: Spacing.one + 2 }}>
                    <Skeleton width="72%" height={14} borderRadius={Radius.sm} />
                    <Skeleton width="44%" height={11} borderRadius={Radius.sm} />
                  </View>
                </View>
              ))}
            </View>
          ) : (!isFetching || (isFeedMode && serverStatus === 'disconnected')) && !(isFiltering && isSearching) ? (
            <View style={styles.emptyContainer}>
              <View style={[styles.emptyIconWrap, { backgroundColor: (!isFeedMode && isPhoneBackupMode && missingOnly && !isFiltering) ? colors.successSoft : colors.primarySoft }]}>
                <AppIcon
                  androidName={isFiltering ? 'search' : isFeedMode ? 'dynamic_feed' : (isPhoneBackupMode && missingOnly) ? 'check_circle' : 'cloud_download'}
                  iosName={isFiltering ? 'magnifyingglass' : isFeedMode ? 'rectangle.stack' : (isPhoneBackupMode && missingOnly) ? 'checkmark.circle.fill' : 'icloud.and.arrow.down'}
                  color={(!isFeedMode && isPhoneBackupMode && missingOnly && !isFiltering) ? colors.success : colors.primary}
                  size={36}
                  fallback={isFiltering ? '?' : '⬇️'}
                />
              </View>
              <Text style={styles.emptyTitle}>
                {feedDeviceFilter
                  ? 'No posts yet'
                  : isFiltering
                    ? isFeedMode ? 'No matching posts' : (isPhoneBackupMode && missingOnly ? 'No matching missing files' : 'No matching files')
                    : isFeedMode
                      ? 'Your feed is empty'
                      : (isPhoneBackupMode && missingOnly)
                        ? 'All backed-up files are on disk'
                        : 'No files fetched'}
              </Text>
              <Text style={styles.emptySubtitle}>
                {feedDeviceFilter
                  ? `${feedDeviceFilter.name} hasn't shared anything with you yet.`
                  : isFiltering
                    ? 'Try a different search term.'
                    : isFeedMode
                      ? 'Shared photos and videos from connected devices will appear here.'
                      : (isPhoneBackupMode && missingOnly)
                        ? 'Every file in the Phone backup database is currently present on the server disk.'
                        : sourceMode === 'shared' && !selectedSourceId
                          ? 'Select a shared folder above, then tap Fetch.'
                          : 'Tap Fetch to see files available on the server.'}
              </Text>
              {!isFeedMode && isPhoneBackupMode && missingOnly && !isFiltering && (
                <TouchableOpacity
                  style={[styles.emptyCtaBtn, { backgroundColor: colors.primary }]}
                  onPress={() => { void handleToggleMissingOnly(); }}
                  activeOpacity={0.85}
                >
                  <AppIcon androidName="folder_open" iosName="folder" color={Colors.onMedia} size={16} />
                  <Text style={styles.emptyCtaBtnText}>Show all files</Text>
                </TouchableOpacity>
              )}
              {isFeedMode && !isFiltering && !feedDeviceFilter && (
                <TouchableOpacity
                  style={[styles.emptyCtaBtn, { backgroundColor: colors.primary }]}
                  onPress={() => { void handleOpenDirectPost(); }}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel="Create a new post from device files"
                >
                  <AppIcon androidName="post_add" iosName="square.and.arrow.up.on.square" color={Colors.onMedia} size={16} />
                  <Text style={styles.emptyCtaBtnText}>Share something</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : null
        }
      />
      )}
      </View>

      {/* Bottom Action Bar (Share & Download, or Remove & Delete when selected items are missing on disk) */}
      {selectedPaths.size > 0 && !isDownloading && !isManagingFiles && (() => {
        const hasOnlyLocalFiles = Array.from(selectedPaths).every(p => {
          const f = filesByPath.get(p);
          return Boolean((f as any)?.uri);
        });
        const allSelectedMissing = isPhoneBackupMode && (
          missingOnly ||
          Array.from(selectedPaths).every(p => Boolean(filesByPath.get(p)?.missing_on_disk))
        );
        const isDownloadDisabled = isOffline && !hasOnlyLocalFiles && !localDriveSourceId;
        const isShareDisabled = isOffline;

        const onSharePress = () => {
          hapticLight();
          if (selectedPaths.size > MAX_SHARE_POST_FILES) {
            showToast({ type: 'warning', message: `You can share up to ${MAX_SHARE_POST_FILES} files in a single post.` });
            return;
          }
          setShareModalVisible(true);
        };

        return (
          <SelectionBar
            allSelectedMissing={allSelectedMissing}
            isOffline={isOffline}
            isShareDisabled={isShareDisabled}
            isDownloadDisabled={isDownloadDisabled}
            onRemoveMissing={() => { hapticLight(); handleConfirmManageFiles(false); }}
            onDeleteMissing={() => { hapticLight(); handleConfirmManageFiles(true); }}
            onShare={onSharePress}
            onDownload={handleDownload}
            styles={styles}
            colors={colors}
          />
        );
      })()}

      {/* Preview Modal — Zero-Blink Gesture-First Lightbox (no arrows, no zoom buttons) */}
      {!previewFile && <VideoPreviewPreloader uri={warmPreviewUrl} />}
      {previewFile && lightboxItems.length > 0 && (
          <MediaLightbox
            visible
            items={lightboxItems}
            initialIndex={Math.max(0, previewIndex)}
            onClose={closePreview}
            onIndexChange={handlePreviewNavigate}
            onDownload={(item) => handleDownloadSingle(item.raw as RemoteFile)}
            onShare={!isFeedMode ? (item) => handleShareFromPreview(item.raw as RemoteFile) : undefined}
            detailsSourceLabel={
              sourceMode === 'shared'
                ? 'Shared folder'
                : isFeedMode
                  ? 'Shared post'
                  : 'Hash unavailable'
            }
            loadDetails={async (item) => {
              const targetFile = item.raw as RemoteFile;
              if (!targetFile?.path || targetFile.kind === 'share' || targetFile.is_p2p || (sourceMode === 'shared' && localDriveSourceId)) {
                return null;
              }
              const targetSourceId =
                targetFile.kind === 'shared'
                  ? (targetFile.source_id ?? effectiveSharedSourceId)
                  : sourceMode === 'shared'
                    ? effectiveSharedSourceId
                    : 'phone';
              return await getFileMetadata({
                path: targetFile.path,
                deviceId: serverConfig?.deviceId || null,
                sourceId: targetSourceId || 'phone',
              });
            }}
            renderCustomMedia={(item, isActive) => {
              const targetFile = item.raw as RemoteFile;
              const targetName = item.title || targetFile.path;
              const isShare = targetFile.kind === 'share' && targetFile.share_id != null;
              const isShared = targetFile.kind === 'shared';
              const canUseOfflineDrive = sourceMode === 'shared' && Boolean(localDriveSourceId) && isOffline;
              const targetSourceId = isShared ? (targetFile.source_id ?? effectiveSharedSourceId) : effectiveSharedSourceId;
              const originalUri = (targetFile as any).uri
                ? (targetFile as any).uri
                : (!serverConfig && !canUseOfflineDrive)
                  ? ''
                  : isShare
                    ? buildShareDownloadUrl(serverConfig, targetFile.share_id!)
                    : isShared
                      ? buildPreviewUrl(serverConfig, targetFile.path, 'shared', canUseOfflineDrive ? localDriveSourceId : targetSourceId)
                      : buildPreviewUrl(serverConfig, targetFile.path, sourceMode, effectiveSharedSourceId);

              if (item.isVideo) {
                return (
                  <VideoPreviewPlayer
                    previewUri={item.uri}
                    originalUri={originalUri}
                    fileSize={targetFile.size}
                    isActive={isActive}
                  />
                );
              }
              if (item.isAudio) {
                return (
                  <AudioPlayer
                    uri={originalUri}
                    colors={colors}
                    fileName={targetName}
                    isActive={isActive}
                  />
                );
              }
              const targetCat = categoryMeta(getFileCategory(targetFile.path));
              return (
                <View style={pvStyles.metaCard}>
                  <View style={[pvStyles.metaIconWrap, { backgroundColor: colors.primarySoft }]}>
                    <AppIcon androidName={targetCat.icon} iosName={targetCat.iosIcon} color={colors.primary} size={48} />
                  </View>
                  <Text style={[pvStyles.metaFileName, { color: colors.text }]}>{targetName}</Text>
                  <View style={[pvStyles.metaTable, { borderColor: colors.surfaceBorder }]}>
                    <MetaRow label="Size" value={formatSize(targetFile.size)} colors={colors} />
                    <MetaRow label="Uploaded" value={formatDate(targetFile.uploaded_time ?? targetFile.modified_time)} colors={colors} />
                    <MetaRow label="Modified" value={formatDate(targetFile.modified_time)} colors={colors} />
                    <MetaRow label="Type" value={getExt(targetName).toUpperCase() || '—'} colors={colors} last />
                  </View>
                  <Text style={[pvStyles.metaNote, { color: colors.textMuted }]}>
                    This file type cannot be previewed. Download it to open on your device.
                  </Text>
                </View>
              );
            }}
          />
      )}

      {/* Share selected files to other devices (Library selection mode) */}
      <ShareModal
        visible={shareModalVisible}
        count={singleShareFile ? 1 : selectedPaths.size}
        colors={colors}
        excludeDeviceIds={serverConfig?.deviceId ? [serverConfig.deviceId] : []}
        onClose={() => { setShareModalVisible(false); setSingleShareFile(null); }}
        onSubmit={handleShareSubmit}
      />

      {/* Manage Post Sheet (owner manage/delete/recipients/caption/files) */}
      <ManageShareSheet
        visible={manageGroupItem !== null}
        item={manageGroupItem}
        serverConfig={serverConfig}
        colors={colors}
        getFileCategory={getFileCategory}
        formatSize={formatSize}
        onClose={() => setManageGroupItem(null)}
        onDeleted={() => {
          const targetId = manageGroupItem?.group_id || (manageGroupItem as any)?.id || manageGroupItem?.share_id;
          if (targetId != null) {
            setFiles(prev => prev.filter(f => f.group_id !== targetId && (f as any).id !== targetId && f.share_id !== targetId));
            feedOffsetRef.current = Math.max(0, feedOffsetRef.current - 1);
            setFeedOffset(feedOffsetRef.current);
          }
          setManageGroupItem(null);
        }}
        onUpdated={({ caption, removedShareId }) => {
          if (!manageGroupItem) return;
          const updateItem = (f: RemoteFile): RemoteFile | null => {
            const targetId = manageGroupItem.group_id || (manageGroupItem as any).id;
            const matches = targetId
              ? (f.group_id === targetId || (f as any).id === targetId)
              : f.share_id != null && f.share_id === manageGroupItem.share_id;
            if (!matches) return f;
            const updated = { ...f };
            if (caption !== undefined) {
              updated.group_caption = caption;
              updated.caption = caption;
            }
            if (removedShareId !== undefined && updated.group_items) {
              updated.group_items = updated.group_items.filter(gi => gi.share_id !== removedShareId);
              if (updated.group_items.length === 0) return null;
              const first = updated.group_items[0];
              updated.path = first.path;
              updated.share_id = first.share_id;
              updated.media_id = first.media_id ?? updated.media_id;
              updated.is_video = first.is_video;
              updated.uri = first.uri ?? null;
              updated.thumb_uri = first.thumb_uri ?? first.uri ?? null;
              updated.size = updated.group_items.reduce((acc, it) => acc + (it.size || 0), 0);
              updated.modified_time = first.modified_time;
            }
            return updated;
          };
          const currentFiles = filesRef.current;
          const nextFiles = currentFiles.map(updateItem).filter((f): f is RemoteFile => f != null);
          setFiles(prev => prev.map(updateItem).filter((f): f is RemoteFile => f != null));
          if (nextFiles.length < currentFiles.length) {
            feedOffsetRef.current = Math.max(0, feedOffsetRef.current - (currentFiles.length - nextFiles.length));
            setFeedOffset(feedOffsetRef.current);
          }
          setManageGroupItem(prev => {
            if (!prev) return prev;
            const next = updateItem(prev);
            return next ?? null;
          });
        }}
      />

      {/* Comments on a feed item (shared CommentsSheet) */}
      <CommentsSheet
        visible={commentsItem !== null}
        mediaId={
          commentsItem?.media_id ??
          (String((commentsItem as any)?.group_id || '').startsWith('p2p_') ? (commentsItem as any)?.group_id : undefined) ??
          (commentsItem as any)?.share_id ??
          (commentsItem as any)?.group_id
        }
        scope="post"
        isOwner={Boolean(
          commentsItem?.is_own_post ||
          (serverConfig?.deviceId && commentsItem?.shared_by_device_id === serverConfig.deviceId),
        )}
        highlightCommentId={commentsHighlightId}
        onClose={() => {
          setCommentsItem(null);
          setCommentsHighlightId(null);
        }}
        onCountChange={(_count, delta) => {
          const mid =
            commentsItem?.media_id ??
            (String((commentsItem as any)?.group_id || '').startsWith('p2p_') ? (commentsItem as any)?.group_id : undefined) ??
            (commentsItem as any)?.share_id ??
            (commentsItem as any)?.group_id;
          if (mid != null) handleCommentCountChange(mid, delta);
        }}
      />

      {/* Direct Post from Device File Manager (Feed-only) */}
      <DirectPostModal
        visible={directPostVisible}
        files={directPostFiles}
        colors={colors}
        onClose={() => setDirectPostVisible(false)}
        onAddFiles={handleAddDirectPostFiles}
        onSubmit={handleDirectPostSubmit}
      />

      {/* Phone Backup Selection Actions Sheet */}
      <AppBottomSheet
        visible={manageMenuVisible && isPhoneBackupMode && selectedPaths.size > 0}
        onClose={() => setManageMenuVisible(false)}
        title={`Manage ${selectedPaths.size} ${selectedPaths.size === 1 ? 'file' : 'files'}`}
        maxHeightRatio={0.48}
      >
        <View style={{ paddingHorizontal: Spacing.three, paddingBottom: Spacing.three }}>
          <TouchableOpacity
            onPress={() => handleConfirmManageFiles(false)}
            activeOpacity={0.75}
            style={styles.manageMenuItem}
            accessibilityRole="menuitem"
            accessibilityLabel="Remove selected files from backup list"
          >
            <View style={[styles.manageMenuIconWrap, { backgroundColor: colors.warningSoft }]}>
              <AppIcon androidName="delete_sweep" iosName="minus.circle" color={colors.warning} size={20} />
            </View>
            <View style={styles.manageMenuTextWrap}>
              <Text style={[styles.manageMenuTitle, { color: colors.text }]}>Remove</Text>
              <Text style={[styles.manageMenuDesc, { color: colors.textSecondary }]}>
                Remove from backup list (DB only). Keeps files on server disk; re-upload brings them back.
              </Text>
            </View>
          </TouchableOpacity>

          <View style={[styles.manageMenuDivider, { backgroundColor: colors.surfaceBorder }]} />

          <TouchableOpacity
            onPress={() => handleConfirmManageFiles(true)}
            activeOpacity={0.75}
            style={styles.manageMenuItem}
            accessibilityRole="menuitem"
            accessibilityLabel="Delete selected files from disk and backup list"
          >
            <View style={[styles.manageMenuIconWrap, { backgroundColor: colors.errorSoft }]}>
              <AppIcon androidName="delete_forever" iosName="trash.fill" color={colors.error} size={20} />
            </View>
            <View style={styles.manageMenuTextWrap}>
              <Text style={[styles.manageMenuTitle, { color: colors.error }]}>Delete from disk</Text>
              <Text style={[styles.manageMenuDesc, { color: colors.textSecondary }]}>
                Permanently delete from both server disk and backup list.
              </Text>
            </View>
          </TouchableOpacity>
        </View>
      </AppBottomSheet>

      {/* Floating "New posts" pill when live shares arrive while scrolled down */}
      {isFeedMode && newPostsPending && (
        <TouchableOpacity
          activeOpacity={0.88}
          onPress={() => {
            hapticLight();
            setNewPostsPending(false);
            scrollYRef.current = 0;
            expandHeader(0);
            listRef.current?.scrollToOffset({ offset: 0, animated: true });
            void handleFetch({ quiet: true, ignoreOffline: true, preserveSelection: true, force: true, mergeTopOnly: true });
          }}
          style={{
            position: 'absolute',
            top: Math.max(insets.top, 12) + 84,
            alignSelf: 'center',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: Spacing.four,
            paddingVertical: 9,
            borderRadius: Radius.full,
            backgroundColor: colors.primary,
            ...Shadows.soft,
            zIndex: 35,
          }}
          accessibilityRole="button"
          accessibilityLabel="New posts available. Tap to scroll to top."
        >
          <AppIcon androidName="arrow_upward" iosName="arrow.up" color={colors.white} size={15} />
          <Text style={{ color: colors.white, fontSize: TextScale.xs, fontWeight: '800' }}>
            New posts
          </Text>
        </TouchableOpacity>
      )}

      {/* Reactors list on a feed item */}
      <ReactorsListSheet
        visible={reactorsItem !== null}
        mediaId={
          reactorsItem?.media_id ??
          (String((reactorsItem as any)?.group_id || '').startsWith('p2p_') ? (reactorsItem as any)?.group_id : undefined) ??
          (reactorsItem as any)?.share_id ??
          (reactorsItem as any)?.group_id
        }
        colors={colors}
        onClose={() => setReactorsItem(null)}
      />

      <ConfirmDialog
        visible={hidePostTarget !== null}
        title="Hide post?"
        message="This post will be removed from your feed."
        confirmLabel="Hide"
        tone="danger"
        icon="visibility_off"
        iosIcon="eye.slash.fill"
        onCancel={() => setHidePostTarget(null)}
        onConfirm={() => { void executeHidePost(); }}
      />

      <ConfirmDialog
        visible={driveRemoveTarget !== null}
        title="Remove Google Drive folder?"
        message={`"${driveRemoveTarget?.label ?? ''}" will be removed from this phone. Files in Google Drive will not be deleted.`}
        confirmLabel="Remove"
        tone="danger"
        icon="folder_delete"
        iosIcon="folder.badge.minus"
        onCancel={() => setDriveRemoveTarget(null)}
        onConfirm={() => {
          const target = driveRemoveTarget;
          setDriveRemoveTarget(null);
          if (target) executeRemoveDriveFolder(target);
        }}
      />

      <ConfirmDialog
        visible={manageConfirmDisk !== null}
        title={manageConfirmDisk ? 'Delete from disk?' : 'Remove from backup list?'}
        message={
          manageConfirmDisk
            ? `Permanently delete ${selectedPaths.size} ${selectedPaths.size === 1 ? 'file' : 'files'} from both the server disk and the Phone backup list? Re-uploading will add ${selectedPaths.size === 1 ? 'it' : 'them'} back.`
            : `Remove ${selectedPaths.size} ${selectedPaths.size === 1 ? 'file' : 'files'} from the Phone backup list? The files will stay on server disk and reappear if uploaded again.`
        }
        confirmLabel={manageConfirmDisk ? 'Delete from disk' : 'Remove'}
        tone={manageConfirmDisk ? 'danger' : 'warning'}
        icon={manageConfirmDisk ? 'delete_forever' : 'delete_sweep'}
        iosIcon={manageConfirmDisk ? 'trash.fill' : 'minus.circle'}
        onCancel={() => setManageConfirmDisk(null)}
        onConfirm={() => {
          const delDisk = manageConfirmDisk === true;
          setManageConfirmDisk(null);
          void executeManageSelectedFiles(delDisk);
        }}
      />

      <ConfirmDialog
        visible={missingFileTarget !== null}
        title="Not on server disk"
        message="This entry is still in the Phone backup database, but the file is missing from server disk."
        confirmLabel="Select item"
        cancelLabel="Close"
        tone="warning"
        icon="cloud_off"
        iosIcon="icloud.slash"
        onCancel={() => setMissingFileTarget(null)}
        onConfirm={() => {
          const target = missingFileTarget;
          setMissingFileTarget(null);
          if (target) {
            setSelectionMode(true);
            setSelectedPaths(prev => {
              const next = new Set(prev);
              next.add(target.path);
              return next;
            });
          }
        }}
      />
    </View>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Styles
// ─────────────────────────────────────────────────────────────────────────────

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    root: { flex: 1 },
    listContent: { paddingHorizontal: Spacing.four, paddingTop: Spacing.two, flexGrow: 1 },
    viewModeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.two,
      paddingHorizontal: Spacing.four,
      paddingTop: Spacing.half,
      paddingBottom: Spacing.two,
    },
    viewModeRowEnd: {
      justifyContent: 'flex-end',
    },
    breadcrumbScroll: {
      flex: 1,
      minWidth: 0,
    },
    breadcrumbContent: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
      paddingRight: Spacing.one,
    },
    breadcrumbChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 7,
      paddingVertical: 5,
      borderRadius: Radius.sm,
      maxWidth: 160,
    },
    breadcrumbChipActive: {
      paddingHorizontal: 8,
    },
    breadcrumbText: {
      fontSize: TextScale.xs,
      fontWeight: '600',
    },
    breadcrumbTextActive: {
      fontWeight: '700',
    },
    viewModeTrack: {
      flexShrink: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
      padding: 2,
      borderRadius: Radius.full,
      borderWidth: 1,
    },
    viewModeButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      paddingHorizontal: 7,
      paddingVertical: 5,
      borderRadius: Radius.full,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    viewModeButtonText: { fontSize: TextScale.xs, fontWeight: '700' },
    gridListContent: { paddingHorizontal: Spacing.two },
    gridRow: { justifyContent: 'flex-start', gap: 8, paddingHorizontal: 4 },
    gridTile: { width: (SCREEN_W - 32 - 16) / 3, marginBottom: 10, borderRadius: Radius.md, borderWidth: 1, overflow: 'hidden', paddingBottom: 7 },
    gridTileMedia: { width: '100%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center', position: 'relative' },
    gridTileImage: { width: '100%', height: '100%' },
    gridTileName: { fontSize: 11, fontWeight: '600', marginHorizontal: 7, marginTop: 6, minHeight: 28 },
    gridTileMeta: { fontSize: 10, marginHorizontal: 7, marginTop: 2 },
    gridMissingBadge: {
      position: 'absolute',
      top: 6,
      left: 6,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: Radius.sm,
      borderWidth: 1,
    },
    gridMissingBadgeText: { fontSize: 9, fontWeight: '800' },
    gridVideoBadge: { position: 'absolute', right: 6, bottom: 6, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.62)' },
    gridSelectBadge: { position: 'absolute', top: 6, right: 6, width: 23, height: 23, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.45)', borderWidth: 1.5, borderColor: Colors.white },
    gridSelectSpinner: { transform: [{ scale: 0.72 }] },
    gridPartialDash: { width: 10, height: 2.5, borderRadius: 1.5, backgroundColor: colors.primary },
    pageHeader: {
      paddingBottom: 0,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
    pageHeaderTopRow: {
      flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between',
      paddingHorizontal: Spacing.four,
      paddingBottom: Spacing.half,
      gap: Spacing.two,
    },
    pageHeaderTopRowStandalone: {
      paddingBottom: Spacing.two + 2,
    },
    pageHeaderTitleCol: {
      flex: 1,
      minWidth: 0,
    },
    pageTitle: { fontSize: TextScale.xl, fontWeight: '800', color: colors.text, letterSpacing: -0.5 },
    pageSubtitle: { fontSize: TextScale.sm, color: colors.textSecondary, fontWeight: '500', marginTop: 2 },
    memoriesHeaderBtn: {
      width: 32,
      height: 32,
      borderRadius: 16,
      backgroundColor: colors.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
      position: 'relative',
    },
    memoriesBadgeDot: {
      position: 'absolute',
      top: 3,
      right: 3,
      width: 7,
      height: 7,
      borderRadius: 3.5,
      backgroundColor: colors.primary,
    },
    headerButtons: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
    actionBtn: {
      flexDirection: 'row', alignItems: 'center', gap: Spacing.one,
      paddingHorizontal: Spacing.three, paddingVertical: Spacing.two,
      borderRadius: Radius.md, backgroundColor: colors.primarySoft,
    },
    actionBtnText: { fontSize: TextScale.xs, fontWeight: '700' },

    hintBar: {
      flexDirection: 'row', alignItems: 'center', gap: 5,
      paddingHorizontal: Spacing.four, paddingVertical: 5,
      borderTopWidth: StyleSheet.hairlineWidth,
    },
    hintText: { fontSize: TextScale.xs },

    selectionBar: {
      flexDirection: 'row', alignItems: 'center',
      paddingHorizontal: Spacing.four, paddingVertical: Spacing.two,
      borderTopWidth: StyleSheet.hairlineWidth, gap: Spacing.two,
    },
    selectionBarText: { fontSize: TextScale.sm, fontWeight: '600', flex: 1 },
    clearSelBtn: { paddingHorizontal: Spacing.two, paddingVertical: Spacing.one },
    clearSelText: { fontSize: TextScale.sm, fontWeight: '500' },
    moreMenuBtn: {
      width: 34,
      height: 34,
      borderRadius: Radius.md,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    manageFeedbackBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: Spacing.four,
      paddingVertical: 7,
      borderTopWidth: StyleSheet.hairlineWidth,
    },
    manageFeedbackText: { fontSize: TextScale.xs, fontWeight: '700', flex: 1 },
    manageMenuItem: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: Spacing.three,
      paddingHorizontal: Spacing.four,
      paddingVertical: Spacing.three,
    },
    manageMenuIconWrap: {
      width: 36,
      height: 36,
      borderRadius: Radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 1,
    },
    manageMenuTextWrap: { flex: 1, gap: 2 },
    manageMenuTitle: { fontSize: TextScale.sm, fontWeight: '800' },
    manageMenuDesc: { fontSize: TextScale.xs, lineHeight: 16, fontWeight: '500' },
    manageMenuDivider: {
      height: StyleSheet.hairlineWidth,
      marginHorizontal: Spacing.four,
    },
    shareSelBtn: {
      flexDirection: 'row', alignItems: 'center', gap: Spacing.one,
      paddingHorizontal: Spacing.three, paddingVertical: Spacing.one,
      borderRadius: Radius.full,
    },
    shareSelText: { fontSize: TextScale.sm, fontWeight: '700' },

    folderRow: {
      flexDirection: 'row', alignItems: 'center',
      paddingRight: Spacing.three, paddingVertical: Spacing.two, gap: Spacing.two,
    },
    chevronBtn: { width: 28, alignItems: 'center', justifyContent: 'center' },
    folderLabelBtn: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flex: 1 },
    folderName: { fontSize: TextScale.base, fontWeight: '600', color: colors.text, flex: 1 },
    folderBadge: { alignItems: 'flex-end' },
    folderBadgeText: { fontSize: TextScale.xs, color: colors.textSecondary },
    folderBadgeSize: { fontSize: TextScale.xs, color: colors.textMuted },

    fileRow: {
      flexDirection: 'row', alignItems: 'center',
      paddingRight: Spacing.three, paddingVertical: Spacing.two + 2, gap: Spacing.two,
      borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.surfaceBorder,
      borderRadius: Radius.sm,
    },
    fileRowSelected: {
      backgroundColor: colors.primarySoft,
    },
    fileIconWrap: {
      width: 32, height: 32, borderRadius: Radius.md,
      backgroundColor: colors.surfaceSoft,
      alignItems: 'center', justifyContent: 'center',
    },
    fileIconWrapMissing: {
      backgroundColor: colors.warningSoft,
    },
    fileInfo: { flex: 1 },
    fileName: { fontSize: TextScale.sm, color: colors.text, fontWeight: '500' },
    fileMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2, flexWrap: 'wrap' },
    missingRowBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: Radius.full,
      backgroundColor: colors.warningSoft,
    },
    missingRowBadgeText: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.warning,
    },
    fileSize: { fontSize: TextScale.xs, color: colors.textMuted },
    fileDot: { fontSize: TextScale.xs, color: colors.textMuted },
    fileDate: { fontSize: TextScale.xs, color: colors.textMuted },

    checkbox: {
      width: 20, height: 20, borderRadius: 5, borderWidth: 2,
      borderColor: colors.textSecondary, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    },
    checkboxSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
    checkboxPartial: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
    partialDot: { width: 8, height: 8, borderRadius: 2, backgroundColor: colors.primary },

    fab: {
      position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center',
      backgroundColor: colors.primary, paddingVertical: Spacing.three, paddingHorizontal: Spacing.six,
      borderRadius: Radius.full, gap: Spacing.two, ...Shadows.soft,
    },
    fabText: { color: colors.white, fontWeight: '700', fontSize: TextScale.md },
    fabContainer: {
      position: 'absolute',
      alignSelf: 'center',
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.three,
      zIndex: 30,
      elevation: 8,
    },
    fabBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: Spacing.two + 4,
      paddingHorizontal: Spacing.five,
      borderRadius: Radius.full,
      gap: Spacing.two,
      ...Shadows.soft,
    },
    fabShareBtn: {
      backgroundColor: colors.surface,
      borderWidth: 1.5,
      borderColor: colors.primary,
    },
    fabDownloadBtn: {
      backgroundColor: colors.primary,
    },
    fabShareText: {
      fontWeight: '700',
      fontSize: TextScale.sm,
    },
    fabDownloadText: {
      color: colors.white,
      fontWeight: '700',
      fontSize: TextScale.sm,
    },
    reelsSelBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.one,
      paddingHorizontal: Spacing.three,
      paddingVertical: Spacing.one,
      borderRadius: Radius.full,
    },
    reelsSelText: {
      fontSize: TextScale.sm,
      fontWeight: '700',
    },
    disabledBtn: { opacity: 0.4 },

    emptyContainer: {
      flex: 1, alignItems: 'center', justifyContent: 'center',
      paddingHorizontal: Spacing.seven, paddingTop: Spacing.nine, gap: Spacing.four,
    },
    emptyIconWrap: { width: 88, height: 88, borderRadius: Radius.xxl, alignItems: 'center', justifyContent: 'center' },
    emptyTitle: { fontSize: TextScale.md, fontWeight: '800', color: colors.text, textAlign: 'center' },
    emptySubtitle: { fontSize: TextScale.sm, color: colors.textSecondary, textAlign: 'center', lineHeight: 22, fontWeight: '500' },
    emptyCtaBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginTop: Spacing.four,
      paddingHorizontal: Spacing.five,
      paddingVertical: Spacing.three,
      borderRadius: Radius.full,
    },
    emptyCtaBtnText: { fontSize: TextScale.sm, fontWeight: '800', color: Colors.onMedia },
  });

// ─────────────────────────────────────────────────────────────────────────────
