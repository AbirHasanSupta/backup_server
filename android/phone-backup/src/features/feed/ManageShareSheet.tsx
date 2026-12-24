import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { AppColors, Radius, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet, ConfirmDialog, useToast } from '@/components/ui';
import { hapticError, hapticSuccess } from '@/utils/haptics';
import {
  addShareGroupTarget,
  buildShareThumbnailUrl,
  deleteShare,
  deleteShareGroup,
  DESKTOP_SHARE_DEVICE_ID,
  editShareGroupCaption,
  filterShareRecipientDevices,
  getAllDevices,
  getShareGroupTargets,
  removeShareTarget,
  resolveExcludedShareRecipientIds,
} from '../../../downloader';
import { getLocalP2PFeed, saveP2PFeedItem } from '../../../p2pSettings';

export type ManageableShareFile = {
  path: string;
  size: number;
  share_id?: number | string;
  group_id?: string;
  caption?: string | null;
  group_caption?: string | null;
  group_items?: ManageableShareFile[];
  is_video?: boolean;
  is_p2p?: boolean;
  uri?: string | null;
};

export type ManageShareServerConfig = {
  ip: string;
  port: string;
  key: string;
  deviceId: string;
} | null;

export type ManageShareSheetProps = {
  visible: boolean;
  item: ManageableShareFile | null;
  serverConfig?: ManageShareServerConfig;
  colors: AppColors;
  getFileCategory: (name: string) => 'image' | 'video' | 'audio' | 'other';
  formatSize: (bytes: number) => string;
  onClose: () => void;
  onDeleted: () => void;
  onUpdated?: (updated: { caption?: string; removedShareId?: number | string }) => void;
};

