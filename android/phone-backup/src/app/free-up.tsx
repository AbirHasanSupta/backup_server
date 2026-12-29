import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  StatusBar,
  FlatList,
  RefreshControl,
  TextInput,
  ScrollView,
  BackHandler,
} from 'react-native';
import { Image } from 'expo-image';
import * as FileSystem from 'expo-file-system/legacy';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { AppColors, Colors, Spacing, Radius, TextScale, Shadows } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet, ConfirmDialog, useToast } from '@/components/ui';
import { MediaLightbox, LightboxMediaItem } from '@/components/MediaLightbox';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { AnimatedListItem } from '@/components/AnimatedListItem';
import { useAppTheme } from '@/hooks/use-app-theme';
import { hapticLight, hapticMedium, hapticSuccess, hapticError, hapticSelection } from '@/utils/haptics';
import { formatCaptureDateTime } from '@/utils/dateFormat';
import {
  computeCleanupCandidates,
  getCleanupCandidateFiles,
  invalidateCleanupCache,
  reportDeletedFiles,
  markAsCleanedLocally,
  formatFreeUpBytes,
  getFileCategory,
} from '../../freeUpStorage';

// ─── Video preview module ─────────────────────────────────────────────────────

type ExpoVideoModule = typeof import('expo-video');
let expoVideoModule: ExpoVideoModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional native module
  expoVideoModule = require('expo-video') as ExpoVideoModule;
} catch {
  expoVideoModule = null;
}

// ─── Types & Helpers ──────────────────────────────────────────────────────────

type CandidateFile = {
  uri: string;
  relativePath: string;
  name: string;
  modifiedTime: number;
  size: number;
  file_id?: number | null;
};

type FilterTab = 'all' | 'image' | 'video' | 'large' | 'older';
type SortOption = 'largest' | 'newest' | 'oldest' | 'smallest';

const LARGE_FILE_THRESHOLD = 50 * 1024 * 1024; // 50 MB
const THIRTY_DAYS_SEC = 30 * 24 * 60 * 60;

function formatDate(ts: number): string {
  if (!ts) return '';
  // modifiedTime may be ms (MediaStore) or seconds — dateFormat auto-detects.
  return formatCaptureDateTime(ts, ts < 1e12);
}

function getDisplayName(file: CandidateFile): string {
  return file.name || file.relativePath.split('/').pop() || file.relativePath;
}

function getFolderLabel(relativePath: string): string {
  const parts = relativePath.split('/');
  return parts.length > 1 ? parts[0] : 'Device';
}

function fileKey(file: CandidateFile): string {
  return file.uri || `${file.relativePath}|${file.modifiedTime || 0}|${file.size || 0}`;
}

async function copySafToCache(uri: string, name: string): Promise<string | null> {
  const safeName = name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const cacheUri = `${FileSystem.cacheDirectory}freeup_preview_${Date.now()}_${safeName}`;
  try {
    await FileSystem.StorageAccessFramework.copyAsync({ from: uri, to: cacheUri });
    return cacheUri;
  } catch {
    return null;
  }
}

// ─── Thumbnail component ──────────────────────────────────────────────────────

const FileThumbnail = React.memo(function FileThumbnail({
  file,
  colors,
  styles,
}: {
  file: CandidateFile;
  colors: AppColors;
  styles: ReturnType<typeof createStyles>;
}) {
  const category = getFileCategory(getDisplayName(file));
  if (category === 'image') {
    return (
      <Image
        source={{ uri: file.uri }}
        style={styles.thumbnail}
        contentFit="cover"
        cachePolicy="memory"
        transition={0}
      />
    );
  }
  return (
    <View style={[styles.thumbnail, styles.thumbnailPlaceholder, { backgroundColor: colors.surfaceSoft }]}>
      <AppIcon
        androidName={category === 'video' ? 'play_circle' : 'insert_drive_file'}
        iosName={category === 'video' ? 'play.circle.fill' : 'doc.fill'}
        color={category === 'video' ? colors.primary : colors.textMuted}
        size={26}
        fallback={category === 'video' ? '▶' : '📄'}
      />
    </View>
  );
});

// ─── Main screen ─────────────────────────────────────────────────────────────

