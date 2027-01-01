import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  StatusBar,
  FlatList,
  ScrollView,
  TextInput,
  RefreshControl,
  DeviceEventEmitter,
  BackHandler,
} from 'react-native';
import { Image } from 'expo-image';
import * as FileSystem from 'expo-file-system/legacy';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors, AppColors, Spacing, Radius, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet, EmptyState, useToast } from '@/components/ui';
import { MediaLightbox, LightboxMediaItem } from '@/components/MediaLightbox';
import { FailedUploadsView } from '@/components/FailedUploadsView';
import { FailedUploadEntry, getFailedUploads } from '@/utils/failedUploadsStore';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { AnimatedListItem } from '@/components/AnimatedListItem';
import { useAppTheme } from '@/hooks/use-app-theme';
import { hapticLight, hapticMedium, hapticSelection, hapticSuccess, hapticError } from '@/utils/haptics';
import { formatCaptureDateTime } from '@/utils/dateFormat';
import { getCurrentSyncState } from '../../backgroundTask';
import {
  computePendingFiles,
  getPendingBackupFiles,
  getPendingBackupSummary,
  uploadPendingFiles,
} from '../../pendingBackup';

type ExpoVideoModule = typeof import('expo-video');
let expoVideoModule: ExpoVideoModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional native module
  expoVideoModule = require('expo-video') as ExpoVideoModule;
} catch {
  expoVideoModule = null;
}

type PendingFile = {
  uri: string;
  relativePath: string;
  name: string;
  modifiedTime: number;
  size: number;
};

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tiff', 'tif', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'avi', 'webm', '3gp', 'm4v']);

function getFileCategory(name: string): 'image' | 'video' | 'other' {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  return 'other';
}


function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDate(ts: number): string {
  if (!ts) return 'Unknown date';
  return formatCaptureDateTime(ts, ts < 1e12) || 'Unknown date';
}

function fileKey(file: PendingFile): string {
  return `${file.relativePath}|${file.modifiedTime}|${file.size || 0}`;
}

function getDisplayName(file: PendingFile): string {
  return file.name || file.relativePath.split('/').pop() || file.relativePath;
}

function getFolderLabel(relativePath: string): string {
  const parts = relativePath.split('/');
  return parts.length > 1 ? parts[0] : 'Device';
}

async function copySafToCache(uri: string, name: string): Promise<string | null> {
  const safeName = name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const cacheUri = `${FileSystem.cacheDirectory}pending_preview_${Date.now()}_${safeName}`;
  try {
    await FileSystem.StorageAccessFramework.copyAsync({ from: uri, to: cacheUri });
    return cacheUri;
  } catch {
    return null;
  }
}

type PendingSort = 'newest' | 'oldest' | 'largest' | 'smallest' | 'name';

const PENDING_SORT_OPTIONS: { id: PendingSort; label: string; androidIcon: string; iosIcon: string }[] = [
  { id: 'newest', label: 'Newest first', androidIcon: 'schedule', iosIcon: 'clock' },
  { id: 'oldest', label: 'Oldest first', androidIcon: 'history', iosIcon: 'clock.arrow.circlepath' },
  { id: 'largest', label: 'Largest size', androidIcon: 'arrow_downward', iosIcon: 'arrow.down' },
  { id: 'smallest', label: 'Smallest size', androidIcon: 'arrow_upward', iosIcon: 'arrow.up' },
  { id: 'name', label: 'File name', androidIcon: 'sort_by_alpha', iosIcon: 'textformat' },
];

