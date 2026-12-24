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
  Modal,
  Dimensions,
  Pressable,
  PanResponder,
  Animated,
  Linking,
  TextInput,
  RefreshControl,
  KeyboardAvoidingView,
  Platform,
  BackHandler,
  ScrollView,
  AppState,
  DeviceEventEmitter,
} from 'react-native';

import ReAnimated from 'react-native-reanimated';
import { Image } from 'expo-image';
import { useEvent } from 'expo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter, useNavigation } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { addSharedPostTapListener } from '../../notificationService';
import { getPairedPeers, deleteP2PFeedItem } from '../../p2pSettings';
import { setUIPriorityMode, getCurrentSyncState } from '../../backgroundTask';
import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library/legacy';
import { AppColors, Spacing, Radius, TextScale, BottomTabInset, Shadows } from '@/constants/theme';
import { PostKindBadge, ReactionEmojiBar, ManageShareSheet } from '@/features/feed';
import { AppIcon } from '@/components/AppIcon';
import { ShareModal } from '@/components/ShareModal';
import { CommentsSheet } from '@/components/CommentsSheet';
import { MediaLightbox, LightboxMediaItem } from '@/components/MediaLightbox';
import { useToast } from '@/components/ui/Toast';
import { formatCaptureDateTime } from '@/utils/dateFormat';
import { ReactorsListSheet } from '@/components/ReactorsListSheet';
import { DirectPostModal, DeviceFileItem } from '@/components/DirectPostModal';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { setCustomReelsSession } from '@/utils/customReelsQueue';
import { ReelItem } from '@/utils/reelEngine';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useCollapsibleHeader } from '@/hooks/useCollapsibleHeader';
import {
  downloadFile,
  listSharedSources,
  getLocalDriveSharedSources,
  addGoogleDriveSource,
  getGoogleDriveApiKey,
  saveGoogleDriveApiKey,
  removeGoogleDriveSource,
  downloadSharedFile,
  getConfig,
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
  removeServerFiles,
  deleteServerFiles,
  reactToMedia,
  getFeed,
  getCachedFeed,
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
} from '../../downloader';
import { getServerIp } from '../../settings';
import { checkServerReachable, setServerAvailable } from '../../connectionMode';
import { sanitizeErrorMessage } from '@/utils/errorUtils';
import { hapticSelection, hapticLongPress, hapticSuccess, hapticError, hapticLight } from '@/utils/haptics';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

const getCurrentTimestamp = (): number => Date.now();

type ExpoVideoModule = typeof import('expo-video');
type VideoSource = import('expo-video').VideoSource;
type ExpoAudioModule = typeof import('expo-audio');

// This project can be run by an already-installed development client. Such a
// client may predate expo-video/expo-audio, so importing either module at the
// top level would crash the complete Restore route before it can render.
let expoVideoModule: ExpoVideoModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional native module
  expoVideoModule = require('expo-video') as ExpoVideoModule;
} catch {
  console.warn('[Media] ExpoVideo is unavailable; using the external-player fallback.');
}

let expoAudioModule: ExpoAudioModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional native module
  expoAudioModule = require('expo-audio') as ExpoAudioModule;
} catch {
  console.warn('[Media] ExpoAudio is unavailable; using the external-player fallback.');
}

/** Guard native player controls — never throw into RN from teardown races. */
function safeMediaCall(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.warn('[Media] Player control failed:', err);
  }
}

/** Module-level (non-component) so Date.now() isn't flagged as an impure render call. */
function registerDoubleTap(ref: { current: number }): boolean {
  const now = Date.now();
  const isDouble = now - ref.current < 300;
  ref.current = now;
  return isDouble;
}

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type SourceMode = 'phone' | 'shared';

type SharedSource = { id: string; label: string; type?: string; local?: boolean; drive_folder_id?: string };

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

type SortField = 'name' | 'date' | 'type' | 'size';
type SortDir   = 'asc' | 'desc';
type SortPreference = { field: SortField; dir: SortDir };

type FileCategory = 'image' | 'video' | 'audio' | 'other';

const RESTORE_SORT_PREFERENCE_KEY = 'restore_sort_preference_v1';
const FEED_SORT_PREFERENCE_KEY = 'feed_sort_preference_v1';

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

function formatMediaTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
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
        filePaths: oldChild.filePaths || newChild.filePaths,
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