export default function FreeUpScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const { showToast } = useToast();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [singleDeleteTarget, setSingleDeleteTarget] = useState<CandidateFile | null>(null);

  const [files, setFiles] = useState<CandidateFile[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [sortOption, setSortOption] = useState<SortOption>('largest');
  const [searchQuery, setSearchQuery] = useState('');
  const [scanning, setScanning] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteProgress, setDeleteProgress] = useState({ done: 0, total: 0, freedBytes: 0 });
  const [refreshing, setRefreshing] = useState(false);
  const [hasScanned, setHasScanned] = useState(false);
  const [referenceTime, setReferenceTime] = useState(() => Date.now());
  const [statusMsg, setStatusMsg] = useState('');
  const [confirmVisible, setConfirmVisible] = useState(false);
  const [sortModalVisible, setSortModalVisible] = useState(false);

  // Preview state
  const [previewFile, setPreviewFile] = useState<CandidateFile | null>(null);
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const shouldStopRef = useRef(false);
  const scanningRef = useRef(false);
  const deletingRef = useRef(false);
  const mountedRef = useRef(true);
  const previewGenRef = useRef(0);
  const previewUriRef = useRef<string | null>(null);
  const previewFileRef = useRef<CandidateFile | null>(null);
  const confirmVisibleRef = useRef(false);
  const sortModalVisibleRef = useRef(false);
  const closePreviewRef = useRef<() => void>(() => {});

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewGenRef.current += 1;
    };
  }, []);

  useFocusEffect(useCallback(() => {
    previewFileRef.current = previewFile;
    confirmVisibleRef.current = confirmVisible;
    sortModalVisibleRef.current = sortModalVisible;
  }, [previewFile, confirmVisible, sortModalVisible]));

  // ─── Scan ────────────────────────────────────────────────────────────────

  const scan = useCallback(async (isRefresh = false) => {
    if (scanningRef.current || deletingRef.current) return;
    shouldStopRef.current = false;
    scanningRef.current = true;
    if (isRefresh) setRefreshing(true);
    else setScanning(true);
    setStatusMsg('Scanning backed-up files…');

    try {
      const cached = getCleanupCandidateFiles() as CandidateFile[];
      if (cached.length > 0 && !isRefresh) {
        setFiles(cached);
        // Safety: never auto-select all files for deletion on entry.
        setSelected(new Set());
        setHasScanned(true);
        setStatusMsg('');
        return;
      }

      const result = await computeCleanupCandidates({
        onProgress: (detail: any) => {
          if (detail?.phase === 'scanning') {
            const n = (detail.files || 0) + (detail.skipped || 0);
            setStatusMsg(n ? `Scanning… ${n.toLocaleString()} files found` : 'Scanning backed-up files…');
          }
        },
        shouldStop: () => shouldStopRef.current,
      });

      if (!mountedRef.current) return;
      if (!result) {
        setStatusMsg('Scan was interrupted.');
        return;
      }

      const resultFiles = result.files as CandidateFile[];
      setFiles(resultFiles);
      setSelected(new Set());
      setHasScanned(true);
      setReferenceTime(Date.now());
      setStatusMsg('');
      if (!isRefresh && resultFiles.length > 0) {
        hapticSuccess();
      }
    } catch (err: any) {
      if (mountedRef.current) {
        setStatusMsg(err?.message || 'Scan failed');
      }
    } finally {
      scanningRef.current = false;
      if (mountedRef.current) {
        setScanning(false);
        setRefreshing(false);
      }
    }
  }, []);

  useFocusEffect(useCallback(() => {
    const cached = getCleanupCandidateFiles() as CandidateFile[];
    if (cached.length > 0) {
      setFiles(cached);
      setSelected(new Set());
      setHasScanned(true);
    }
    const backSub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (previewFileRef.current) {
        closePreviewRef.current();
        return true;
      }
      if (confirmVisibleRef.current) {
        setConfirmVisible(false);
        return true;
      }
      if (sortModalVisibleRef.current) {
        setSortModalVisible(false);
        return true;
      }
      return false;
    });
    return () => {
      backSub.remove();
      shouldStopRef.current = true;
      if (previewUriRef.current) {
        FileSystem.deleteAsync(previewUriRef.current, { idempotent: true }).catch(() => {});
        previewUriRef.current = null;
      }
    };
  }, []));

  const onRefresh = useCallback(() => {
    invalidateCleanupCache();
    scan(true);
  }, [scan]);

  // ─── Filter & Sort Calculations ──────────────────────────────────────────

  const countsAndSizes = useMemo(() => {
    let totalBytes = 0;
    let photoBytes = 0;
    let photoCount = 0;
    let videoBytes = 0;
    let videoCount = 0;
    let largeBytes = 0;
    let largeCount = 0;
    let olderBytes = 0;
    let olderCount = 0;

    const nowSec = referenceTime / 1000;
    const thresholdSec = nowSec - THIRTY_DAYS_SEC;

    for (const f of files) {
      const sz = Number(f.size) || 0;
      const mtimeSec = f.modifiedTime > 1e11 ? f.modifiedTime / 1000 : f.modifiedTime;
      totalBytes += sz;
      const cat = getFileCategory(getDisplayName(f));
      if (cat === 'image') {
        photoBytes += sz;
        photoCount += 1;
      } else if (cat === 'video') {
        videoBytes += sz;
        videoCount += 1;
      }

      if (sz >= LARGE_FILE_THRESHOLD) {
        largeBytes += sz;
        largeCount += 1;
      }

      if (mtimeSec > 0 && mtimeSec <= thresholdSec) {
        olderBytes += sz;
        olderCount += 1;
      }
    }

    return {
      totalCount: files.length,
      totalBytes,
      photoCount,
      photoBytes,
      videoCount,
      videoBytes,
      largeCount,
      largeBytes,
      olderCount,
      olderBytes,
    };
  }, [files, referenceTime]);

  const filteredAndSortedFiles = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const nowSec = referenceTime / 1000;
    const thresholdSec = nowSec - THIRTY_DAYS_SEC;

    let list = files.filter((f) => {
      if (query) {
        const name = getDisplayName(f).toLowerCase();
        const path = f.relativePath.toLowerCase();
        if (!name.includes(query) && !path.includes(query)) return false;
      }

      if (activeTab === 'image') {
        return getFileCategory(getDisplayName(f)) === 'image';
      }
      if (activeTab === 'video') {
        return getFileCategory(getDisplayName(f)) === 'video';
      }
      if (activeTab === 'large') {
        return (Number(f.size) || 0) >= LARGE_FILE_THRESHOLD;
      }
      if (activeTab === 'older') {
        const mtimeSec = f.modifiedTime > 1e11 ? f.modifiedTime / 1000 : f.modifiedTime;
        return mtimeSec > 0 && mtimeSec <= thresholdSec;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortOption === 'largest') return (Number(b.size) || 0) - (Number(a.size) || 0);
      if (sortOption === 'smallest') return (Number(a.size) || 0) - (Number(b.size) || 0);
      if (sortOption === 'newest') return (b.modifiedTime || 0) - (a.modifiedTime || 0);
      if (sortOption === 'oldest') return (a.modifiedTime || 0) - (b.modifiedTime || 0);
      return 0;
    });

    return list;
  }, [files, activeTab, sortOption, searchQuery, referenceTime]);

  // ─── Selection ───────────────────────────────────────────────────────────

  const visibleKeys = useMemo(() => new Set(filteredAndSortedFiles.map(fileKey)), [filteredAndSortedFiles]);
  const visibleSelectedCount = useMemo(() => {
    let c = 0;
    for (const k of visibleKeys) {
      if (selected.has(k)) c++;
    }
    return c;
  }, [visibleKeys, selected]);

  const allVisibleSelected = filteredAndSortedFiles.length > 0 && visibleSelectedCount === filteredAndSortedFiles.length;

  const toggleSelectAllVisible = useCallback(() => {
    hapticLight();
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const k of visibleKeys) next.delete(k);
      } else {
        for (const k of visibleKeys) next.add(k);
      }
      return next;
    });
  }, [allVisibleSelected, visibleKeys]);

  const toggleFile = useCallback((file: CandidateFile) => {
    hapticSelection();
    setSelected((prev) => {
      const next = new Set(prev);
      const k = fileKey(file);
      if (next.has(k)) next.delete(k); else next.add(k);
      return next;
    });
  }, []);

  // ─── Preview Modal ───────────────────────────────────────────────────────

  const openPreview = useCallback(async (file: CandidateFile) => {
    const gen = ++previewGenRef.current;
    hapticLight();
    if (previewUriRef.current) {
      FileSystem.deleteAsync(previewUriRef.current, { idempotent: true }).catch(() => {});
      previewUriRef.current = null;
    }
    setPreviewFile(file);
    setPreviewUri(null);
    setPreviewLoading(true);

    const category = getFileCategory(getDisplayName(file));
    if (category === 'other') {
      setPreviewLoading(false);
      return;
    }

    const cacheUri = await copySafToCache(file.uri, getDisplayName(file));
    if (gen !== previewGenRef.current || !mountedRef.current) {
      if (cacheUri) {
        FileSystem.deleteAsync(cacheUri, { idempotent: true }).catch(() => {});
      }
      return;
    }
    previewUriRef.current = cacheUri;
    setPreviewUri(cacheUri);
    setPreviewLoading(false);
  }, []);

  const closePreview = useCallback(() => {
    previewGenRef.current += 1;
    if (previewUriRef.current) {
      FileSystem.deleteAsync(previewUriRef.current, { idempotent: true }).catch(() => {});
      previewUriRef.current = null;
    }
    setPreviewFile(null);
    setPreviewUri(null);
    setPreviewLoading(false);
  }, []);

  React.useEffect(() => {
    closePreviewRef.current = closePreview;
  }, [closePreview]);

  const handleDeleteSingleFile = useCallback((file: CandidateFile) => {
    hapticMedium();
    setSingleDeleteTarget(file);
  }, []);

  const executeDeleteSingleFile = useCallback(async () => {
    const file = singleDeleteTarget;
    if (!file) return;
    setSingleDeleteTarget(null);
    try {
      await FileSystem.deleteAsync(file.uri, { idempotent: true });
      hapticSuccess();

      const k = fileKey(file);
      setFiles((prev) => prev.filter((f) => fileKey(f) !== k));
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(k);
        return next;
      });

      markAsCleanedLocally([file.relativePath]).catch(() => {});
      reportDeletedFiles([{
        relativePath: file.relativePath,
        size: file.size || 0,
        file_id: file.file_id ?? undefined,
      }]).catch(() => {});

      const currentIndex = filteredAndSortedFiles.findIndex((f) => fileKey(f) === k);
      const remaining = filteredAndSortedFiles.filter((f) => fileKey(f) !== k);
      if (remaining.length > 0) {
        const nextIdx = Math.min(currentIndex, remaining.length - 1);
        openPreview(remaining[nextIdx]);
      } else {
        closePreview();
      }
      showToast({
        type: 'success',
        message: `Removed "${getDisplayName(file)}" from phone`,
      });
    } catch {
      hapticError();
      showToast({
        type: 'error',
        message: 'Could not delete file. Check folder permissions.',
      });
    }
  }, [singleDeleteTarget, filteredAndSortedFiles, openPreview, closePreview, showToast]);

  // ─── Delete ──────────────────────────────────────────────────────────────

  const selectedFiles = useMemo(
    () => files.filter((f) => selected.has(fileKey(f))),
    [files, selected]
  );

  const selectedBytes = useMemo(
    () => selectedFiles.reduce((s, f) => s + (Number(f.size) || 0), 0),
    [selectedFiles]
  );

  const hiddenSelectedCount = Math.max(0, selectedFiles.length - visibleSelectedCount);

  const handleDeletePress = useCallback(() => {
    if (selectedFiles.length === 0) return;
    hapticMedium();
    setConfirmVisible(true);
  }, [selectedFiles]);

  const handleConfirmDelete = useCallback(async () => {
    setConfirmVisible(false);
    if (selectedFiles.length === 0) return;

    deletingRef.current = true;
    setDeleting(true);
    setDeleteProgress({ done: 0, total: selectedFiles.length, freedBytes: 0 });

    const succeeded: CandidateFile[] = [];
    const failed: string[] = [];
    let freedAccumulator = 0;

    try {
      for (let i = 0; i < selectedFiles.length; i++) {
        const file = selectedFiles[i];
        try {
          await FileSystem.deleteAsync(file.uri, { idempotent: true });
          succeeded.push(file);
          freedAccumulator += Number(file.size) || 0;
        } catch {
          failed.push(getDisplayName(file));
        }

        setDeleteProgress({
          done: i + 1,
          total: selectedFiles.length,
          freedBytes: freedAccumulator,
        });
      }

      // Update state
      if (succeeded.length > 0) {
        const deletedKeys = new Set(succeeded.map(fileKey));
        const remaining = files.filter((f) => !deletedKeys.has(fileKey(f)));
        setFiles(remaining);
        setSelected((prev) => {
          const next = new Set(prev);
          deletedKeys.forEach((k) => next.delete(k));
          return next;
        });

        // Persist cleaned paths locally
        await markAsCleanedLocally(succeeded.map((f) => f.relativePath)).catch(() => {});

        // Queue / report deletion to server
        reportDeletedFiles(
          succeeded.map((f) => ({
            relativePath: f.relativePath,
            size: f.size || 0,
            file_id: f.file_id ?? undefined,
          }))
        ).catch(() => {});
      }
    } finally {
      deletingRef.current = false;
      setDeleting(false);
      closePreview();
    }

    if (succeeded.length === 0) {
      hapticError();
      showToast({
        type: 'error',
        message: `Could not delete ${failed.length} file${failed.length === 1 ? '' : 's'}. Check permissions.`,
      });
    } else if (failed.length > 0) {
      hapticMedium();
      showToast({
        type: 'warning',
        message: `Freed ${formatFreeUpBytes(freedAccumulator)} (${succeeded.length} removed, ${failed.length} failed).`,
      });
    } else {
      hapticSuccess();
      showToast({
        type: 'success',
        message: `Freed ${formatFreeUpBytes(freedAccumulator)} · ${succeeded.length} file${succeeded.length === 1 ? '' : 's'} removed.`,
      });
    }
  }, [closePreview, files, selectedFiles, showToast]);

  // ─── Render Item ──────────────────────────────────────────────────────────

  const renderItem = useCallback(({ item, index }: { item: CandidateFile; index: number }) => {
    const key = fileKey(item);
    const isSelected = selected.has(key);
    const name = getDisplayName(item);
    const folder = getFolderLabel(item.relativePath);
    const dateStr = formatDate(item.modifiedTime);
    const category = getFileCategory(name);

    return (
      <AnimatedListItem index={index}>
        <View style={[styles.fileRow, isSelected && styles.fileRowSelected]}>
          <TouchableOpacity
            style={styles.thumbnailTouch}
            onPress={() => openPreview(item)}
            accessibilityLabel="Preview media"
          >
            <FileThumbnail file={item} colors={colors} styles={styles} />
            {category === 'video' && (
              <View style={styles.videoBadge}>
                <AppIcon androidName="play_arrow" iosName="play.fill" color={colors.white} size={10} fallback="▶" />
              </View>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.fileMeta}
            onPress={() => toggleFile(item)}
            activeOpacity={0.7}
          >
            <Text style={styles.fileName} numberOfLines={1}>{name}</Text>
            <View style={styles.fileDetailRow}>
              <Text style={[styles.folderBadge, { backgroundColor: colors.surfaceSoft, color: colors.textSecondary }]}>
                {folder}
              </Text>
              <Text style={styles.fileDetailDot}>·</Text>
              <Text style={[styles.fileSizeText, { color: colors.primary }]}>{formatFreeUpBytes(item.size || 0)}</Text>
              {dateStr ? (
                <>
                  <Text style={styles.fileDetailDot}>·</Text>
                  <Text style={styles.fileDateText}>{dateStr}</Text>
                </>
              ) : null}
            </View>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.checkWrap}
            onPress={() => toggleFile(item)}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <View style={[styles.checkbox, isSelected && { backgroundColor: colors.primary, borderColor: colors.primary }]}>
              {isSelected && (
                <AppIcon androidName="check" iosName="checkmark" color={colors.white} size={13} fallback="✓" />
              )}
            </View>
          </TouchableOpacity>
        </View>
      </AnimatedListItem>
    );
  }, [selected, toggleFile, openPreview, colors, styles]);

  // ─── Header & Filter Section ──────────────────────────────────────────────

  const renderHeaderComponent = () => {
    if (!hasScanned || files.length === 0) return null;

    return (
      <View style={styles.headerSection}>
        {/* Storage Reclaim Card */}
        <Animated.View entering={FadeInDown.duration(350)} style={[styles.reclaimCard, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
          <View style={styles.reclaimCardTop}>
            <View style={[styles.reclaimIconWrap, { backgroundColor: colors.successSoft }]}>
              <AppIcon androidName="delete_sweep" iosName="trash.circle.fill" color={colors.success} size={24} fallback="🧹" />
            </View>
            <View style={styles.reclaimTitles}>
              <Text style={styles.reclaimBigText}>{formatFreeUpBytes(countsAndSizes.totalBytes)}</Text>
              <Text style={styles.reclaimSubText}>
                {countsAndSizes.totalCount} backed-up file{countsAndSizes.totalCount === 1 ? '' : 's'} ready to safely clean
              </Text>
            </View>
          </View>

          {/* Breakdown Pills */}
          <View style={styles.breakdownRow}>
            {countsAndSizes.photoCount > 0 && (
              <View style={[styles.breakdownPill, { backgroundColor: colors.surfaceSoft }]}>
                <AppIcon androidName="photo" iosName="photo.fill" color={colors.primary} size={14} fallback="📷" />
                <Text style={styles.breakdownPillText}>
                  {countsAndSizes.photoCount} photos · {formatFreeUpBytes(countsAndSizes.photoBytes)}
                </Text>
              </View>
            )}
            {countsAndSizes.videoCount > 0 && (
              <View style={[styles.breakdownPill, { backgroundColor: colors.surfaceSoft }]}>
                <AppIcon androidName="videocam" iosName="video.fill" color={colors.primary} size={14} fallback="🎬" />
                <Text style={styles.breakdownPillText}>
                  {countsAndSizes.videoCount} videos · {formatFreeUpBytes(countsAndSizes.videoBytes)}
                </Text>
              </View>
            )}
          </View>

          <View style={[styles.reassuranceBanner, { backgroundColor: colors.primarySoft }]}>
            <AppIcon androidName="shield" iosName="checkmark.shield.fill" color={colors.primary} size={14} fallback="🛡" />
            <Text style={[styles.reassuranceText, { color: colors.primary }]}>
              Your backup copies on the server stay 100% safe and intact.
            </Text>
          </View>
        </Animated.View>

        {/* Search Bar */}
        <View style={[styles.searchBar, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
          <AppIcon androidName="search" iosName="magnifyingglass" color={colors.textMuted} size={18} fallback="🔍" />
          <TextInput
            style={[styles.searchInput, { color: colors.text }]}
            placeholder="Search by file or folder name…"
            placeholderTextColor={colors.textMuted}
            value={searchQuery}
            onChangeText={setSearchQuery}
            clearButtonMode="while-editing"
            accessibilityLabel="Search backed-up files by name or folder"
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity
              onPress={() => setSearchQuery('')}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel="Clear search"
            >
              <AppIcon androidName="close" iosName="xmark.circle.fill" color={colors.textMuted} size={16} fallback="✕" />
            </TouchableOpacity>
          )}
        </View>

        {/* Filter Chips Scroll */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterTabsContent}>
          <TouchableOpacity
            style={[styles.filterChip, activeTab === 'all' && [styles.filterChipActive, { backgroundColor: colors.primary }]]}
            onPress={() => { hapticSelection(); setActiveTab('all'); }}
            accessibilityRole="button"
            accessibilityState={{ selected: activeTab === 'all' }}
            accessibilityLabel={`All files, ${countsAndSizes.totalCount}`}
          >
            <Text style={[styles.filterChipText, activeTab === 'all' && styles.filterChipTextActive]}>
              All ({countsAndSizes.totalCount})
            </Text>
          </TouchableOpacity>

          {countsAndSizes.photoCount > 0 && (
            <TouchableOpacity
              style={[styles.filterChip, activeTab === 'image' && [styles.filterChipActive, { backgroundColor: colors.primary }]]}
              onPress={() => { hapticSelection(); setActiveTab('image'); }}
              accessibilityRole="button"
              accessibilityState={{ selected: activeTab === 'image' }}
              accessibilityLabel={`Photos, ${countsAndSizes.photoCount}`}
            >
              <Text style={[styles.filterChipText, activeTab === 'image' && styles.filterChipTextActive]}>
                Photos ({countsAndSizes.photoCount})
              </Text>
            </TouchableOpacity>
          )}

          {countsAndSizes.videoCount > 0 && (
            <TouchableOpacity
              style={[styles.filterChip, activeTab === 'video' && [styles.filterChipActive, { backgroundColor: colors.primary }]]}
              onPress={() => { hapticSelection(); setActiveTab('video'); }}
              accessibilityRole="button"
              accessibilityState={{ selected: activeTab === 'video' }}
              accessibilityLabel={`Videos, ${countsAndSizes.videoCount}`}
            >
              <Text style={[styles.filterChipText, activeTab === 'video' && styles.filterChipTextActive]}>
                Videos ({countsAndSizes.videoCount})
              </Text>
            </TouchableOpacity>
          )}

          {countsAndSizes.largeCount > 0 && (
            <TouchableOpacity
              style={[styles.filterChip, activeTab === 'large' && [styles.filterChipActive, { backgroundColor: colors.primary }]]}
              onPress={() => { hapticSelection(); setActiveTab('large'); }}
              accessibilityRole="button"
              accessibilityState={{ selected: activeTab === 'large' }}
              accessibilityLabel={`Large files over 50 MB, ${countsAndSizes.largeCount}`}
            >
              <Text style={[styles.filterChipText, activeTab === 'large' && styles.filterChipTextActive]}>
                Large &gt;50MB ({countsAndSizes.largeCount})
              </Text>
            </TouchableOpacity>
          )}

          {countsAndSizes.olderCount > 0 && (
            <TouchableOpacity
              style={[styles.filterChip, activeTab === 'older' && [styles.filterChipActive, { backgroundColor: colors.primary }]]}
              onPress={() => { hapticSelection(); setActiveTab('older'); }}
              accessibilityRole="button"
              accessibilityState={{ selected: activeTab === 'older' }}
              accessibilityLabel={`Older files over 30 days, ${countsAndSizes.olderCount}`}
            >
              <Text style={[styles.filterChipText, activeTab === 'older' && styles.filterChipTextActive]}>
                Older &gt;30d ({countsAndSizes.olderCount})
              </Text>
            </TouchableOpacity>
          )}
        </ScrollView>

        {/* Quick Safety Preset Selector */}
        {countsAndSizes.olderCount > 0 || countsAndSizes.largeCount > 0 ? (
          <View style={styles.breakdownRow}>
            {countsAndSizes.olderCount > 0 && (
              <TouchableOpacity
                style={[styles.breakdownPill, { backgroundColor: colors.primarySoft }]}
                onPress={() => {
                  hapticSelection();
                  const thresholdSec = referenceTime / 1000 - THIRTY_DAYS_SEC;
                  const keys = files
                    .filter((f) => {
                      const mtimeSec = f.modifiedTime > 1e11 ? f.modifiedTime / 1000 : f.modifiedTime;
                      return mtimeSec > 0 && mtimeSec <= thresholdSec;
                    })
                    .map(fileKey);
                  setSelected(new Set(keys));
                }}
                accessibilityRole="button"
                accessibilityLabel={`Select ${countsAndSizes.olderCount} files older than 30 days`}
              >
                <AppIcon androidName="history" iosName="clock" color={colors.primary} size={13} />
                <Text style={[styles.breakdownPillText, { color: colors.primary }]}>
                  Select &gt;30d ({countsAndSizes.olderCount})
                </Text>
              </TouchableOpacity>
            )}
            {countsAndSizes.largeCount > 0 && (
              <TouchableOpacity
                style={[styles.breakdownPill, { backgroundColor: colors.warningSoft }]}
                onPress={() => {
                  hapticSelection();
                  const keys = files
                    .filter((f) => (Number(f.size) || 0) >= LARGE_FILE_THRESHOLD)
                    .map(fileKey);
                  setSelected(new Set(keys));
                }}
                accessibilityRole="button"
                accessibilityLabel={`Select ${countsAndSizes.largeCount} files larger than 50 MB`}
              >
                <AppIcon androidName="storage" iosName="internaldrive" color={colors.warning} size={13} />
                <Text style={[styles.breakdownPillText, { color: colors.warning }]}>
                  Select &gt;50MB ({countsAndSizes.largeCount})
                </Text>
              </TouchableOpacity>
            )}
          </View>
        ) : null}

        {/* Toolbar: Selection & Sorting */}
        <View style={styles.listToolbar}>
          <TouchableOpacity
            onPress={toggleSelectAllVisible}
            style={styles.toolbarSelectBtn}
            accessibilityRole="button"
            accessibilityLabel={allVisibleSelected ? 'Deselect all visible files' : `Select all ${filteredAndSortedFiles.length} visible files`}
          >
            <Text style={[styles.toolbarSelectText, { color: colors.primary }]}>
              {allVisibleSelected ? 'Deselect all' : `Select all (${filteredAndSortedFiles.length})`}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.sortBtn, { backgroundColor: colors.surfaceSoft }]}
            onPress={() => { hapticLight(); setSortModalVisible(true); }}
            accessibilityRole="button"
            accessibilityLabel={`Sort files, currently ${sortOption}`}
          >
            <AppIcon androidName="sort" iosName="arrow.up.arrow.down" color={colors.textSecondary} size={14} fallback="⇅" />
            <Text style={[styles.sortBtnText, { color: colors.textSecondary }]}>
              {sortOption === 'largest'
                ? 'Largest'
                : sortOption === 'smallest'
                  ? 'Smallest'
                  : sortOption === 'newest'
                    ? 'Newest'
                    : 'Oldest'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  // ─── Empty state ─────────────────────────────────────────────────────────

  const renderEmpty = () => {
    if (scanning) return null;

    if (!hasScanned) {
      return (
        <View style={styles.emptyState}>
          <View style={[styles.emptyIcon, { backgroundColor: colors.primarySoft }]}>
            <AppIcon androidName="cleaning_services" iosName="sparkles" color={colors.primary} size={38} fallback="🧹" />
          </View>
          <Text style={styles.emptyTitle}>Free up phone storage</Text>
          <Text style={styles.emptyBody}>
            Scan for photos and videos that are already safely backed up on your server. You can remove them from your phone to reclaim storage without affecting your backups.
          </Text>
          <AnimatedPressable
            style={[styles.rescanBtn, { backgroundColor: colors.primary }]}
            onPress={() => { hapticMedium(); scan(false); }}
            scaleDown={0.96}
            accessibilityRole="button"
            accessibilityLabel="Scan now for backed-up files"
          >
            <AppIcon androidName="search" iosName="magnifyingglass" color={colors.white} size={16} fallback="⌕" />
            <Text style={[styles.rescanBtnText, { color: colors.white }]}>Scan now</Text>
          </AnimatedPressable>
        </View>
      );
    }

    if (files.length === 0) {
      return (
        <View style={styles.emptyState}>
          <View style={[styles.emptyIcon, { backgroundColor: colors.successSoft }]}>
            <AppIcon androidName="check_circle" iosName="checkmark.circle.fill" color={colors.success} size={40} fallback="✓" />
          </View>
          <Text style={styles.emptyTitle}>All clean</Text>
          <Text style={styles.emptyBody}>
            No backed-up files are currently taking up space on your phone, or all eligible files have already been cleaned.
          </Text>
          <AnimatedPressable
            style={[styles.rescanBtn, { backgroundColor: colors.primarySoft }]}
            onPress={onRefresh}
            scaleDown={0.96}
            accessibilityRole="button"
            accessibilityLabel="Re-scan folders"
          >
            <AppIcon androidName="refresh" iosName="arrow.clockwise" color={colors.primary} size={16} fallback="↺" />
            <Text style={[styles.rescanBtnText, { color: colors.primary }]}>Re-scan folders</Text>
          </AnimatedPressable>
        </View>
      );
    }

    // Filter or Search returned 0 results
    return (
      <View style={styles.emptyState}>
        <View style={[styles.emptyIcon, { backgroundColor: colors.surfaceSoft }]}>
          <AppIcon androidName="filter_alt_off" iosName="line.3.horizontal.decrease.circle" color={colors.textMuted} size={36} fallback="⊘" />
        </View>
        <Text style={styles.emptyTitle}>No matching files</Text>
        <Text style={styles.emptyBody}>
          No files match your search query &quot;{searchQuery}&quot; or the active filter.
        </Text>
        <AnimatedPressable
          style={[styles.rescanBtn, { backgroundColor: colors.surfaceSoft }]}
          onPress={() => { setSearchQuery(''); setActiveTab('all'); }}
          scaleDown={0.96}
          accessibilityRole="button"
          accessibilityLabel="Clear search and filter"
        >
          <Text style={[styles.rescanBtnText, { color: colors.primary }]}>Clear filters</Text>
        </AnimatedPressable>
      </View>
    );
  };

  return (
    <View style={styles.screen}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />

      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + Spacing.two }]}>
        <AnimatedPressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          style={styles.backBtn}
          scaleDown={0.9}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} fallback="←" />
        </AnimatedPressable>
        <View style={styles.headerTitles}>
          <Text style={styles.headerTitle} accessibilityRole="header">Free up storage</Text>
          <Text style={styles.headerSubtitle}>
            {scanning
              ? statusMsg || 'Scanning folders…'
              : hasScanned
                ? `${files.length} backed-up file${files.length === 1 ? '' : 's'} · ${formatFreeUpBytes(countsAndSizes.totalBytes)}`
                : 'Reclaim device storage'}
          </Text>
        </View>
        <TouchableOpacity
          style={styles.refreshHeaderBtn}
          onPress={() => { hapticMedium(); onRefresh(); }}
          disabled={scanning || deleting}
          accessibilityRole="button"
          accessibilityState={{ disabled: scanning || deleting, busy: scanning }}
          accessibilityLabel="Rescan folders for backed-up files"
        >
          {scanning ? (
            <ActivityIndicator size="small" color={colors.primary} />
          ) : (
            <AppIcon androidName="refresh" iosName="arrow.clockwise" color={colors.primary} size={20} fallback="↺" />
          )}
        </TouchableOpacity>
      </View>

      {/* Scanning status banner */}
      {scanning && (
        <View style={styles.scanningRow}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={styles.scanningText}>{statusMsg || 'Scanning…'}</Text>
        </View>
      )}

      {/* File list */}
      <FlatList
        data={filteredAndSortedFiles}
        keyExtractor={fileKey}
        renderItem={renderItem}
        ListHeaderComponent={renderHeaderComponent}
        ListEmptyComponent={renderEmpty}
        contentContainerStyle={[
          styles.listContent,
          { paddingBottom: insets.bottom + 120 },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={true}
        removeClippedSubviews
        maxToRenderPerBatch={20}
        windowSize={10}
      />

      {/* Bottom Floating CTA Bar */}
      {selectedFiles.length > 0 && !scanning && !deleting && (
        <Animated.View entering={FadeInDown.duration(200)} style={[styles.ctaBar, { paddingBottom: insets.bottom + Spacing.three }]}>
          <TouchableOpacity
            style={[styles.clearBtn, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}
            onPress={() => { hapticLight(); setSelected(new Set()); }}
            accessibilityLabel="Clear selection"
          >
            <Text style={[styles.clearBtnText, { color: colors.textSecondary }]}>Clear</Text>
          </TouchableOpacity>
          <AnimatedPressable
            style={[styles.deleteBtn, { backgroundColor: colors.error }]}
            onPress={handleDeletePress}
            scaleDown={0.98}
            accessibilityLabel={`Delete ${selectedFiles.length} files to free ${formatFreeUpBytes(selectedBytes)}`}
          >
            <AppIcon androidName="delete_sweep" iosName="trash.fill" color={colors.white} size={18} fallback="🗑" />
            <Text style={styles.deleteBtnText} numberOfLines={1}>
              Delete {selectedFiles.length} · {formatFreeUpBytes(selectedBytes)}
              {hiddenSelectedCount > 0 ? ` (${hiddenSelectedCount} filtered)` : ''}
            </Text>
          </AnimatedPressable>
        </Animated.View>
      )}

      {/* Deleting in Progress Overlay */}
      {deleting && (
        <View style={styles.deletingOverlay}>
          <View style={[styles.deletingCard, { backgroundColor: colors.surface }]}>
            <ActivityIndicator size="large" color={colors.error} />
            <Text style={styles.deletingCardTitle}>Freeing storage…</Text>
            <Text style={styles.deletingCardSubtitle}>
              {deleteProgress.done} of {deleteProgress.total} files deleted
            </Text>
            {/* Progress Bar */}
            <View style={[styles.progressBarTrack, { backgroundColor: colors.surfaceSoft }]}>
              <View
                style={[
                  styles.progressBarFill,
                  {
                    backgroundColor: colors.error,
                    width: `${Math.min(100, Math.round((deleteProgress.done / (deleteProgress.total || 1)) * 100))}%`,
                  },
                ]}
              />
            </View>
            <Text style={[styles.deletingFreedText, { color: colors.success }]}>
              {formatFreeUpBytes(deleteProgress.freedBytes)} reclaimed so far
            </Text>
          </View>
        </View>
      )}

      {/* Confirmation Dialog Modal */}
      <ConfirmDialog
        visible={confirmVisible}
        title={`Delete ${selectedFiles.length} backed-up file${selectedFiles.length === 1 ? '' : 's'}?`}
        message={`This will permanently remove ${selectedFiles.length === 1 ? 'this file' : `these ${selectedFiles.length} files`} from your phone to free ${formatFreeUpBytes(selectedBytes)}.${hiddenSelectedCount > 0 ? `\n\nNote: ${hiddenSelectedCount} selected file${hiddenSelectedCount === 1 ? ' is' : 's are'} currently hidden by your active filter or search.` : ''}\n\nSafe to delete: Your backup copies on the server remain 100% intact.`}
        confirmLabel={`Free up ${formatFreeUpBytes(selectedBytes)}`}
        tone="danger"
        icon="delete_forever"
        iosIcon="trash.fill"
        onCancel={() => {
          hapticLight();
          setConfirmVisible(false);
        }}
        onConfirm={() => { void handleConfirmDelete(); }}
      />

      <ConfirmDialog
        visible={singleDeleteTarget !== null}
        title="Delete from phone?"
        message={`Remove "${singleDeleteTarget ? getDisplayName(singleDeleteTarget) : ''}" (${formatFreeUpBytes(singleDeleteTarget?.size || 0)}) from your device?\n\nSafe to delete: Your backup copy on the server remains 100% intact.`}
        confirmLabel="Delete"
        tone="danger"
        icon="delete_forever"
        iosIcon="trash.fill"
        onCancel={() => setSingleDeleteTarget(null)}
        onConfirm={() => { void executeDeleteSingleFile(); }}
      />

      {/* Sort Option Sheet */}
      <AppBottomSheet
        visible={sortModalVisible}
        onClose={() => setSortModalVisible(false)}
        title="Sort Files"
        maxHeightRatio={0.5}
      >
        <View style={{ gap: Spacing.two, paddingBottom: Spacing.three }}>
          {(
            [
              { id: 'largest', label: 'Largest size first', icon: 'arrow_downward', ios: 'arrow.down' },
              { id: 'smallest', label: 'Smallest size first', icon: 'arrow_upward', ios: 'arrow.up' },
              { id: 'newest', label: 'Newest date first', icon: 'schedule', ios: 'clock' },
              { id: 'oldest', label: 'Oldest date first', icon: 'history', ios: 'clock.arrow.circlepath' },
            ] as const
          ).map((opt) => {
            const active = sortOption === opt.id;
            return (
              <TouchableOpacity
                key={opt.id}
                style={[
                  styles.sortOptionRow,
                  {
                    borderWidth: 1,
                    borderColor: active ? colors.primary : colors.surfaceBorder,
                    backgroundColor: active ? colors.primarySoft : colors.surfaceSoft,
                  },
                ]}
                onPress={() => {
                  hapticSelection();
                  setSortOption(opt.id);
                  setSortModalVisible(false);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={opt.label}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.three }}>
                  <AppIcon
                    androidName={opt.icon}
                    iosName={opt.ios}
                    color={active ? colors.primary : colors.textSecondary}
                    size={18}
                  />
                  <Text style={[styles.sortOptionLabel, active && { color: colors.primary, fontWeight: '800' }]}>
                    {opt.label}
                  </Text>
                </View>
                {active && (
                  <AppIcon androidName="check" iosName="checkmark" color={colors.primary} size={18} fallback="✓" />
                )}
              </TouchableOpacity>
            );
          })}
        </View>
      </AppBottomSheet>

      {/* Full-Screen Zero-Blink Gesture Media Preview (no nav arrows, dynamic pinch/double-tap zoom) */}
      {previewFile && (() => {
        const initialIdx = Math.max(0, filteredAndSortedFiles.findIndex((f) => fileKey(f) === fileKey(previewFile)));
        const lbItems: LightboxMediaItem[] = filteredAndSortedFiles.map((f) => {
          const cat = getFileCategory(getDisplayName(f));
          return {
            key: fileKey(f),
            uri: f.uri,
            thumbUri: cat === 'image' ? f.uri : undefined,
            title: getDisplayName(f),
            subtitle: `${getFolderLabel(f.relativePath)} · ${formatFreeUpBytes(f.size || 0)} · Backed up`,
            isVideo: cat === 'video',
            isUnsupported: cat === 'other',
            raw: f,
          };
        });
        return (
          <MediaLightbox
            visible
            items={lbItems}
            initialIndex={initialIdx}
            onClose={closePreview}
            onIndexChange={(idx) => {
              const target = filteredAndSortedFiles[idx];
              if (target && fileKey(target) !== fileKey(previewFile)) {
                void openPreview(target);
              }
            }}
            renderHeaderExtra={(item) => (
              <TouchableOpacity
                style={styles.previewDeleteBtn}
                onPress={() => handleDeleteSingleFile(item.raw as CandidateFile)}
                accessibilityRole="button"
                accessibilityLabel="Delete this file from phone"
              >
                <AppIcon androidName="delete" iosName="trash.fill" color={colors.white} size={19} fallback="🗑" />
              </TouchableOpacity>
            )}
            renderFooterExtra={(item) => {
              const f = item.raw as CandidateFile;
              const isSel = selected.has(fileKey(f));
              return (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.two }}>
                  <TouchableOpacity
                    style={[
                      styles.previewSelectToggle,
                      isSel && { backgroundColor: colors.primary },
                    ]}
                    onPress={() => toggleFile(f)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: isSel }}
                    accessibilityLabel={isSel ? 'Selected for cleanup' : 'Select to clean'}
                  >
                    <AppIcon
                      androidName={isSel ? 'check' : 'add'}
                      iosName={isSel ? 'checkmark' : 'plus'}
                      color={colors.white}
                      size={16}
                      fallback="✓"
                    />
                    <Text style={styles.previewSelectToggleText}>
                      {isSel ? 'Selected for cleanup' : 'Select to clean'}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.previewSelectToggle}
                    onPress={() => {
                      setPreviewFile(null);
                      router.push('/restore');
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="View backup copy on server"
                  >
                    <AppIcon androidName="cloud_done" iosName="checkmark.icloud" color={colors.white} size={15} />
                    <Text style={styles.previewSelectToggleText}>View backup</Text>
                  </TouchableOpacity>
                </View>
              );
            }}
            renderCustomMedia={(item, isActive) => {
              const f = item.raw as CandidateFile;
              if (item.isUnsupported) {
                return (
                  <View style={styles.previewUnsupported}>
                    <AppIcon androidName="description" iosName="doc.fill" color={colors.onMedia} size={48} fallback="📄" />
                    <Text style={styles.previewUnsupportedTitle}>{item.title}</Text>
                    <Text style={styles.previewUnsupportedBody}>This file type cannot be visually previewed.</Text>
                  </View>
                );
              }
              if (isActive && previewLoading) {
                return <ActivityIndicator size="large" color={colors.onMedia} />;
              }
              if (isActive && previewUri && fileKey(f) === fileKey(previewFile)) {
                return <PreviewVideo uri={previewUri} />;
              }
              return <PreviewVideo uri={f.uri} />;
            }}
          />
        );
      })()}
    </View>
  );
}

