import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet, ConfirmDialog, useToast } from '@/components/ui';
import { Colors, Radius, Spacing, TextScale } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useModalKeyboardHeight } from '@/hooks/useKeyboardHeight';
import { formatRelativeOrLocal } from '@/utils/dateFormat';
import { hapticError, hapticLight, hapticSuccess } from '@/utils/haptics';
import { addComment, deleteComment, getComments } from '../../downloader';

export type UnifiedComment = {
  id: number | string;
  media_id?: number | string;
  source_id?: string;
  display_name?: string | null;
  device_name?: string | null;
  username?: string | null;
  text: string;
  created_at: number;
  is_own?: boolean;
  can_delete?: boolean;
};

export type CommentsSheetProps = {
  visible: boolean;
  mediaId?: number | string | null;
  scope?: 'post' | 'reel';
  isOwner?: boolean;
  confirmDelete?: boolean;
  onClose: () => void;
  onCountChange?: (count: number, delta: number) => void;
};

/**
 * Single shared Comments bottom sheet used across Feed, Reels, and Saved Reels.
 * Supports drag-to-dismiss, avatar initials, comment count in header, keyboard-safe
 * height calculation, owner moderation, and haptic feedback.
 */
export function CommentsSheet({
  visible,
  mediaId,
  scope = 'post',
  isOwner = false,
  confirmDelete = true,
  onClose,
  onCountChange,
}: CommentsSheetProps) {
  const { colors } = useAppTheme();
  const { showToast } = useToast();
  const { height: windowH } = useWindowDimensions();
  const { keyboardHeight } = useModalKeyboardHeight();
  const [comments, setComments] = useState<UnifiedComment[]>([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<UnifiedComment | null>(null);
  const activeMediaIdRef = React.useRef<number | string | null | undefined>(mediaId);
  useEffect(() => {
    activeMediaIdRef.current = mediaId;
  }, [mediaId]);

  useEffect(() => {
    if (!visible || mediaId == null) return;
    let active = true;
    setLoading(true);
    setComments([]);
    setDraft('');
    getComments(mediaId, scope)
      .then((res) => {
        if (!active) return;
        setComments(Array.isArray(res?.comments) ? res.comments : []);
      })
      .catch(() => {
        if (active) setComments([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [visible, mediaId, scope]);

  const commentsRef = React.useRef<UnifiedComment[]>(comments);
  useEffect(() => {
    commentsRef.current = comments;
  }, [comments]);

  const sendCommentText = useCallback(async (textToSend: string, targetMediaId: number | string, targetScope: 'post' | 'reel') => {
    const trimmed = textToSend.trim();
    if (!trimmed || sending) return;
    setSending(true);
    try {
      const created = await addComment(targetMediaId, trimmed, targetScope);
      if (activeMediaIdRef.current !== targetMediaId) return;
      setDraft('');
      if (created && created.id != null) {
        const next = [...commentsRef.current, created];
        commentsRef.current = next;
        setComments(next);
        onCountChange?.(next.length, 1);
      } else {
        const res = await getComments(targetMediaId, targetScope);
        if (activeMediaIdRef.current !== targetMediaId) return;
        const next = Array.isArray(res?.comments) ? res.comments : [];
        commentsRef.current = next;
        setComments(next);
        onCountChange?.(next.length, 1);
      }
      hapticSuccess();
    } catch (err: any) {
      if (activeMediaIdRef.current !== targetMediaId) return;
      console.warn('[CommentsSheet] Failed to post comment:', err);
      hapticError();
      showToast({
        type: 'error',
        message: err?.message ? `Could not post comment: ${err.message}` : 'Could not post comment. Check your connection.',
        actionLabel: 'Retry',
        onAction: () => {
          void sendCommentText(trimmed, targetMediaId, targetScope);
        },
      });
    } finally {
      setSending(false);
    }
  }, [sending, onCountChange, showToast]);

  const handleSend = useCallback(async () => {
    if (mediaId == null) return;
    await sendCommentText(draft, mediaId, scope);
  }, [draft, mediaId, scope, sendCommentText]);

  const performDelete = useCallback(async (commentId: number | string) => {
    try {
      await deleteComment(commentId);
      const next = commentsRef.current.filter((c) => c.id !== commentId);
      commentsRef.current = next;
      setComments(next);
      onCountChange?.(next.length, -1);
      hapticLight();
      showToast({ type: 'info', message: 'Comment deleted' });
    } catch {
      hapticError();
      showToast({ type: 'error', message: 'Could not delete the comment.' });
    }
  }, [onCountChange, showToast]);

  const handleDelete = useCallback((comment: UnifiedComment) => {
    if (!confirmDelete) {
      void performDelete(comment.id);
      return;
    }
    setDeleteTarget(comment);
  }, [confirmDelete, performDelete]);

  const canDeleteComment = (c: UnifiedComment) => Boolean(c.can_delete || c.is_own || isOwner);

  const listMaxHeight = keyboardHeight > 0
    ? Math.max(150, windowH - keyboardHeight - 230)
    : Math.max(220, windowH * 0.5);

  return (
    <AppBottomSheet
      visible={visible}
      onClose={onClose}
      title={comments.length > 0 ? `Comments (${comments.length})` : 'Comments'}
      maxHeightRatio={0.86}
    >
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : comments.length === 0 ? (
        <View style={styles.center}>
          <View style={[styles.emptyIcon, { backgroundColor: colors.surfaceSoft }]}>
            <AppIcon androidName="chat_bubble_outline" iosName="bubble.left" color={colors.textMuted} size={24} />
          </View>
          <Text style={[styles.emptyText, { color: colors.textMuted }]}>
            No comments yet. Start the conversation!
          </Text>
        </View>
      ) : (
        <FlatList
          data={comments}
          keyExtractor={(c) => String(c.id)}
          style={[styles.list, { maxHeight: listMaxHeight }]}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item: c }) => {
            const name =
              c.display_name ||
              c.device_name ||
              (c as any).author_name ||
              (c as any).author_device_name ||
              c.username ||
              c.source_id ||
              (c.is_own ? 'You' : 'Member');
            const initial = String(name).trim().charAt(0).toUpperCase() || '?';
            return (
              <View style={styles.row}>
                <View style={[styles.avatar, { backgroundColor: c.is_own ? colors.primarySoft : colors.surfaceSoft }]}>
                  <Text style={[styles.avatarText, { color: c.is_own ? colors.primary : colors.textSecondary }]}>
                    {initial}
                  </Text>
                </View>
                <View style={styles.rowBody}>
                  <View style={styles.metaRow}>
                    <Text style={[styles.author, { color: colors.text }]} numberOfLines={1}>
                      {name}{c.is_own ? ' (You)' : ''}
                    </Text>
                    <Text style={[styles.time, { color: colors.textMuted }]}>
                      {formatRelativeOrLocal(c.created_at)}
                    </Text>
                  </View>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onLongPress={() => {
                      hapticLight();
                      void Share.share({ message: c.text });
                    }}
                    accessibilityHint="Long press to copy or share this comment"
                  >
                    <Text style={[styles.commentText, { color: colors.textSecondary }]}>{c.text}</Text>
                  </TouchableOpacity>
                </View>
                {canDeleteComment(c) ? (
                  <TouchableOpacity
                    onPress={() => handleDelete(c)}
                    hitSlop={10}
                    style={styles.deleteBtn}
                    accessibilityRole="button"
                    accessibilityLabel={`Delete comment from ${name}`}
                  >
                    <AppIcon androidName="delete_outline" iosName="trash" color={colors.textMuted} size={17} />
                  </TouchableOpacity>
                ) : null}
              </View>
            );
          }}
        />
      )}

      <View style={[styles.inputRow, { borderTopColor: colors.surfaceBorder }]}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder="Add a comment…"
          placeholderTextColor={colors.textMuted}
          style={[
            styles.input,
            {
              color: colors.text,
              backgroundColor: colors.surfaceSoft,
              borderColor: colors.surfaceBorder,
            },
          ]}
          multiline
          maxLength={2000}
          accessibilityLabel="Write a comment"
        />
        <TouchableOpacity
          onPress={handleSend}
          disabled={!draft.trim() || sending}
          style={[
            styles.sendBtn,
            { backgroundColor: draft.trim() && !sending ? colors.primary : colors.surfaceSoft },
          ]}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel="Send comment"
        >
          {sending ? (
            <ActivityIndicator color={Colors.white} size="small" />
          ) : (
            <AppIcon
              androidName="send"
              iosName="paperplane.fill"
              color={draft.trim() ? Colors.white : colors.textMuted}
              size={18}
            />
          )}
        </TouchableOpacity>
      </View>

      <ConfirmDialog
        visible={deleteTarget !== null}
        title="Delete comment?"
        message="Remove this comment permanently?"
        confirmLabel="Delete"
        tone="danger"
        icon="delete_outline"
        iosIcon="trash"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) void performDelete(target.id);
        }}
      />
    </AppBottomSheet>
  );
}

const styles = StyleSheet.create({
  center: {
    paddingVertical: 44,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two + 2,
    paddingHorizontal: Spacing.five,
  },
  emptyIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: {
    fontSize: TextScale.sm,
    fontWeight: '500',
    textAlign: 'center',
  },
  list: {
    flexShrink: 1,
  },
  listContent: {
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.two,
    gap: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two + 2,
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  avatarText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  rowBody: {
    flex: 1,
    gap: 2,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  author: {
    fontSize: TextScale.sm,
    fontWeight: '700',
    flexShrink: 1,
  },
  time: {
    fontSize: TextScale.xs,
    fontWeight: '500',
  },
  commentText: {
    fontSize: TextScale.sm,
    lineHeight: 19,
  },
  deleteBtn: {
    padding: 6,
    marginTop: 2,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.two + 2,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    minHeight: 42,
    maxHeight: 108,
    borderRadius: Radius.xl,
    borderWidth: 1,
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: Platform.OS === 'ios' ? 10 : 8,
    fontSize: TextScale.sm,
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
