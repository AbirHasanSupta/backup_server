import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  DeviceEventEmitter,
  FlatList,
  Platform,
  ScrollView,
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
import { hapticError, hapticLight, hapticSelection, hapticSuccess } from '@/utils/haptics';
import { addComment, deleteComment, getComments } from '../../downloader';
import { getDeviceId, getUsername } from '../../settings';
import { sendReadReceipt, sendTypingStatus } from '../../websocketClient';

export type UnifiedComment = {
  id: number | string;
  media_id?: number | string;
  source_id?: string;
  parent_comment_id?: number | string | null;
  display_name?: string | null;
  device_name?: string | null;
  username?: string | null;
  text: string;
  created_at: number;
  is_own?: boolean;
  can_delete?: boolean;
  clientStatus?: 'sending' | 'sent' | 'failed';
  clientError?: string;
  tempId?: string;
};

type CommentThread = {
  root: UnifiedComment;
  replies: UnifiedComment[];
  isOrphanReply: boolean;
};

type TypingPeer = {
  name: string;
  expiresAt: number;
};

export type CommentsSheetProps = {
  visible: boolean;
  mediaId?: number | string | null;
  scope?: 'post' | 'reel';
  isOwner?: boolean;
  confirmDelete?: boolean;
  highlightCommentId?: number | string | null;
  onClose: () => void;
  onCountChange?: (count: number, delta: number) => void;
};

const TYPING_THROTTLE_MS = 2000;
const TYPING_IDLE_STOP_MS = 3500;
const TYPING_EXPIRE_MS = 5000;