// ─── Video player subcomponent ────────────────────────────────────────────────

function PreviewVideo({ uri }: { uri: string }) {
  if (!expoVideoModule) {
    return <Text style={stylesShared.previewFallback}>Video playback unavailable</Text>;
  }
  return <NativeFreeUpVideoPreview uri={uri} videoModule={expoVideoModule} />;
}

function NativeFreeUpVideoPreview({
  uri,
  videoModule,
}: {
  uri: string;
  videoModule: ExpoVideoModule;
}) {
  const player = videoModule.useVideoPlayer(uri, (instance) => {
    instance.loop = true;
    instance.play();
  });

  useEffect(() => () => {
    try { player.pause(); } catch {}
  }, [player]);

  return (
    <videoModule.VideoView
      style={stylesShared.previewMedia}
      player={player}
      nativeControls
      contentFit="contain"
      surfaceType="textureView"
    />
  );
}

const stylesShared = StyleSheet.create({
  previewMedia: {
    width: '100%',
    height: '75%',
  },
  previewFallback: {
    color: Colors.onMedia,
    fontSize: TextScale.sm,
    fontWeight: '600',
  },
});

// ─── Styles ───────────────────────────────────────────────────────────────────

const createStyles = (colors: AppColors) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
    backgroundColor: colors.bg,
    gap: Spacing.two,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceBorder,
  },
  backBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.full,
    backgroundColor: colors.surfaceSoft,
  },
  headerTitles: { flex: 1 },
  headerTitle: {
    fontSize: TextScale.md,
    fontWeight: '800',
    color: colors.text,
  },
  headerSubtitle: {
    fontSize: TextScale.xs,
    color: colors.textMuted,
    fontWeight: '600',
    marginTop: 1,
  },
  refreshHeaderBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.full,
  },
  scanningRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    padding: Spacing.four,
    backgroundColor: colors.primarySoft,
  },
  scanningText: {
    fontSize: TextScale.sm,
    color: colors.primary,
    fontWeight: '600',
  },
  headerSection: {
    paddingBottom: Spacing.two,
    gap: Spacing.three,
  },
  reclaimCard: {
    borderRadius: Radius.xl,
    padding: Spacing.four,
    borderWidth: 1,
    gap: Spacing.three,
    ...Shadows.card,
  },
  reclaimCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  reclaimIconWrap: {
    width: 46,
    height: 46,
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reclaimTitles: { flex: 1 },
  reclaimBigText: {
    fontSize: TextScale.xl,
    fontWeight: '900',
    color: colors.text,
    letterSpacing: -0.5,
  },
  reclaimSubText: {
    fontSize: TextScale.xs,
    fontWeight: '600',
    color: colors.textMuted,
    marginTop: 1,
  },
  breakdownRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  breakdownPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: Spacing.three,
    paddingVertical: 5,
    borderRadius: Radius.full,
  },
  breakdownPillText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    color: colors.text,
  },
  reassuranceBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Radius.md,
  },
  reassuranceText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    flex: 1,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Radius.lg,
    borderWidth: 1,
    gap: Spacing.two,
  },
  searchInput: {
    flex: 1,
    fontSize: TextScale.sm,
    padding: 0,
  },
  filterTabsContent: {
    gap: Spacing.two,
    paddingVertical: 2,
  },
  filterChip: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.full,
    backgroundColor: colors.surfaceSoft,
  },
  filterChipActive: {},
  filterChipText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  filterChipTextActive: {
    color: colors.white,
  },
  listToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: Spacing.one,
  },
  toolbarSelectBtn: {
    paddingVertical: Spacing.one,
  },
  toolbarSelectText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  sortBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: Spacing.three,
    paddingVertical: 5,
    borderRadius: Radius.full,
  },
  sortBtnText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  listContent: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    backgroundColor: colors.surface,
    borderRadius: Radius.lg,
    padding: Spacing.two,
    marginBottom: 6,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  fileRowSelected: {
    borderColor: colors.primary + '66',
    backgroundColor: colors.primarySoft,
  },
  thumbnailTouch: {
    position: 'relative',
  },
  thumbnail: {
    width: 52,
    height: 52,
    borderRadius: Radius.md,
    overflow: 'hidden',
  },
  thumbnailPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoBadge: {
    position: 'absolute',
    bottom: 3,
    right: 3,
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderRadius: Radius.full,
    width: 16,
    height: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileMeta: { flex: 1, gap: 3 },
  fileName: {
    fontSize: TextScale.sm,
    fontWeight: '700',
    color: colors.text,
  },
  fileDetailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  folderBadge: {
    fontSize: 10,
    fontWeight: '800',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: Radius.sm,
    textTransform: 'uppercase',
  },
  fileDetailDot: {
    fontSize: TextScale.xs,
    color: colors.textMuted,
  },
  fileSizeText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  fileDateText: {
    fontSize: TextScale.xs,
    color: colors.textMuted,
    fontWeight: '500',
  },
  checkWrap: {
    padding: Spacing.two,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: Radius.sm,
    borderWidth: 2,
    borderColor: colors.surfaceBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: Spacing.eight,
    paddingHorizontal: Spacing.seven,
    gap: Spacing.three,
  },
  emptyIcon: {
    width: 72,
    height: 72,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.two,
  },
  emptyTitle: {
    fontSize: TextScale.md,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
  },
  emptyBody: {
    fontSize: TextScale.sm,
    color: colors.textSecondary,
    fontWeight: '500',
    textAlign: 'center',
    lineHeight: 20,
  },
  rescanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingHorizontal: Spacing.five,
    paddingVertical: Spacing.two,
    borderRadius: Radius.full,
    marginTop: Spacing.two,
  },
  rescanBtnText: { fontSize: TextScale.sm, fontWeight: '800' },
  ctaBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    backgroundColor: colors.bg,
    borderTopWidth: 1,
    borderTopColor: colors.surfaceBorder,
    ...Shadows.card,
  },
  clearBtn: {
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.four,
    borderRadius: Radius.lg,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearBtnText: {
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  deleteBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
    borderRadius: Radius.lg,
    paddingVertical: Spacing.four,
    ...Shadows.soft,
  },
  deleteBtnText: {
    fontSize: TextScale.sm,
    fontWeight: '800',
    color: colors.white,
  },
  deletingOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.five,
    zIndex: 1000,
  },
  deletingCard: {
    width: '100%',
    maxWidth: 320,
    borderRadius: Radius.xl,
    padding: Spacing.six,
    alignItems: 'center',
    gap: Spacing.two,
    ...Shadows.card,
  },
  deletingCardTitle: {
    fontSize: TextScale.md,
    fontWeight: '800',
    color: colors.text,
    marginTop: Spacing.two,
  },
  deletingCardSubtitle: {
    fontSize: TextScale.xs,
    color: colors.textMuted,
    fontWeight: '600',
  },
  progressBarTrack: {
    width: '100%',
    height: 8,
    borderRadius: Radius.full,
    overflow: 'hidden',
    marginTop: Spacing.two,
  },
  progressBarFill: {
    height: '100%',
    borderRadius: Radius.full,
  },
  deletingFreedText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
    marginTop: Spacing.one,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.five,
  },
  modalCard: {
    width: '100%',
    maxWidth: 340,
    borderRadius: Radius.xl,
    padding: Spacing.five,
    alignItems: 'center',
    ...Shadows.card,
  },
  modalIconWrap: {
    width: 56,
    height: 56,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.three,
  },
  modalTitle: {
    fontSize: TextScale.md,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
    marginBottom: Spacing.two,
  },
  modalBody: {
    fontSize: TextScale.sm,
    color: colors.textSecondary,
    fontWeight: '500',
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: Spacing.five,
  },
  modalActions: {
    flexDirection: 'row',
    gap: Spacing.two,
    width: '100%',
  },
  modalBtn: {
    flex: 1,
    paddingVertical: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.md,
  },
  modalBtnCancel: {
    borderWidth: 1,
    backgroundColor: 'transparent',
  },
  modalBtnDelete: {},
  modalBtnText: { fontSize: TextScale.sm, fontWeight: '800' },
  sortOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: Spacing.three,
    borderRadius: Radius.lg,
  },
  sortOptionLabel: {
    fontSize: TextScale.sm,
    fontWeight: '600',
    color: colors.text,
  },
  previewOverlay: {
    flex: 1,
    backgroundColor: colors.mediaBg,
    justifyContent: 'space-between',
  },
  previewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.two,
    gap: Spacing.three,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  previewClose: {
    width: 38,
    height: 38,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewDeleteBtn: {
    width: 38,
    height: 38,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(239,68,68,0.3)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewHeaderMeta: { flex: 1 },
  previewName: {
    fontSize: TextScale.sm,
    fontWeight: '700',
    color: colors.onMedia,
  },
  previewDetails: {
    fontSize: TextScale.xs,
    color: 'rgba(255,255,255,0.7)',
    fontWeight: '500',
    marginTop: 2,
  },
  previewBody: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewMedia: {
    width: '100%',
    height: '100%',
  },
  previewUnsupported: {
    alignItems: 'center',
    padding: Spacing.six,
    gap: Spacing.two,
  },
  previewUnsupportedTitle: {
    fontSize: TextScale.md,
    fontWeight: '800',
    color: colors.onMedia,
    textAlign: 'center',
  },
  previewUnsupportedBody: {
    fontSize: TextScale.sm,
    color: 'rgba(255,255,255,0.7)',
    textAlign: 'center',
  },
  previewFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.five,
    paddingTop: Spacing.three,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  previewSelectToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    backgroundColor: 'rgba(255,255,255,0.25)',
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.two,
    borderRadius: Radius.full,
  },
  previewSelectToggleText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
    color: colors.onMedia,
  },
});