export function ManageShareSheet({
  visible,
  item,
  serverConfig,
  colors,
  getFileCategory,
  formatSize,
  onClose,
  onDeleted,
  onUpdated,
}: ManageShareSheetProps) {
  const { showToast } = useToast();
  const groupId = item?.group_id || null;
  const initialCaption = item?.group_caption || item?.caption || '';

  const isP2PPost =
    item?.is_p2p === true ||
    (typeof groupId === 'string' && groupId.startsWith('p2p_')) ||
    (item?.share_id != null && String(item.share_id).startsWith('p2p_'));
  const p2pPostId = groupId || (item?.share_id != null ? String(item.share_id) : null);

  const [caption, setCaption] = useState(initialCaption);
  const [savingCaption, setSavingCaption] = useState(false);
  const [allDevices, setAllDevices] = useState<
    { device_id: string; device_name: string; display_name?: string; device_model?: string; username?: string }[]
  >([]);
  const [targets, setTargets] = useState<
    { target_device_id: string; device_name: string; device_model?: string; username?: string; display_name?: string }[]
  >([]);
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [removingFileId, setRemovingFileId] = useState<number | string | null>(null);
  const [confirmRemoveFile, setConfirmRemoveFile] = useState<ManageableShareFile | null>(null);
  const [confirmDeletePost, setConfirmDeletePost] = useState(false);
  const [files, setFiles] = useState<ManageableShareFile[]>([]);

  useEffect(() => {
    if (!visible || !item) return;
    let active = true;
    setLoading(true);
    setDeleting(false);
    setTogglingId(null);
    setRemovingFileId(null);
    setSavingCaption(false);
    setCaption(item.group_caption || item.caption || '');
    setFiles(item.group_items && item.group_items.length > 0 ? item.group_items : [item]);

    const targetsQueryId = isP2PPost ? p2pPostId : groupId;
    Promise.all([
      getAllDevices().catch(() => ({ devices: [] })),
      targetsQueryId
        ? getShareGroupTargets(targetsQueryId).catch(() => ({ targets: [] }))
        : Promise.resolve({ targets: [] }),
      resolveExcludedShareRecipientIds(serverConfig?.deviceId ? [serverConfig.deviceId] : []),
    ])
      .then(([devRes, tgtRes, excluded]) => {
        if (!active) return;
        excluded.add(DESKTOP_SHARE_DEVICE_ID);
        setAllDevices(filterShareRecipientDevices(Array.isArray(devRes?.devices) ? devRes.devices : [], excluded));
        setTargets(filterShareRecipientDevices(Array.isArray(tgtRes?.targets) ? tgtRes.targets : [], excluded));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [visible, item, groupId, isP2PPost, p2pPostId, serverConfig?.deviceId]);

  const handleSaveCaption = useCallback(async () => {
    const targetId = isP2PPost ? p2pPostId : groupId;
    if (!targetId) return;
    setSavingCaption(true);
    try {
      await editShareGroupCaption(targetId, caption.trim() || null);
      hapticSuccess();
      onUpdated?.({ caption: caption.trim() });
      showToast({ message: 'Caption updated', type: 'success' });
    } catch {
      hapticError();
      showToast({ message: 'Could not update caption', type: 'error' });
    } finally {
      setSavingCaption(false);
    }
  }, [isP2PPost, p2pPostId, groupId, caption, onUpdated, showToast]);

  const handleToggleRecipient = useCallback(
    async (dev: { device_id: string; device_name: string; display_name?: string }) => {
      const targetId = isP2PPost ? p2pPostId : groupId;
      if (!targetId) return;
      if (dev.device_id === DESKTOP_SHARE_DEVICE_ID || (serverConfig?.deviceId && dev.device_id === serverConfig.deviceId)) {
        return;
      }
      const isCurrent = targets.some((t) => t.target_device_id === dev.device_id);
      setTogglingId(dev.device_id);
      try {
        if (isCurrent) {
          await removeShareTarget(targetId, dev.device_id);
          setTargets((prev) => prev.filter((t) => t.target_device_id !== dev.device_id));
        } else {
          await addShareGroupTarget(targetId, dev.device_id);
          setTargets((prev) => [
            ...prev,
            {
              target_device_id: dev.device_id,
              device_name: dev.device_name,
              display_name: dev.display_name,
            },
          ]);
        }
        hapticSuccess();
      } catch {
        hapticError();
        showToast({
          message: `Could not ${isCurrent ? 'remove' : 'add'} recipient`,
          type: 'error',
        });
      } finally {
        setTogglingId(null);
      }
    },
    [isP2PPost, p2pPostId, groupId, targets, serverConfig, showToast]
  );

  const handleRemoveFile = useCallback((file: ManageableShareFile) => {
    if (file.share_id == null) return;
    setConfirmRemoveFile(file);
  }, []);

  const executeRemoveFile = useCallback(
    async (file: ManageableShareFile) => {
      if (file.share_id == null) return;
      const isLastFile = files.length <= 1;
      setRemovingFileId(file.share_id);
      try {
        const isP2P =
          isP2PPost ||
          (typeof file.share_id === 'string' && file.share_id.startsWith('p2p_')) ||
          (typeof groupId === 'string' && groupId.startsWith('p2p_'));
        if (isP2P) {
          const p2pId = p2pPostId || (typeof groupId === 'string' ? groupId : null) || String(file.share_id);
          if (isLastFile) {
            await deleteShareGroup(p2pId);
          } else {
            const feed = await getLocalP2PFeed();
            const targetPost = (feed || []).find(
              (p: any) => String(p.id) === String(p2pId) || String(p.id) === String(item?.group_id)
            );
            if (targetPost && Array.isArray(targetPost.files)) {
              targetPost.files = targetPost.files.filter((f: any, idx: number) => {
                const fId = `${targetPost.id}_${idx}`;
                return fId !== String(file.share_id) && f.name !== file.path;
              });
              await saveP2PFeedItem(targetPost);
            }
          }
        } else {
          await deleteShare(file.share_id);
        }
        hapticSuccess();
        if (isLastFile) {
          onClose();
          onDeleted();
        } else {
          setFiles((prev) => prev.filter((f) => f.share_id !== file.share_id));
          onUpdated?.({ removedShareId: file.share_id });
          showToast({ message: 'Removed from post', type: 'info' });
        }
      } catch {
        hapticError();
        showToast({ message: 'Could not remove file', type: 'error' });
      } finally {
        setRemovingFileId(null);
      }
    },
    [files.length, onClose, onDeleted, onUpdated, isP2PPost, p2pPostId, groupId, item?.group_id, showToast]
  );

  const handleDeletePost = useCallback(() => {
    if (deleting) return;
    setConfirmDeletePost(true);
  }, [deleting]);

  const executeDeletePost = useCallback(async () => {
    setDeleting(true);
    try {
      const deleteId = isP2PPost ? p2pPostId : groupId;
      if (deleteId) {
        await deleteShareGroup(deleteId);
      } else if (!isP2PPost && item?.share_id != null) {
        await deleteShare(item.share_id);
      }
      hapticSuccess();
      onClose();
      onDeleted();
    } catch {
      hapticError();
      showToast({ message: 'Could not delete the post', type: 'error' });
    } finally {
      setDeleting(false);
    }
  }, [isP2PPost, p2pPostId, groupId, item, onClose, onDeleted, showToast]);

  const captionChanged = caption !== initialCaption;

  return (
    <AppBottomSheet
      visible={visible}
      onClose={onClose}
      title="Manage Post"
      subtitle={files.length > 0 ? `${files.length} ${files.length === 1 ? 'item' : 'items'}` : undefined}
      maxHeightRatio={0.88}
      disableDismiss={deleting}
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {groupId ? (
          <View style={styles.sectionContainer}>
            <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>Edit Caption</Text>
            <View style={styles.captionEditBox}>
              <TextInput
                style={[
                  styles.captionInput,
                  {
                    backgroundColor: colors.surfaceSoft,
                    borderColor: colors.surfaceBorder,
                    color: colors.text,
                  },
                ]}
                value={caption}
                onChangeText={setCaption}
                placeholder="Write a caption..."
                placeholderTextColor={colors.textMuted}
                multiline
                maxLength={1000}
                accessibilityLabel="Post caption"
              />
              <TouchableOpacity
                onPress={handleSaveCaption}
                disabled={savingCaption || !captionChanged}
                style={[
                  styles.captionSaveBtn,
                  {
                    backgroundColor: captionChanged ? colors.primary : colors.surfaceSoft,
                    borderColor: captionChanged ? colors.primary : colors.surfaceBorder,
                  },
                ]}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityState={{ disabled: savingCaption || !captionChanged }}
                accessibilityLabel="Save caption"
              >
                {savingCaption ? (
                  <ActivityIndicator size="small" color={colors.white} />
                ) : (
                  <>
                    <AppIcon
                      androidName="check"
                      iosName="checkmark"
                      color={captionChanged ? colors.white : colors.textMuted}
                      size={16}
                    />
                    <Text
                      style={[
                        styles.captionSaveBtnText,
                        { color: captionChanged ? colors.white : colors.textMuted },
                      ]}
                    >
                      Save Caption
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        <View style={styles.sectionContainer}>
          <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
            Recipients ({targets.length} / {allDevices.length})
          </Text>

          {loading ? (
            <View style={styles.centerPad}>
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : allDevices.length === 0 ? (
            <View style={styles.centerPad}>
              <Text style={[styles.emptyText, { color: colors.textMuted }]}>
                No other devices discovered yet.
              </Text>
            </View>
          ) : (
            <View style={styles.deviceListContainer}>
              {allDevices.map((dev) => {
                const isRecipient = targets.some((t) => t.target_device_id === dev.device_id);
                const isToggling = togglingId === dev.device_id;
                const displayName = dev.display_name || dev.device_name || dev.device_id;
                const initial = displayName.trim().charAt(0).toUpperCase();

                return (
                  <View
                    key={dev.device_id}
                    style={[
                      styles.deviceRow,
                      {
                        borderColor: isRecipient ? colors.primarySoft : colors.surfaceBorder,
                        backgroundColor: isRecipient ? colors.surfaceSoft : colors.surface,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.avatarCircleSmall,
                        { backgroundColor: isRecipient ? colors.primarySoft : colors.surfaceSoft },
                      ]}
                    >
                      <Text
                        style={[
                          styles.avatarInitialSmall,
                          { color: isRecipient ? colors.primary : colors.textSecondary },
                        ]}
                      >
                        {initial || 'D'}
                      </Text>
                    </View>
                    <View style={styles.deviceInfo}>
                      <Text style={[styles.deviceName, { color: colors.text }]} numberOfLines={1}>
                        {displayName}
                      </Text>
                      {!!dev.device_model && (
                        <Text style={[styles.deviceModel, { color: colors.textMuted }]} numberOfLines={1}>
                          {dev.device_model}
                        </Text>
                      )}
                    </View>
                    <TouchableOpacity
                      onPress={() => handleToggleRecipient(dev)}
                      disabled={isToggling}
                      style={[
                        styles.recipientToggleBtn,
                        isRecipient
                          ? { backgroundColor: colors.errorSoft, borderColor: colors.errorBorder }
                          : { backgroundColor: colors.primarySoft, borderColor: colors.primary },
                      ]}
                      activeOpacity={0.75}
                      accessibilityRole="button"
                      accessibilityLabel={`${isRecipient ? 'Remove' : 'Add'} ${displayName}`}
                    >
                      {isToggling ? (
                        <ActivityIndicator size="small" color={isRecipient ? colors.error : colors.primary} />
                      ) : isRecipient ? (
                        <>
                          <AppIcon androidName="person_remove" iosName="person.badge.minus" color={colors.error} size={15} />
                          <Text style={[styles.recipientToggleBtnText, { color: colors.error }]}>Remove</Text>
                        </>
                      ) : (
                        <>
                          <AppIcon androidName="person_add" iosName="person.badge.plus" color={colors.primary} size={15} />
                          <Text style={[styles.recipientToggleBtnText, { color: colors.primary }]}>Add</Text>
                        </>
                      )}
                    </TouchableOpacity>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {files.length > 0 && (
          <View style={styles.sectionContainer}>
            <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
              Files in Post ({files.length})
            </Text>
            <View style={styles.fileListContainer}>
              {files.map((file, idx) => {
                const thumbUrl = file.uri
                  ? file.uri
                  : file.share_id != null && serverConfig
                    ? buildShareThumbnailUrl(serverConfig, file.share_id)
                    : null;
                const fileName = (file.path ? file.path.split(/[\\/]/).pop() : '') || `File ${idx + 1}`;
                const isRemoving = removingFileId === file.share_id;
                const category = getFileCategory(file.path);
                const isVideo = file.is_video ?? category === 'video';

                return (
                  <View
                    key={file.share_id != null ? String(file.share_id) : `${file.path}_${idx}`}
                    style={[
                      styles.fileRow,
                      { borderColor: colors.surfaceBorder, backgroundColor: colors.surfaceSoft },
                    ]}
                  >
                    {thumbUrl && (category === 'image' || isVideo) ? (
                      <Image
                        source={{ uri: thumbUrl }}
                        style={styles.fileThumb}
                        contentFit="cover"
                        transition={0}
                        cachePolicy="memory-disk"
                      />
                    ) : (
                      <View
                        style={[styles.fileThumbPlaceholder, { backgroundColor: colors.surfaceElevated }]}
                      >
                        <AppIcon
                          androidName={isVideo ? 'videocam' : 'image'}
                          iosName={isVideo ? 'video' : 'photo'}
                          color={colors.textSecondary}
                          size={20}
                        />
                      </View>
                    )}
                    <View style={styles.fileInfo}>
                      <Text style={[styles.fileName, { color: colors.text }]} numberOfLines={1}>
                        {fileName}
                      </Text>
                      {file.size != null && (
                        <Text style={[styles.fileSize, { color: colors.textMuted }]}>
                          {formatSize(file.size)}
                        </Text>
                      )}
                    </View>
                    {file.share_id != null && (
                      <TouchableOpacity
                        onPress={() => handleRemoveFile(file)}
                        disabled={isRemoving}
                        style={[
                          styles.removeFileBtn,
                          { backgroundColor: colors.errorSoft, borderColor: colors.errorBorder },
                        ]}
                        hitSlop={6}
                        activeOpacity={0.75}
                        accessibilityRole="button"
                        accessibilityLabel={`Remove ${fileName} from post`}
                      >
                        {isRemoving ? (
                          <ActivityIndicator size="small" color={colors.error} />
                        ) : (
                          <AppIcon androidName="delete_outline" iosName="trash" color={colors.error} size={16} />
                        )}
                      </TouchableOpacity>
                    )}
                  </View>
                );
              })}
            </View>
          </View>
        )}

        <TouchableOpacity
          onPress={handleDeletePost}
          disabled={deleting}
          style={[
            styles.deletePostBtn,
            { backgroundColor: colors.errorSoft, borderColor: colors.errorBorder },
          ]}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel="Delete post for everyone"
        >
          {deleting ? (
            <ActivityIndicator color={colors.error} />
          ) : (
            <>
              <AppIcon androidName="delete_forever" iosName="trash.fill" color={colors.error} size={18} />
              <Text style={[styles.deletePostBtnText, { color: colors.error }]}>Delete post for everyone</Text>
            </>
          )}
        </TouchableOpacity>
      </ScrollView>

      <ConfirmDialog
        visible={confirmRemoveFile !== null}
        title="Remove file?"
        message={`Remove "${(confirmRemoveFile?.path ? confirmRemoveFile.path.split(/[\\/]/).pop() : '') || 'this file'}" from this post?`}
        confirmLabel="Remove"
        tone="danger"
        icon="delete_outline"
        iosIcon="trash"
        onCancel={() => setConfirmRemoveFile(null)}
        onConfirm={() => {
          const target = confirmRemoveFile;
          setConfirmRemoveFile(null);
          if (target) void executeRemoveFile(target);
        }}
      />

      <ConfirmDialog
        visible={confirmDeletePost}
        title="Delete post?"
        message="This shared post will be removed for all recipients."
        confirmLabel="Delete"
        tone="danger"
        icon="delete_forever"
        iosIcon="trash.fill"
        busy={deleting}
        onCancel={() => setConfirmDeletePost(false)}
        onConfirm={() => {
          setConfirmDeletePost(false);
          void executeDeletePost();
        }}
      />
    </AppBottomSheet>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    paddingBottom: Spacing.four,
  },
  sectionContainer: {
    marginBottom: Spacing.four,
  },
  sectionLabel: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: Spacing.two,
  },
  centerPad: {
    paddingVertical: Spacing.four,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: TextScale.sm,
    textAlign: 'center',
  },
  captionEditBox: {
    gap: Spacing.two,
  },
  captionInput: {
    borderWidth: 1,
    borderRadius: Radius.lg,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    fontSize: TextScale.sm,
    minHeight: 56,
    maxHeight: 120,
    textAlignVertical: 'top',
  },
  captionSaveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: Spacing.two + 2,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  captionSaveBtnText: {
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  deviceListContainer: {
    gap: Spacing.two,
  },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  avatarCircleSmall: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitialSmall: {
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  deviceInfo: {
    flex: 1,
  },
  deviceName: {
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  deviceModel: {
    fontSize: TextScale.xs,
    marginTop: 1,
  },
  recipientToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 6,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  recipientToggleBtnText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  fileListContainer: {
    gap: Spacing.two,
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: Spacing.two,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  fileThumb: {
    width: 42,
    height: 42,
    borderRadius: Radius.md,
  },
  fileThumbPlaceholder: {
    width: 42,
    height: 42,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileInfo: {
    flex: 1,
  },
  fileName: {
    fontSize: TextScale.sm,
    fontWeight: '600',
  },
  fileSize: {
    fontSize: TextScale.xs,
    marginTop: 2,
  },
  removeFileBtn: {
    padding: Spacing.two,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  deletePostBtn: {
    marginTop: Spacing.three,
    borderRadius: Radius.full,
    paddingVertical: Spacing.three,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
    borderWidth: 1,
  },
  deletePostBtnText: {
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
});
