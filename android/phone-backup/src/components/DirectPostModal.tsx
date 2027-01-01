import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  TextInput,
  Dimensions,
  ScrollView,
} from 'react-native';
import { Image } from 'expo-image';
import * as FileSystem from 'expo-file-system/legacy';
import { Colors, AppColors, Spacing, Radius, TextScale, Shadows } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet } from '@/components/ui/AppBottomSheet';
import { DeviceRecipientPicker } from '@/components/DeviceRecipientPicker';
import { MediaEditModal, EditedMediaMeta } from '@/components/MediaEditModal';
import { useToast } from '@/components/ui/Toast';
import {
  listShareTargetDevices,
  DIRECT_POST_MAX_FILES,
  DIRECT_POST_MAX_FILE_BYTES,
  DESKTOP_SHARE_DEVICE_ID,
  resolveExcludedShareRecipientIds,
  filterShareRecipientDevices,
} from '../../downloader';
import { useModalKeyboardHeight } from '@/hooks/useKeyboardHeight';
import { sanitizeErrorMessage } from '@/utils/errorUtils';
import type { ShareTargetDevice } from './ShareModal';

const { height: SCREEN_H } = Dimensions.get('window');

export type DeviceFileItem = {
  uri: string;
  name: string;
  size: number;
  modifiedTime: number;
  selected: boolean;
  edit?: EditedMediaMeta;
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'avi', 'mkv', 'webm', '3gp', 'm4v']);
const AUDIO_EXTS = new Set(['mp3', 'aac', 'wav', 'flac', 'ogg', 'm4a', 'opus']);

function isImageFile(name: string): boolean {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return IMAGE_EXTS.has(ext);
}

function isVideoFile(name: string): boolean {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return VIDEO_EXTS.has(ext);
}

function cleanupEditedUri(edit?: EditedMediaMeta) {
  if (edit?.editedUri && edit.editedUri !== edit.originalUri) {
    FileSystem.deleteAsync(edit.editedUri, { idempotent: true }).catch(() => {});
  }
}

function getFileIcon(name: string): { android: string; ios: string } {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (IMAGE_EXTS.has(ext)) return { android: 'image', ios: 'photo' };
  if (VIDEO_EXTS.has(ext)) return { android: 'videocam', ios: 'video' };
  if (AUDIO_EXTS.has(ext)) return { android: 'audiotrack', ios: 'music.note' };
  return { android: 'insert_drive_file', ios: 'doc' };
}