function folderSelectionState(node: TreeNode, selectedPaths: Set<string>): 'none' | 'partial' | 'all' {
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

function resolveGridBreadcrumbs(root: TreeNode | null, gridPath: string[]): GridBreadcrumb[] {
  if (!root) return [ROOT_BREADCRUMB];
  const crumbs: GridBreadcrumb[] = [ROOT_BREADCRUMB];
  let current = root;
  for (let i = 0; i < gridPath.length; i++) {
    const key = gridPath[i];
    const child = current.children.find(entry => entry.key === key && entry.isFolder);
    if (!child) return [ROOT_BREADCRUMB];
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
    if (!child) return root;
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
    cmp = (a.uploaded_time ?? a.modified_time ?? 0) - (b.uploaded_time ?? b.modified_time ?? 0);
  } else if (field === 'type') {
    cmp = getExt(a.path).localeCompare(getExt(b.path));
    if (cmp === 0) cmp = nameA.localeCompare(nameB);
  }
  return dir === 'asc' ? cmp : -cmp;
}

// Normalize one raw item from GET /api/feed into a RemoteFile.
function mapFeedItem(f: any): RemoteFile {
  const rawSubItems = f.items || f.group_items || [];
  const items: RemoteFile[] = rawSubItems.map((it: any) => ({
    path: it.path,
    size: it.size ?? 0,
    modified_time: it.modified_time ?? 0,
    media_id: it.media_id,
    share_id: it.share_id,
    is_video: it.is_video,
    kind: 'share' as const,
    is_device_share: true,
    created_at: it.created_at ?? f.created_at,
    uploaded_time: it.uploaded_time ?? f.created_at,
    shared_by: it.shared_by ?? f.shared_by,
    shared_by_device_id: it.shared_by_device_id ?? f.shared_by_device_id,
    group_id: it.group_id ?? f.group_id,
    group_caption: it.group_caption ?? f.caption,
    caption: it.caption ?? f.caption,
    is_own_post: it.is_own_post ?? f.is_own_post,
    source_id: it.source_id ?? f.source_id,
    uri: it.uri || f.uri || null,
    thumb_uri: it.thumb_uri || it.thumbUri || it.uri || f.thumb_uri || f.thumbUri || f.uri || null,
    is_p2p: it.is_p2p ?? f.is_p2p,
  }));
  const firstItem = items[0] || {};
  return {
    path: firstItem.path || f.path || '',
    size: items.length > 0 ? items.reduce((acc, it) => acc + (it.size || 0), 0) : (f.size || 0),
    modified_time: firstItem.modified_time ?? f.modified_time ?? 0,
    media_id: f.media_id ?? firstItem.media_id,
    reaction_counts: f.reaction_counts,
    user_reactions: f.user_reactions,
    is_video: firstItem.is_video ?? f.is_video,
    kind: 'share',
    is_device_share: true,
    share_id: firstItem.share_id ?? f.share_id,
    source_id: f.source_id,
    caption: f.caption,
    group_caption: f.group_caption ?? f.caption,
    group_id: f.group_id,
    group_items: items.length > 0 ? items : undefined,
    shared_by: f.shared_by,
    shared_by_device_id: f.shared_by_device_id,
    comment_count: f.comment_count,
    created_at: f.created_at,
    uploaded_time: f.uploaded_time ?? f.created_at,
    is_own_post: f.is_own_post,
    post_kind: f.post_kind,
    post_title: f.post_title,
    uri: firstItem.uri || f.uri || null,
    thumb_uri: firstItem.thumb_uri || f.thumb_uri || f.thumbUri || firstItem.uri || f.uri || null,
    is_p2p: f.is_p2p ?? firstItem.is_p2p,
    targets: f.targets,
    target_device_ids: f.target_device_ids,
  };
}

// Group feed items: unreacted on top, reacted at bottom.
function buildFeedDisplayList(rawItems: any[], field: SortField, dir: SortDir): RemoteFile[] {
  const mapped = (rawItems || []).map(mapFeedItem);
  const hasReacted = (f: RemoteFile) => (f.user_reactions?.length ?? 0) > 0;
  const unreacted = mapped.filter(f => !hasReacted(f));
  const reacted = mapped.filter(f => hasReacted(f));
  const sortGroup = (g: RemoteFile[]) => g.slice().sort((x, y) => compareRemoteFiles(x, y, field, dir));
  return [...sortGroup(unreacted), ...sortGroup(reacted)];
}

// ─────────────────────────────────────────────────────────────────────────────
// Feed Card Component
// ─────────────────────────────────────────────────────────────────────────────

function SharedFeedCard({
  item,
  serverConfig,
  sourceId,
  onPreview,
  onWarmPreview,
  onReact,
  onOpenComments,
  onShowReactors,
  onManage,
  onHide,
  onOpenDeviceProfile,
  onOpenReels,
  colors,
}: {
  item: RemoteFile;
  serverConfig: ServerConfig;
  sourceId: string;
  onPreview: (file: RemoteFile, postItems?: RemoteFile[]) => void;
  onWarmPreview: (file: RemoteFile) => void;
  onReact: (file: RemoteFile, emoji: string) => void;
  onOpenComments: (file: RemoteFile) => void;
  onShowReactors: (file: RemoteFile) => void;
  onManage: (file: RemoteFile) => void;
  onHide: (file: RemoteFile) => void;
  onOpenDeviceProfile: (deviceId: string, deviceName: string) => void;
  onOpenReels: (items: RemoteFile[]) => void;
  colors: AppColors;
}) {
  const items = item.group_items && item.group_items.length > 0 ? item.group_items : [item];
  const insets = useSafeAreaInsets();
  const [activeIndex, setActiveIndex] = useState(0);
  const [cardWidth, setCardWidth] = useState(SCREEN_W);
  const [mediaAspectRatio, setMediaAspectRatio] = useState<number | null>(null);
  const effectiveRatio = mediaAspectRatio ?? 1.0;
  const mediaHeight = Math.round(cardWidth / effectiveRatio);
  const commentCount = item.comment_count ?? 0;
  const isOwnPost = Boolean(item.is_own_post || (serverConfig?.deviceId && item.shared_by_device_id === serverConfig.deviceId));
  const lastTapRef = useRef(0);
  const [showHeart, setShowHeart] = useState(false);
  const [allItemsVisible, setAllItemsVisible] = useState(false);
  const heartScale = useRef(new Animated.Value(0)).current;
  const sharerDisplayName = item.shared_by || item.shared_by_device_id || '';
  const initial = sharerDisplayName.trim().charAt(0).toUpperCase();
  const videoItems = items.filter((entry) => Boolean(entry.is_video || getFileCategory(entry.path) === 'video'));

  const getThumbnail = (entry: RemoteFile) => {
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
      // Instagram clamps between 4:5 (0.8 portrait) and 1.91:1 (1.91 landscape)
      const clampedRatio = Math.min(Math.max(rawRatio, 0.8), 1.91);
      setMediaAspectRatio(clampedRatio);
    }
  };

  const handleMediaPress = (subItem: RemoteFile) => {
    const isDoubleTap = registerDoubleTap(lastTapRef);
    if (isDoubleTap) {
      if (!(item.user_reactions || []).includes('❤️')) {
        onReact(item, '❤️');
      }
      setShowHeart(true);
      heartScale.setValue(0);
      Animated.sequence([
        Animated.spring(heartScale, { toValue: 1, friction: 4, useNativeDriver: true }),
        Animated.timing(heartScale, { toValue: 0, duration: 200, delay: 450, useNativeDriver: true }),
      ]).start(() => setShowHeart(false));
    } else {
      onPreview(subItem, items);
    }
  };

  return (
    <View
      style={[feedCardStyles.card, { backgroundColor: colors.surface, borderBottomColor: colors.surfaceBorder }]}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (w > 0 && Math.abs(w - cardWidth) > 1) {
          setCardWidth(w);
        }
      }}
    >
      <View style={[feedCardStyles.cardHeader, { borderBottomColor: colors.surfaceBorder }]}>
        <View style={feedCardStyles.sharerInfo}>
          {!!sharerDisplayName && (
            <TouchableOpacity
              style={feedCardStyles.sharedByRow}
              onPress={() => item.shared_by_device_id && onOpenDeviceProfile(item.shared_by_device_id, sharerDisplayName)}
              hitSlop={6}
              disabled={!item.shared_by_device_id}
            >
              <View style={[feedCardStyles.avatarCircle, { backgroundColor: colors.primarySoft }]}>
                {initial ? (
                  <Text style={[feedCardStyles.avatarInitial, { color: colors.primary }]}>{initial}</Text>
                ) : (
                  <AppIcon androidName="person" iosName="person.fill" color={colors.primary} size={14} />
                )}
              </View>
              <View>
                <Text style={[feedCardStyles.sharedByText, { color: colors.text }]} numberOfLines={1}>
                  {sharerDisplayName}
                </Text>
                <Text style={[feedCardStyles.fileDate, { color: colors.textMuted }]}>
                  {formatDate(item.created_at ?? item.modified_time)}
                </Text>
              </View>
            </TouchableOpacity>
          )}
          {!sharerDisplayName && (
            <Text style={[feedCardStyles.fileDate, { color: colors.textMuted }]}>
              {formatDate(item.created_at ?? item.modified_time)}
            </Text>
          )}
        </View>
        <TouchableOpacity
          onPress={() => (isOwnPost ? onManage(item) : onHide(item))}
          style={feedCardStyles.menuBtn}
          hitSlop={12}
          accessibilityLabel={isOwnPost ? 'Manage post' : 'Hide post'}
        >
          <AppIcon androidName="more_vert" iosName="ellipsis" color={colors.textSecondary} size={20} />
        </TouchableOpacity>
      </View>

      <View style={[feedCardStyles.mediaContainer, { width: cardWidth, height: mediaHeight }]}>
        <FlatList
          data={items}
          keyExtractor={(it, idx) => (it.share_id != null ? String(it.share_id) : `${it.path}_${idx}`)}
          horizontal
          pagingEnabled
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
                style={[feedCardStyles.mediaWrap, { width: cardWidth, height: mediaHeight }]}
                onPress={() => handleMediaPress(subItem)}
                onPressIn={() => onWarmPreview(subItem)}
                activeOpacity={0.9}
              >
                <Image
                  source={{ uri: thumbUrl }}
                  style={feedCardStyles.mediaImage}
                  contentFit="cover"
                  transition={0}
                  cachePolicy="memory-disk"
                  onLoad={handleImageLoad}
                  onError={() => { if (!mediaAspectRatio) setMediaAspectRatio(1.0); }}
                />
                {isVideo && (
                  <View style={feedCardStyles.videoBadge}>
                    <AppIcon androidName="play_arrow" iosName="play.fill" color="#fff" size={24} />
                  </View>
                )}
                {showHeart && slideIndex === activeIndex && (
                  <Animated.View
                    pointerEvents="none"
                    style={[
                      feedCardStyles.heartOverlay,
                      { transform: [{ scale: heartScale }], opacity: heartScale },
                    ]}
                  >
                    <AppIcon androidName="favorite" iosName="heart.fill" color="#FF2D55" size={76} />
                  </Animated.View>
                )}
              </TouchableOpacity>
            );
          }}
        />

        {items.length > 1 && (
          <View style={feedCardStyles.indexBadge}>
            <Text style={feedCardStyles.indexBadgeText}>
              {activeIndex + 1}/{items.length}
            </Text>
          </View>
        )}
      </View>

      {items.length > 1 && (
        <View style={feedCardStyles.dotsRow}>
          {items.map((_, idx) => (
            <View
              key={idx}
              style={[
                feedCardStyles.dot,
                idx === activeIndex
                  ? [feedCardStyles.dotActive, { backgroundColor: colors.primary }]
                  : [feedCardStyles.dotInactive, { backgroundColor: colors.surfaceBorder }],
              ]}
            />
          ))}
        </View>
      )}

      {items.length > 1 && (
        <TouchableOpacity
          style={[feedCardStyles.viewAllButton, { borderColor: colors.surfaceBorder }]}
          onPress={() => setAllItemsVisible(true)}
          accessibilityRole="button"
          accessibilityLabel={`View all ${items.length} post items`}
          activeOpacity={0.75}
        >
          <AppIcon androidName="grid_view" iosName="square.grid.2x2" color={colors.primary} size={16} />
          <Text style={[feedCardStyles.viewAllText, { color: colors.primary }]}>View all {items.length} items</Text>
        </TouchableOpacity>
      )}

      {allItemsVisible && <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setAllItemsVisible(false)}>
        <View style={[feedCardStyles.itemsModal, { backgroundColor: colors.bg, paddingTop: Math.max(insets.top, 12), paddingBottom: Math.max(insets.bottom, 12) }]}>
          <View style={[feedCardStyles.itemsModalHeader, { borderBottomColor: colors.surfaceBorder }]}>
            <View style={{ flex: 1 }}>
              <Text style={[feedCardStyles.itemsModalTitle, { color: colors.text }]}>Post items</Text>
              <Text style={[feedCardStyles.itemsModalSubtitle, { color: colors.textSecondary }]}>{items.length} {items.length === 1 ? 'item' : 'items'}</Text>
            </View>
            {videoItems.length > 0 && (
              <TouchableOpacity
                style={[feedCardStyles.openReelsButton, { backgroundColor: colors.primarySoft }]}
                onPress={() => { setAllItemsVisible(false); onOpenReels(videoItems); }}
                accessibilityRole="button"
                accessibilityLabel={`Open ${videoItems.length} post videos in Reels`}
              >
                <AppIcon androidName="movie" iosName="play.rectangle" color={colors.primary} size={16} />
                <Text style={[feedCardStyles.openReelsText, { color: colors.primary }]}>Open in Reels</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity onPress={() => setAllItemsVisible(false)} hitSlop={10} accessibilityLabel="Close post items">
              <AppIcon androidName="close" iosName="xmark" color={colors.textSecondary} size={23} />
            </TouchableOpacity>
          </View>
          <FlatList
            data={items}
            numColumns={3}
            keyExtractor={(entry, idx) => entry.share_id != null ? `post-item:${entry.share_id}` : `${entry.path}:${idx}`}
            contentContainerStyle={feedCardStyles.itemsGrid}
            columnWrapperStyle={feedCardStyles.itemsGridRow}
            renderItem={({ item: entry }) => {
              const isVideo = Boolean(entry.is_video || getFileCategory(entry.path) === 'video');
              const label = entry.path.split(/[/\\]/).pop() || entry.path;
              const thumbUrl = getThumbnail(entry);
              return (
                <TouchableOpacity
                  style={[feedCardStyles.itemsGridCell, { backgroundColor: colors.surfaceSoft }]}
                  onPress={() => { setAllItemsVisible(false); onPreview(entry, items); }}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel={`Preview ${label}`}
                >
                  {thumbUrl ? (
                    <Image source={{ uri: thumbUrl }} style={feedCardStyles.itemsGridImage} contentFit="cover" transition={120} />
                  ) : (
                    <View style={feedCardStyles.itemsGridPlaceholder}>
                      <AppIcon androidName={isVideo ? 'videocam' : 'image'} iosName={isVideo ? 'video' : 'photo'} color={colors.textMuted} size={24} />
                    </View>
                  )}
                  {isVideo && <View style={feedCardStyles.itemsGridVideo}><AppIcon androidName="play_arrow" iosName="play.fill" color="#fff" size={16} /></View>}
                  <Text style={[feedCardStyles.itemsGridName, { color: colors.text }]} numberOfLines={1}>{label}</Text>
                </TouchableOpacity>
              );
            }}
          />
        </View>
      </Modal>}

      <View style={feedCardStyles.body}>
        <ReactionEmojiBar
          reactionCounts={item.reaction_counts}
          userReactions={item.user_reactions}
          onReact={(emoji) => onReact(item, emoji)}
          onShowReactors={() => onShowReactors(item)}
          colors={colors}
        />

        <View style={feedCardStyles.actionRow}>
          <TouchableOpacity
            onPress={() => onOpenComments(item)}
            style={[feedCardStyles.commentBtn, { backgroundColor: colors.surfaceSoft, borderColor: colors.surfaceBorder }]}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={commentCount > 0 ? `Open ${commentCount} comments` : 'Add a comment'}
          >
            <AppIcon androidName="chat_bubble_outline" iosName="bubble.left" color={colors.textSecondary} size={15} />
            <Text style={[feedCardStyles.commentBtnText, { color: colors.textSecondary }]}>
              {commentCount > 0 ? `${commentCount} ${commentCount === 1 ? 'Comment' : 'Comments'}` : 'Comment'}
            </Text>
          </TouchableOpacity>
        </View>

        <PostKindBadge item={item} colors={colors} />

        {!!(item.group_caption || item.caption) && (
          <Text style={[feedCardStyles.caption, { color: colors.text }]}>
            {!!item.shared_by && (
              <Text style={{ fontWeight: '700', color: colors.text }}>
                {item.shared_by}{' '}
              </Text>
            )}
            {item.group_caption || item.caption}
          </Text>
        )}

        {commentCount > 0 && (
          <TouchableOpacity
            onPress={() => onOpenComments(item)}
            hitSlop={6}
            style={{ marginTop: 4 }}
          >
            <Text style={{ fontSize: TextScale.xs, color: colors.textMuted, fontWeight: '500' }}>
              View all {commentCount} {commentCount === 1 ? 'comment' : 'comments'}
            </Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const feedCardStyles = StyleSheet.create({
  card: {
    overflow: 'hidden',
    marginBottom: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  viewAllButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth },
  viewAllText: { fontSize: TextScale.sm, fontWeight: '700' },
  itemsModal: { flex: 1, paddingTop: Platform.OS === 'android' ? 30 : 10 },
  itemsModalHeader: { minHeight: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10, gap: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  itemsModalTitle: { fontSize: 18, fontWeight: '800' },
  itemsModalSubtitle: { fontSize: 12, marginTop: 2 },
  openReelsButton: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 8 },
  openReelsText: { fontSize: 12, fontWeight: '700' },
  itemsGrid: { padding: 10, paddingBottom: 30 },
  itemsGridRow: { gap: 8, marginBottom: 8 },
  itemsGridCell: { flex: 1, maxWidth: '33%', aspectRatio: 0.9, borderRadius: Radius.md, overflow: 'hidden', position: 'relative' },
  itemsGridImage: { width: '100%', aspectRatio: 1 },
  itemsGridPlaceholder: { width: '100%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center' },
  itemsGridVideo: { position: 'absolute', top: 7, right: 7, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.65)' },
  itemsGridName: { fontSize: 10, fontWeight: '600', paddingHorizontal: 6, paddingTop: 4 },
  mediaContainer: {
    position: 'relative',
    width: '100%',
    backgroundColor: '#000',
  },
  mediaWrap: {
    backgroundColor: '#000',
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
    color: '#fff',
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 6,
  },
  dot: {
    height: 6,
    borderRadius: 3,
  },
  dotActive: {
    width: 14,
  },
  dotInactive: {
    width: 6,
  },
  body: {
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.three,
    gap: Spacing.one,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.two,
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
  sharerInfo: {
    flex: 1,
    gap: 2,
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
  fileName: {
    fontSize: TextScale.base,
    fontWeight: '700',
    flex: 1,
  },
  fileSize: {
    fontSize: TextScale.xs,
    marginTop: 2,
  },
  caption: {
    fontSize: TextScale.sm,
    lineHeight: 18,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  commentBtn: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 5,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  commentBtnText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
});

type SourceSelectorProps = {
  mode: SourceMode;
  sharedSources: SharedSource[];
  selectedSourceId: string | null;
  isLoadingSources: boolean;
  isOffline: boolean;
  onModeChange: (mode: SourceMode) => void;
  onSourceSelect: (source: SharedSource) => void;
  onAddDriveFolder: (link: string, apiKey: string) => Promise<void>;
  onRemoveDriveFolder: (source: SharedSource) => void;
  colors: AppColors;
  showModeSwitch?: boolean;
};

function SourceSelector({
  mode, sharedSources, selectedSourceId,
  isLoadingSources, isOffline,
  onModeChange, onSourceSelect, onAddDriveFolder, onRemoveDriveFolder, colors,
  showModeSwitch = true,
}: SourceSelectorProps) {
  const [showSourceMenu, setShowSourceMenu] = useState(false);
  const [showDriveModal, setShowDriveModal] = useState(false);
  const [driveLink, setDriveLink] = useState('');
  const [driveApiKey, setDriveApiKey] = useState('');
  const [showDriveKey, setShowDriveKey] = useState(false);
  const { showToast } = useToast();
  const driveApiKeyRef = useRef(driveApiKey);
  const [driveBusy, setDriveBusy] = useState(false);
  const selectedSource = sharedSources.find(s => s.id === selectedSourceId);
  const isDriveSource = (src: SharedSource) =>
    Boolean(src.local || src.drive_folder_id || src.type === 'google_drive' || src.type === 'drive');
  const openDriveModal = () => {
    setShowSourceMenu(false);
    setShowDriveModal(true);
  };

  useEffect(() => {
    driveApiKeyRef.current = driveApiKey;
  }, [driveApiKey]);

  useEffect(() => {
    if (!showDriveModal) return;
    let active = true;
    const valueWhenRequested = driveApiKeyRef.current;
    getGoogleDriveApiKey().then(key => {
      if (active && key && driveApiKeyRef.current === valueWhenRequested) {
        driveApiKeyRef.current = key;
        setDriveApiKey(key);
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [showDriveModal]);

  if (!showModeSwitch) return null;

  return (
    <View style={srcStyles.container}>
      <View
        style={[
          srcStyles.segmentedTrack,
          { backgroundColor: colors.surface, borderColor: colors.surfaceBorder },
        ]}
      >
        <TouchableOpacity
          onPress={() => {
            setShowSourceMenu(false);
            onModeChange('phone');
          }}
          style={[
            srcStyles.segment,
            mode === 'phone' && {
              backgroundColor: colors.primarySoft,
              borderColor: colors.primary,
            },
          ]}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityState={{ selected: mode === 'phone' }}
        >
          <AppIcon androidName="smartphone" iosName="iphone" color={mode === 'phone' ? colors.primary : colors.textSecondary} size={14} />
          <Text style={[srcStyles.segmentText, { color: mode === 'phone' ? colors.primary : colors.textSecondary }]} numberOfLines={1}>
            Phone Backups
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => {
            onModeChange('shared');
          }}
          style={[
            srcStyles.segment,
            mode === 'shared' && {
              backgroundColor: colors.primarySoft,
              borderColor: colors.primary,
            },
          ]}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityState={{ selected: mode === 'shared' }}
        >
          <AppIcon androidName="folder_open" iosName="folder" color={mode === 'shared' ? colors.primary : colors.textSecondary} size={14} />
          <Text style={[srcStyles.segmentText, { color: mode === 'shared' ? colors.primary : colors.textSecondary }]} numberOfLines={1}>
            Shared Folders
          </Text>
        </TouchableOpacity>
      </View>

      {mode === 'shared' && (
        <View style={srcStyles.sourceRow}>
          {isLoadingSources ? (
            <View style={srcStyles.sharedControlsRow}>
              <View
                style={[
                  srcStyles.sourcePicker,
                  srcStyles.sourceLoadingBox,
                  { backgroundColor: colors.surface, borderColor: colors.surfaceBorder },
                ]}
              >
                <ActivityIndicator size="small" color={colors.primary} />
                <Text style={[srcStyles.sourceLoadingText, { color: colors.textSecondary }]} numberOfLines={1}>
                  Loading shared folders…
                </Text>
              </View>
              <TouchableOpacity
                style={[srcStyles.addDriveIconBtn, { borderColor: colors.primary, backgroundColor: colors.primarySoft }]}
                onPress={openDriveModal}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel="Add Google Drive folder"
              >
                <AppIcon androidName="add_link" iosName="link.badge.plus" color={colors.primary} size={18} />
              </TouchableOpacity>
            </View>
          ) : sharedSources.length === 0 ? (
            <View style={srcStyles.emptySharedWrap}>
              <TouchableOpacity
                style={[srcStyles.addDriveFullBtn, { borderColor: colors.primary, backgroundColor: colors.primarySoft }]}
                onPress={openDriveModal}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel="Add Google Drive folder"
              >
                <AppIcon androidName="add_link" iosName="link.badge.plus" color={colors.primary} size={17} />
                <Text style={[srcStyles.addDriveText, { color: colors.primary }]}>Add Google Drive folder</Text>
              </TouchableOpacity>
              <Text style={[srcStyles.noSourceText, { color: colors.textMuted }]}>
                {isOffline
                  ? 'Offline — connect to a server or add a public Drive folder.'
                  : 'No server shared folders yet. Add one in Settings or link a Drive folder.'}
              </Text>
            </View>
          ) : (
            <>
              <View style={srcStyles.sharedControlsRow}>
                <TouchableOpacity
                  style={[
                    srcStyles.sourcePicker,
                    {
                      backgroundColor: colors.surface,
                      borderColor: showSourceMenu ? colors.primary : colors.surfaceBorder,
                    },
                  ]}
                  onPress={() => setShowSourceMenu(v => !v)}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel={selectedSource ? `Shared folder: ${selectedSource.label}` : 'Select a shared folder'}
                  accessibilityState={{ expanded: showSourceMenu }}
                >
                  <AppIcon
                    androidName={selectedSource && isDriveSource(selectedSource) ? 'cloud' : 'folder'}
                    iosName={selectedSource && isDriveSource(selectedSource) ? 'cloud.fill' : 'folder.fill'}
                    color={colors.primary}
                    size={16}
                  />
                  <Text style={[srcStyles.sourcePickerText, { color: colors.text }]} numberOfLines={1}>
                    {selectedSource ? selectedSource.label : 'Select a folder…'}
                  </Text>
                  <AppIcon
                    androidName={showSourceMenu ? 'expand_less' : 'expand_more'}
                    iosName={showSourceMenu ? 'chevron.up' : 'chevron.down'}
                    color={colors.textSecondary}
                    size={18}
                  />
                </TouchableOpacity>
                <TouchableOpacity
                  style={[srcStyles.addDriveIconBtn, { borderColor: colors.primary, backgroundColor: colors.primarySoft }]}
                  onPress={openDriveModal}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel="Add Google Drive folder"
                >
                  <AppIcon androidName="add_link" iosName="link.badge.plus" color={colors.primary} size={18} />
                </TouchableOpacity>
              </View>

              {isOffline && (
                <Text style={[srcStyles.offlineSourceHint, { color: colors.textMuted }]} numberOfLines={1}>
                  Offline · showing Google Drive folders saved on this phone
                </Text>
              )}

              {showSourceMenu && (
                <View style={[srcStyles.sourceMenu, { backgroundColor: colors.surfaceElevated, borderColor: colors.surfaceBorder }]}>
                  <ScrollView style={srcStyles.sourceMenuScroll} nestedScrollEnabled showsVerticalScrollIndicator={false}>
                    {sharedSources.map(src => {
                      const active = src.id === selectedSourceId;
                      const drive = isDriveSource(src);
                      return (
                        <View
                          key={src.id}
                          style={[
                            srcStyles.sourceMenuItem,
                            active && { backgroundColor: colors.primarySoft },
                          ]}
                        >
                          <TouchableOpacity
                            style={srcStyles.sourceMenuSelect}
                            onPress={() => {
                              onSourceSelect(src);
                              setShowSourceMenu(false);
                            }}
                            activeOpacity={0.75}
                          >
                            <AppIcon
                              androidName={drive ? 'cloud' : 'folder'}
                              iosName={drive ? 'cloud.fill' : 'folder.fill'}
                              color={active ? colors.primary : colors.textSecondary}
                              size={16}
                            />
                            <Text style={[srcStyles.sourceMenuItemText, { color: active ? colors.primary : colors.text }]} numberOfLines={1}>
                              {src.label}
                            </Text>
                            {drive && (
                              <View style={[srcStyles.sourceTypeBadge, { borderColor: active ? colors.primary : colors.surfaceBorder }]}>
                                <Text style={[srcStyles.sourceTypeBadgeText, { color: active ? colors.primary : colors.textMuted }]}>Drive</Text>
                              </View>
                            )}
                            {active && (
                              <AppIcon androidName="check" iosName="checkmark" color={colors.primary} size={14} />
                            )}
                          </TouchableOpacity>
                          {src.local && (
                            <TouchableOpacity
                              onPress={() => onRemoveDriveFolder(src)}
                              style={srcStyles.sourceRemove}
                              accessibilityRole="button"
                              accessibilityLabel={`Remove ${src.label} from this phone`}
                            >
                              <AppIcon androidName="delete_outline" iosName="trash" color={colors.textMuted} size={16} />
                            </TouchableOpacity>
                          )}
                        </View>
                      );
                    })}
                  </ScrollView>
                </View>
              )}
            </>
          )}
          <Modal visible={showDriveModal} transparent animationType="fade" onRequestClose={() => {
            void saveGoogleDriveApiKey(driveApiKey).catch(() => {});
            setShowDriveModal(false);
          }}>
            <KeyboardAvoidingView
              style={srcStyles.driveModalBackdrop}
              behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            >
              <Pressable
                style={StyleSheet.absoluteFill}
                onPress={() => {
                  void saveGoogleDriveApiKey(driveApiKey).catch(() => {});
                  setShowDriveModal(false);
                }}
                accessibilityRole="button"
                accessibilityLabel="Close Google Drive dialog"
              />
              <Pressable onPress={() => {}} style={[srcStyles.driveModal, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
                <Text style={[srcStyles.driveModalTitle, { color: colors.text }]}>Add Google Drive folder</Text>
                <Text style={[srcStyles.driveModalHint, { color: colors.textSecondary }]}>Share the folder as “Anyone with the link”. Google also requires an API key for apps to list its contents.</Text>
                <TextInput
                  value={driveLink}
                  onChangeText={setDriveLink}
                  placeholder="Paste Google Drive folder link"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[srcStyles.driveInput, { color: colors.text, borderColor: colors.surfaceBorder, backgroundColor: colors.surfaceElevated }]}
                />
                <View style={[srcStyles.driveInputRow, { borderColor: colors.surfaceBorder, backgroundColor: colors.surfaceElevated }]}>
                  <TextInput
                    value={driveApiKey}
                    onChangeText={value => {
                      driveApiKeyRef.current = value;
                      setDriveApiKey(value);
                    }}
                    onEndEditing={() => {
                      void saveGoogleDriveApiKey(driveApiKey).catch(() => {});
                    }}
                    placeholder="Google Drive API key (needed for offline/P2P)"
                    placeholderTextColor={colors.textMuted}
                    secureTextEntry={!showDriveKey}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[srcStyles.driveInputFlex, { color: colors.text }]}
                  />
                  <TouchableOpacity
                    onPress={() => setShowDriveKey(v => !v)}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={showDriveKey ? 'Hide API key' : 'Show API key'}
                  >
                    <AppIcon
                      androidName={showDriveKey ? 'visibility_off' : 'visibility'}
                      iosName={showDriveKey ? 'eye.slash' : 'eye'}
                      color={colors.textSecondary}
                      size={18}
                    />
                  </TouchableOpacity>
                </View>
                <Text style={[srcStyles.driveModalHint, { color: colors.textMuted }]}>Optional when the connected server already has a key. Add one here for offline and P2P use; it is saved in the app.</Text>
                <Text
                  onPress={() => Linking.openURL('https://console.cloud.google.com/apis/credentials').catch(() => {})}
                  style={[srcStyles.driveHelpLink, { color: colors.primary }]}
                >Need an API key? Open Google Cloud Console</Text>
                <View style={srcStyles.driveModalActions}>
                  <TouchableOpacity onPress={() => {
                    void saveGoogleDriveApiKey(driveApiKey).catch(() => {});
                    setShowDriveModal(false);
                  }} style={srcStyles.driveAction}>
                    <Text style={{ color: colors.textSecondary, fontWeight: '700' }}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    disabled={driveBusy || !driveLink.trim()}
                    style={[srcStyles.driveAction, { backgroundColor: colors.primary, borderRadius: Radius.md, opacity: driveBusy || !driveLink.trim() ? 0.6 : 1 }]}
                    onPress={async () => {
                      setDriveBusy(true);
                      try {
                        await onAddDriveFolder(driveLink.trim(), driveApiKey.trim());
                        setDriveLink('');
                        setShowDriveModal(false);
                        showToast({ type: 'success', message: 'Google Drive folder added.' });
                      } catch (err: any) {
                        Alert.alert('Google Drive folder', sanitizeErrorMessage(err, 'Could not access this folder.'));
                      } finally {
                        setDriveBusy(false);
                      }
                    }}
                  >
                    {driveBusy ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: '700' }}>Add folder</Text>}
                  </TouchableOpacity>
                </View>
              </Pressable>
            </KeyboardAvoidingView>
          </Modal>
        </View>
      )}
    </View>
  );
}

const srcStyles = StyleSheet.create({
  container: {
    paddingTop: Spacing.two,
  },
  segmentedTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: Spacing.four,
    padding: 3,
    gap: 3,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  segment: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: Spacing.two,
    paddingVertical: 7,
    borderRadius: Radius.sm + 1,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  segmentText: { fontSize: TextScale.xs, fontWeight: '700' },
  sourceRow: { paddingHorizontal: Spacing.four, paddingTop: Spacing.two },
  emptySharedWrap: { gap: Spacing.one + 2 },
  addDriveFullBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.three,
    height: 40,
  },
  addDriveIconBtn: {
    width: 40,
    height: 40,
    borderWidth: 1,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addDriveText: { fontSize: TextScale.xs, fontWeight: '700' },
  driveModalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 22 },
  driveModal: { borderWidth: 1, borderRadius: Radius.lg, padding: 20, gap: 12 },
  driveModalTitle: { fontSize: 18, fontWeight: '800' },
  driveModalHint: { fontSize: 13, lineHeight: 18 },
  driveHelpLink: { fontSize: 12, fontWeight: '700', textDecorationLine: 'underline' },
  driveInput: { borderWidth: 1, borderRadius: Radius.md, paddingHorizontal: 12, paddingVertical: 11, fontSize: 14 },
  driveInputRow: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: Radius.md, paddingHorizontal: 12, gap: 8 },
  driveInputFlex: { flex: 1, paddingVertical: 11, fontSize: 14 },
  driveModalActions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 8, marginTop: 4 },
  driveAction: { paddingHorizontal: 13, paddingVertical: 10, minWidth: 70, alignItems: 'center' },
  sourceLoadingBox: { justifyContent: 'flex-start' },
  sourceLoadingText: { fontSize: TextScale.xs, fontWeight: '600', flex: 1 },
  noSourceText: { fontSize: TextScale.xs, lineHeight: 16 },
  offlineSourceHint: { fontSize: TextScale.xs, fontWeight: '500', marginTop: Spacing.one },
  sharedControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  sourcePicker: {
    flex: 1,
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.three,
  },
  sourcePickerText: { flex: 1, fontSize: TextScale.sm, fontWeight: '600' },
  sourceMenu: {
    marginTop: Spacing.one + 2,
    borderWidth: 1,
    borderRadius: Radius.md,
    overflow: 'hidden',
  },
  sourceMenuScroll: {
    maxHeight: 220,
  },
  sourceMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  sourceMenuSelect: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two + 2 },
  sourceTypeBadge: {
    borderWidth: 1,
    borderRadius: Radius.sm,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  sourceTypeBadgeText: { fontSize: 10, fontWeight: '700' },
  sourceRemove: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.two + 2 },
  sourceMenuItemText: { flex: 1, fontSize: TextScale.sm, fontWeight: '600' },
  viewSwitcherWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    borderRadius: Radius.full,
    padding: 2,
  },
  viewSwitchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 6,
    borderRadius: Radius.full,
  },
  viewSwitchBtnActive: {},
  viewSwitchBtnText: { fontSize: TextScale.xs, fontWeight: '700' },
});

function LibraryFilterBar({
  query,
  onQueryChange,
  matchCount,
  totalCount,
  isFeed = false,
  sortField,
  sortDir,
  onSortChange,
  showMissingFilter = false,
  missingOnly = false,
  onToggleMissingOnly,
  missingDisabled = false,
  colors,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  matchCount: number;
  totalCount: number;
  isFeed?: boolean;
  sortField: SortField;
  sortDir: SortDir;
  onSortChange: (field: SortField, dir: SortDir) => void;
  showMissingFilter?: boolean;
  missingOnly?: boolean;
  onToggleMissingOnly?: () => void;
  missingDisabled?: boolean;
  colors: AppColors;
}) {
  const [showSortMenu, setShowSortMenu] = useState(false);
  const isFiltering = query.trim().length > 0;

  const handleSortSelect = (field: SortField) => {
    onSortChange(field, field === sortField && sortDir === 'asc' ? 'desc' : 'asc');
    setShowSortMenu(false);
  };

  return (
    <View style={[filterStyles.wrap, isFeed && filterStyles.wrapFeed]}>
      <View style={filterStyles.searchAndSortRow}>
        <View style={[filterStyles.searchBox, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
          <AppIcon androidName="search" iosName="magnifyingglass" color={colors.textMuted} size={16} />
          <TextInput
            style={[filterStyles.searchInput, { color: colors.text }]}
            value={query}
            onChangeText={onQueryChange}
            placeholder={isFeed ? 'Search device, file, folder, caption…' : 'Search files by name'}
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            underlineColorAndroid="transparent"
            accessibilityLabel={isFeed ? 'Search feed' : 'Search files by name'}
          />
          {query.length > 0 && (
            <TouchableOpacity onPress={() => onQueryChange('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <AppIcon androidName="close" iosName="xmark.circle.fill" color={colors.textMuted} size={16} />
            </TouchableOpacity>
          )}
        </View>

        {showMissingFilter && onToggleMissingOnly && (
          <TouchableOpacity
            onPress={onToggleMissingOnly}
            disabled={missingDisabled}
            activeOpacity={0.75}
            style={[
              filterStyles.iconToggleBtn,
              missingOnly
                ? { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder }
                : { backgroundColor: colors.surface, borderColor: colors.surfaceBorder },
              missingDisabled && { opacity: 0.45 },
            ]}
            accessibilityRole="button"
            accessibilityState={{ selected: missingOnly }}
            accessibilityLabel="Filter files not on server disk"
            accessibilityHint="Show only files recorded in DB that are missing from server disk"
          >
            <AppIcon
              androidName="cloud_off"
              iosName="icloud.slash"
              color={missingOnly ? colors.warning : colors.textSecondary}
              size={18}
            />
            {missingOnly && (
              <View style={[filterStyles.activeDot, { backgroundColor: colors.warning }]} />
            )}
          </TouchableOpacity>
        )}

        <TouchableOpacity
          onPress={() => setShowSortMenu(visible => !visible)}
          style={[
            filterStyles.sortButton,
            {
              backgroundColor: showSortMenu ? colors.primarySoft : colors.surface,
              borderColor: showSortMenu ? colors.primary : colors.surfaceBorder,
            },
          ]}
          activeOpacity={0.75}
          accessibilityLabel="Sort files"
          accessibilityHint={`Currently sorted by ${sortField}, ${sortDir === 'asc' ? 'asc' : 'desc'}`}
        >
          <AppIcon
            androidName="sort"
            iosName="arrow.up.arrow.down"
            color={showSortMenu ? colors.primary : colors.textSecondary}
            size={18}
            fallback="↕"
          />
        </TouchableOpacity>
      </View>

      {showSortMenu && (
        <View style={[filterStyles.sortMenu, { backgroundColor: colors.surfaceElevated, borderColor: colors.surfaceBorder }]}>
          {SORT_OPTIONS.map(option => {
            const isActive = option.field === sortField;
            return (
              <TouchableOpacity
                key={option.field}
                style={[
                  filterStyles.sortMenuItem,
                  isActive && { backgroundColor: colors.primarySoft },
                ]}
                onPress={() => handleSortSelect(option.field)}
                activeOpacity={0.75}
              >
                <Text
                  style={[
                    filterStyles.sortMenuItemText,
                    { color: isActive ? colors.primary : colors.text },
                  ]}
                >
                  {option.label}
                </Text>
                {isActive && (
                  <View style={filterStyles.sortDirection}>
                    <Text style={[filterStyles.sortDirectionText, { color: colors.primary }]}>
                      {sortDir === 'asc' ? '↑' : '↓'}
                    </Text>
                    <AppIcon
                      androidName="check"
                      iosName="checkmark"
                      color={colors.primary}
                      size={14}
                    />
                  </View>
                )}
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {isFiltering && (
        <Text style={[filterStyles.matchLabel, { color: colors.textMuted }]}>
          {matchCount.toLocaleString()} of {totalCount.toLocaleString()} {isFeed ? 'posts' : 'files'}
        </Text>
      )}
    </View>
  );
}

const filterStyles = StyleSheet.create({
  wrap: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.one + 2,
    gap: Spacing.one + 2,
  },
  wrapFeed: {
    paddingTop: Spacing.one + 2,
    paddingBottom: Spacing.one + 2,
    gap: Spacing.one,
  },
  searchAndSortRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.three,
    height: 40,
  },
  searchInput: {
    flex: 1,
    fontSize: TextScale.sm,
    fontWeight: '600',
    paddingVertical: 8,
  },
  iconToggleBtn: {
    width: 40,
    height: 40,
    borderWidth: 1,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  activeDot: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  sortButton: {
    width: 40,
    height: 40,
    borderWidth: 1,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sortMenu: {
    marginTop: Spacing.half,
    borderWidth: 1,
    borderRadius: Radius.md,
    overflow: 'hidden',
  },
  sortMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
  },
  sortMenuItemText: { flex: 1, fontSize: TextScale.sm, fontWeight: '600' },
  sortDirection: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  sortDirectionText: { fontSize: TextScale.sm, fontWeight: '800' },
  matchLabel: { fontSize: TextScale.xs, fontWeight: '600' },
});

// ─────────────────────────────────────────────────────────────────────────────
// Preview Modal
// ─────────────────────────────────────────────────────────────────────────────

// ── MetaRow ──────────────────────────────────────────────────────────────────
function MetaRow({ label, value, colors, last }: { label: string; value: string; colors: AppColors; last?: boolean }) {
  return (
    <View style={[pvStyles.metaRow, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.surfaceBorder }]}>
      <Text style={[pvStyles.metaLabel, { color: colors.textSecondary }]}>{label}</Text>
      <Text style={[pvStyles.metaValue, { color: colors.text }]}>{value}</Text>
    </View>
  );
}

// ── Video Preview Player ──────────────────────────────────────────────────────
type PanHandlers = ReturnType<typeof PanResponder.create>['panHandlers'];

type VideoPreviewPlayerProps = {
  previewUri: string;
  originalUri: string;
  fileSize: number;
  isActive?: boolean;
  // Outer gallery swipe-navigation PanResponder handlers, re-attached to a
  // transparent catcher layered above the native VideoView — the native
  // player otherwise swallows touches before RN's JS responder system on
  // the ancestor contentArea ever sees them.
  swipePanHandlers?: PanHandlers;
  onSeekingChange?: (seeking: boolean) => void;
};

function VideoPreviewPlayer(props: VideoPreviewPlayerProps) {
  if (!expoVideoModule) {
    return <ExternalMediaPlayer uri={props.previewUri || props.originalUri} mediaType="video" />;
  }
  return <NativeVideoPreviewPlayer {...props} videoModule={expoVideoModule} />;
}

function NativeVideoPreviewPlayer({
  previewUri,
  originalUri,
  fileSize: _fileSize,
  isActive = true,
  swipePanHandlers,
  onSeekingChange,
  videoModule,
}: VideoPreviewPlayerProps & { videoModule: ExpoVideoModule }) {
  const videoViewRef = useRef<InstanceType<ExpoVideoModule['VideoView']> | null>(null);

  const enterFullscreen = useCallback(() => {
    safeMediaCall(() => { videoViewRef.current?.enterFullscreen(); });
  }, []);

  useEffect(() => {
    return () => {
      onSeekingChange?.(false);
    };
  }, [onSeekingChange]);

  const isLocal = Boolean(previewUri && (previewUri.startsWith('file://') || previewUri.startsWith('content://')));

  const source = useMemo<VideoSource>(() => ({
    uri: previewUri,
    useCaching: !isLocal,
    contentType: isLocal ? undefined : 'progressive',
  }), [previewUri, isLocal]);

  const player = videoModule.useVideoPlayer(source, p => {
    p.loop = true;
    // High-performance streaming configuration for low-latency, zero-stutter playback over local Wi-Fi.
    p.bufferOptions = {
      preferredForwardBufferDuration: 10,
      minBufferForPlayback: 0.25,
      prioritizeTimeOverSizeThreshold: true,
    };
  });

  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  const { muted } = useEvent(player, 'mutedChange', { muted: player.muted });
  const isMuted = muted ?? false;
  const initialLoadDoneRef = useRef(false);
  const isUpgradingRef = useRef(false);
  const previewFallbackAttemptedRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const [showBuffering, setShowBuffering] = useState(true);

  // Keep a ref so the statusChange effect always reads the latest isActive
  // without needing isActive in its deps (adding it would restart the effect
  // on every gallery swipe and re-trigger the play path at the wrong time).
  const isActiveRef = useRef(isActive);
  useEffect(() => { isActiveRef.current = isActive; }, [isActive]);

  // Only show buffering on the first load for this source.
  // Re-buffers and silent quality upgrades must not flash the overlay.
  // Also, defer the initial play() call until readyToPlay so the native
  // decoder never starts rendering before the buffer gate is satisfied —
  // that race is what causes the one-second play-then-stall splash.
  useEffect(() => {
    if (status === 'readyToPlay') {
      if (pendingSeekRef.current != null) {
        const seekTo = pendingSeekRef.current;
        pendingSeekRef.current = null;
        safeMediaCall(() => { player.currentTime = seekTo; });
      }
      if (!isUpgradingRef.current) {
        initialLoadDoneRef.current = true;
        setShowBuffering(false);
        // Honour the isActive intent now that the buffer gate is satisfied.
        // Use the ref — NOT the closure-captured isActive prop — so we see
        // the current value even if the gallery was scrolled while loading.
        if (isActiveRef.current) {
          safeMediaCall(() => player.play());
        }
      }
      return;
    }
    if (status === 'error') {
      if (
        !previewFallbackAttemptedRef.current
        && previewUri !== originalUri
      ) {
        previewFallbackAttemptedRef.current = true;
        isUpgradingRef.current = true;
        const isOrigLocal = Boolean(originalUri && (originalUri.startsWith('file://') || originalUri.startsWith('content://')));
        void player.replaceAsync({
          uri: originalUri,
          useCaching: !isOrigLocal,
          contentType: isOrigLocal ? undefined : 'progressive',
        }).catch(() => {
          initialLoadDoneRef.current = true;
          setShowBuffering(false);
        }).finally(() => {
          isUpgradingRef.current = false;
        });
        return;
      }
      // Unrecoverable error: hide the spinner.
      initialLoadDoneRef.current = true;
      setShowBuffering(false);
      return;
    }
    // Any non-ready, non-error status (loading, buffering):
    // show the overlay only on the very first load, not on rebuffer mid-play.
    if (!initialLoadDoneRef.current) {
      setShowBuffering(true);
    }
  }, [status, previewUri, originalUri, player]);

  useEffect(() => {
    initialLoadDoneRef.current = false;
    isUpgradingRef.current = false;
    previewFallbackAttemptedRef.current = false;
    pendingSeekRef.current = null;
    setShowBuffering(true);
  }, [previewUri]);

  const insets = useSafeAreaInsets();
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  // Seeking state — while the user drags the bar we freeze the position display
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekProgress, setSeekProgress] = useState(0);
  // Ref mirror of seekProgress so onPanResponderRelease can read it without stale closures
  const seekProgressRef = useRef(0);
  // Layout width of the seekbar track, measured on layout
  const seekBarWidthRef = useRef(1);
  const wasPlayingBeforeSeekRef = useRef(false);
  const grantPageXRef = useRef(0);
  const grantLocationXRef = useRef(0);

  useEffect(() => {
    if (isSeeking || !player.playing) return;
    const interval = setInterval(() => {
      safeMediaCall(() => {
        setPositionSec(player.currentTime || 0);
        setDurationSec(player.duration || 0);
      });
    }, 250);
    return () => clearInterval(interval);
  }, [player, player.playing, isSeeking]);

  const togglePlay = useCallback(() => {
    if (player.playing) {
      safeMediaCall(() => player.pause());
    } else {
      safeMediaCall(() => player.play());
    }
  }, [player]);

  const toggleMute = useCallback(() => {
    safeMediaCall(() => {
      player.muted = !player.muted;
    });
  }, [player]);

  const skipBackward = useCallback(() => {
    safeMediaCall(() => {
      const next = Math.max(0, (player.currentTime || 0) - 10);
      player.currentTime = next;
      setPositionSec(next);
    });
  }, [player]);

  const skipForward = useCallback(() => {
    safeMediaCall(() => {
      const dur = player.duration || 0;
      if (dur <= 0) return;
      const next = Math.min(dur, (player.currentTime || 0) + 10);
      player.currentTime = next;
      setPositionSec(next);
    });
  }, [player]);

  const seekPanResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onStartShouldSetPanResponderCapture: () => true,
    onMoveShouldSetPanResponderCapture: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (evt) => {
      onSeekingChange?.(true);
      wasPlayingBeforeSeekRef.current = player.playing;
      safeMediaCall(() => player.pause());
      setIsSeeking(true);
      const width = Math.max(1, seekBarWidthRef.current);
      const locX = evt.nativeEvent.locationX;
      grantLocationXRef.current = locX;
      grantPageXRef.current = evt.nativeEvent.pageX;
      const ratio = Math.max(0, Math.min(1, locX / width));
      seekProgressRef.current = ratio;
      setSeekProgress(ratio);
    },
    onPanResponderMove: (evt) => {
      const width = Math.max(1, seekBarWidthRef.current);
      const currentX = grantLocationXRef.current + (evt.nativeEvent.pageX - grantPageXRef.current);
      const ratio = Math.max(0, Math.min(1, currentX / width));
      seekProgressRef.current = ratio;
      setSeekProgress(ratio);
    },
    onPanResponderRelease: () => {
      const finalRatio = seekProgressRef.current;
      const dur = player.duration || 0;
      const newTime = finalRatio * dur;
      safeMediaCall(() => { player.currentTime = newTime; });
      setPositionSec(newTime);
      setIsSeeking(false);
      onSeekingChange?.(false);
      if (wasPlayingBeforeSeekRef.current) {
        safeMediaCall(() => player.play());
      }
    },
    onPanResponderTerminate: () => {
      setIsSeeking(false);
      onSeekingChange?.(false);
      if (wasPlayingBeforeSeekRef.current) {
        safeMediaCall(() => player.play());
      }
    },
  }), [player, onSeekingChange]);

  useEffect(() => {
    // Never call pause/play from an unmount cleanup — tearing down the native
    // player while invoking controls races and can kill the whole app.
    if (isActive) {
      if (initialLoadDoneRef.current) {
        safeMediaCall(() => player.play());
      }
      // else: the statusChange effect will call play() once readyToPlay fires.
    } else {
      // Always pause when deactivated — even while buffering or upgrading.
      // This guarantees the video never plays in the background after the user
      // swipes to another file.
      safeMediaCall(() => player.pause());
    }
  }, [isActive, player]);

  // Displayed position/progress: while dragging show the seek thumb position
  const displayProgress = isSeeking ? seekProgress : (durationSec > 0 ? positionSec / durationSec : 0);
  // While seeking, use the freshest duration (player.duration falls back if state hasn't ticked yet)
  const liveDuration = durationSec > 0 ? durationSec : (player.duration || 0);
  const displayPosition = isSeeking ? seekProgress * liveDuration : positionSec;
  const remaining = Math.max(0, liveDuration - displayPosition);

  return (
    <View style={pvStyles.videoContainer}>
      <videoModule.VideoView
        ref={videoViewRef}
        player={player}
        style={pvStyles.videoFull}
        contentFit="contain"
        nativeControls={false}
        surfaceType="textureView"
        fullscreenOptions={{ enable: true }}
      />
      {showBuffering && (
        <View style={pvStyles.imgLoadingOverlay} pointerEvents="none">
          <ActivityIndicator size="large" color="#fff" />
          <Text style={pvStyles.videoLoadingText}>Buffering video…</Text>
        </View>
      )}

      {/* Transparent swipe-gesture catcher — sits above the native VideoView
          (which otherwise swallows touches before RN's JS responder system
          on the ancestor contentArea ever sees them) and below the controls
          panel, so swipe-to-change-file works anywhere on the video, while
          the controls panel (rendered after it, on top) keeps first claim
          over its own bounds for seeking/buttons. */}
      {swipePanHandlers && (
        <View style={StyleSheet.absoluteFill} {...swipePanHandlers} />
      )}

      {/* ── Full video controls panel ── */}
      <View
        style={[pvStyles.videoControlsPanel, { bottom: insets.bottom + Spacing.two }]}
        pointerEvents="box-none"
      >
        {/* Seekbar row */}
        <View style={pvStyles.videoSeekRow} pointerEvents="box-none">
          <Text style={pvStyles.videoTimeLabel}>{formatMediaTime(displayPosition)}</Text>
          {/* Seekbar track — touchable for tap+drag seeking */}
          <View
            style={pvStyles.videoSeekTrackWrap}
            onLayout={e => { seekBarWidthRef.current = e.nativeEvent.layout.width || 1; }}
            {...seekPanResponder.panHandlers}
          >
            {/* Background track */}
            <View style={pvStyles.videoSeekTrackBg} />
            {/* Filled portion */}
            <View
              style={[pvStyles.videoSeekTrackFill, { width: `${Math.min(displayProgress * 100, 100)}%` }]}
            />
            {/* Thumb */}
            <View
              style={[
                pvStyles.videoSeekThumb,
                { left: `${Math.min(displayProgress * 100, 100)}%` },
                isSeeking && pvStyles.videoSeekThumbActive,
              ]}
            />
          </View>
          <Text style={pvStyles.videoTimeLabel}>-{formatMediaTime(remaining)}</Text>
        </View>

        {/* Buttons row */}
        <View style={pvStyles.videoButtonRow} pointerEvents="box-none">
          {/* Mute / Volume */}
          <TouchableOpacity
            onPress={toggleMute}
            style={pvStyles.videoCtrlBtn}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityLabel={isMuted ? 'Unmute' : 'Mute'}
          >
            <AppIcon
              androidName={isMuted ? 'volume_off' : 'volume_up'}
              iosName={isMuted ? 'speaker.slash.fill' : 'speaker.wave.2.fill'}
              color="#fff"
              size={20}
            />
          </TouchableOpacity>

          {/* −10 s rewind */}
          <TouchableOpacity
            onPress={skipBackward}
            style={pvStyles.videoCtrlBtn}
            hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
            accessibilityLabel="Rewind 10 seconds"
          >
            <AppIcon
              androidName="replay_10"
              iosName="gobackward.10"
              color="#fff"
              size={22}
              fallback="↺"
            />
          </TouchableOpacity>

          {/* Play / Pause (centre, larger) */}
          <TouchableOpacity
            onPress={togglePlay}
            style={pvStyles.videoPlayBtnLarge}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
          >
            <AppIcon
              androidName={isPlaying ? 'pause' : 'play_arrow'}
              iosName={isPlaying ? 'pause.fill' : 'play.fill'}
              color="#fff"
              size={26}
            />
          </TouchableOpacity>

          {/* +10 s forward */}
          <TouchableOpacity
            onPress={skipForward}
            style={pvStyles.videoCtrlBtn}
            hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
            accessibilityLabel="Skip forward 10 seconds"
          >
            <AppIcon
              androidName="forward_10"
              iosName="goforward.10"
              color="#fff"
              size={22}
              fallback="↻"
            />
          </TouchableOpacity>

          {/* Duration / total time */}
          <View style={pvStyles.videoCtrlBtn}>
            <Text style={pvStyles.videoDurationText}>{formatMediaTime(durationSec)}</Text>
          </View>

          <TouchableOpacity
            onPress={enterFullscreen}
            style={pvStyles.videoCtrlBtn}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityLabel="Play fullscreen"
          >
            <AppIcon androidName="fullscreen" iosName="arrow.up.left.and.arrow.down.right" color="#fff" size={20} />
          </TouchableOpacity>

        </View>
      </View>
    </View>
  );
}

function VideoPreviewPreloader({ uri }: { uri: string }) {
  if (!expoVideoModule || !uri) return null;
  return <NativeVideoPreviewPreloader uri={uri} videoModule={expoVideoModule} />;
}

function NativeVideoPreviewPreloader({ uri, videoModule }: { uri: string; videoModule: ExpoVideoModule }) {
  const source = useMemo<VideoSource | null>(() => (
    { uri, useCaching: true, contentType: 'progressive' }
  ), [uri]);

  videoModule.useVideoPlayer(source, player => {
    player.loop = true;
    player.bufferOptions = {
      preferredForwardBufferDuration: 6,
      minBufferForPlayback: 0.25,
      prioritizeTimeOverSizeThreshold: true,
    };
  });

  return null;
}

function ExternalMediaPlayer({ uri, mediaType }: { uri: string; mediaType: 'video' | 'audio' }) {
  const [opening, setOpening] = useState(false);

  const openExternalPlayer = useCallback(async () => {
    if (!uri || opening) return;
    setOpening(true);
    try {
      await Linking.openURL(uri);
    } catch {
      Alert.alert(
        `Unable to open ${mediaType}`,
        'No installed app could open this media file. Install or update a media player, then try again.',
      );
    } finally {
      setOpening(false);
    }
  }, [mediaType, opening, uri]);

  return (
    <View style={pvStyles.externalMediaPlayer}>
      <View style={pvStyles.externalMediaIcon}>
        <AppIcon
          androidName={mediaType === 'video' ? 'videocam' : 'music_note'}
          iosName={mediaType === 'video' ? 'video' : 'music.note'}
          color="#fff"
          size={46}
        />
      </View>
      <Text style={pvStyles.externalMediaTitle}>Open {mediaType} player</Text>
      <Text style={pvStyles.externalMediaBody}>
        Playback will continue in an installed media app.
      </Text>
      <TouchableOpacity
        style={pvStyles.externalMediaButton}
        onPress={openExternalPlayer}
        disabled={!uri || opening}
        activeOpacity={0.8}
      >
        {opening ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <AppIcon androidName="open_in_new" iosName="arrow.up.forward.app" color="#fff" size={18} />
        )}
        <Text style={pvStyles.externalMediaButtonText}>{opening ? 'Opening…' : `Open ${mediaType}`}</Text>
      </TouchableOpacity>
    </View>
  );
}

// ── Audio Player ─────────────────────────────────────────────────────────────
function AudioPlayer({
  uri,
  colors,
  fileName,
  isActive = true,
}: {
  uri: string;
  colors: AppColors;
  fileName: string;
  isActive?: boolean;
}) {
  if (!expoAudioModule) {
    return <ExternalMediaPlayer uri={uri} mediaType="audio" />;
  }
  return (
    <NativeAudioPlayer
      uri={uri}
      colors={colors}
      fileName={fileName}
      isActive={isActive}
      audioModule={expoAudioModule}
    />
  );
}

function NativeAudioPlayer({
  uri,
  colors,
  fileName,
  isActive = true,
  audioModule,
}: {
  uri: string;
  colors: AppColors;
  fileName: string;
  isActive?: boolean;
  audioModule: ExpoAudioModule;
}) {
  // useAudioPlayer already releases via useReleasingSharedObject on unmount.
  // Calling player.remove() here double-frees the native object and crashes
  // the app when closing or swiping away from audio — same class of bug as the
  // old video pause-on-unmount teardown.
  const player = audioModule.useAudioPlayer(uri);
  const status = audioModule.useAudioPlayerStatus(player);

  useEffect(() => {
    if (!isActive) {
      safeMediaCall(() => player.pause());
    }
  }, [isActive, player]);

  const togglePlay = () => {
    if (status.playing) {
      safeMediaCall(() => player.pause());
    } else {
      safeMediaCall(() => player.play());
    }
  };

  const positionSec = status.currentTime ?? 0;
  const durationSec = status.duration ?? 0;
  const progress = durationSec > 0 ? positionSec / durationSec : 0;

  return (
    <View style={pvStyles.audioPlayer} pointerEvents="box-none">
      <View style={[pvStyles.audioIconWrap, { backgroundColor: colors.primarySoft }]} pointerEvents="none">
        <AppIcon androidName="music_note" iosName="music.note" color={colors.primary} size={52} />
      </View>
      <Text style={pvStyles.audioFileName} numberOfLines={2} pointerEvents="none">{fileName}</Text>

      <View style={pvStyles.audioProgressBg} pointerEvents="none">
        <View style={[pvStyles.audioProgressFill, { width: `${progress * 100}%`, backgroundColor: colors.primary }]} />
      </View>
      <View style={pvStyles.audioTimings} pointerEvents="none">
        <Text style={pvStyles.audioTime}>{formatMediaTime(positionSec)}</Text>
        <Text style={pvStyles.audioTime}>{formatMediaTime(durationSec)}</Text>
      </View>

      <TouchableOpacity onPress={togglePlay} style={[pvStyles.audioPlayBtn, { backgroundColor: colors.primary }]}>
        <AppIcon
          androidName={status.playing ? 'pause' : 'play_arrow'}
          iosName={status.playing ? 'pause.fill' : 'play.fill'}
          color="#fff"
          size={28}
        />
      </TouchableOpacity>
    </View>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Sort Bar
// ─────────────────────────────────────────────────────────────────────────────

const SORT_OPTIONS: { field: SortField; label: string }[] = [
  { field: 'name', label: 'Name' },
  { field: 'date', label: 'Date' },
  { field: 'type', label: 'Type' },
  { field: 'size', label: 'Size' },
];

// ─────────────────────────────────────────────────────────────────────────────
// Tree Node Renderer
// ─────────────────────────────────────────────────────────────────────────────

type TreeNodeViewProps = {
  node: TreeNode;
  depth: number;
  isExpanded: boolean;
  selectedPaths: Set<string>;
  selectionMode: boolean;
  isLoadingSelection?: boolean;
  onToggleNode: (node: TreeNode) => void;
  onToggleExpand: (nodeKey: string) => void;
  onPreview: (file: RemoteFile) => void;
  onWarmPreview: (file: RemoteFile) => void;
  onEnterSelectionMode: (node: TreeNode) => void;
  styles: ReturnType<typeof createStyles>;
  colors: AppColors;
};

const TreeNodeView = React.memo(function TreeNodeView({
  node, depth, isExpanded, selectedPaths, selectionMode, isLoadingSelection, onToggleNode, onToggleExpand, onPreview, onWarmPreview, onEnterSelectionMode, styles, colors,
}: TreeNodeViewProps) {
  const indent = depth * 16;

  // Loading placeholder inserted by flattenVisibleRows while fetching folder contents
  if (!node.isFolder && node.loading && node.name === '__loading__') {
    return (
      <View style={[{ paddingLeft: indent + Spacing.four, paddingVertical: Spacing.three, flexDirection: 'row', alignItems: 'center', gap: Spacing.two }]}>
        <ActivityIndicator size="small" color={colors.primary} />
      </View>
    );
  }

  if (!node.isFolder) {
    const isSelected = selectedPaths.has(node.key);
    const isMissingOnDisk = Boolean(node.file?.missing_on_disk);
    const category = getFileCategory(node.name);
    const catMeta = categoryMeta(category);

    // Modern interaction model (matches Google Photos / Files):
    //  - Tap always opens preview (or toggles selection if in selection mode)
    //  - Long-press always starts/toggles selection
    //  - Checkbox always toggles selection directly
    const handlePress = () => {
      if (selectionMode) {
        onToggleNode(node);
      } else {
        node.file && onPreview(node.file);
      }
    };

    const handleLongPress = () => {
      if (selectionMode) {
        onToggleNode(node);
      } else {
        onEnterSelectionMode(node);
      }
    };

    const handleCheckboxPress = () => {
      if (selectionMode) {
        onToggleNode(node);
      } else {
        onEnterSelectionMode(node);
      }
    };

    return (
      <Pressable
        style={[styles.fileRow, { paddingLeft: indent + Spacing.four }, isSelected && styles.fileRowSelected]}
        onPress={handlePress}
        onPressIn={() => {
          if (node.file) {
            onWarmPreview(node.file);
          }
        }}
        onLongPress={handleLongPress}
        delayLongPress={400}
        android_ripple={{ color: colors.primarySoft }}
      >
        {selectionMode ? (
          <TouchableOpacity
            onPress={handleCheckboxPress}
            hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
            activeOpacity={0.7}
          >
            <View style={[styles.checkbox, isSelected && styles.checkboxSelected]}>
              {isSelected ? (
                <AppIcon androidName="check" iosName="checkmark" color={colors.white} size={13} />
              ) : null}
            </View>
          </TouchableOpacity>
        ) : (
          <View style={[styles.fileIconWrap, isMissingOnDisk && styles.fileIconWrapMissing]}>
            <AppIcon
              androidName={isMissingOnDisk ? 'cloud_off' : catMeta.icon}
              iosName={isMissingOnDisk ? 'icloud.slash' : catMeta.iosIcon}
              color={isMissingOnDisk ? colors.warning : colors.primary}
              size={18}
            />
          </View>
        )}

        <View style={styles.fileInfo}>
          <Text style={styles.fileName} numberOfLines={1}>{node.name}</Text>
          <View style={styles.fileMetaRow}>
            <Text style={styles.fileSize}>{formatSize(node.file!.size)}</Text>
            <Text style={styles.fileDot}>·</Text>
            <Text style={styles.fileDate}>{formatDate(node.file!.uploaded_time ?? node.file!.modified_time)}</Text>
            {isMissingOnDisk && (
              <>
                <Text style={styles.fileDot}>·</Text>
                <View style={styles.missingRowBadge}>
                  <Text style={styles.missingRowBadgeText}>Not on disk</Text>
                </View>
              </>
            )}
          </View>
        </View>

        <AppIcon
          androidName={selectionMode ? (isSelected ? 'check_circle' : 'radio_button_unchecked') : 'chevron_right'}
          iosName={selectionMode ? (isSelected ? 'checkmark.circle.fill' : 'circle') : 'chevron.right'}
          color={selectionMode ? (isSelected ? colors.primary : colors.textMuted) : colors.textMuted}
          size={selectionMode ? 20 : 14}
        />
      </Pressable>
    );
  }

  // Folder row
  const selState = folderSelectionState(node, selectedPaths);
  const isPartial = selState === 'partial';
  const isAllSelected = selState === 'all';
  const checkboxStyle = [styles.checkbox, (isAllSelected || isPartial) && styles.checkboxSelected, isPartial && styles.checkboxPartial];

  return (
    <View style={[styles.folderRow, { paddingLeft: indent + Spacing.four }]}>
      <TouchableOpacity style={styles.chevronBtn} onPress={() => onToggleExpand(node.key)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 4 }}>
        <AppIcon androidName={isExpanded ? 'expand_more' : 'chevron_right'} iosName={isExpanded ? 'chevron.down' : 'chevron.right'} color={colors.textSecondary} size={22} />
      </TouchableOpacity>
      <TouchableOpacity
        style={checkboxStyle}
        onPress={() => {
          if (selectionMode) {
            onToggleNode(node);
          } else {
            onEnterSelectionMode(node);
          }
        }}
        hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
      >
        {isLoadingSelection ? (
          <ActivityIndicator size="small" color={isAllSelected ? colors.white : colors.primary} />
        ) : (
          <>
            {isAllSelected && <AppIcon androidName="check" iosName="checkmark" color={colors.white} size={13} />}
            {isPartial && <View style={styles.partialDot} />}
          </>
        )}
      </TouchableOpacity>
      <TouchableOpacity
        style={styles.folderLabelBtn}
        onPress={() => onToggleExpand(node.key)}
        onLongPress={() => {
          if (selectionMode) {
            onToggleNode(node);
          } else {
            onEnterSelectionMode(node);
          }
        }}
        delayLongPress={400}
        activeOpacity={0.7}
      >
        <AppIcon androidName="folder" iosName="folder.fill" color={colors.primary} size={18} />
        <Text style={styles.folderName} numberOfLines={1}>{node.name}</Text>
      </TouchableOpacity>
      {node.fileCount > 0 ? (
        <View style={styles.folderBadge}>
          <Text style={styles.folderBadgeText}>{node.fileCount} {node.fileCount === 1 ? 'file' : 'files'}</Text>
          <Text style={styles.folderBadgeSize}>{formatSize(node.totalSize)}</Text>
        </View>
      ) : node.loaded && node.children.length === 0 ? (
        <View style={styles.folderBadge}>
          <Text style={styles.folderBadgeText}>Empty</Text>
        </View>
      ) : null}
    </View>
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// Main Restore Screen Component
// ─────────────────────────────────────────────────────────────────────────────

export default function RestoreScreen({ variant = 'library' }: { variant?: 'library' | 'feed' } = {}) {
  const { colors, isDark } = useAppTheme();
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
  const [feedHasMore, setFeedHasMore] = useState(false);
  const [feedLoadingMore, setFeedLoadingMore] = useState(false);
  const [manageGroupItem, setManageGroupItem] = useState<RemoteFile | null>(null);
  const [feedDeviceFilter, setFeedDeviceFilter] = useState<{ id: string; name: string } | null>(null);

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

  // Server Config cache
  const [serverConfig, setServerConfig] = useState<ServerConfig>(null);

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
  const feedFilesCountRef = useRef(files.length);
  feedFilesCountRef.current = files.length;
  const [tree, setTree] = useState<TreeNode | null>(null);
  const [libraryViewMode, setLibraryViewMode] = useState<'list' | 'grid'>('list');
  const [gridPath, setGridPath] = useState<string[]>([]);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const selectedPathsRef = useRef(selectedPaths);
  selectedPathsRef.current = selectedPaths;
  const [isFetching, setIsFetching] = useState(isFeedMode);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<{ current: number; total: number; fileName: string; bytesWritten: number; bytesTotal: number } | null>(null);
  const [serverStatus, setServerStatus] = useState<'connected' | 'disconnected' | 'unknown' | 'checking'>('unknown');
  const serverStatusRef = useRef(serverStatus);
  serverStatusRef.current = serverStatus;
  const [pairedPeers, setPairedPeers] = useState<any[]>([]);
  const downloadActiveRef = useRef(false);
  const navigation = useNavigation();
  const listRef = useRef<FlatList<any>>(null);
  const fetchingRef = useRef(false);
  const downloadSingleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoreMountedRef = useRef(true);

  // Sort state
  const [sortField, setSortField] = useState<SortField>('date');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  // Mirrors of the sort state so the feed poll (a long-lived interval) can
  // re-rank with the latest sort without tearing down/recreating the timer.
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
      .then(raw => {
        const preference = parseSortPreference(raw);
        if (!active || !preference) return;
        setSortField(preference.field);
        setSortDir(preference.dir);
      })
      .catch(() => {
        // Storage failures should not prevent the Restore screen from working.
      });
    return () => { active = false; };
  }, [variant]);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem('restore_library_view_mode_v1')
      .then(value => {
        if (active && (value === 'grid' || value === 'list')) setLibraryViewMode(value);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const handleLibraryViewMode = useCallback((mode: 'list' | 'grid') => {
    setLibraryViewMode(mode);
    AsyncStorage.setItem('restore_library_view_mode_v1', mode).catch(() => {});
  }, []);

  // Selection mode state
  const [selectionMode, setSelectionMode] = useState(false);
  const [missingOnly, setMissingOnly] = useState(false);
  const missingOnlyRef = useRef(missingOnly);
  missingOnlyRef.current = missingOnly;
  const [manageMenuVisible, setManageMenuVisible] = useState(false);
  const [menuAnchorTop, setMenuAnchorTop] = useState<number | null>(null);
  const moreBtnRef = useRef<View>(null);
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
  const [commentsItem, setCommentsItem] = useState<RemoteFile | null>(null);
  const [reactorsItem, setReactorsItem] = useState<RemoteFile | null>(null);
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
      if (downloadSingleTimerRef.current) {
        clearTimeout(downloadSingleTimerRef.current);
        downloadSingleTimerRef.current = null;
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
        Alert.alert('Shared Folders', sanitizeErrorMessage(e, 'Server unreachable — check that the desktop server is running.'));
      }
      setSharedSources([]);
      setSelectedSourceId(null);
    } finally {
      if (generation === sharedSourcesGen.current && restoreMountedRef.current) {
        setIsLoadingSources(false);
      }
    }
  }, []);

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
    Alert.alert('Remove Google Drive folder?', `“${source.label}” will be removed from this phone. The files in Google Drive will not be deleted.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => {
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
        }).catch(() => Alert.alert('Could not remove folder', 'Please try again.'));
      } },
    ]);
  }, [selectedSourceId]);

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
        const results: RemoteFile[] = sourceMode === 'shared' && selectedSourceId
          ? await searchSharedFiles(selectedSourceId, trimmed)
          : await searchFiles(trimmed, { missingOnly: sourceMode === 'phone' && useMissingOnly });
        if (generation !== searchGenRef.current || !restoreMountedRef.current) return;
        setSearchResults(results);
      } catch (err: any) {
        if (generation !== searchGenRef.current || !restoreMountedRef.current) return;
        setSearchResults([]);
        Alert.alert('Search Failed', sanitizeErrorMessage(err, 'Could not search files on server.'));
      } finally {
        if (generation === searchGenRef.current && restoreMountedRef.current) setIsSearching(false);
      }
    }, 350);
  }, [isFeedMode, sourceMode, selectedSourceId]);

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

  const gridNodes = useMemo(() => {
    if (isFiltering) return listRows.map(row => row.node);
    return gridFolder?.children ?? [];
  }, [isFiltering, listRows, gridFolder]);

  // Reaction handler
  const handleToggleReaction = useCallback(async (file: RemoteFile, emoji: string) => {
    const targetId = file.media_id ?? file.group_id ?? file.share_id ?? (file as any).id;
    if (!targetId) return;
    hapticSelection();

    const currentReactions = file.user_reactions || [];
    const currentCounts = { ...(file.reaction_counts || {}) };
    const hasReacted = currentReactions.includes(emoji);

    const sameMedia = (f: RemoteFile) => {
      if (file.media_id != null && f.media_id != null) return f.media_id === file.media_id;
      if (file.group_id != null && f.group_id != null) return f.group_id === file.group_id;
      if (file.share_id != null && f.share_id != null) return f.share_id === file.share_id;
      return f.path === file.path;
    };

    const updatedReactions = hasReacted
      ? currentReactions.filter(e => e !== emoji)
      : [...currentReactions, emoji];

    const updatedCounts = {
      ...currentCounts,
      [emoji]: Math.max(0, (currentCounts[emoji] || 0) + (hasReacted ? -1 : 1)),
    };

    const updateList = (list: RemoteFile[]) =>
      list.map(f =>
        sameMedia(f)
          ? { ...f, user_reactions: updatedReactions, reaction_counts: updatedCounts }
          : f
      );

    setFiles(updateList);

    try {
      const res = await reactToMedia(targetId, emoji);
      if (res?.counts && res?.user_reactions) {
        const syncServer = (list: RemoteFile[]) =>
          list.map(f =>
            sameMedia(f)
              ? { ...f, user_reactions: res.user_reactions, reaction_counts: res.counts }
              : f
          );
        setFiles(syncServer);
      }
    } catch (err) {
      console.warn('[Restore] reaction error:', err);
      const revertList = (list: RemoteFile[]) =>
        list.map(f =>
          sameMedia(f)
            ? { ...f, user_reactions: currentReactions, reaction_counts: currentCounts }
            : f
        );
      setFiles(revertList);
    }
  }, []);

  // Keep a feed card's comment count in sync after add/delete inside the
  // CommentsModal, without refetching the whole feed (snapshot ordering holds).
  const handleCommentCountChange = useCallback((mediaId: number | string, delta: number) => {
    setFiles(list =>
      list.map(f => {
        const matches = f.media_id === mediaId || f.group_id === mediaId || f.share_id === mediaId;
        return matches
          ? { ...f, comment_count: Math.max(0, (f.comment_count || 0) + delta) }
          : f;
      })
    );
  }, []);

  // Silently refresh reaction counts and comment counts from the server without
  // disrupting scroll position. Called every 30 s while the Feed tab is focused.
  const handleSilentFeedUpdate = useCallback(async () => {
    if (!isFeedMode || fetchingRef.current || isOffline) return;
    try {
      const feedData = await getFeed(0, 50);
      if (!restoreMountedRef.current) return;
      const fresh = (feedData.items || []).map(mapFeedItem);
      setFiles(prev => {
        if (!prev.length) return prev;
        return prev.map(existing => {
          const updated = fresh.find(f =>
            existing.group_id
              ? f.group_id === existing.group_id
              : existing.media_id != null && f.media_id === existing.media_id,
          );
          if (!updated) return existing;
          return {
            ...existing,
            reaction_counts: updated.reaction_counts ?? existing.reaction_counts,
            user_reactions: updated.user_reactions ?? existing.user_reactions,
            comment_count: updated.comment_count ?? existing.comment_count,
          };
        });
      });
    } catch {
      // Silent errors — polling is best-effort
    }
  }, [isFeedMode, isOffline]);

  // Device-to-device share: build items from the current selection (or single previewed file)
  // and post them. source_type/source_key are derived from the active Library section
  // (phone-backup vs a specific shared folder) so both sections can share.
  const handleShareSubmit = useCallback(async (targetIds: string[], caption: string) => {
    if (targetIds.length === 0) return;
    const sourceType = sourceMode === 'shared' ? 'shared' : 'phone';
    const defaultSourceKey = sourceMode === 'shared' ? (singleShareFile?.source_id ?? selectedSourceId) : serverConfig?.deviceId;
    if (!defaultSourceKey) {
      Alert.alert('Error', 'Could not determine where the selected files come from.');
      return;
    }
    const targetFiles: RemoteFile[] = singleShareFile
      ? [singleShareFile]
      : Array.from(selectedPaths).map(path => files.find(x => x.path === path)).filter(Boolean) as RemoteFile[];

    const items = targetFiles.map(f => ({
      source_type: f.kind === 'shared' || sourceMode === 'shared' ? 'shared' : sourceType,
      source_key: f.source_id ?? defaultSourceKey,
      relative_path: f.path,
      size: f.size ?? 0,
      modified_time: f.modified_time ?? 0,
    }));
    if (items.length === 0) {
      Alert.alert('Nothing to share', 'Select at least one file first.');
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
      Alert.alert(
        'Shared',
        `Sent ${shared} ${shared === 1 ? 'file' : 'files'} to ${targetIds.length} ${targetIds.length === 1 ? 'device' : 'devices'}.`,
      );
    } catch (err) {
      hapticError();
      Alert.alert('Share Failed', sanitizeErrorMessage(err, 'Could not share the selected files.'));
    }
  }, [sourceMode, selectedSourceId, serverConfig, singleShareFile, selectedPaths, files]);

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
    for (const f of searchResults) {
      if (f?.path && !map.has(f.path)) map.set(f.path, f);
    }
    for (const f of previewableFiles) {
      if (f?.path && !map.has(f.path)) map.set(f.path, f);
    }
    return map;
  }, [files, searchResults, previewableFiles]);

  // Fetch files from server
  const handleFetch = useCallback(async (opts?: { quiet?: boolean; ignoreOffline?: boolean; preserveSelection?: boolean; showEmptyFeedSkeleton?: boolean; missingOnly?: boolean }) => {
    if (fetchingRef.current || isDownloading) return;
    if (!opts?.ignoreOffline && isOffline && !isFeedMode && !isLocalDriveSelection) return;
    if (sourceMode === 'shared' && !selectedSourceId) {
      if (!opts?.quiet) Alert.alert('No Source', 'Please select a shared folder first.');
      return;
    }
    fetchingRef.current = true;
    const fetchGen = ++libraryFetchGenRef.current;
    const useMissingOnly = !isFeedMode && sourceMode === 'phone' && (opts?.missingOnly ?? missingOnlyRef.current);

    // SWR Fast Rendering: check in-memory cache to render instantly without blocking spinner
    let hasCachedData = false;
    if (isFeedMode) {
      const cached: any = getCachedFeed();
      if (cached && Array.isArray(cached.items) && cached.items.length > 0) {
        setFiles(buildFeedDisplayList(cached.items, sortField, sortDir));
        setFeedOffset(cached.items.length);
        setFeedHasMore(Boolean(cached.has_more));
        setTree(null);
        hasCachedData = true;
      }
    } else if (!useMissingOnly) {
      const cachedBrowse: any = sourceMode === 'shared'
        ? (selectedSourceId ? getCachedBrowseSharedFiles(selectedSourceId, '') : null)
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
        setTree(newRoot);
        setFiles(rootFiles);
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
        const feedData = await getFeed(0, 50);
        if (!restoreMountedRef.current || fetchGen !== libraryFetchGenRef.current) return;
        const feedItems = feedData.items || [];
        setFiles(buildFeedDisplayList(feedItems, sortField, sortDir));
        setFeedOffset(feedItems.length);
        setFeedHasMore(Boolean(feedData.has_more));
        setTree(null);
      } else {
        const data = sourceMode === 'shared'
          ? await browseSharedFiles(selectedSourceId!)
          : await browseFiles('', { missingOnly: useMissingOnly });
        if (!restoreMountedRef.current || fetchGen !== libraryFetchGenRef.current) return;
        if (!isLocalDriveSelection && serverStatusRef.current !== 'connected') {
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
        setSelectedPaths(new Set());
        setSelectionMode(false);
      }
    } catch (error: any) {
      if (restoreMountedRef.current && !opts?.quiet) {
        Alert.alert('Fetch Failed', sanitizeErrorMessage(error, 'Could not fetch files from server.'));
      }
    } finally {
      fetchingRef.current = false;
      if (restoreMountedRef.current) setIsFetching(false);
    }
  }, [isOffline, isDownloading, sourceMode, selectedSourceId, isFeedMode, sortField, sortDir, loadServerConfig, isLocalDriveSelection]);

  // Real-time listener: refresh feed and update social metrics live
  useEffect(() => {
    const feedSub = DeviceEventEmitter.addListener('feed_updated', (newPost?: any) => {
      if (isFeedMode && restoreMountedRef.current) {
        if (newPost && (newPost.id || newPost.group_id)) {
          setFiles((prev) => {
            const mapped = mapFeedItem(newPost);
            const targetId = mapped.group_id || mapped.id;
            const existingIdx = prev.findIndex((f) => (f.group_id || f.id) === targetId);
            if (existingIdx >= 0) {
              const updated = [...prev];
              updated[existingIdx] = { ...updated[existingIdx], ...mapped };
              return updated;
            }
            return [mapped, ...prev];
          });
        }
        fetchingRef.current = false;
        void handleFetch({ quiet: true, ignoreOffline: true, preserveSelection: true });
      }
    });

    const p2pFeedSub = DeviceEventEmitter.addListener('p2p-feed-updated', () => {
      if (isFeedMode && restoreMountedRef.current) {
        fetchingRef.current = false;
        void handleFetch({ quiet: true, ignoreOffline: true, preserveSelection: true });
      }
    });

    const p2pShareSub = DeviceEventEmitter.addListener('p2p-share-received', (newPost?: any) => {
      if (isFeedMode && restoreMountedRef.current) {
        if (newPost && (newPost.id || newPost.group_id)) {
          setFiles((prev) => {
            const mapped = mapFeedItem(newPost);
            const targetId = mapped.group_id || mapped.id;
            const existingIdx = prev.findIndex((f) => (f.group_id || f.id) === targetId);
            if (existingIdx >= 0) {
              const updated = [...prev];
              updated[existingIdx] = { ...updated[existingIdx], ...mapped };
              return updated;
            }
            return [mapped, ...prev];
          });
        }
        fetchingRef.current = false;
        void handleFetch({ quiet: true, ignoreOffline: true, preserveSelection: true });
      }
    });

    const modeSub = DeviceEventEmitter.addListener('app_mode_changed', ({ mode }: { mode: string }) => {
      if (isFeedMode && restoreMountedRef.current) {
        setServerStatus(mode === 'server' ? 'connected' : 'disconnected');
        fetchingRef.current = false;
        void handleFetch({ quiet: true, ignoreOffline: true, preserveSelection: true });
      }
    });

    const socialSub = DeviceEventEmitter.addListener('social_updated', (data: any) => {
      if (!restoreMountedRef.current || !data?.media_id) return;
      setFiles((prev) =>
        prev.map((f) => {
          if (f.media_id === data.media_id) {
            return {
              ...f,
              reaction_counts: data.counts || f.reaction_counts,
              comment_count: data.total_comments !== undefined ? data.total_comments : f.comment_count,
            };
          }
          return f;
        })
      );
    });

    return () => {
      feedSub.remove();
      p2pFeedSub.remove();
      p2pShareSub.remove();
      modeSub.remove();
      socialSub.remove();
    };
  }, [isFeedMode, handleFetch]);

  const handleLoadMoreFeed = useCallback(async () => {

    if (feedLoadingMore || !feedHasMore || isFetching || isOffline || isDownloading) return;
    setFeedLoadingMore(true);
    try {
      const feedData = await getFeed(feedOffset, 50);
      if (!restoreMountedRef.current) return;
      const newItems = (feedData.items || []).map(mapFeedItem);
      setFiles(prev => [...prev, ...newItems]);
      setFeedOffset(prev => prev + (feedData.items?.length || 0));
      setFeedHasMore(Boolean(feedData.has_more));
    } catch {
      // Ignore load more errors
    } finally {
      if (restoreMountedRef.current) setFeedLoadingMore(false);
    }
  }, [feedLoadingMore, feedHasMore, isFetching, isOffline, isDownloading, feedOffset]);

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
      Alert.alert('No Connection', 'Connect to the backup server or pair a nearby phone before sharing a post.');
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
        Alert.alert('No files selected', 'Choose one or more files from your device to post.');
        return;
      }

      const items = await buildDirectPostFileItems(assets);
      if (items.length === 0) {
        Alert.alert('No supported files', 'Could not read the selected files.');
        return;
      }

      const oversized = items.find((f) => (f.size || 0) > DIRECT_POST_MAX_FILE_BYTES);
      if (oversized) {
        Alert.alert('File too large', `${oversized.name} exceeds the 100 MB limit.`);
        return;
      }

      if (append) {
        setDirectPostFiles((prev) => {
          const seen = new Set(prev.map((f) => f.uri));
          const merged = [...prev, ...items.filter((f) => !seen.has(f.uri))];
          if (merged.length > DIRECT_POST_MAX_FILES) {
            Alert.alert('Too many files', `You can post up to ${DIRECT_POST_MAX_FILES} files at once.`);
            return prev;
          }
          return merged;
        });
        setDirectPostVisible(true);
      } else {
        if (items.length > DIRECT_POST_MAX_FILES) {
          Alert.alert('Too many files', `You can post up to ${DIRECT_POST_MAX_FILES} files at once.`);
          return;
        }
        setDirectPostFiles(items);
        setDirectPostVisible(true);
      }
    } catch (err: any) {
      Alert.alert('Error', sanitizeErrorMessage(err, 'Could not open the file picker.'));
    } finally {
      setIsOpeningFolder(false);
    }
  }, [isOffline, pairedPeers.length, buildDirectPostFileItems]);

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
      const oversized = selectedFiles.find((f) => (f.size || 0) > DIRECT_POST_MAX_FILE_BYTES);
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
          return [mapped, ...prev];
        });
      }

      fetchingRef.current = false;
      void handleFetch({ quiet: false, ignoreOffline: true, preserveSelection: true });
      Alert.alert(
        'Post Published!',
        `Successfully shared ${selectedFiles.length} file${selectedFiles.length === 1 ? '' : 's'} to the feed.`
      );
    },
    [handleFetch, isOffline, pairedPeers]
  );

  const handleHidePost = useCallback((file: RemoteFile) => {
    Alert.alert(
      'Hide post',
      'Hide this post from your feed?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Hide',
          style: 'destructive',
          onPress: async () => {
            try {
              const isP2PItem =
                file.is_p2p ||
                (typeof file.group_id === 'string' && file.group_id.startsWith('p2p_')) ||
                (file.share_id != null && String(file.share_id).startsWith('p2p_'));

              if (isP2PItem) {
                // P2P received posts: remove entirely from local feed storage so
                // it doesn't reappear after the next p2p-feed-updated refresh.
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
              hapticSuccess();
            } catch {
              Alert.alert('Error', 'Could not hide this post. Please try again.');
            }
          },
        },
      ]
    );
  }, [serverConfig]);

  useEffect(() => {
    if (isDownloading) return;
    if (isOffline && !isFeedMode && !isLocalDriveSelection) return;
    // Feed sources from /api/feed (no shared source needed); shared mode requires selectedSourceId.
    if (!isFeedMode && sourceMode === 'shared' && !selectedSourceId) return;
    queueMicrotask(() => {
      void handleFetch({ quiet: true, preserveSelection: true, showEmptyFeedSkeleton: isFeedMode });
    });
  }, [isFeedMode, sourceMode, selectedSourceId, isOffline, isDownloading, handleFetch, isLocalDriveSelection]);

  useFocusEffect(useCallback(() => {
    if (isDownloading) return;
    if (isOffline && !isFeedMode && !isLocalDriveSelection) return;
    if (!isFeedMode && sourceMode === 'shared' && !selectedSourceId) return;

    // If a notification tap flagged a forced refresh, bypass any in-flight guard
    // so the newest post is always visible when the feed screen opens.
    if (isFeedMode) {
      void AsyncStorage.getItem('feed_force_refresh').then((flag) => {
        if (flag === '1') {
          void AsyncStorage.removeItem('feed_force_refresh');
          fetchingRef.current = false; // reset guard so handleFetch won't be skipped
        }
        void handleFetch({ quiet: true, preserveSelection: true, showEmptyFeedSkeleton: true });
      });
      return;
    }

    void handleFetch({ quiet: true, preserveSelection: true });
  }, [isFeedMode, sourceMode, selectedSourceId, isOffline, isDownloading, handleFetch, isLocalDriveSelection]));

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

  // Live notification tap listener (Fix 1 edge case: user taps notification while already on feed)
  useEffect(() => {
    if (!isFeedMode) return;
    return addSharedPostTapListener(() => {
      fetchingRef.current = false;
      void handleFetch({ quiet: false, ignoreOffline: true, preserveSelection: true });
    });
  }, [isFeedMode, handleFetch]);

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
    setSortField(field);
    setSortDir(dir);
    const sortKey = variant === 'feed' ? FEED_SORT_PREFERENCE_KEY : RESTORE_SORT_PREFERENCE_KEY;
    void AsyncStorage.setItem(sortKey, JSON.stringify({ field, dir }))
      .catch(() => {
        // Keep the in-memory choice when the device cannot persist it.
      });
    // The feed is an explicitly-ordered list, so re-rank it now (an explicit
    // user action — unlike a reaction, which never reorders under the finger).
    if (variant === 'feed') {
      setFiles(prev => buildFeedDisplayList(prev, field, dir));
    }
  }, [variant]);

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

  const handlePreview = useCallback((file: RemoteFile, postItems?: RemoteFile[]) => {
    if (!isFeedMode && file.missing_on_disk) {
      hapticLight();
      Alert.alert(
        'Not on server disk',
        'This entry is still in the Phone backup database, but the file is missing from server disk.',
        [
          { text: 'OK', style: 'cancel' },
          {
            text: 'Select item',
            onPress: () => {
              setSelectionMode(true);
              setSelectedPaths(prev => {
                const next = new Set(prev);
                next.add(file.path);
                return next;
              });
            },
          },
        ]
      );
      return;
    }
    setWarmPreviewFile(file);
    if (isFeedMode && postItems && postItems.length > 0) {
      setFeedPreviewItems(postItems);
      openPreview(file, postItems);
    } else {
      setFeedPreviewItems(null);
      openPreview(file);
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
    const activeList = isFeedMode && feedPreviewItems && feedPreviewItems.length > 0
      ? feedPreviewItems
      : previewableFiles;
    if (newIndex < 0 || newIndex >= activeList.length) return;
    setPreviewIndex(newIndex);
    setPreviewFile(activeList[newIndex]);
  }, [isFeedMode, feedPreviewItems, previewableFiles]);

  const closePreview = useCallback(() => {
    setPreviewFile(null);
    setFeedPreviewItems(null);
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

    if (targetNode && !targetNode.loaded && !targetNode.loading) {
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
          ? await browseSharedFiles(selectedSourceId!, nodeKey)
          : await browseFiles(nodeKey, { missingOnly: sourceMode === 'phone' && missingSnap });
        if (
          !restoreMountedRef.current ||
          missingOnlyRef.current !== missingSnap ||
          sourceModeRef.current !== sourceSnap ||
          libraryFetchGenRef.current !== expandGen
        ) {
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
        Alert.alert('Load Failed', sanitizeErrorMessage(err, 'Could not load this folder.'));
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
  }, [expandedKeys, tree, sourceMode, selectedSourceId]);

  const handleGridOpenFolder = useCallback(async (node: TreeNode) => {
    if (!node.isFolder) return;
    if (node.loaded) {
      setExpandedKeys(prev => {
        if (prev.has(node.key)) return prev;
        const next = new Set(prev);
        next.add(node.key);
        return next;
      });
      setGridPath(prev => (prev[prev.length - 1] === node.key ? prev : [...prev, node.key]));
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
      return;
    }
    if (await handleToggleExpand(node.key, true)) {
      setGridPath(prev => (prev[prev.length - 1] === node.key ? prev : [...prev, node.key]));
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
    }
  }, [handleToggleExpand]);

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
      if (sourceModeRef.current === 'shared' && selectedSourceId) {
        fetched = await listSharedFiles(selectedSourceId, node.key);
      } else {
        fetched = await listServerFiles(node.key, {
          missingOnly: sourceModeRef.current === 'phone' && missingOnlyRef.current,
        });
      }
      if (fetched.length > 0) {
        setFiles(prev => {
          const existing = new Set(prev.map(f => f.path));
          const toAdd = fetched.filter(f => !existing.has(f.path));
          return toAdd.length ? [...prev, ...toAdd] : prev;
        });
        return { files: fetched, paths: fetched.map(f => f.path) };
      }
    } catch (e) {
      console.warn('Failed to fetch folder files for selection:', e);
    }

    const subtreeFiles = collectSubtreeFiles(node);
    const subtreePaths = collectSubtreePaths(node);
    return { files: subtreeFiles, paths: subtreePaths };
  }, [selectedSourceId]);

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
      if (sourceModeRef.current === 'shared' && selectedSourceId) {
        allFiles = await listSharedFiles(selectedSourceId);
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
  }, [isFiltering, filteredFiles, selectedPaths, files, selectedSourceId]);

  // Download files
  const handleDownloadFiles = useCallback(async (pathSet: Set<string>) => {
    const pathsToDownload = Array.from(pathSet).filter(Boolean);
    if (pathsToDownload.length === 0 || downloadActiveRef.current) return;
    const hasOnlyLocalFiles = pathsToDownload.every(path => {
      const f = filesByPath.get(path);
      return Boolean((f as any)?.uri);
    });
    const isDriveSource = sourceMode === 'shared' && String(selectedSourceId || '').startsWith('local_drive_');
    if (!hasOnlyLocalFiles && !isDriveSource && (serverStatusRef.current === 'disconnected' || serverStatusRef.current === 'unknown')) {
      const reachableNow = await checkServerReachable({ timeoutMs: 2000 }).catch(() => false);
      if (!restoreMountedRef.current) return;
      if (reachableNow) {
        setServerStatus('connected');
      } else {
        Alert.alert('Offline', 'Connect to a server before downloading files.');
        return;
      }
    }
    downloadActiveRef.current = true;
    const total = pathsToDownload.length;
    // Set progress immediately so the banner mounts with isDownloading and
    // the layout never flips between "downloading chrome" and an empty gap.
    setDownloadProgress({
      current: 0,
      total,
      fileName: 'Preparing…',
      bytesWritten: 0,
      bytesTotal: 0,
    });
    setIsDownloading(true);

    let saved = 0;
    let skipped = 0;
    let failed = 0;

    const publishProgress = (
      current: number,
      fileName: string,
      bytesWritten: number,
      bytesTotal: number,
    ) => {
      if (!downloadActiveRef.current) return;
      setDownloadProgress({ current, total, fileName, bytesWritten, bytesTotal });
    };

    try {
      const { status } = await MediaLibrary.requestPermissionsAsync();
      if (!downloadActiveRef.current) return;
      const canSaveToGallery = status === 'granted';

      let completed = 0;

      for (const path of pathsToDownload) {
        if (!downloadActiveRef.current) return;

        const fileInfo = filesByPath.get(path);
        const displayName = path.split(/[/\\]/).pop() ?? path;
        const knownSize = fileInfo?.size || 0;
        publishProgress(completed, displayName, 0, knownSize);

        try {
          // If file has a local uri already (from P2P received post/reel)
          const localUri = (fileInfo as any)?.uri;
          if (localUri) {
            if (canSaveToGallery) {
              await MediaLibrary.saveToLibraryAsync(localUri);
              saved++;
            } else if (FileSystem.documentDirectory) {
              const safePath = sanitizeRelativePath(path);
              const isDriveFile = String(selectedSourceId || '').startsWith('local_drive_') || sharedSources.some(s => s.id === selectedSourceId && s.type === 'google_drive');
              const localPath = isDriveFile ? safePath.split('/').slice(1).join('/') : safePath;
              const destUri = FileSystem.documentDirectory + localPath;
              const folderUri = destUri.substring(0, destUri.lastIndexOf('/'));
              const folderInfo = await FileSystem.getInfoAsync(folderUri);
              if (!folderInfo.exists) await FileSystem.makeDirectoryAsync(folderUri, { intermediates: true });
              await FileSystem.copyAsync({ from: localUri, to: destUri });
              saved++;
            }
            completed++;
            publishProgress(completed, displayName, 0, 0);
            continue;
          }
          if (!FileSystem.cacheDirectory) {
            failed++;
            completed++;
            publishProgress(completed, displayName, 0, 0);
            continue;
          }

          const safePath = sanitizeRelativePath(path);
          const isDriveFile = String(selectedSourceId || '').startsWith('local_drive_') || sharedSources.some(s => s.id === selectedSourceId && s.type === 'google_drive');
          const localPath = isDriveFile ? safePath.split('/').slice(1).join('/') : safePath;
          const ext = localPath.split('.').pop()?.toLowerCase() ?? '';
          const isMedia = isMediaExtension(ext);

          const onFileProgress = (written: number, totalBytes: number) => {
            if (!downloadActiveRef.current) return;
            setDownloadProgress(prev =>
              prev
                ? {
                    ...prev,
                    bytesWritten: written,
                    bytesTotal: totalBytes > 0 ? totalBytes : prev.bytesTotal,
                  }
                : prev,
            );
          };

          if (isMedia && canSaveToGallery) {
            const safeTmpName = displayName.replace(/[^a-zA-Z0-9._-]/g, '_') || `file_${completed}`;
            const tmpUri = `${FileSystem.cacheDirectory}restore_tmp_${getCurrentTimestamp()}_${completed}_${safeTmpName}`;
            if (fileInfo?.share_id != null) {
              await downloadShareFile(fileInfo.share_id as any, tmpUri, onFileProgress);
            } else if (sourceMode === 'shared' && selectedSourceId) {
              await downloadSharedFile(selectedSourceId, path, tmpUri, onFileProgress);
            } else {
              await downloadFile(path, tmpUri, onFileProgress);
            }
            if (!downloadActiveRef.current) {
              await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => undefined);
              return;
            }
            try {
              await MediaLibrary.saveToLibraryAsync(tmpUri);
              saved++;
            } finally {
              await FileSystem.deleteAsync(tmpUri, { idempotent: true });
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
          } else if (sourceMode === 'shared' && selectedSourceId) {
            await downloadSharedFile(selectedSourceId, path, destUri, onFileProgress);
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
      if (saved > 0) parts.push(`${saved} saved to gallery / storage`);
      if (skipped > 0) parts.push(`${skipped} already present`);
      if (failed > 0) parts.push(`${failed} failed`);
      if (saved > 0) hapticSuccess();
      else if (failed > 0) hapticError();
      Alert.alert('Restore Complete', parts.join('\n') || 'Nothing was downloaded.');
      setSelectedPaths(new Set());
      setSelectionMode(false);
    } catch (e) {
      if (!downloadActiveRef.current || !restoreMountedRef.current) return;
      console.warn('Restore download aborted:', e);
      hapticError();
      Alert.alert('Restore Failed', sanitizeErrorMessage(e, 'Could not complete the download.'));
    } finally {
      downloadActiveRef.current = false;
      if (restoreMountedRef.current) {
        setIsDownloading(false);
        setDownloadProgress(null);
      }
    }
  }, [filesByPath, sourceMode, selectedSourceId, sharedSources]);

  const handleDownloadSingle = useCallback(async (file: RemoteFile) => {
    closePreview();
    if (downloadSingleTimerRef.current) {
      clearTimeout(downloadSingleTimerRef.current);
    }
    downloadSingleTimerRef.current = setTimeout(() => {
      downloadSingleTimerRef.current = null;
      void handleDownloadFiles(new Set([file.path]));
    }, 300);
  }, [closePreview, handleDownloadFiles]);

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
        Alert.alert(
          'Completed with warnings',
          `Removed ${removedDb} database ${removedDb === 1 ? 'entry' : 'entries'} and deleted ${deletedDiskCount} ${deletedDiskCount === 1 ? 'file' : 'files'} from disk, but ${failedDiskPaths.length} ${failedDiskPaths.length === 1 ? 'file' : 'files'} could not be deleted from disk.`
        );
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
      Alert.alert(
        deleteDisk ? 'Delete Failed' : 'Remove Failed',
        sanitizeErrorMessage(err, deleteDisk ? 'Could not delete selected files from disk.' : 'Could not remove selected files from the list.')
      );
    } finally {
      if (restoreMountedRef.current) setIsManagingFiles(false);
    }
  }, [isPhoneBackupMode, isManagingFiles, selectedPaths, searchQuery, handleFetch, showManageFeedback]);

  const handleConfirmManageFiles = useCallback((deleteDisk: boolean) => {
    setManageMenuVisible(false);
    if (!isPhoneBackupMode || isManagingFiles || selectedPaths.size === 0) return;
    if (isOffline) {
      Alert.alert('Server Offline', 'Connect to the backup server to manage Phone backup files.');
      return;
    }
    const count = selectedPaths.size;
    const noun = count === 1 ? 'file' : 'files';
    if (deleteDisk) {
      Alert.alert(
        'Delete from disk?',
        `Permanently delete ${count} ${noun} from both the server disk and the Phone backup list? Re-uploading the ${noun} will add ${count === 1 ? 'it' : 'them'} back.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Delete from disk', style: 'destructive', onPress: () => { void executeManageSelectedFiles(true); } },
        ]
      );
    } else {
      Alert.alert(
        'Remove from backup list?',
        `Remove ${count} ${noun} from the Phone backup list? The actual ${noun} will stay on server disk and will reappear if uploaded again.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Remove', style: 'default', onPress: () => { void executeManageSelectedFiles(false); } },
        ]
      );
    }
  }, [isPhoneBackupMode, isManagingFiles, selectedPaths.size, isOffline, executeManageSelectedFiles]);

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
    const reelsToPlay: ReelItem[] = selectedVideoFiles.map((file, idx) => {
      const sourceKey = isShared ? (file.source_id ?? selectedSourceId ?? '') : (cfg?.deviceId || '');
      let previewUri = file.uri
        ? file.uri
        : cfg
          ? buildVideoPreviewUrl(cfg, file.path, sourceMode, file.source_id ?? selectedSourceId)
          : '';
      let thumbUri = file.thumb_uri
        ? file.thumb_uri
        : file.uri
          ? file.uri
          : cfg
            ? buildThumbnailUrl(cfg, file.path, sourceMode, file.source_id ?? selectedSourceId)
            : '';
      let downloadUrl = file.uri
        ? file.uri
        : cfg
          ? (isShared
              ? `http://:/shared//download?relative_path=&device_id=&token=`
              : `http://:/files/download?relative_path=&device_id=&token=`)
          : '';

      if (file.kind === 'share' && file.share_id != null && cfg) {
        previewUri = file.uri || buildSharePreviewUrl(cfg, file.share_id);
        thumbUri = file.thumb_uri || file.uri || buildShareThumbnailUrl(cfg, file.share_id);
        downloadUrl = file.uri || buildShareDownloadUrl(cfg, file.share_id);
      }

      const filename = file.path.split(/[/\\]/).pop() ?? file.path;
      const authorName = isShared
        ? (sharedSources.find(s => s.id === sourceKey)?.label || 'Shared Folder')
        : (cfg?.deviceId ? 'My Backup' : 'Phone Backup');

      return {
        reel_id: `custom_selection__`,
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
  }, [selectedVideoFiles, sourceMode, selectedSourceId, serverConfig, sharedSources, router]);

  const handleOpenFeedItemsInReels = useCallback(async (postItems: RemoteFile[]) => {
    const videos = postItems.filter(file => Boolean(file.is_video || getFileCategory(file.path) === 'video'));
    if (!videos.length) return;
    hapticSelection();
    const cfg = serverConfig || await getConfig().catch(() => null);
    if (!cfg && videos.some(file => !file.uri)) {
      Alert.alert('Server unavailable', 'Connect to the server to play these shared videos.');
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
  }, [serverConfig, selectedSourceId, router]);


  const warmPreviewUrl = useMemo(() => {
    if (!warmPreviewFile || !serverConfig || getFileCategory(warmPreviewFile.path) !== 'video') {
      return '';
    }
    if (warmPreviewFile.kind === 'share' && warmPreviewFile.share_id != null) {
      return buildSharePreviewUrl(serverConfig, warmPreviewFile.share_id);
    }
    if (warmPreviewFile.kind === 'shared') {
      return buildVideoPreviewUrl(serverConfig, warmPreviewFile.path, 'shared', warmPreviewFile.source_id ?? selectedSourceId);
    }
    return buildVideoPreviewUrl(serverConfig, warmPreviewFile.path, sourceMode, selectedSourceId);
  }, [warmPreviewFile, serverConfig, sourceMode, selectedSourceId]);

  const fetchDisabled = isFetching || isDownloading || isManagingFiles || (isOffline && !isLocalDriveSelection) ||
    (sourceMode === 'shared' && !selectedSourceId);

  const treeTotalCount = useMemo(
    () => (tree?.children ?? []).reduce((sum, node) => sum + (node.fileCount || (node.isFolder ? 0 : 1)), 0),
    [tree],
  );
  const libraryDisplayTotal = Math.max(files.length, treeTotalCount);
  const hasLibraryEntries = files.length > 0 || Boolean(tree?.children.length);

  // Single overall progress: finished files + current file byte fraction.
  const downloadPercent = useMemo(() => {
    if (!downloadProgress || downloadProgress.total <= 0) return 0;
    if (downloadProgress.fileName === 'Preparing…') return 0;
    const fileFraction =
      downloadProgress.bytesTotal > 0
        ? Math.min(downloadProgress.bytesWritten / downloadProgress.bytesTotal, 1)
        : 0;
    const overall = (downloadProgress.current + fileFraction) / downloadProgress.total;
    return Math.max(0, Math.min(Math.round(overall * 100), 100));
  }, [downloadProgress]);

  const isPreparingDownload = downloadProgress?.fileName === 'Preparing…';

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <View style={[statusBarFillStyle, { backgroundColor: colors.bg }]} />

      {/* Download progress banner — replaces page header while restoring */}
      {isDownloading && downloadProgress ? (
        <View style={[styles.progressContainer, { paddingTop: insets.top + Spacing.two }]}>
          <Text style={styles.progressText}>
            {isPreparingDownload
              ? 'Preparing download…'
              : `Downloading ${Math.min(downloadProgress.current + 1, downloadProgress.total)} / ${downloadProgress.total}`}
          </Text>
          <Text style={styles.progressSubtext} numberOfLines={1}>
            {isPreparingDownload ? 'Waiting for permission…' : downloadProgress.fileName}
          </Text>
          <View style={styles.progressBarBg}>
            <View style={[styles.progressBarFill, { width: `${downloadPercent}%` }]} />
          </View>
          <Text style={styles.progressPercentText}>{downloadPercent}%</Text>
        </View>
      ) : (
        /* Page Header — absolute+collapsible when browsing */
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
              onPress={handleFetch}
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
                {(['list', 'grid'] as const).map(mode => {
                  const active = libraryViewMode === mode;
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
                      accessibilityLabel={`${mode === 'grid' ? 'Grid' : 'List'} view`}
                    >
                      <AppIcon
                        androidName={mode === 'grid' ? 'grid_view' : 'view_list'}
                        iosName={mode === 'grid' ? 'square.grid.2x2' : 'list.bullet'}
                        color={active ? colors.primary : colors.textMuted}
                        size={15}
                      />
                      <Text style={[styles.viewModeButtonText, { color: active ? colors.primary : colors.textSecondary }]}>
                        {mode === 'grid' ? 'Grid' : 'List'}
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
                <View ref={moreBtnRef} collapsable={false}>
                  <TouchableOpacity
                    onPress={() => {
                      hapticLight();
                      if (manageMenuVisible) {
                        setManageMenuVisible(false);
                        return;
                      }
                      if (moreBtnRef.current?.measureInWindow) {
                        moreBtnRef.current.measureInWindow((_x, y, _w, h) => {
                          if (!restoreMountedRef.current || selectedPathsRef.current.size === 0) return;
                          const safeY = typeof y === 'number' ? y : insets.top + 130;
                          const safeH = typeof h === 'number' ? h : 34;
                          const computedTop = Math.min(Math.max(safeY + safeH + 6, insets.top + 56), SCREEN_H - 250);
                          setMenuAnchorTop(computedTop);
                          setManageMenuVisible(true);
                        });
                      } else {
                        setMenuAnchorTop(insets.top + 180);
                        setManageMenuVisible(true);
                      }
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
                </View>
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
      )}

      <View style={scrollAreaStyle}>
      {/* File Tree or Shared Feed List */}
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
          isFeedMode ? (
            <SharedFeedCard
              item={item as RemoteFile}
              serverConfig={serverConfig}
              sourceId={selectedSourceId!}
              onPreview={handlePreview}
              onWarmPreview={handleWarmPreview}
              onReact={handleToggleReaction}
              onOpenComments={setCommentsItem}
              onShowReactors={setReactorsItem}
              onManage={setManageGroupItem}
              onHide={handleHidePost}
              onOpenDeviceProfile={openDeviceFeed}
              onOpenReels={handleOpenFeedItemsInReels}
              colors={colors}
            />
          ) : libraryViewMode === 'grid' ? (() => {
            const node = item as unknown as TreeNode;
            const selState: 'none' | 'partial' | 'all' = node.isFolder
              ? folderSelectionState(node, selectedPaths)
              : (selectedPaths.has(node.key) ? 'all' : 'none');
            const isSelected = selState === 'all';
            const isPartial = selState === 'partial';
            const isLoadingSelection = loadingNodeKeys.has(node.key);
            const category = node.isFolder ? 'other' : getFileCategory(node.name);
            const file = node.file;
            const isMissingOnDisk = Boolean(file?.missing_on_disk);
            const thumbUrl = !isMissingOnDisk && file && (category === 'image' || category === 'video') && serverConfig
              ? buildThumbnailUrl(serverConfig, file.path, sourceMode, sourceMode === 'shared' ? selectedSourceId : undefined)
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
              <Pressable
                style={[styles.gridTile, { backgroundColor: colors.surface, borderColor: (isSelected || isPartial) ? colors.primary : colors.surfaceBorder }]}
                onPress={press}
                onPressIn={() => file && handleWarmPreview(file)}
                onLongPress={() => selectionMode ? void handleToggleNode(node) : void handleEnterSelectionMode(node)}
                delayLongPress={400}
                android_ripple={{ color: colors.primarySoft }}
                accessibilityRole="button"
                accessibilityState={selectionMode ? { selected: isSelected, busy: isLoadingSelection } : undefined}
                accessibilityLabel={node.isFolder ? (selectionMode ? `Toggle folder ${node.name}` : `Open folder ${node.name}`) : `Preview ${node.name}`}
              >
                <View style={[styles.gridTileMedia, { backgroundColor: isMissingOnDisk ? colors.warningSoft : colors.surfaceSoft }]}>
                  {thumbUrl ? <Image source={{ uri: thumbUrl }} style={styles.gridTileImage} contentFit="cover" transition={120} /> : (
                    <AppIcon
                      androidName={node.isFolder ? 'folder' : (isMissingOnDisk ? 'cloud_off' : categoryMeta(category).icon)}
                      iosName={node.isFolder ? 'folder.fill' : (isMissingOnDisk ? 'icloud.slash' : categoryMeta(category).iosIcon)}
                      color={node.isFolder ? colors.primary : (isMissingOnDisk ? colors.warning : colors.textMuted)}
                      size={node.isFolder ? 36 : 30}
                    />
                  )}
                  {isMissingOnDisk && (
                    <View style={[styles.gridMissingBadge, { backgroundColor: colors.warningSoft, borderColor: colors.warningBorder }]}>
                      <Text style={[styles.gridMissingBadgeText, { color: colors.warning }]}>Missing</Text>
                    </View>
                  )}
                  {!node.isFolder && category === 'video' && (
                    <View style={styles.gridVideoBadge}><AppIcon androidName="play_arrow" iosName="play.fill" color="#fff" size={17} /></View>
                  )}
                  {selectionMode && (
                    <View
                      style={[
                        styles.gridSelectBadge,
                        isSelected && { backgroundColor: colors.primary, borderColor: colors.primary },
                        isPartial && { backgroundColor: colors.primarySoft, borderColor: colors.primary },
                      ]}
                    >
                      {isLoadingSelection ? (
                        <ActivityIndicator
                          size="small"
                          color={isPartial ? colors.primary : colors.white}
                          style={styles.gridSelectSpinner}
                        />
                      ) : isSelected ? (
                        <AppIcon androidName="check" iosName="checkmark" color="#fff" size={13} />
                      ) : isPartial ? (
                        <View style={styles.gridPartialDash} />
                      ) : null}
                    </View>
                  )}
                </View>
                <Text style={[styles.gridTileName, { color: colors.text }]} numberOfLines={2}>{node.name}</Text>
                <Text style={[styles.gridTileMeta, { color: colors.textMuted }]} numberOfLines={1}>
                  {node.isFolder ? `${node.fileCount} ${node.fileCount === 1 ? 'file' : 'files'}` : formatSize(file?.size || 0)}
                </Text>
              </Pressable>
            );
          })() : (
            <TreeNodeView
              node={(item as FlatRow).node}
              depth={(item as FlatRow).depth}
              isExpanded={expandedKeys.has((item as FlatRow).node.key)}
              selectedPaths={selectedPaths}
              selectionMode={selectionMode}
              isLoadingSelection={loadingNodeKeys.has((item as FlatRow).node.key)}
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
            paddingTop: isDownloading ? Spacing.two : containerPaddingTop + Spacing.two,
            paddingBottom: BottomTabInset + Spacing.eight,
          },
          isFeedMode && { paddingHorizontal: 0 },
          !isFeedMode && libraryViewMode === 'grid' && styles.gridListContent,
        ]}
        showsVerticalScrollIndicator={false}
        onScroll={isDownloading ? undefined : onListScroll}
        onScrollEndDrag={isDownloading ? undefined : onListScrollEndDrag}
        onMomentumScrollEnd={isDownloading ? undefined : onListMomentumScrollEnd}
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
        removeClippedSubviews={isFeedMode}
        initialNumToRender={24}
        maxToRenderPerBatch={24}
        updateCellsBatchingPeriod={50}
        windowSize={9}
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
          isFeedMode && isFetching && files.length === 0 && serverStatus !== 'disconnected' ? (
            <View accessibilityLabel="Loading feed" style={{ paddingHorizontal: Spacing.four, paddingTop: Spacing.three }}>
              {[0, 1, 2].map((item) => (
                <View
                  key={item}
                  style={{
                    marginBottom: Spacing.four,
                    padding: Spacing.three,
                    borderRadius: Radius.lg,
                    backgroundColor: colors.surface,
                    borderWidth: 1,
                    borderColor: colors.surfaceBorder,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: Spacing.three }}>
                    <View style={{ width: 38, height: 38, borderRadius: Radius.full, backgroundColor: colors.surfaceSoft }} />
                    <View style={{ flex: 1, marginLeft: Spacing.two }}>
                      <View style={{ width: '48%', height: 12, borderRadius: Radius.full, backgroundColor: colors.surfaceSoft, marginBottom: Spacing.one }} />
                      <View style={{ width: '30%', height: 9, borderRadius: Radius.full, backgroundColor: colors.surfaceSoft }} />
                    </View>
                  </View>
                  <View style={{ width: '100%', height: 220, borderRadius: Radius.md, backgroundColor: colors.surfaceSoft }} />
                  <View style={{ width: '72%', height: 11, borderRadius: Radius.full, backgroundColor: colors.surfaceSoft, marginTop: Spacing.three }} />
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
                  <AppIcon androidName="folder_open" iosName="folder" color="#fff" size={16} />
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
                  <AppIcon androidName="post_add" iosName="square.and.arrow.up.on.square" color="#fff" size={16} />
                  <Text style={styles.emptyCtaBtnText}>Share something</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : null
        }
      />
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
        const isDownloadDisabled = isOffline && !hasOnlyLocalFiles && !isLocalDriveSelection;
        const isShareDisabled = isOffline;

        const onSharePress = () => {
          hapticLight();
          if (selectedPaths.size > MAX_SHARE_POST_FILES) {
            Alert.alert('Too many files', `You can share up to ${MAX_SHARE_POST_FILES} files in a single post.`);
            return;
          }
          setShareModalVisible(true);
        };

        if (allSelectedMissing) {
          return (
            <View collapsable={false} style={[styles.fabContainer, { bottom: BottomTabInset + Spacing.four }]}>
              <TouchableOpacity
                activeOpacity={0.82}
                style={[styles.fabBtn, { backgroundColor: colors.surface, borderWidth: 1.5, borderColor: colors.warningBorder }, isOffline && styles.disabledBtn]}
                onPress={() => { hapticLight(); handleConfirmManageFiles(false); }}
                disabled={isOffline}
                accessibilityRole="button"
                accessibilityLabel="Remove selected missing files from backup list"
              >
                <AppIcon androidName="delete_sweep" iosName="minus.circle" color={colors.warning} size={18} />
                <Text style={[styles.fabShareText, { color: colors.warning }]}>Remove</Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.82}
                style={[styles.fabBtn, { backgroundColor: colors.error }, isOffline && styles.disabledBtn]}
                onPress={() => { hapticLight(); handleConfirmManageFiles(true); }}
                disabled={isOffline}
                accessibilityRole="button"
                accessibilityLabel="Delete selected files from server disk and backup list"
              >
                <AppIcon androidName="delete_forever" iosName="trash.fill" color={colors.white} size={18} />
                <Text style={styles.fabDownloadText}>Delete</Text>
              </TouchableOpacity>
            </View>
          );
        }

        return (
          <View collapsable={false} style={[styles.fabContainer, { bottom: BottomTabInset + Spacing.four }]}>
            <TouchableOpacity
              activeOpacity={0.82}
              style={[styles.fabBtn, styles.fabShareBtn, isShareDisabled && styles.disabledBtn]}
              onPress={onSharePress}
              disabled={isShareDisabled}
              accessibilityRole="button"
              accessibilityLabel="Share selected files"
            >
              <AppIcon androidName="share" iosName="square.and.arrow.up" color={colors.primary} size={18} />
              <Text style={[styles.fabShareText, { color: colors.primary }]}>Share</Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.85}
              style={[styles.fabBtn, styles.fabDownloadBtn, isDownloadDisabled && styles.disabledBtn]}
              onPress={handleDownload}
              accessibilityRole="button"
              accessibilityLabel="Download selected files"
            >
              <AppIcon androidName="download" iosName="arrow.down.circle" color={colors.white} size={18} />
              <Text style={styles.fabDownloadText}>Download</Text>
            </TouchableOpacity>
          </View>
        );
      })()}

      {/* Preview Modal — Zero-Blink Gesture-First Lightbox (no arrows, no zoom buttons) */}
      <VideoPreviewPreloader uri={warmPreviewUrl} />
      {previewFile && (() => {
        const activeList = isFeedMode && feedPreviewItems && feedPreviewItems.length > 0 ? feedPreviewItems : previewableFiles;
        const lightboxItems: LightboxMediaItem[] = activeList.map((f, idx) => {
          const cat = getFileCategory(f.path);
          const name = f.path.split(/[/\\]/).pop() ?? f.path;
          const isShare = f.kind === 'share' && f.share_id != null;
          const isShared = f.kind === 'shared';
          const uri = (f as any).uri
            ? (f as any).uri
            : !serverConfig
              ? ''
              : isShare
                ? (cat === 'video' ? buildSharePreviewUrl(serverConfig, f.share_id!) : buildShareDownloadUrl(serverConfig, f.share_id!))
                : isShared
                  ? (cat === 'video' ? buildVideoPreviewUrl(serverConfig, f.path, 'shared', f.source_id ?? selectedSourceId) : buildPreviewUrl(serverConfig, f.path, 'shared', f.source_id ?? selectedSourceId))
                  : (cat === 'video' ? buildVideoPreviewUrl(serverConfig, f.path, sourceMode, selectedSourceId) : buildPreviewUrl(serverConfig, f.path, sourceMode, selectedSourceId));
          const thumbUri = (f as any).thumb_uri
            ? (f as any).thumb_uri
            : !serverConfig
              ? ''
              : isShare
                ? buildShareThumbnailUrl(serverConfig, f.share_id!)
                : isShared
                  ? buildThumbnailUrl(serverConfig, f.path, 'shared', f.source_id ?? selectedSourceId)
                  : buildThumbnailUrl(serverConfig, f.path, sourceMode, selectedSourceId);
          return {
            key: f.share_id != null ? `share:${f.share_id}` : `${f.source_id ?? sourceMode}:${f.path}:${idx}`,
            uri,
            thumbUri,
            title: name,
            metaText: `${formatSize(f.size)} · ${formatDate(f.uploaded_time ?? f.modified_time)}`,
            isVideo: cat === 'video',
            isAudio: cat === 'audio',
            isUnsupported: cat === 'other',
            raw: f,
          };
        });
        return (
          <MediaLightbox
            visible
            items={lightboxItems}
            initialIndex={Math.max(0, previewIndex)}
            onClose={closePreview}
            onIndexChange={handlePreviewNavigate}
            onDownload={(item) => handleDownloadSingle(item.raw as RemoteFile)}
            onShare={!isFeedMode ? (item) => handleShareFromPreview(item.raw as RemoteFile) : undefined}
            renderCustomMedia={(item, isActive) => {
              const targetFile = item.raw as RemoteFile;
              const targetName = item.title || targetFile.path;
              const isShare = targetFile.kind === 'share' && targetFile.share_id != null;
              const isShared = targetFile.kind === 'shared';
              const originalUri = (targetFile as any).uri
                ? (targetFile as any).uri
                : !serverConfig
                  ? ''
                  : isShare
                    ? buildShareDownloadUrl(serverConfig, targetFile.share_id!)
                    : isShared
                      ? buildPreviewUrl(serverConfig, targetFile.path, 'shared', targetFile.source_id ?? selectedSourceId)
                      : buildPreviewUrl(serverConfig, targetFile.path, sourceMode, selectedSourceId);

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
        );
      })()}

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
              updated.is_video = first.is_video;
              updated.size = updated.group_items.reduce((acc, it) => acc + (it.size || 0), 0);
              updated.modified_time = first.modified_time;
            }
            return updated;
          };
          setFiles(prev => prev.map(updateItem).filter((f): f is RemoteFile => f != null));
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
        mediaId={commentsItem?.media_id ?? (commentsItem as any)?.group_id ?? (commentsItem as any)?.share_id}
        scope="post"
        isOwner={Boolean(
          commentsItem?.is_own_post ||
          (serverConfig?.deviceId && commentsItem?.shared_by_device_id === serverConfig.deviceId),
        )}
        onClose={() => setCommentsItem(null)}
        onCountChange={(_count, delta) => {
          const mid = commentsItem?.media_id ?? (commentsItem as any)?.group_id ?? (commentsItem as any)?.share_id;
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

      {/* Phone Backup Selection Actions Dropdown (vertical 3-dot menu) */}
      <Modal
        visible={manageMenuVisible && isPhoneBackupMode && selectedPaths.size > 0}
        transparent
        animationType="fade"
        onRequestClose={() => setManageMenuVisible(false)}
      >
        <Pressable
          style={styles.manageMenuOverlay}
          onPress={() => setManageMenuVisible(false)}
        >
          <Pressable
            onPress={() => {}}
            style={[
              styles.manageMenuCard,
              {
                top: menuAnchorTop ?? (insets.top + 180),
                backgroundColor: colors.surfaceElevated,
                borderColor: colors.surfaceBorder,
              },
            ]}
          >
            <Text style={[styles.manageMenuHeader, { color: colors.textMuted }]}>
              PHONE BACKUP · {selectedPaths.size} {selectedPaths.size === 1 ? 'FILE' : 'FILES'} SELECTED
            </Text>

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
          </Pressable>
        </Pressable>
      </Modal>

      {/* Reactors list on a feed item */}
      <ReactorsListSheet
        visible={reactorsItem !== null}
        mediaId={reactorsItem?.media_id ?? (reactorsItem as any)?.group_id ?? (reactorsItem as any)?.share_id}
        colors={colors}
        onClose={() => setReactorsItem(null)}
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
      gap: 4,
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: Radius.full,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    viewModeButtonText: { fontSize: TextScale.xs, fontWeight: '700' },
    gridListContent: { paddingHorizontal: Spacing.two, paddingBottom: BottomTabInset + Spacing.eight },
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
    gridSelectBadge: { position: 'absolute', top: 6, right: 6, width: 23, height: 23, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.45)', borderWidth: 1.5, borderColor: '#fff' },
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
    manageMenuOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0, 0, 0, 0.28)',
    },
    manageMenuCard: {
      position: 'absolute',
      right: Spacing.four,
      width: Math.min(SCREEN_W - Spacing.eight, 316),
      borderRadius: Radius.lg,
      borderWidth: 1,
      paddingVertical: Spacing.two,
      ...Shadows.soft,
    },
    manageMenuHeader: {
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 0.6,
      paddingHorizontal: Spacing.four,
      paddingTop: Spacing.one,
      paddingBottom: Spacing.two,
    },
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
    emptyCtaBtnText: { fontSize: TextScale.sm, fontWeight: '800', color: '#fff' },

    progressContainer: {
      backgroundColor: colors.surface, paddingHorizontal: Spacing.five,
      paddingBottom: Spacing.three, borderBottomWidth: 1, borderBottomColor: colors.surfaceBorder,
    },
    progressText: { fontSize: TextScale.sm, fontWeight: '700', color: colors.text, marginBottom: Spacing.one },
    progressSubtext: { fontSize: TextScale.xs, color: colors.textSecondary, marginBottom: Spacing.two },
    progressBarBg: { height: 6, backgroundColor: colors.surfaceBorder, borderRadius: Radius.full, overflow: 'hidden' },
    progressBarFill: { height: '100%', backgroundColor: colors.primary, borderRadius: Radius.full },
    progressPercentText: {
      fontSize: TextScale.xs, fontWeight: '600', color: colors.textSecondary,
      marginTop: Spacing.one, textAlign: 'right',
    },
  });

// ─────────────────────────────────────────────────────────────────────────────
// Preview Modal Styles
// ─────────────────────────────────────────────────────────────────────────────

const pvStyles = StyleSheet.create({
  root: { flex: 1, position: 'relative' },
  topBar: {
    position: 'absolute', top: 0, left: 0, right: 0,
    flexDirection: 'row', alignItems: 'center', gap: Spacing.two,
    paddingHorizontal: Spacing.four, paddingBottom: Spacing.three, zIndex: 10,
  },
  topBarCenter: { flex: 1, alignItems: 'center' },
  topBarTitle: {
    color: '#fff', fontSize: TextScale.sm, fontWeight: '600',
    textAlign: 'center',
  },
  topBarCounter: {
    color: 'rgba(255,255,255,0.5)', fontSize: TextScale.xs, textAlign: 'center', marginTop: 1,
  },
  topBarRightActions: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.one,
  },
  topBarBtn: {
    padding: Spacing.two, borderRadius: Radius.md,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  downloadBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: Spacing.three },
  downloadBtnText: { color: '#fff', fontSize: TextScale.sm, fontWeight: '600' },

  zoomPill: {
    position: 'absolute', top: 90, alignSelf: 'center', zIndex: 15,
    backgroundColor: 'rgba(0,0,0,0.75)', paddingHorizontal: Spacing.four, paddingVertical: Spacing.two,
    borderRadius: Radius.full, borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)',
  },
  zoomPillText: { color: '#fff', fontSize: TextScale.xs, fontWeight: '600' },

  contentArea: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    justifyContent: 'center', alignItems: 'center',
  },
  transitionLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  zoomWrap: { justifyContent: 'center', alignItems: 'center' },
  imgLoadingOverlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    justifyContent: 'center', alignItems: 'center',
    gap: Spacing.three,
  },

  navArrowLeft: {
    position: 'absolute',
    left: 8,
    top: '50%',
    marginTop: -24,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 20,
  },
  navArrowRight: {
    position: 'absolute',
    right: 8,
    top: '50%',
    marginTop: -24,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 20,
  },
  navArrowBtnInner: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  // For video: force full opacity so arrows are always visible (position stays centered, same as photos).
  navArrowVideoPosition: { opacity: 1 },

  bottomBar: {
    position: 'absolute', bottom: 0, left: 0, right: 0, zIndex: 10,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: Spacing.five, paddingTop: Spacing.two, gap: 6,
  },
  bottomSize: { color: 'rgba(255,255,255,0.7)', fontSize: TextScale.xs },
  bottomDot: { color: 'rgba(255,255,255,0.4)', fontSize: TextScale.xs },
  bottomDate: { color: 'rgba(255,255,255,0.7)', fontSize: TextScale.xs },

  centeredBox: { alignItems: 'center', gap: Spacing.three, padding: Spacing.six },
  loadingText: { fontSize: TextScale.sm, marginTop: Spacing.two },
  errorText: { fontSize: TextScale.base, fontWeight: '700' },
  errorSub: { fontSize: TextScale.sm, textAlign: 'center' },

  imageFull: { width: SCREEN_W, height: SCREEN_H },

  videoContainer: { width: SCREEN_W, height: SCREEN_H },
  videoFull: { width: '100%', height: '100%' },
  videoLoadingText: { color: '#fff', fontSize: TextScale.sm, fontWeight: '600' },
  // Legacy single-row bar — kept so any remaining references compile
  videoControlsBar: {
    position: 'absolute',
    left: Spacing.six,
    right: Spacing.six,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  videoPlayBtn: {
    width: 36, height: 36, borderRadius: 18,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  videoProgressBg: {
    flex: 1, height: 4,
    backgroundColor: 'rgba(255,255,255,0.25)',
    borderRadius: Radius.full,
    overflow: 'hidden',
  },
  videoProgressFill: { height: '100%', backgroundColor: '#fff', borderRadius: Radius.full },
  videoTimeText: { color: 'rgba(255,255,255,0.85)', fontSize: TextScale.xs, fontWeight: '600' },

  // ── Full-featured controls panel ──────────────────────────────────────────
  videoControlsPanel: {
    position: 'absolute',
    left: 0,
    right: 0,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
    paddingTop: Spacing.three,
    backgroundColor: 'rgba(0,0,0,0.55)',
    gap: Spacing.two,
  },

  // Seekbar row
  videoSeekRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: 2,
  },
  videoTimeLabel: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: TextScale.xs,
    fontWeight: '600',
    minWidth: 36,
    textAlign: 'center',
  },
  videoSeekTrackWrap: {
    flex: 1,
    height: 28,          // tall hit area; visual bar is inset via padding
    justifyContent: 'center',
    position: 'relative',
  },
  videoSeekTrackBg: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 3,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(255,255,255,0.25)',
    top: '50%',
    marginTop: -1.5,
  },
  videoSeekTrackFill: {
    position: 'absolute',
    left: 0,
    height: 3,
    borderRadius: Radius.full,
    backgroundColor: '#fff',
    top: '50%',
    marginTop: -1.5,
  },
  videoSeekThumb: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#fff',
    top: '50%',
    marginTop: -7,
    marginLeft: -7,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.4,
    shadowRadius: 3,
    elevation: 4,
  },
  videoSeekThumbActive: {
    width: 18,
    height: 18,
    borderRadius: 9,
    marginTop: -9,
    marginLeft: -9,
    backgroundColor: '#4CA8FF',
  },

  // Buttons row
  videoButtonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.one,
  },
  videoCtrlBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoPlayBtnLarge: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.5)',
  },
  videoDurationText: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: TextScale.xs,
    fontWeight: '600',
  },
  externalMediaPlayer: {
    width: SCREEN_W,
    alignItems: 'center',
    paddingHorizontal: Spacing.seven,
    gap: Spacing.three,
  },
  externalMediaIcon: {
    width: 88,
    height: 88,
    borderRadius: Radius.xxl,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  externalMediaTitle: { color: '#fff', fontSize: TextScale.md, fontWeight: '800' },
  externalMediaBody: { color: 'rgba(255,255,255,0.7)', fontSize: TextScale.sm, textAlign: 'center' },
  externalMediaButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    marginTop: Spacing.one,
    paddingHorizontal: Spacing.five,
    paddingVertical: Spacing.three,
    borderRadius: Radius.full,
    backgroundColor: '#2678E8',
  },
  externalMediaButtonText: { color: '#fff', fontSize: TextScale.sm, fontWeight: '800' },

  audioPlayer: { alignItems: 'center', padding: Spacing.six, gap: Spacing.four, width: SCREEN_W },
  audioIconWrap: { width: 100, height: 100, borderRadius: 50, alignItems: 'center', justifyContent: 'center' },
  audioFileName: { color: '#fff', fontSize: TextScale.base, fontWeight: '600', textAlign: 'center', paddingHorizontal: Spacing.six },
  audioProgressBg: { width: SCREEN_W * 0.8, height: 4, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: Radius.full, overflow: 'hidden' },
  audioProgressFill: { height: '100%', borderRadius: Radius.full },
  audioTimings: { flexDirection: 'row', justifyContent: 'space-between', width: SCREEN_W * 0.8 },
  audioTime: { color: 'rgba(255,255,255,0.6)', fontSize: TextScale.xs },
  audioPlayBtn: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', marginTop: Spacing.two },

  metaCard: { alignItems: 'center', padding: Spacing.six, gap: Spacing.four, width: SCREEN_W * 0.9 },
  metaIconWrap: { width: 96, height: 96, borderRadius: Radius.xxl, alignItems: 'center', justifyContent: 'center' },
  metaFileName: { fontSize: TextScale.base, fontWeight: '700', textAlign: 'center', color: '#fff' },
  metaTable: { width: '100%', borderRadius: Radius.lg, borderWidth: 1, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.07)' },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: Spacing.four, paddingVertical: Spacing.three },
  metaLabel: { fontSize: TextScale.sm, color: 'rgba(255,255,255,0.5)' },
  metaValue: { fontSize: TextScale.sm, fontWeight: '600', color: '#fff' },
  metaNote: { fontSize: TextScale.xs, textAlign: 'center', color: 'rgba(255,255,255,0.45)', lineHeight: 18 },
});