function toNumericMediaId(id?: number | string | null): number | null {
  if (id == null) return null;
  if (typeof id === 'number') return Number.isInteger(id) && id >= 0 ? id : null;
  if (typeof id === 'string' && /^\d+$/.test(id.trim())) {
    const n = Number(id.trim());
    return Number.isInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

function getCommentDisplayName(c: UnifiedComment): string {
  return (
    c.display_name ||
    c.device_name ||
    (c as any).author_name ||
    (c as any).author_device_name ||
    c.username ||
    c.source_id ||
    (c.is_own ? 'You' : 'Member')
  );
}

function extractActiveMention(draft: string): string | null {
  const match = draft.match(/(?:^|\s)@([^\s@]{0,24})$/);
  return match ? match[1] : null;
}

function formatTypingLabel(peers: TypingPeer[]): string {
  if (!peers.length) return '';
  if (peers.length === 1) return `${peers[0].name} is typing…`;
  if (peers.length === 2) return `${peers[0].name} and ${peers[1].name} are typing…`;
  return `${peers.length} people are typing…`;
}

let _mentionRegex: RegExp | null = null;
function getMentionRegex(): RegExp {
  if (_mentionRegex) return _mentionRegex;
  try {
    // Use RegExp constructor so older Hermes bytecode compilers never fail on /p{L} literals.
    _mentionRegex = new RegExp('(@[\\p{L}\\p{N}_]+(?:[.-][\\p{L}\\p{N}_]+)*)', 'gu');
  } catch {
    _mentionRegex = /(@\w+(?:[.-]\w+)*)/g;
  }
  return _mentionRegex;
}

function CommentText({
  text,
  baseColor,
  mentionColor,
}: {
  text: string;
  baseColor: string;
  mentionColor: string;
}) {
  const parts = useMemo(() => text.split(getMentionRegex()), [text]);
  return (
    <Text style={[styles.commentText, { color: baseColor }]}>
      {parts.map((part, idx) =>
        part.startsWith('@') && part.length > 1 ? (
          <Text key={idx} style={{ color: mentionColor, fontWeight: '700' }}>
            {part}
          </Text>
        ) : (
          <Text key={idx}>{part}</Text>
        ),
      )}
    </Text>
  );
}

/**
 * Shared Comments bottom sheet across Feed, Reels, and Saved Reels.
 * Features optimistic sending with inline Retry/Discard, WebSocket typing
 * indicators & seen receipts (for numeric server media IDs), 1-level reply
 * threads, and @mention autocomplete + highlighting.
 */
export function CommentsSheet({
  visible,
  mediaId,
  scope = 'post',
  isOwner = false,
  confirmDelete = true,
  highlightCommentId = null,
  onClose,
  onCountChange,
}: CommentsSheetProps) {
  const { colors } = useAppTheme();
  const { showToast } = useToast();
  const { height: windowH } = useWindowDimensions();
  const { keyboardHeight } = useModalKeyboardHeight();

  const [comments, setComments] = useState<UnifiedComment[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [draft, setDraft] = useState('');
  const [replyTarget, setReplyTarget] = useState<{ rootId: number | string; name: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<UnifiedComment | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [typingPeers, setTypingPeers] = useState<Record<string, TypingPeer>>({});
  const [readReceipts, setReadReceipts] = useState<Record<string, number>>({});
  const myIdentityRef = useRef<{ deviceId: string; name: string }>({
    deviceId: '',
    name: 'You',
  });

  const activeMediaIdRef = useRef<number | string | null | undefined>(mediaId);
  const commentsRef = useRef<UnifiedComment[]>(comments);
  const listRef = useRef<FlatList<CommentThread>>(null);
  const inputRef = useRef<TextInput>(null);
  const lastTypingSentAtRef = useRef(0);
  const typingIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScrolledHighlightRef = useRef<string | null>(null);
  const isTypingRef = useRef(false);

  const numericMediaId = useMemo(() => toNumericMediaId(mediaId), [mediaId]);

  useEffect(() => {
    activeMediaIdRef.current = mediaId;
  }, [mediaId]);

  useEffect(() => {
    commentsRef.current = comments;
  }, [comments]);

  useEffect(() => {
    let active = true;
    Promise.all([getDeviceId().catch(() => ''), getUsername().catch(() => '')]).then(([id, name]) => {
      if (!active) return;
      myIdentityRef.current = { deviceId: id || '', name: name || 'You' };
    });
    return () => {
      active = false;
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    };
  }, []);

  const stopTypingNow = useCallback(() => {
    if (typingIdleTimerRef.current) {
      clearTimeout(typingIdleTimerRef.current);
      typingIdleTimerRef.current = null;
    }
    if (isTypingRef.current && numericMediaId !== null) {
      isTypingRef.current = false;
      lastTypingSentAtRef.current = 0;
      sendTypingStatus(numericMediaId, false, myIdentityRef.current.name);
    }
  }, [numericMediaId]);

  const stopTypingNowRef = useRef(stopTypingNow);
  useEffect(() => {
    stopTypingNowRef.current = stopTypingNow;
  }, [stopTypingNow]);

  const countConfirmedComments = useCallback((list: UnifiedComment[]) => {
    return list.filter((c) => c.clientStatus !== 'sending' && c.clientStatus !== 'failed').length;
  }, []);

  const mergeServerComments = useCallback((serverList: UnifiedComment[]) => {
    const prevConfirmed = countConfirmedComments(commentsRef.current);
    const pendingLocal = commentsRef.current.filter(
      (c) => c.clientStatus === 'sending' || c.clientStatus === 'failed',
    );
    const next = [...serverList, ...pendingLocal];
    commentsRef.current = next;
    setComments(next);
    const delta = serverList.length - prevConfirmed;
    if (delta !== 0) {
      onCountChange?.(serverList.length, delta);
    }
  }, [countConfirmedComments, onCountChange]);

  // Load comments when sheet opens for a media item & emit seen receipt.
  useEffect(() => {
    if (!visible || mediaId == null) {
      stopTypingNowRef.current();
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError(null);
    setComments([]);
    commentsRef.current = [];
    setDraft('');
    setReplyTarget(null);
    setTypingPeers({});
    setReadReceipts({});

    getComments(mediaId, scope)
      .then((res) => {
        if (!active) return;
        const list = Array.isArray(res?.comments) ? res.comments : [];
        commentsRef.current = list;
        setComments(list);
        if (numericMediaId !== null) {
          sendReadReceipt(numericMediaId);
        }
      })
      .catch((err: any) => {
        if (!active) return;
        setComments([]);
        commentsRef.current = [];
        setLoadError(err?.message || 'Could not load comments.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      stopTypingNowRef.current();
    };
  }, [visible, mediaId, scope, numericMediaId, reloadTick]);

  // Listen to live WebSocket typing, read receipts, and incoming comments.
  useEffect(() => {
    if (!visible || numericMediaId === null) return;

    const typingSub = DeviceEventEmitter.addListener('typing_status', (data: any) => {
      if (!data || Number(data.media_id) !== numericMediaId) return;
      const peerId = String(data.device_id || '');
      const myId = myIdentityRef.current.deviceId;
      if (!peerId || (myId && peerId === myId)) return;
      const isTyping = Boolean(data.is_typing);
      const peerName = String(data.username || 'Someone');
      setTypingPeers((prev) => {
        if (!isTyping) {
          if (!(peerId in prev)) return prev;
          const next = { ...prev };
          delete next[peerId];
          return next;
        }
        return {
          ...prev,
          [peerId]: { name: peerName, expiresAt: Date.now() + TYPING_EXPIRE_MS },
        };
      });
    });

    const readSub = DeviceEventEmitter.addListener('read_receipt', (data: any) => {
      if (!data || Number(data.media_id) !== numericMediaId) return;
      const peerId = String(data.device_id || '');
      const myId = myIdentityRef.current.deviceId;
      if (!peerId || (myId && peerId === myId)) return;
      const readAt = Number(data.read_at || Math.floor(Date.now() / 1000));
      setReadReceipts((prev) => {
        if ((prev[peerId] || 0) >= readAt) return prev;
        return { ...prev, [peerId]: readAt };
      });
    });

    const socialSub = DeviceEventEmitter.addListener('social_updated', (data: any) => {
      if (!data || Number(data.media_id) !== numericMediaId) return;
      if (data.scope && data.scope !== scope) return;
      if (data.comment === undefined && data.comment_id === undefined) return;
      const actorId = String(data.device_id || '');
      const myId = myIdentityRef.current.deviceId;
      if (myId && actorId === myId) return;
      if (data.comment_id != null && commentsRef.current.some((c) => String(c.id) === String(data.comment_id))) {
        return;
      }
      const targetId = activeMediaIdRef.current;
      if (targetId == null) return;
      getComments(targetId, scope)
        .then((res) => {
          if (activeMediaIdRef.current !== targetId) return;
          const list = Array.isArray(res?.comments) ? res.comments : [];
          mergeServerComments(list);
          sendReadReceipt(numericMediaId);
        })
        .catch(() => {});
    });

    const expireTimer = setInterval(() => {
      const now = Date.now();
      setTypingPeers((prev) => {
        let changed = false;
        const next: Record<string, TypingPeer> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (v.expiresAt > now) next[k] = v;
          else changed = true;
        }
        return changed ? next : prev;
      });
    }, 1000);

    return () => {
      typingSub.remove();
      readSub.remove();
      socialSub.remove();
      clearInterval(expireTimer);
    };
  }, [visible, numericMediaId, scope, mergeServerComments]);

  const handleDraftChange = useCallback(
    (text: string) => {
      setDraft(text);
      if (numericMediaId === null) return;
      const hasText = text.trim().length > 0;
      if (!hasText) {
        stopTypingNow();
        return;
      }
      const now = Date.now();
      if (!isTypingRef.current || now - lastTypingSentAtRef.current >= TYPING_THROTTLE_MS) {
        isTypingRef.current = true;
        lastTypingSentAtRef.current = now;
        sendTypingStatus(numericMediaId, true, myIdentityRef.current.name);
      }
      if (typingIdleTimerRef.current) clearTimeout(typingIdleTimerRef.current);
      typingIdleTimerRef.current = setTimeout(() => {
        stopTypingNow();
      }, TYPING_IDLE_STOP_MS);
    },
    [numericMediaId, stopTypingNow],
  );

  const submitOptimisticComment = useCallback(
    async (
      textToSend: string,
      targetMediaId: number | string,
      targetScope: 'post' | 'reel',
      parentCommentId: number | string | null,
      existingTempId?: string,
    ) => {
      const trimmed = textToSend.trim();
      if (!trimmed) return;

      const tempId = existingTempId || `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      if (existingTempId) {
        const next = commentsRef.current.map((c) =>
          c.tempId === existingTempId
            ? { ...c, clientStatus: 'sending' as const, clientError: undefined }
            : c,
        );
        commentsRef.current = next;
        setComments(next);
      } else {
        const optimistic: UnifiedComment = {
          id: tempId,
          tempId,
          media_id: targetMediaId,
          source_id: myIdentityRef.current.deviceId || 'me',
          parent_comment_id: parentCommentId,
          display_name: myIdentityRef.current.name || 'You',
          text: trimmed,
          created_at: Math.floor(Date.now() / 1000),
          is_own: true,
          can_delete: true,
          clientStatus: 'sending',
        };
        const next = [...commentsRef.current, optimistic];
        commentsRef.current = next;
        setComments(next);
        if (parentCommentId == null) {
          if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
          scrollTimerRef.current = setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80);
        }
      }

      try {
        const created = await addComment(targetMediaId, trimmed, targetScope, {
          parentCommentId,
          disableP2PFallback: toNumericMediaId(targetMediaId) !== null,
        });
        if (activeMediaIdRef.current !== targetMediaId) return;

        if (created && created.id != null) {
          const prevConfirmed = countConfirmedComments(commentsRef.current);
          const withoutDup = commentsRef.current.filter(
            (c) => String(c.id) !== String(created.id) || c.tempId === tempId,
          );
          const next = withoutDup.map((c) =>
            c.tempId === tempId
              ? {
                  ...created,
                  is_own: true,
                  can_delete: true,
                  clientStatus: 'sent' as const,
                  tempId: undefined,
                  clientError: undefined,
                }
              : c,
          );
          commentsRef.current = next;
          setComments(next);
          const nextConfirmed = countConfirmedComments(next);
          onCountChange?.(nextConfirmed, nextConfirmed - prevConfirmed);
        } else {
          const prevConfirmed = countConfirmedComments(commentsRef.current);
          const res = await getComments(targetMediaId, targetScope);
          if (activeMediaIdRef.current !== targetMediaId) return;
          const serverList = Array.isArray(res?.comments) ? res.comments : [];
          const remainingLocal = commentsRef.current.filter(
            (c) => c.tempId !== tempId && (c.clientStatus === 'sending' || c.clientStatus === 'failed'),
          );
          const next = [...serverList, ...remainingLocal];
          commentsRef.current = next;
          setComments(next);
          onCountChange?.(serverList.length, serverList.length - prevConfirmed);
        }
        hapticSuccess();
      } catch (err: any) {
        if (activeMediaIdRef.current !== targetMediaId) return;
        const message = err?.message || 'Could not send comment';
        const next = commentsRef.current.map((c) =>
          c.tempId === tempId
            ? { ...c, clientStatus: 'failed' as const, clientError: message }
            : c,
        );
        commentsRef.current = next;
        setComments(next);
        hapticError();
      }
    },
    [onCountChange, countConfirmedComments],
  );

  const handleSend = useCallback(() => {
    if (mediaId == null) return;
    const trimmed = draft.trim();
    if (!trimmed) return;
    const parentId = replyTarget?.rootId ?? null;
    stopTypingNow();
    setDraft('');
    setReplyTarget(null);
    void submitOptimisticComment(trimmed, mediaId, scope, parentId);
  }, [draft, mediaId, scope, replyTarget, stopTypingNow, submitOptimisticComment]);

  const handleRetryComment = useCallback(
    (c: UnifiedComment) => {
      if (mediaId == null || !c.tempId) return;
      hapticLight();
      void submitOptimisticComment(c.text, mediaId, scope, c.parent_comment_id ?? null, c.tempId);
    },
    [mediaId, scope, submitOptimisticComment],
  );

  const handleDiscardComment = useCallback((tempId?: string) => {
    if (!tempId) return;
    hapticLight();
    setComments((prev) => {
      const next = prev.filter((c) => c.tempId !== tempId);
      commentsRef.current = next;
      return next;
    });
  }, []);

  const performDelete = useCallback(
    async (commentId: number | string) => {
      try {
        await deleteComment(commentId);
        const next = commentsRef.current.filter((c) => String(c.id) !== String(commentId));
        commentsRef.current = next;
        setComments(next);
        setReplyTarget((prev) => (prev && String(prev.rootId) === String(commentId) ? null : prev));
        onCountChange?.(countConfirmedComments(next), -1);
        hapticLight();
        showToast({ type: 'info', message: 'Comment deleted' });
      } catch {
        hapticError();
        showToast({ type: 'error', message: 'Could not delete the comment.' });
      }
    },
    [onCountChange, countConfirmedComments, showToast],
  );

  const handleDelete = useCallback(
    (comment: UnifiedComment) => {
      if (comment.tempId) {
        handleDiscardComment(comment.tempId);
        return;
      }
      if (!confirmDelete) {
        void performDelete(comment.id);
        return;
      }
      setDeleteTarget(comment);
    },
    [confirmDelete, performDelete, handleDiscardComment],
  );

  const handleStartReply = useCallback((rootId: number | string, name: string) => {
    hapticSelection();
    setReplyTarget({ rootId, name });
    if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    focusTimerRef.current = setTimeout(() => inputRef.current?.focus(), 60);
  }, []);

  const canDeleteComment = (c: UnifiedComment) =>
    c.clientStatus !== 'sending' && Boolean(c.can_delete || c.is_own || isOwner);

  // Build 1-level thread list (orphan replies gracefully promoted to root).
  const threads = useMemo<CommentThread[]>(() => {
    const byId = new Map<string, UnifiedComment>();
    for (const c of comments) byId.set(String(c.id), c);

    const repliesByRoot = new Map<string, UnifiedComment[]>();
    const roots: { comment: UnifiedComment; isOrphan: boolean }[] = [];

    for (const c of comments) {
      const pid = c.parent_comment_id != null ? String(c.parent_comment_id) : null;
      if (pid && byId.has(pid)) {
        const list = repliesByRoot.get(pid) || [];
        list.push(c);
        repliesByRoot.set(pid, list);
      } else {
        roots.push({ comment: c, isOrphan: Boolean(pid) });
      }
    }

    return roots.map(({ comment, isOrphan }) => ({
      root: comment,
      replies: repliesByRoot.get(String(comment.id)) || [],
      isOrphanReply: isOrphan,
    }));
  }, [comments]);

  const mentionQuery = useMemo(() => extractActiveMention(draft), [draft]);
  const mentionSuggestions = useMemo(() => {
    if (mentionQuery === null) return [];
    const seen = new Set<string>();
    const candidates: string[] = [];
    for (const c of comments) {
      if (c.is_own) continue;
      const name = getCommentDisplayName(c).trim();
      const key = name.toLowerCase();
      if (!name || seen.has(key)) continue;
      if (!mentionQuery || key.includes(mentionQuery.toLowerCase())) {
        seen.add(key);
        candidates.push(name);
      }
    }
    return candidates.slice(0, 6);
  }, [mentionQuery, comments]);

  const handlePickMention = useCallback((name: string) => {
    hapticSelection();
    const cleaned = name.replace(/\s+/g, '');
    setDraft((prev) => prev.replace(/@([^\s@]{0,24})$/, `@${cleaned} `));
    inputRef.current?.focus();
  }, []);

  const lastOwnSentId = useMemo(() => {
    for (let i = comments.length - 1; i >= 0; i--) {
      const c = comments[i];
      if (c.is_own && c.clientStatus !== 'sending' && c.clientStatus !== 'failed') {
        return { id: String(c.id), createdAt: c.created_at };
      }
    }
    return null;
  }, [comments]);

  const seenCountForLastOwn = useMemo(() => {
    if (!lastOwnSentId) return 0;
    let n = 0;
    for (const ts of Object.values(readReceipts)) {
      if (ts >= lastOwnSentId.createdAt) n += 1;
    }
    return n;
  }, [lastOwnSentId, readReceipts]);

  const activeTypingList = useMemo(() => Object.values(typingPeers), [typingPeers]);
  const typingLabel = useMemo(() => formatTypingLabel(activeTypingList), [activeTypingList]);

  const listMaxHeight =
    keyboardHeight > 0
      ? Math.max(150, windowH - keyboardHeight - 250)
      : Math.max(220, windowH * 0.5);

  // Scroll to and briefly highlight a targeted comment (e.g. from notification tap).
  useEffect(() => {
    if (!visible) {
      lastScrolledHighlightRef.current = null;
      setHighlightedId(null);
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      return;
    }
    if (highlightCommentId == null || loading || threads.length === 0) return;
    const targetStr = String(highlightCommentId);
    const key = `${mediaId ?? ''}:${targetStr}`;
    if (lastScrolledHighlightRef.current === key) return;

    const threadIdx = threads.findIndex(
      (t) => String(t.root.id) === targetStr || t.replies.some((r) => String(r.id) === targetStr),
    );
    if (threadIdx < 0) return;
    lastScrolledHighlightRef.current = key;
    setHighlightedId(targetStr);
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = setTimeout(() => {
      try {
        listRef.current?.scrollToIndex({ index: threadIdx, animated: true, viewPosition: 0.3 });
      } catch {}
    }, 160);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedId((cur) => (cur === targetStr ? null : cur));
    }, 2800);
  }, [visible, mediaId, highlightCommentId, loading, threads]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      if (scrollRetryTimerRef.current) clearTimeout(scrollRetryTimerRef.current);
    };
  }, []);

  const renderCommentItem = (c: UnifiedComment, opts: { isReply?: boolean; rootId: number | string; isOrphan?: boolean }) => {
    const name = getCommentDisplayName(c);
    const initial = String(name).trim().charAt(0).toUpperCase() || '?';
    const isSending = c.clientStatus === 'sending';
    const isFailed = c.clientStatus === 'failed';
    const isHighlighted = highlightedId !== null && String(c.id) === highlightedId;
    const showSeen = !isSending && !isFailed && lastOwnSentId?.id === String(c.id) && seenCountForLastOwn > 0;
    const avatarSize = opts.isReply ? 26 : 32;

    return (
      <View
        key={String(c.id)}
        style={[
          styles.row,
          opts.isReply && styles.replyRow,
          isHighlighted && {
            backgroundColor: colors.primarySoft,
            borderRadius: Radius.md,
            paddingHorizontal: Spacing.two,
            marginHorizontal: -Spacing.two,
          },
          (isSending || isFailed) && { opacity: isSending ? 0.72 : 1 },
        ]}
      >
        <View
          style={[
            styles.avatar,
            {
              width: avatarSize,
              height: avatarSize,
              borderRadius: avatarSize / 2,
              backgroundColor: c.is_own ? colors.primarySoft : colors.surfaceSoft,
            },
          ]}
        >
          <Text style={[styles.avatarText, { color: c.is_own ? colors.primary : colors.textSecondary, fontSize: opts.isReply ? 10 : TextScale.xs }]}>
            {initial}
          </Text>
        </View>
        <View style={styles.rowBody}>
          <View style={styles.metaRow}>
            <Text style={[styles.author, { color: colors.text }]} numberOfLines={1}>
              {name}
              {c.is_own ? ' (You)' : ''}
            </Text>
            <Text style={[styles.time, { color: colors.textMuted }]}>
              {isSending ? 'Sending…' : formatRelativeOrLocal(c.created_at)}
            </Text>
            {opts.isOrphan && (
              <Text style={[styles.orphanBadge, { color: colors.textMuted, backgroundColor: colors.surfaceSoft }]}>
                Reply
              </Text>
            )}
          </View>
          <TouchableOpacity
            activeOpacity={0.85}
            onLongPress={() => {
              hapticLight();
              void Share.share({ message: c.text });
            }}
            accessibilityHint="Long press to copy or share this comment"
          >
            <CommentText text={c.text} baseColor={colors.textSecondary} mentionColor={colors.primary} />
          </TouchableOpacity>

          <View style={styles.actionMetaRow}>
            {!isSending && !isFailed && numericMediaId !== null && (
              <TouchableOpacity
                onPress={() => handleStartReply(opts.rootId, name)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Reply to ${name}`}
              >
                <Text style={[styles.replyActionText, { color: colors.textMuted }]}>Reply</Text>
              </TouchableOpacity>
            )}
            {isFailed && (
              <View style={styles.failedActions}>
                <Text style={[styles.failedLabel, { color: colors.error }]} numberOfLines={1}>
                  {c.clientError ? `Failed · ${c.clientError}` : 'Failed'}
                </Text>
                <TouchableOpacity onPress={() => handleRetryComment(c)} hitSlop={8} accessibilityRole="button">
                  <Text style={[styles.retryActionText, { color: colors.primary }]}>Retry</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => handleDiscardComment(c.tempId)} hitSlop={8} accessibilityRole="button">
                  <Text style={[styles.discardActionText, { color: colors.textMuted }]}>Discard</Text>
                </TouchableOpacity>
              </View>
            )}
            {showSeen && (
              <Text style={[styles.seenText, { color: colors.textMuted }]}>
                Seen by {seenCountForLastOwn}
              </Text>
            )}
          </View>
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
  };

  const confirmedCount = countConfirmedComments(comments);

  return (
    <AppBottomSheet
      visible={visible}
      onClose={() => {
        stopTypingNow();
        onClose();
      }}
      title={confirmedCount > 0 ? `Comments (${confirmedCount})` : 'Comments'}
      maxHeightRatio={0.86}
    >
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : loadError && threads.length === 0 ? (
        <View style={styles.center}>
          <View style={[styles.emptyIcon, { backgroundColor: colors.errorSoft }]}>
            <AppIcon androidName="error_outline" iosName="exclamationmark.circle" color={colors.error} size={24} />
          </View>
          <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
            {loadError}
          </Text>
          <TouchableOpacity
            onPress={() => setReloadTick((t) => t + 1)}
            style={[styles.mentionChip, { backgroundColor: colors.primarySoft, marginTop: Spacing.one }]}
            accessibilityRole="button"
            accessibilityLabel="Retry loading comments"
          >
            <Text style={[styles.mentionChipText, { color: colors.primary }]}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : threads.length === 0 ? (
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
          ref={listRef}
          data={threads}
          keyExtractor={(t) => String(t.root.id)}
          style={[styles.list, { maxHeight: listMaxHeight }]}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          onScrollToIndexFailed={(info) => {
            listRef.current?.scrollToOffset({
              offset: Math.max(0, info.averageItemLength * info.index),
              animated: true,
            });
            if (scrollRetryTimerRef.current) clearTimeout(scrollRetryTimerRef.current);
            scrollRetryTimerRef.current = setTimeout(() => {
              try {
                listRef.current?.scrollToIndex({ index: info.index, animated: true, viewPosition: 0.3 });
              } catch {}
            }, 140);
          }}
          renderItem={({ item: thread }) => (
            <View style={styles.threadWrap}>
              {renderCommentItem(thread.root, {
                isReply: false,
                rootId: thread.root.id,
                isOrphan: thread.isOrphanReply,
              })}
              {thread.replies.length > 0 && (
                <View style={[styles.repliesWrap, { borderLeftColor: colors.surfaceBorder }]}>
                  {thread.replies.map((reply) =>
                    renderCommentItem(reply, { isReply: true, rootId: thread.root.id }),
                  )}
                </View>
              )}
            </View>
          )}
        />
      )}

      {typingLabel ? (
        <View style={styles.typingBar}>
          <Text style={[styles.typingText, { color: colors.textMuted }]}>{typingLabel}</Text>
        </View>
      ) : null}

      {mentionSuggestions.length > 0 && (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.mentionRow}
          style={[styles.mentionScroll, { borderTopColor: colors.surfaceBorder }]}
        >
          {mentionSuggestions.map((name) => (
            <TouchableOpacity
              key={name}
              onPress={() => handlePickMention(name)}
              style={[styles.mentionChip, { backgroundColor: colors.primarySoft }]}
              accessibilityRole="button"
              accessibilityLabel={`Mention ${name}`}
            >
              <Text style={[styles.mentionChipText, { color: colors.primary }]}>@{name}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      {replyTarget && (
        <View style={[styles.replyBar, { backgroundColor: colors.surfaceSoft, borderTopColor: colors.surfaceBorder }]}>
          <Text style={[styles.replyBarText, { color: colors.textSecondary }]} numberOfLines={1}>
            Replying to <Text style={{ color: colors.text, fontWeight: '700' }}>@{replyTarget.name}</Text>
          </Text>
          <TouchableOpacity
            onPress={() => setReplyTarget(null)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Cancel reply"
          >
            <AppIcon androidName="close" iosName="xmark.circle.fill" color={colors.textMuted} size={16} />
          </TouchableOpacity>
        </View>
      )}

      <View style={[styles.inputRow, { borderTopColor: colors.surfaceBorder }]}>
        <TextInput
          ref={inputRef}
          value={draft}
          onChangeText={handleDraftChange}
          placeholder={replyTarget ? `Reply to ${replyTarget.name}…` : 'Add a comment…'}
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
          accessibilityLabel={replyTarget ? `Write a reply to ${replyTarget.name}` : 'Write a comment'}
        />
        <TouchableOpacity
          onPress={handleSend}
          disabled={!draft.trim()}
          style={[
            styles.sendBtn,
            { backgroundColor: draft.trim() ? colors.primary : colors.surfaceSoft },
          ]}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel="Send comment"
        >
          <AppIcon
            androidName="send"
            iosName="paperplane.fill"
            color={draft.trim() ? Colors.white : colors.textMuted}
            size={18}
          />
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
  threadWrap: {
    gap: Spacing.two,
  },
  repliesWrap: {
    marginLeft: 22,
    paddingLeft: Spacing.three,
    borderLeftWidth: 1.5,
    gap: Spacing.two,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two + 2,
  },
  replyRow: {
    gap: Spacing.two,
  },
  avatar: {
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  avatarText: {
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
  orphanBadge: {
    fontSize: 10,
    fontWeight: '700',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: Radius.full,
  },
  commentText: {
    fontSize: TextScale.sm,
    lineHeight: 19,
  },
  actionMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    marginTop: 2,
  },
  replyActionText: {
    fontSize: 11,
    fontWeight: '700',
  },
  failedActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two + 2,
  },
  failedLabel: {
    fontSize: 11,
    fontWeight: '700',
    flexShrink: 1,
  },
  retryActionText: {
    fontSize: 11,
    fontWeight: '800',
  },
  discardActionText: {
    fontSize: 11,
    fontWeight: '700',
  },
  seenText: {
    fontSize: 11,
    fontWeight: '500',
  },
  deleteBtn: {
    padding: 6,
    marginTop: 2,
  },
  typingBar: {
    paddingHorizontal: Spacing.four,
    paddingBottom: 4,
  },
  typingText: {
    fontSize: 11,
    fontStyle: 'italic',
    fontWeight: '500',
  },
  mentionScroll: {
    flexGrow: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  mentionRow: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    gap: Spacing.two,
  },
  mentionChip: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 4,
    borderRadius: Radius.full,
  },
  mentionChipText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.four,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  replyBarText: {
    fontSize: TextScale.xs,
    flex: 1,
    marginRight: Spacing.two,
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