export function DirectPostModal({
  visible,
  files,
  colors,
  onClose,
  onAddFiles,
  onSubmit,
}: {
  visible: boolean;
  files: DeviceFileItem[];
  colors: AppColors;
  onClose: () => void;
  onAddFiles: () => void;
  onSubmit: (selectedFiles: DeviceFileItem[], targetIds: string[], caption: string, onProgress?: (statusText: string) => void) => Promise<void>;
}) {
  const { keyboardHeight } = useModalKeyboardHeight();
  const { showToast } = useToast();
  const [fileList, setFileList] = useState<DeviceFileItem[]>([]);
  const [devices, setDevices] = useState<ShareTargetDevice[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [devicesError, setDevicesError] = useState(false);
  const [selectedDevices, setSelectedDevices] = useState<Set<string>>(new Set());
  const [caption, setCaption] = useState('');
  const [posting, setPosting] = useState(false);
  const [postProgressText, setPostProgressText] = useState('');
  const [editingFile, setEditingFile] = useState<DeviceFileItem | null>(null);
  const wasVisibleRef = useRef(false);
  const filesRef = useRef(files);
  const fileListRef = useRef<DeviceFileItem[]>(fileList);
  useEffect(() => {
    fileListRef.current = fileList;
  }, [fileList]);

  useEffect(() => {
    return () => {
      fileListRef.current.forEach((f) => cleanupEditedUri(f.edit));
    };
  }, []);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  // Initialize modal state only when opening (not when appending files).
  useEffect(() => {
    if (!visible) {
      if (wasVisibleRef.current) {
        fileListRef.current.forEach((f) => cleanupEditedUri(f.edit));
      }
      wasVisibleRef.current = false;
      setEditingFile(null);
      return;
    }
    if (wasVisibleRef.current) return;
    wasVisibleRef.current = true;

    setFileList(filesRef.current);
    setCaption('');
    setPosting(false);
    setPostProgressText('');
    setDevicesError(false);

    let active = true;
    setLoadingDevices(true);
    Promise.all([
      listShareTargetDevices(),
      resolveExcludedShareRecipientIds(),
    ])
      .then(([res, excluded]) => {
        if (!active) return;
        const list = Array.isArray(res?.devices) ? res.devices : [];
        excluded.add(DESKTOP_SHARE_DEVICE_ID);
        const filtered = filterShareRecipientDevices(list, excluded);
        setDevices(filtered);
        // Only auto-select when there is a single recipient; avoid accidental broadcasts.
        setSelectedDevices(filtered.length === 1 ? new Set([filtered[0].device_id]) : new Set());
      })
      .catch(() => {
        if (!active) return;
        setDevices([]);
        setDevicesError(true);
      })
      .finally(() => {
        if (active) setLoadingDevices(false);
      });

    return () => {
      active = false;
    };
  }, [visible]);

  // Merge newly picked files while the modal stays open.
  useEffect(() => {
    if (!visible || !wasVisibleRef.current) return;
    setFileList((prev) => {
      const seen = new Set(prev.map((f) => f.uri));
      const additions = files.filter((f) => !seen.has(f.uri));
      if (!additions.length) return prev;
      const merged = [...prev, ...additions];
      if (merged.length > DIRECT_POST_MAX_FILES) {
        showToast({
          type: 'warning',
          message: `You can post up to ${DIRECT_POST_MAX_FILES} files at once.`,
        });
        return prev;
      }
      return merged;
    });
  }, [files, visible, showToast]);

  const removeFile = useCallback((uri: string) => {
    setFileList((prev) => {
      const target = prev.find((f) => f.uri === uri);
      if (target) cleanupEditedUri(target.edit);
      return prev.filter((f) => f.uri !== uri);
    });
  }, []);

  const handleApplyEdit = useCallback((targetUri: string, edit: EditedMediaMeta | undefined) => {
    setFileList((prev) =>
      prev.map((f) => {
        if (f.uri !== targetUri) return f;
        if (f.edit?.editedUri && f.edit.editedUri !== edit?.editedUri) {
          cleanupEditedUri(f.edit);
        }
        return { ...f, edit };
      }),
    );
    setEditingFile(null);
  }, []);

  const toggleFile = useCallback((uri: string) => {
    setFileList((prev) =>
      prev.map((f) => (f.uri === uri ? { ...f, selected: !f.selected } : f))
    );
  }, []);

  const selectedFiles = fileList.filter((f) => f.selected);
  const allFilesSelected = fileList.length > 0 && selectedFiles.length === fileList.length;
  const canPost = selectedFiles.length > 0
    && !posting
    && !loadingDevices
    && !devicesError
    && devices.length > 0
    && selectedDevices.size > 0;

  const toggleAllFiles = useCallback(() => {
    if (allFilesSelected) {
      setFileList((prev) => prev.map((f) => ({ ...f, selected: false })));
    } else {
      setFileList((prev) => prev.map((f) => ({ ...f, selected: true })));
    }
  }, [allFilesSelected]);

  const toggleDevice = useCallback((id: string) => {
    setSelectedDevices((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const allDevicesSelected = devices.length > 0 && selectedDevices.size === devices.length;
  const toggleAllDevices = useCallback(() => {
    if (allDevicesSelected) {
      setSelectedDevices(new Set());
    } else {
      setSelectedDevices(new Set(devices.map((d) => d.device_id)));
    }
  }, [allDevicesSelected, devices]);

  const handleClose = useCallback(() => {
    if (posting) return;
    onClose();
  }, [posting, onClose]);

  const handlePost = useCallback(async () => {
    if (loadingDevices) {
      showToast({ type: 'info', message: 'Still loading target devices…' });
      return;
    }
    if (devicesError || devices.length === 0) {
      showToast({
        type: 'warning',
        message: 'Connect at least one other device to publish a feed post.',
      });
      return;
    }
    if (selectedFiles.length === 0) {
      showToast({ type: 'warning', message: 'Select at least one file to post.' });
      return;
    }
    if (selectedDevices.size === 0) {
      showToast({ type: 'warning', message: 'Select at least one device to share with.' });
      return;
    }
    if (selectedFiles.length > DIRECT_POST_MAX_FILES) {
      showToast({ type: 'warning', message: `You can post up to ${DIRECT_POST_MAX_FILES} files at once.` });
      return;
    }
    const oversized = selectedFiles.find((f) => ((f.edit?.editedSize ?? f.size) || 0) > DIRECT_POST_MAX_FILE_BYTES);
    if (oversized) {
      showToast({ type: 'error', message: `${oversized.name} exceeds the 100 MB limit.` });
      return;
    }

    const targetIds = Array.from(selectedDevices).filter(
      (id) => id !== DESKTOP_SHARE_DEVICE_ID && devices.some((d) => d.device_id === id),
    );
    if (targetIds.length === 0) {
      showToast({ type: 'warning', message: 'Select at least one target device to share with.' });
      return;
    }

    setPosting(true);
    setPostProgressText(`Uploading ${selectedFiles.length} file${selectedFiles.length === 1 ? '' : 's'}…`);
    try {
      await onSubmit(
        selectedFiles,
        targetIds,
        caption.trim(),
        (statusText) => setPostProgressText(statusText),
      );
      onClose();
    } catch (err: any) {
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not upload and create post.') });
    } finally {
      setPosting(false);
    }
  }, [
    loadingDevices,
    devicesError,
    selectedFiles,
    selectedDevices,
    devices,
    caption,
    onSubmit,
    onClose,
    showToast,
  ]);

  return (
    <AppBottomSheet
      visible={visible}
      onClose={handleClose}
      disableDismiss={posting}
      title="New Post from Phone"
      subtitle="Share files directly from device storage to feed"
      maxHeightRatio={0.88}
    >
      <View style={styles.sheetBody}>
          <View style={[styles.folderBadge, { backgroundColor: colors.surfaceSoft, borderColor: colors.surfaceBorder }]}>
            <View style={styles.folderBadgeLeft}>
              <AppIcon androidName="attach_file" iosName="paperclip" color={colors.primary} size={18} />
              <Text style={[styles.folderBadgeText, { color: colors.text }]} numberOfLines={1}>
                {fileList.length === 1 ? '1 file selected' : `${fileList.length} files selected`}
                {fileList.length >= DIRECT_POST_MAX_FILES ? ` (max ${DIRECT_POST_MAX_FILES})` : ''}
              </Text>
            </View>
            <TouchableOpacity
              onPress={onAddFiles}
              disabled={posting || fileList.length >= DIRECT_POST_MAX_FILES}
              style={styles.changeFolderBtn}
            >
              <Text style={[styles.changeFolderText, { color: colors.primary }]}>Add files</Text>
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.scrollView}
            showsVerticalScrollIndicator={true}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.scrollContent}
          >
            <TextInput
              value={caption}
              onChangeText={setCaption}
              placeholder="Write a caption for this post (optional)…"
              placeholderTextColor={colors.textMuted}
              style={[
                styles.captionInput,
                { backgroundColor: colors.surfaceSoft, color: colors.text, borderColor: colors.surfaceBorder },
              ]}
              multiline
              maxLength={2000}
              editable={!posting}
            />

            <View style={styles.sectionHeaderRow}>
              <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
                Files to post ({selectedFiles.length}/{fileList.length})
              </Text>
              {fileList.length > 1 && (
                <TouchableOpacity onPress={toggleAllFiles} hitSlop={6} disabled={posting}>
                  <Text style={[styles.toggleText, { color: colors.primary }]}>
                    {allFilesSelected ? 'Deselect all' : 'Select all'}
                  </Text>
                </TouchableOpacity>
              )}
            </View>

            <FlatList
              data={fileList}
              keyExtractor={(f) => f.uri}
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filesListContent}
              style={[styles.filesList, keyboardHeight > 0 && { maxHeight: 110 }]}
              scrollEnabled={!posting}
              renderItem={({ item: file }) => {
                const isImg = isImageFile(file.name);
                const isVid = isVideoFile(file.name);
                const canEdit = isImg || isVid;
                const displayUri = file.edit?.editedUri || file.uri;
                const displaySize = file.edit?.editedSize ?? file.size;
                const hasEdit = Boolean(file.edit);
                const trimLen =
                  file.edit?.trimEnd != null && file.edit?.trimStart != null
                    ? Math.max(0, file.edit.trimEnd - file.edit.trimStart)
                    : null;
                const icon = getFileIcon(file.name);
                const tooLarge = (displaySize || 0) > DIRECT_POST_MAX_FILE_BYTES;
                return (
                  <TouchableOpacity
                    onPress={() => toggleFile(file.uri)}
                    disabled={posting}
                    style={[
                      styles.fileCard,
                      {
                        borderColor: file.selected ? colors.primary : colors.surfaceBorder,
                        backgroundColor: file.selected ? colors.primarySoft : colors.surfaceSoft,
                      },
                    ]}
                    activeOpacity={0.8}
                  >
                    <View style={styles.filePreviewWrap}>
                      {isImg ? (
                        <Image source={{ uri: displayUri }} style={styles.fileThumbnail} contentFit="cover" />
                      ) : (
                        <View style={[styles.fileIconPlaceholder, { backgroundColor: colors.surface }]}>
                          <AppIcon androidName={icon.android} iosName={icon.ios} color={colors.primary} size={28} />
                        </View>
                      )}
                      <View style={styles.fileCheckBadge}>
                        <AppIcon
                          androidName={file.selected ? 'check_circle' : 'radio_button_unchecked'}
                          iosName={file.selected ? 'checkmark.circle.fill' : 'circle'}
                          color={file.selected ? colors.primary : colors.textMuted}
                          size={20}
                        />
                      </View>
                      {!posting && (
                        <TouchableOpacity
                          onPress={() => removeFile(file.uri)}
                          style={styles.fileRemoveBadge}
                          hitSlop={6}
                          accessibilityRole="button"
                          accessibilityLabel={`Remove ${file.name}`}
                        >
                          <AppIcon androidName="close" iosName="xmark" color={Colors.white} size={12} />
                        </TouchableOpacity>
                      )}
                      {canEdit && !posting && (
                        <TouchableOpacity
                          onPress={() => setEditingFile(file)}
                          style={[
                            styles.fileEditBadge,
                            hasEdit && { backgroundColor: colors.primary },
                          ]}
                          hitSlop={4}
                          accessibilityRole="button"
                          accessibilityLabel={`Edit ${file.name}`}
                        >
                          <Text style={styles.fileEditBadgeText}>
                            {trimLen != null ? `${Math.round(trimLen)}s` : hasEdit ? 'Edited' : 'Edit'}
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>
                    <Text style={[styles.fileName, { color: colors.text }]} numberOfLines={1}>
                      {file.name}
                    </Text>
                    <Text style={[styles.fileSize, { color: tooLarge ? colors.error : colors.textMuted }]}>
                      {formatFileSize(displaySize)}{tooLarge ? ' · too large' : ''}
                    </Text>
                  </TouchableOpacity>
                );
              }}
            />

            <View style={{ marginTop: Spacing.two, marginBottom: Spacing.two }}>
              {devicesError ? (
                <Text style={[styles.emptyDevicesText, { color: colors.error }]}>
                  Could not load target devices. Check your connection and try again.
                </Text>
              ) : (
                <DeviceRecipientPicker
                  devices={devices}
                  selectedIds={selectedDevices}
                  loading={loadingDevices}
                  labelPrefix="Share with devices"
                  emptyText="No other connected devices found. Pair another device before posting to the feed."
                  onToggle={toggleDevice}
                  onToggleAll={toggleAllDevices}
                  disabled={posting}
                />
              )}
            </View>
          </ScrollView>

          <View style={[styles.footer, { borderTopColor: colors.surfaceBorder, backgroundColor: colors.surface }]}>
            <TouchableOpacity
              onPress={handlePost}
              disabled={!canPost}
              style={[
                styles.submitBtn,
                {
                  backgroundColor: canPost ? colors.primary : colors.surfaceSoft,
                },
              ]}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canPost, busy: posting }}
            >
              {posting ? (
                <View style={styles.postingRow}>
                  <ActivityIndicator color={Colors.white} size="small" />
                  <Text style={styles.postingText}>{postProgressText || 'Uploading & Sharing…'}</Text>
                </View>
              ) : (
                <View style={styles.postingRow}>
                  <AppIcon
                    androidName="send"
                    iosName="paperplane.fill"
                    color={canPost ? Colors.white : colors.textMuted}
                    size={18}
                  />
                  <Text style={[styles.submitBtnText, { color: canPost ? Colors.white : colors.textMuted }]}>
                    {canPost
                      ? `Post ${selectedFiles.length} ${selectedFiles.length === 1 ? 'file' : 'files'} to Feed`
                      : loadingDevices
                        ? 'Loading devices…'
                        : devices.length === 0
                          ? 'No target devices available'
                          : 'Select files and devices to post'}
                  </Text>
                </View>
              )}
            </TouchableOpacity>
          </View>
      </View>
      <MediaEditModal
        visible={editingFile !== null}
        uri={editingFile?.uri || ''}
        fileName={editingFile?.name || ''}
        isVideo={Boolean(editingFile && isVideoFile(editingFile.name))}
        initialEdit={editingFile?.edit}
        onCancel={() => setEditingFile(null)}
        onApply={(edit) => {
          if (editingFile) handleApplyEdit(editingFile.uri, edit);
        }}
      />
    </AppBottomSheet>
  );
}

const styles = StyleSheet.create({
  sheetBody: {
    flexShrink: 1,
    paddingTop: Spacing.three,
  },
  scrollView: {
    flexGrow: 0,
    flexShrink: 1,
  },
  footer: {
    flexShrink: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.one,
  },
  fileRemoveBadge: {
    position: 'absolute',
    top: 3,
    left: 3,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.68)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  avoider: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    maxHeight: SCREEN_H * 0.88,
    ...Shadows.card,
  },
  scrollContent: {
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(128,128,128,0.4)',
    marginBottom: Spacing.two,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: Spacing.three,
  },
  title: {
    fontSize: TextScale.lg,
    fontWeight: '800',
  },
  subtitle: {
    fontSize: TextScale.xs,
    fontWeight: '500',
    marginTop: 2,
  },
  folderBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Radius.lg,
    borderWidth: 1,
    marginHorizontal: Spacing.four,
    marginBottom: Spacing.two,
  },
  folderBadgeLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    flex: 1,
    marginRight: Spacing.two,
  },
  folderBadgeText: {
    fontSize: TextScale.sm,
    fontWeight: '700',
    flexShrink: 1,
  },
  changeFolderBtn: {
    paddingHorizontal: Spacing.two,
    paddingVertical: 4,
  },
  changeFolderText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  captionInput: {
    borderWidth: 1,
    borderRadius: Radius.lg,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    fontSize: TextScale.sm,
    minHeight: 44,
    maxHeight: 90,
    marginBottom: Spacing.two,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: Spacing.two,
  },
  sectionLabel: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  toggleText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  filesList: {
    maxHeight: 140,
    marginBottom: Spacing.two,
  },
  filesListContent: {
    gap: Spacing.two,
    paddingVertical: 2,
  },
  fileCard: {
    width: 100,
    borderRadius: Radius.lg,
    borderWidth: 1.5,
    padding: 6,
    alignItems: 'center',
    gap: 2,
  },
  filePreviewWrap: {
    width: 86,
    height: 72,
    borderRadius: Radius.md,
    overflow: 'hidden',
    position: 'relative',
    justifyContent: 'center',
    alignItems: 'center',
  },
  fileThumbnail: {
    width: '100%',
    height: '100%',
  },
  fileIconPlaceholder: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileCheckBadge: {
    position: 'absolute',
    top: 3,
    right: 3,
    backgroundColor: 'rgba(255,255,255,0.85)',
    borderRadius: 10,
  },
  fileEditBadge: {
    position: 'absolute',
    bottom: 3,
    left: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(0,0,0,0.68)',
  },
  fileEditBadgeText: {
    color: Colors.white,
    fontSize: 9,
    fontWeight: '800',
  },
  fileName: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    width: '100%',
    textAlign: 'center',
  },
  fileSize: {
    fontSize: 10,
    fontWeight: '500',
  },
  deviceLoading: {
    paddingVertical: Spacing.two,
    alignItems: 'center',
  },
  emptyDevicesText: {
    fontSize: TextScale.xs,
    fontStyle: 'italic',
    marginBottom: Spacing.two,
  },
  devicesChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
    marginBottom: Spacing.three,
  },
  deviceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  deviceChipText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  p2pBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: Radius.full,
    marginLeft: 3,
  },
  p2pBadgeText: {
    fontSize: 9,
    fontWeight: '800',
  },
  submitBtn: {
    minHeight: 48,
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
  },
  postingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  submitBtnText: {
    color: Colors.white,
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
  postingText: {
    color: Colors.white,
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
});