export default function PendingBackupScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string }>();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const { showToast } = useToast();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [activeTab, setActiveTab] = useState<'pending' | 'failed'>(
    params.tab === 'failed' ? 'failed' : 'pending',
  );
  const [failedEntries, setFailedEntries] = useState<FailedUploadEntry[]>([]);
  const [failedBusy, setFailedBusy] = useState(false);

  const [files, setFiles] = useState<PendingFile[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<'all' | 'image' | 'video'>('all');
  const [sortOption, setSortOption] = useState<PendingSort>('newest');
  const [sortSheetVisible, setSortSheetVisible] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [cancelingUpload, setCancelingUpload] = useState(false);
  const [backupProgress, setBackupProgress] = useState({ done: 0, total: 0, currentName: '' });
  const [lastScannedAt, setLastScannedAt] = useState<number | null>(null);
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [scanStatus, setScanStatus] = useState('');
  const [previewFile, setPreviewFile] = useState<PendingFile | null>(null);
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const abortRef = useRef(false);
  const cancelUploadRef = useRef(false);
  const genRef = useRef(0);
  const previewGenRef = useRef(0);
  const mountedRef = useRef(true);
  const previewUriRef = useRef<string | null>(null);
  const previewFileRef = useRef<PendingFile | null>(null);
  const closePreviewRef = useRef<() => void>(() => {});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    previewFileRef.current = previewFile;
  }, [previewFile]);

  useEffect(() => {
    if (params.tab === 'failed') setActiveTab('failed');
    else if (params.tab === 'pending') setActiveTab('pending');
  }, [params.tab]);

  const loadFailedEntries = useCallback(async () => {
    const list = await getFailedUploads();
    setFailedEntries(list);
  }, []);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('failed-uploads-updated', () => {
      void loadFailedEntries();
    });
    return () => sub.remove();
  }, [loadFailedEntries]);

  const loadCachedSnapshot = useCallback(async () => {
    const [summary, cached] = await Promise.all([
      getPendingBackupSummary(),
      Promise.resolve(getPendingBackupFiles()),
    ]);
    setFiles(cached);
    setLastScannedAt(summary.scannedAt);
    setHasSnapshot(summary.scannedAt != null);
    setSelected(new Set());
  }, []);

  useFocusEffect(
    useCallback(() => {
      abortRef.current = false;
      loadCachedSnapshot();
      void loadFailedEntries();
      const backSub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (previewFileRef.current) {
          closePreviewRef.current();
          return true;
        }
        return false;
      });
      return () => {
        backSub.remove();
        abortRef.current = true;
        genRef.current += 1;
      };
    }, [loadCachedSnapshot, loadFailedEntries])
  );

  const refresh = useCallback(async (fromPull = false) => {
    const syncState = await getCurrentSyncState().catch(() => null);
    if (syncState?.active) {
      showToast({ type: 'warning', message: 'Sync in progress — wait for it to finish, then refresh.' });
      return;
    }

    const gen = ++genRef.current;
    abortRef.current = false;
    if (fromPull) setPullRefreshing(true);
    setScanning(true);
    setScanStatus('Scanning folders…');

    try {
      const result = await computePendingFiles({
        shouldStop: () => abortRef.current || genRef.current !== gen,
        onProgress: (detail: { phase?: string; files?: number; skipped?: number }) => {
          if (gen !== genRef.current) return;
          if (detail?.phase === 'scanning') {
            const found = detail.files || 0;
            const skipped = detail.skipped || 0;
            setScanStatus(
              found > 0
                ? `Scanning… ${found.toLocaleString()} found${skipped ? ` · ${skipped.toLocaleString()} cached` : ''}`
                : 'Scanning folders…'
            );
          }
        },
      });

      if (gen !== genRef.current) return;
      if (!result) return;
      if ('fromCache' in result && result.fromCache) {
        setScanStatus('Sync in progress — showing last scan');
      }
      setFiles(result.pending);
      setLastScannedAt(result.summary.scannedAt);
      setHasSnapshot(true);
      setSelected(new Set());
      if (!('fromCache' in result && result.fromCache)) {
        hapticSuccess();
      }
    } catch {
      if (gen !== genRef.current) return;
      hapticError();
      showToast({ type: 'error', message: 'Could not scan folders. Try again.' });
    } finally {
      if (gen === genRef.current) {
        setScanning(false);
        setPullRefreshing(false);
        setScanStatus('');
      }
    }
  }, [showToast]);

  const handlePullRefresh = useCallback(() => {
    void refresh(true);
  }, [refresh]);

  const handleManualRefresh = useCallback(() => {
    void refresh(false);
  }, [refresh]);

  useEffect(() => {
    const onSyncCompleted = () => {
      loadCachedSnapshot();
    };
    const onPendingUpdated = () => {
      loadCachedSnapshot();
    };
    const subs = [
      DeviceEventEmitter.addListener('sync-completed', onSyncCompleted),
      DeviceEventEmitter.addListener('pending-backup-updated', onPendingUpdated),
    ];
    return () => subs.forEach((sub) => sub.remove());
  }, [loadCachedSnapshot]);

  const toggleSelect = useCallback((file: PendingFile) => {
    hapticSelection();
    const key = fileKey(file);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const selectedFiles = useMemo(
    () => files.filter((file) => selected.has(fileKey(file))),
    [files, selected]
  );

  const runBackup = useCallback(async (targets: PendingFile[]) => {
    if (!targets.length) return;

    const syncState = await getCurrentSyncState().catch(() => null);
    if (syncState?.active) {
      showToast({ type: 'warning', message: 'Sync in progress — wait before uploading from here.' });
      return;
    }

    cancelUploadRef.current = false;
    setCancelingUpload(false);
    setBackingUp(true);
    setBackupProgress({ done: 0, total: targets.length, currentName: getDisplayName(targets[0]) });

    try {
      const result = await uploadPendingFiles(targets, {
        onProgress: (done: number, total: number, file?: PendingFile) =>
          setBackupProgress({
            done,
            total,
            currentName: file ? getDisplayName(file) : '',
          }),
        shouldStop: () => cancelUploadRef.current,
      });

      const uploadedUris = new Set(result.uploaded.map((file: PendingFile) => file.uri));
      if (!mountedRef.current) return;
      setFiles((prev) => prev.filter((file) => !uploadedUris.has(file.uri)));
      setSelected((prev) => {
        const next = new Set(prev);
        for (const f of files) {
          if (uploadedUris.has(f.uri)) next.delete(fileKey(f));
        }
        return next;
      });

      if (cancelUploadRef.current) {
        showToast({
          type: 'info',
          message:
            result.uploaded.length > 0
              ? `Canceled · ${result.uploaded.length} backed up before stopping.`
              : 'Upload canceled.',
        });
      } else if (result.uploaded.length > 0) {
        hapticSuccess();
        if (result.errors.length > 0) {
          hapticError();
          showToast({
            type: 'warning',
            message: `${result.uploaded.length} backed up, ${result.errors.length} failed.`,
          });
        } else {
          showToast({
            type: 'success',
            message: `${result.uploaded.length} file${result.uploaded.length === 1 ? '' : 's'} backed up.`,
          });
        }
      } else if (result.errors.length > 0) {
        hapticError();
        showToast({
          type: 'warning',
          message: `${result.errors.length} file${result.errors.length === 1 ? '' : 's'} failed to upload.`,
        });
      }
    } catch {
      if (!mountedRef.current) return;
      hapticError();
      showToast({ type: 'error', message: 'Could not upload selected files.' });
    } finally {
      cancelUploadRef.current = false;
      if (mountedRef.current) {
        setCancelingUpload(false);
        setBackingUp(false);
        setBackupProgress({ done: 0, total: 0, currentName: '' });
      }
    }
  }, [files, showToast]);

  const handleBackupSelected = useCallback(() => {
    hapticMedium();
    runBackup(selectedFiles);
  }, [runBackup, selectedFiles]);

  const handleBackupAll = useCallback(() => {
    hapticMedium();
    runBackup(files);
  }, [runBackup, files]);

  const openPreview = useCallback(async (file: PendingFile) => {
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

  useEffect(() => {
    closePreviewRef.current = closePreview;
  }, [closePreview]);

  const categoryCounts = useMemo(() => {
    let image = 0;
    let video = 0;
    for (const f of files) {
      const cat = getFileCategory(getDisplayName(f));
      if (cat === 'image') image += 1;
      else if (cat === 'video') video += 1;
    }
    return { all: files.length, image, video };
  }, [files]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = files.filter((f) => {
      if (filterTab !== 'all' && getFileCategory(getDisplayName(f)) !== filterTab) {
        return false;
      }
      if (!q) return true;
      return (
        getDisplayName(f).toLowerCase().includes(q) ||
        getFolderLabel(f.relativePath).toLowerCase().includes(q)
      );
    });
    list.sort((a, b) => {
      switch (sortOption) {
        case 'oldest':
          return (a.modifiedTime || 0) - (b.modifiedTime || 0);
        case 'largest':
          return (b.size || 0) - (a.size || 0);
        case 'smallest':
          return (a.size || 0) - (b.size || 0);
        case 'name':
          return getDisplayName(a).localeCompare(getDisplayName(b));
        case 'newest':
        default:
          return (b.modifiedTime || 0) - (a.modifiedTime || 0);
      }
    });
    return list;
  }, [files, searchQuery, filterTab, sortOption]);

  const previewableFiles = useMemo(
    () => filteredFiles.filter((file) => getFileCategory(getDisplayName(file)) !== 'other'),
    [filteredFiles]
  );

  const totalPendingBytes = useMemo(
    () => files.reduce((sum, f) => sum + (Number(f.size) || 0), 0),
    [files],
  );

  const busy = scanning || backingUp;
  const visibleKeys = useMemo(() => filteredFiles.map(fileKey), [filteredFiles]);
  const allVisibleSelected =
    filteredFiles.length > 0 && visibleKeys.every((k) => selected.has(k));

  const toggleSelectAllVisible = useCallback(() => {
    hapticLight();
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        visibleKeys.forEach((k) => next.delete(k));
      } else {
        visibleKeys.forEach((k) => next.add(k));
      }
      return next;
    });
  }, [allVisibleSelected, visibleKeys]);

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />

      <View style={[styles.header, { paddingTop: insets.top + Spacing.three }]}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} />
        </TouchableOpacity>
        <View style={styles.headerCenter}>
          <Text style={styles.headerTitle}>{activeTab === 'failed' ? 'Failed Uploads' : 'New Files'}</Text>
          <Text style={styles.headerSubtitle}>
            {activeTab === 'failed'
              ? failedEntries.length === 0
                ? 'No failed uploads'
                : `${failedEntries.length} file${failedEntries.length === 1 ? '' : 's'} need attention`
              : scanning
                ? scanStatus || 'Scanning…'
                : hasSnapshot
                  ? `${files.length} not backed up${totalPendingBytes > 0 ? ` · ${formatBytes(totalPendingBytes)}` : ''}`
                  : 'Pull down to scan'}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.refreshBtn, (busy || failedBusy) && { opacity: 0.45 }]}
          onPress={() => {
            hapticMedium();
            if (activeTab === 'failed') void loadFailedEntries();
            else handleManualRefresh();
          }}
          disabled={busy || failedBusy}
          accessibilityRole="button"
          accessibilityLabel={activeTab === 'failed' ? 'Refresh failed uploads' : 'Refresh file list'}
        >
          <AppIcon androidName="refresh" iosName="arrow.clockwise" color={colors.primary} size={22} />
        </TouchableOpacity>
      </View>

      {/* Pending / Failed segmented switcher */}
      <View style={styles.segmentWrap}>
        <View style={[styles.segmentTrack, { backgroundColor: colors.surfaceSoft, borderColor: colors.surfaceBorder }]}>
          <TouchableOpacity
            onPress={() => {
              if (failedBusy) return;
              hapticSelection();
              setActiveTab('pending');
            }}
            style={[
              styles.segmentBtn,
              activeTab === 'pending' && { backgroundColor: colors.surface },
            ]}
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === 'pending' }}
          >
            <Text
              style={[
                styles.segmentText,
                { color: activeTab === 'pending' ? colors.text : colors.textSecondary },
              ]}
            >
              Pending{files.length > 0 ? ` (${files.length})` : ''}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              if (busy) return;
              hapticSelection();
              setActiveTab('failed');
            }}
            style={[
              styles.segmentBtn,
              activeTab === 'failed' && { backgroundColor: colors.surface },
            ]}
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === 'failed' }}
          >
            <Text
              style={[
                styles.segmentText,
                {
                  color:
                    activeTab === 'failed'
                      ? failedEntries.length > 0
                        ? colors.error
                        : colors.text
                      : failedEntries.length > 0
                        ? colors.error
                        : colors.textSecondary,
                },
              ]}
            >
              Failed{failedEntries.length > 0 ? ` (${failedEntries.length})` : ''}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {activeTab === 'failed' ? (
        <FailedUploadsView
          entries={failedEntries}
          onRefresh={loadFailedEntries}
          onBusyChange={setFailedBusy}
        />
      ) : (
        <>

      {files.length > 0 && !busy && (
        <View style={styles.controlsWrap}>
          <View style={styles.searchRow}>
            <View style={[styles.searchBox, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
              <AppIcon androidName="search" iosName="magnifyingglass" color={colors.textMuted} size={16} />
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="Search pending files…"
                placeholderTextColor={colors.textMuted}
                style={[styles.searchInput, { color: colors.text }]}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                accessibilityLabel="Search pending files"
              />
              {searchQuery.length > 0 && (
                <TouchableOpacity
                  onPress={() => setSearchQuery('')}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Clear search"
                >
                  <AppIcon androidName="close" iosName="xmark.circle.fill" color={colors.textMuted} size={16} />
                </TouchableOpacity>
              )}
            </View>
            <TouchableOpacity
              onPress={() => setSortSheetVisible(true)}
              style={[
                styles.sortBtn,
                { backgroundColor: colors.surface, borderColor: colors.surfaceBorder },
              ]}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel="Sort pending files"
            >
              <AppIcon androidName="sort" iosName="arrow.up.arrow.down" color={colors.textSecondary} size={18} />
            </TouchableOpacity>
          </View>
          <View style={styles.filterChipRow}>
            {([
              { id: 'all', label: `All (${categoryCounts.all})` },
              { id: 'image', label: `Photos (${categoryCounts.image})` },
              { id: 'video', label: `Videos (${categoryCounts.video})` },
            ] as const).map((chip) => {
              const active = filterTab === chip.id;
              return (
                <TouchableOpacity
                  key={chip.id}
                  onPress={() => {
                    hapticSelection();
                    setFilterTab(chip.id);
                  }}
                  style={[
                    styles.filterChip,
                    {
                      backgroundColor: active ? colors.primarySoft : colors.surface,
                      borderColor: active ? colors.primary : colors.surfaceBorder,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`Filter ${chip.label}`}
                >
                  <Text
                    style={[
                      styles.filterChipText,
                      { color: active ? colors.primary : colors.textSecondary },
                    ]}
                  >
                    {chip.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <View style={styles.toolbar}>
            <TouchableOpacity
              onPress={toggleSelectAllVisible}
              accessibilityRole="button"
              accessibilityLabel={allVisibleSelected ? 'Clear visible selection' : 'Select all visible pending files'}
            >
              <Text style={styles.toolbarAction}>{allVisibleSelected ? 'Clear' : 'Select all'}</Text>
            </TouchableOpacity>
            <Text style={styles.toolbarMeta}>
              {selected.size > 0
                ? `${selected.size} selected`
                : searchQuery.trim()
                  ? `${filteredFiles.length} of ${files.length}`
                  : `${files.length} pending`}
            </Text>
          </View>
        </View>
      )}

      {!hasSnapshot && !scanning ? (
        <ScrollView
          contentContainerStyle={styles.emptyScrollContent}
          refreshControl={
            <RefreshControl refreshing={pullRefreshing} onRefresh={handlePullRefresh} tintColor={colors.primary} colors={[colors.primary]} />
          }
        >
          <View style={[styles.emptyIconWrap, { backgroundColor: colors.primarySoft }]}>
            <AppIcon androidName="cloud_upload" iosName="icloud.and.arrow.up" color={colors.primary} size={36} />
          </View>
          <Text style={styles.emptyTitle}>Scan for new files</Text>
          <Text style={styles.emptySubtitle}>
            Pull down or tap refresh to scan your backup folders and find files that haven&apos;t been uploaded yet.
          </Text>
          <AnimatedPressable style={[styles.emptyCta, { backgroundColor: colors.primary }]} onPress={handleManualRefresh} scaleDown={0.96}>
            <AppIcon androidName="refresh" iosName="arrow.clockwise" color={colors.white} size={18} />
            <Text style={styles.emptyCtaText}>Scan Now</Text>
          </AnimatedPressable>
        </ScrollView>
      ) : scanning && files.length === 0 ? (
        <View style={styles.emptyScrollContent}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={styles.loadingText}>{scanStatus || 'Scanning folders…'}</Text>
        </View>
      ) : files.length === 0 ? (
        <ScrollView
          contentContainerStyle={styles.emptyScrollContent}
          refreshControl={
            <RefreshControl refreshing={pullRefreshing} onRefresh={handlePullRefresh} tintColor={colors.primary} colors={[colors.primary]} />
          }
        >
          <View style={[styles.emptyIconWrap, { backgroundColor: colors.successSoft }]}>
            <AppIcon androidName="check_circle" iosName="checkmark.circle.fill" color={colors.success} size={36} />
          </View>
          <Text style={styles.emptyTitle}>All caught up</Text>
          <Text style={styles.emptySubtitle}>
            Every file in your backup folders is already backed up. Refresh after adding new files.
          </Text>
          {lastScannedAt ? (
            <Text style={styles.emptyHint}>Last scanned {formatDate(lastScannedAt)}</Text>
          ) : null}
        </ScrollView>
      ) : (
        <FlatList
          data={filteredFiles}
          keyExtractor={(item) => fileKey(item)}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + 96 }]}
          ListEmptyComponent={
            <EmptyState
              icon="search_off"
              iosIcon="magnifyingglass"
              title="No matching files"
              subtitle={`Nothing matched "${searchQuery.trim()}".`}
              actionLabel="Clear search"
              onAction={() => setSearchQuery('')}
              tone="muted"
            />
          }
          refreshControl={
            <RefreshControl
              refreshing={pullRefreshing}
              onRefresh={handlePullRefresh}
              tintColor={colors.primary}
              colors={[colors.primary]}
            />
          }
          renderItem={({ item, index }) => {
            const key = fileKey(item);
            const isSelected = selected.has(key);
            const category = getFileCategory(getDisplayName(item));
            return (
              <AnimatedListItem index={index}>
                <View style={[styles.row, isSelected && styles.rowSelected]}>
                  <TouchableOpacity
                    style={styles.checkWrap}
                    onPress={() => toggleSelect(item)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: isSelected }}
                    accessibilityLabel={`Select ${getDisplayName(item)}`}
                  >
                    <View style={[styles.checkbox, isSelected && { backgroundColor: colors.primary, borderColor: colors.primary }]}>
                      {isSelected ? <AppIcon androidName="check" iosName="checkmark" color={colors.white} size={14} /> : null}
                    </View>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.thumbWrap}
                    onPress={() => (category === 'other' ? toggleSelect(item) : openPreview(item))}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel={category === 'other' ? getDisplayName(item) : `Preview ${getDisplayName(item)}`}
                  >
                    {category === 'image' ? (
                      <Image
                        source={{ uri: item.uri }}
                        style={styles.thumb}
                        contentFit="cover"
                        cachePolicy="memory"
                        transition={0}
                      />
                    ) : (
                      <View style={[styles.thumb, styles.thumbFallback, { backgroundColor: colors.surfaceSoft }]}>
                        <AppIcon
                          androidName={category === 'video' ? 'videocam' : 'description'}
                          iosName={category === 'video' ? 'video.fill' : 'doc.fill'}
                          color={category === 'video' ? colors.primary : colors.textMuted}
                          size={20}
                        />
                      </View>
                    )}
                    {category === 'video' && (
                      <View style={styles.thumbVideoBadge}>
                        <AppIcon androidName="play_arrow" iosName="play.fill" color={Colors.white} size={11} />
                      </View>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.rowBody} onPress={() => toggleSelect(item)}>
                    <Text style={styles.fileName} numberOfLines={1}>{getDisplayName(item)}</Text>
                    <Text style={styles.fileMeta} numberOfLines={1}>
                      {getFolderLabel(item.relativePath)}
                      {item.size > 0 ? ` · ${formatBytes(item.size)}` : ''}
                      {item.modifiedTime ? ` · ${formatDate(item.modifiedTime)}` : ''}
                    </Text>
                  </TouchableOpacity>
                </View>
              </AnimatedListItem>
            );
          }}
          showsVerticalScrollIndicator={false}
        />
      )}

      {files.length > 0 && !busy && (
        <View style={[styles.bottomBar, { paddingBottom: insets.bottom + Spacing.three }]}>
          {selected.size > 0 ? (
            <AnimatedPressable style={[styles.primaryBtn, { backgroundColor: colors.primary }]} onPress={handleBackupSelected} scaleDown={0.98}>
              <AppIcon androidName="cloud_upload" iosName="icloud.and.arrow.up" color={colors.white} size={18} />
              <Text style={styles.primaryBtnText}>Back up {selected.size} file{selected.size === 1 ? '' : 's'}</Text>
            </AnimatedPressable>
          ) : (
            <AnimatedPressable style={[styles.primaryBtn, { backgroundColor: colors.primary }]} onPress={handleBackupAll} scaleDown={0.98}>
              <AppIcon androidName="cloud_upload" iosName="icloud.and.arrow.up" color={colors.white} size={18} />
              <Text style={styles.primaryBtnText}>Back up all {files.length}</Text>
            </AnimatedPressable>
          )}
        </View>
      )}

      <AppBottomSheet
        visible={sortSheetVisible}
        onClose={() => setSortSheetVisible(false)}
        title="Sort Pending Files"
        maxHeightRatio={0.55}
      >
        <View style={{ gap: Spacing.two, paddingBottom: Spacing.three }}>
          {PENDING_SORT_OPTIONS.map((opt) => {
            const active = sortOption === opt.id;
            return (
              <TouchableOpacity
                key={opt.id}
                onPress={() => {
                  hapticSelection();
                  setSortOption(opt.id);
                  setSortSheetVisible(false);
                }}
                style={[
                  styles.sortOptionRow,
                  {
                    borderColor: active ? colors.primary : colors.surfaceBorder,
                    backgroundColor: active ? colors.primarySoft : colors.surfaceSoft,
                  },
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={opt.label}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.three }}>
                  <AppIcon
                    androidName={opt.androidIcon}
                    iosName={opt.iosIcon}
                    color={active ? colors.primary : colors.textSecondary}
                    size={18}
                  />
                  <Text style={[styles.sortOptionText, { color: active ? colors.primary : colors.text }]}>
                    {opt.label}
                  </Text>
                </View>
                {active && <AppIcon androidName="check" iosName="checkmark" color={colors.primary} size={18} />}
              </TouchableOpacity>
            );
          })}
        </View>
      </AppBottomSheet>

      {backingUp && (
        <View style={styles.uploadOverlay}>
          <View style={[styles.uploadCard, { backgroundColor: colors.surface }]}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={styles.uploadTitle}>Backing up…</Text>
            <Text style={styles.uploadSubtitle}>
              {backupProgress.done} of {backupProgress.total} files
            </Text>
            {backupProgress.currentName ? (
              <Text style={[styles.uploadPct, { color: colors.textMuted, marginTop: -4 }]} numberOfLines={1}>
                {backupProgress.currentName}
              </Text>
            ) : null}
            <View style={[styles.progressTrack, { backgroundColor: colors.surfaceSoft }]}>
              <View
                style={[
                  styles.progressFill,
                  {
                    backgroundColor: colors.primary,
                    width: `${Math.min(100, Math.round((backupProgress.done / Math.max(1, backupProgress.total)) * 100))}%`,
                  },
                ]}
              />
            </View>
            <Text style={styles.uploadPct}>
              {Math.min(100, Math.round((backupProgress.done / Math.max(1, backupProgress.total)) * 100))}%
            </Text>
            <TouchableOpacity
              style={[
                styles.cancelUploadBtn,
                { borderColor: colors.surfaceBorder, backgroundColor: colors.surfaceSoft },
              ]}
              disabled={cancelingUpload}
              onPress={() => {
                hapticLight();
                cancelUploadRef.current = true;
                setCancelingUpload(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="Cancel pending file uploads"
            >
              <Text style={[styles.cancelUploadText, { color: colors.textSecondary }]}>
                {cancelingUpload ? 'Stopping…' : 'Cancel'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {previewFile && (() => {
        const initialIdx = Math.max(0, previewableFiles.findIndex((f) => fileKey(f) === fileKey(previewFile)));
        const lbItems: LightboxMediaItem[] = previewableFiles.map((f) => {
          const cat = getFileCategory(getDisplayName(f));
          return {
            key: fileKey(f),
            uri: f.uri,
            thumbUri: cat === 'image' ? f.uri : undefined,
            title: getDisplayName(f),
            subtitle: `${getFolderLabel(f.relativePath)}${f.size > 0 ? ` · ${formatBytes(f.size)}` : ''}`,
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
              const target = previewableFiles[idx];
              if (target && fileKey(target) !== fileKey(previewFile)) {
                void openPreview(target);
              }
            }}
            renderCustomMedia={(item, isActive) => {
              const f = item.raw as PendingFile;
              if (isActive && previewLoading) return <ActivityIndicator size="large" color={Colors.white} />;
              if (isActive && previewUri && fileKey(f) === fileKey(previewFile)) return <PreviewVideo uri={previewUri} />;
              return <PreviewVideo uri={f.uri} />;
            }}
          />
        );
      })()}
        </>
      )}
    </View>
  );
}

function PreviewVideo({ uri }: { uri: string }) {
  if (!expoVideoModule) {
    return <Text style={stylesShared.previewFallback}>Video preview unavailable</Text>;
  }
  return <NativePendingVideoPreview uri={uri} videoModule={expoVideoModule} />;
}

function NativePendingVideoPreview({
  uri,
  videoModule,
}: {
  uri: string;
  videoModule: ExpoVideoModule;
}) {
  const player = videoModule.useVideoPlayer(uri, (instance) => {
    instance.loop = false;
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
    height: '70%',
  },
  previewFallback: {
    color: Colors.white,
    fontSize: TextScale.sm,
    fontWeight: '600',
  },
});

const createStyles = (colors: AppColors) => StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
    gap: Spacing.two,
  },
  backBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.full,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  headerCenter: { flex: 1 },
  headerTitle: { fontSize: TextScale.lg, fontWeight: '900', color: colors.text },
  headerSubtitle: { fontSize: TextScale.sm, color: colors.textSecondary, fontWeight: '600', marginTop: 2 },
  refreshBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controlsWrap: {
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.two,
    gap: Spacing.two,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  searchBox: {
    flex: 1,
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.three,
  },
  searchInput: {
    flex: 1,
    fontSize: TextScale.sm,
    fontWeight: '600',
    paddingVertical: 6,
  },
  sortBtn: {
    width: 40,
    height: 40,
    borderWidth: 1,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.one,
  },
  toolbarAction: { fontSize: TextScale.sm, fontWeight: '800', color: colors.primary },
  toolbarMeta: { fontSize: TextScale.sm, color: colors.textMuted, fontWeight: '600' },
  sortOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: Spacing.three,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  sortOptionText: { fontSize: TextScale.sm, fontWeight: '700' },
  loadingText: { fontSize: TextScale.sm, color: colors.textSecondary, fontWeight: '600' },
  emptyScrollContent: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.six,
    gap: Spacing.three,
  },
  emptyIconWrap: {
    width: 72,
    height: 72,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: { fontSize: TextScale.lg, fontWeight: '900', color: colors.text, textAlign: 'center' },
  emptySubtitle: {
    fontSize: TextScale.sm,
    color: colors.textSecondary,
    fontWeight: '600',
    textAlign: 'center',
    lineHeight: 20,
  },
  emptyHint: { fontSize: TextScale.xs, color: colors.textMuted, fontWeight: '600' },
  emptyCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.five,
    paddingVertical: Spacing.three,
    borderRadius: Radius.lg,
    marginTop: Spacing.two,
  },
  emptyCtaText: { color: colors.white, fontWeight: '800', fontSize: TextScale.sm },
  listContent: { paddingHorizontal: Spacing.four, paddingTop: Spacing.one },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    paddingVertical: Spacing.three,
    paddingRight: Spacing.two,
    marginBottom: Spacing.two,
  },
  rowSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  checkWrap: { paddingHorizontal: Spacing.three },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colors.surfaceBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowBody: { flex: 1, minWidth: 0, paddingLeft: Spacing.two + 2 },
  thumbWrap: { position: 'relative' },
  thumb: { width: 46, height: 46, borderRadius: Radius.md },
  thumbFallback: { alignItems: 'center', justifyContent: 'center' },
  thumbVideoBadge: {
    position: 'absolute',
    right: 3,
    bottom: 3,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileName: { fontSize: TextScale.sm, fontWeight: '800', color: colors.text },
  fileMeta: { fontSize: TextScale.xs, color: colors.textSecondary, fontWeight: '600', marginTop: 2 },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    backgroundColor: colors.bg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.surfaceBorder,
  },
  primaryBtn: {
    minHeight: 52,
    borderRadius: Radius.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
  },
  primaryBtnText: { color: colors.white, fontWeight: '900', fontSize: TextScale.base },
  uploadOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.five,
  },
  uploadCard: {
    width: '100%',
    maxWidth: 280,
    borderRadius: Radius.xl,
    padding: Spacing.five,
    alignItems: 'center',
    gap: Spacing.two,
  },
  uploadTitle: { fontSize: TextScale.base, fontWeight: '800', color: colors.text },
  uploadSubtitle: { fontSize: TextScale.sm, color: colors.textSecondary, fontWeight: '600' },
  progressTrack: {
    width: '100%',
    height: 8,
    borderRadius: Radius.full,
    overflow: 'hidden',
    marginTop: Spacing.one,
  },
  progressFill: {
    height: '100%',
    borderRadius: Radius.full,
  },
  uploadPct: {
    fontSize: TextScale.xs,
    fontWeight: '800',
    color: colors.primary,
  },
  filterChipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    marginTop: Spacing.two,
  },
  filterChip: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  filterChipText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  cancelUploadBtn: {
    marginTop: Spacing.two,
    paddingHorizontal: Spacing.five,
    paddingVertical: Spacing.two,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  cancelUploadText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  previewOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewClose: {
    position: 'absolute',
    top: 52,
    right: Spacing.four,
    zIndex: 2,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewMedia: stylesShared.previewMedia,
  previewFooter: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 40,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.four,
    gap: Spacing.three,
  },
  previewMeta: { flex: 1 },
  previewName: { color: Colors.white, fontWeight: '800', fontSize: TextScale.sm },
  previewDetails: { color: 'rgba(255,255,255,0.75)', fontSize: TextScale.xs, marginTop: 2, fontWeight: '600' },
  previewUnsupported: { alignItems: 'center', paddingHorizontal: Spacing.six, gap: Spacing.three },
  previewUnsupportedTitle: { color: Colors.white, fontWeight: '800', fontSize: TextScale.base, textAlign: 'center' },
  previewUnsupportedBody: { color: 'rgba(255,255,255,0.75)', fontSize: TextScale.sm, textAlign: 'center', fontWeight: '600' },
  segmentWrap: {
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.two + 2,
  },
  segmentTrack: {
    flexDirection: 'row',
    borderRadius: Radius.lg,
    borderWidth: 1,
    padding: 3,
    gap: 3,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
});