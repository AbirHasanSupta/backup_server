import { Platform, NativeModules } from 'react-native';

const hasNativeBackgroundActions = !!(
  NativeModules &&
  NativeModules.RNBackgroundActions
);
let BackgroundServiceModule = null;
if (hasNativeBackgroundActions) {
  try {
    BackgroundServiceModule = require('react-native-background-actions');
  } catch (_e) {}
}
const BackgroundService = BackgroundServiceModule ? (BackgroundServiceModule.default || BackgroundServiceModule) : null;


const SYNC_CHANNEL_ID = 'backup-sync';
const SYNC_NOTIFICATION_ID = 'backup-sync-progress';
const MEMORIES_CHANNEL_ID = 'memories';
const MEMORIES_NOTIFICATION_ID = 'memories-today';
const FLASHBACK_CHANNEL_ID = 'flashback';
const FLASHBACK_NOTIFICATION_ID = 'memories-flashback';
const STREAK_CHANNEL_ID = 'streak';
const STREAK_NOTIFICATION_ID = 'streak-risk';
const RECAP_CHANNEL_ID = 'recap';
const RECAP_NOTIFICATION_ID = 'monthly-recap-ready';
const SHARED_POST_CHANNEL_ID = 'shared-posts';
const SOCIAL_CHANNEL_ID = 'social-activity';
const DOWNLOAD_CHANNEL_ID = 'media-downloads';
const DOWNLOAD_NOTIFICATION_ID = 'media-download-progress';
const APP_PRIMARY_COLOR = '#2563EB';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function immediateNotificationTrigger() {
  return Platform.OS === 'android' ? { channelId: SYNC_CHANNEL_ID } : null;
}

// ─── Lazy native module guard ──────────────────────────────────────────────────
//
// `expo-notifications` requires the native 'ExpoPushTokenManager' module which is
// only available in a compiled development client or production build — NOT in
// Expo Go or a dev-client build that was run without `eas build`.
//
// We use require() inside try/catch instead of a top-level `import` because
// ES module imports run SYNCHRONOUSLY before any try/catch in the module body
// can protect them. A top-level import crash propagates up the entire module
// graph (_layout.tsx → backgroundTask.js → notificationService.js) and kills
// all three routes before React can mount anything.
//
// With require() in try/catch:
//  • If the native module is absent  → N stays null, all functions no-op silently
//  • If the native module is present → full notification support is enabled

/** @type {import('expo-notifications') | null} */
let N = null;

try {
  N = require('expo-notifications');

  N.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
} catch (e) {
  console.warn(
    '[Notifications] Native module "ExpoPushTokenManager" not available — ' +
    'push notifications are disabled. To enable them, build a development ' +
    'client with: eas build --profile development --platform android\n' +
    'Reason:', e?.message
  );
}

// ─── Public API ────────────────────────────────────────────────────────────────

export async function setupNotifications() {
  if (!N) return false;
  try {
    if (Platform.OS === 'android') {
      await N.setNotificationChannelAsync(SYNC_CHANNEL_ID, {
        name: 'Backup Sync',
        importance: N.AndroidImportance.LOW,
        vibrationPattern: [0, 0],
        enableVibrate: false,
        lightColor: APP_PRIMARY_COLOR,
        showBadge: false,
      });
      await N.setNotificationChannelAsync(MEMORIES_CHANNEL_ID, {
        name: 'Memories',
        importance: N.AndroidImportance.DEFAULT,
        lightColor: APP_PRIMARY_COLOR,
        showBadge: false,
      });
      await N.setNotificationChannelAsync(FLASHBACK_CHANNEL_ID, {
        name: 'Flashback',
        importance: N.AndroidImportance.DEFAULT,
        lightColor: APP_PRIMARY_COLOR,
        showBadge: false,
      });
      await N.setNotificationChannelAsync(STREAK_CHANNEL_ID, {
        name: 'Streak',
        importance: N.AndroidImportance.DEFAULT,
        lightColor: APP_PRIMARY_COLOR,
        showBadge: false,
      });
      await N.setNotificationChannelAsync(RECAP_CHANNEL_ID, {
        name: 'Monthly Recap',
        importance: N.AndroidImportance.DEFAULT,
        lightColor: APP_PRIMARY_COLOR,
        showBadge: false,
      });
      await N.setNotificationChannelAsync(SHARED_POST_CHANNEL_ID, {
        name: 'Shared Posts',
        importance: N.AndroidImportance.DEFAULT,
        lightColor: APP_PRIMARY_COLOR,
        showBadge: false,
      });
      await N.setNotificationChannelAsync(SOCIAL_CHANNEL_ID, {
        name: 'Comments & Reactions',
        importance: N.AndroidImportance.DEFAULT,
        lightColor: APP_PRIMARY_COLOR,
        showBadge: false,
      });
      await N.setNotificationChannelAsync(DOWNLOAD_CHANNEL_ID, {
        name: 'Downloads',
        importance: N.AndroidImportance.LOW,
        vibrationPattern: [0, 0],
        enableVibrate: false,
        lightColor: APP_PRIMARY_COLOR,
        showBadge: false,
      });
    }
    const current = await N.getPermissionsAsync();
    if (current.granted || current.status === 'granted') return true;

    const requested = await N.requestPermissionsAsync({
      ios: {
        allowAlert: true,
        allowBadge: false,
        allowSound: false,
      },
    });
    return requested.granted || requested.status === 'granted';
  } catch (e) {
    console.warn('[Notifications] setupNotifications failed:', e?.message);
    return false;
  }
}

function buildSyncProgressText(current, total, detail) {
  if (detail?.stopping) {
    if (detail?.currentFile) {
      const filename = detail.currentFile.split('/').pop() || detail.currentFile;
      return `Stopping…\n${filename}`;
    }
    return 'Stopping backup';
  }

  if (detail?.phase === 'scanning') {
    const found = detail.files || 0;
    const skipped = detail.skipped || 0;
    if (skipped > 0) {
      return found > 0
        ? `Scanning… ${skipped.toLocaleString()} checked, ${found} new`
        : `Scanning… ${skipped.toLocaleString()} checked`;
    }
    return found
      ? `Scanning… ${found.toLocaleString()} files found`
      : 'Scanning your folders…';
  }

  if (detail?.phase === 'checking') {
    const checked = detail.checked || 0;
    const subTotal = detail.total || 0;
    if (detail.recovery) {
      if (subTotal > 0) {
        const pct = Math.round((checked / subTotal) * 100);
        return `${pct}% · Recovering ${checked.toLocaleString()}/${subTotal.toLocaleString()} backed-up files`;
      }
      return 'Recovering backed-up files from server…';
    }
    if (detail.localCheck) {
      if (subTotal > 0) {
        const pct = Math.round((checked / subTotal) * 100);
        return `${pct}% · Checking local cache ${checked}/${subTotal}`;
      }
      return 'Checking local cache…';
    }
    if (subTotal > 0) {
      const pct = Math.round((checked / subTotal) * 100);
      const remaining = subTotal - checked;
      return `${pct}% · Checking ${checked}/${subTotal} · ${remaining} remaining`;
    }
    return 'Checking files on server…';
  }

  if (detail?.phase === 'uploading' || total > 0) {
    const pct = total > 0 ? Math.round((current / total) * 100) : 0;
    const remaining = Math.max(total - current, 0);
    let text = `${pct}% · ${current}/${total} uploaded · ${remaining} remaining`;
    if (detail?.currentFile) {
      const filename = detail.currentFile.split('/').pop() || detail.currentFile;
      text += `\n${filename}`;
    }
    return text;
  }

  return 'Preparing backup…';
}

export async function showSyncProgressNotification(current, total, detail) {
  if (!N) return;
  // Foreground service owns the progress notification while it is running.
  if (Platform.OS === 'android' && BackgroundService && hasNativeBackgroundActions && BackgroundService.isRunning()) {
    return;
  }
  try {
    const body = buildSyncProgressText(current, total, detail);

    await N.scheduleNotificationAsync({
      identifier: SYNC_NOTIFICATION_ID,
      content: {
        title: '☁️ Backing up',
        body,
        data: { type: 'sync_progress' },
        sticky: true,
        autoDismiss: false,
      },
      trigger: immediateNotificationTrigger(),
    });
  } catch (e) {
    console.warn('[Notifications] showSyncProgressNotification failed:', e?.message);
  }
}

export { buildSyncProgressText };

export async function showSyncCompleteNotification(uploaded, skipped) {
  if (!N) return;
  try {
    await N.dismissNotificationAsync(SYNC_NOTIFICATION_ID).catch(() => {});

    const allDone = uploaded === 0;
    await N.scheduleNotificationAsync({
      content: {
        title: allDone ? '✓ Already up to date' : '✅ Backup complete',
        body: allDone
          ? 'All files are already backed up'
          : `${uploaded} file${uploaded !== 1 ? 's' : ''} backed up${skipped > 0 ? `, ${skipped} skipped` : ''}`,
        data: { type: 'sync_complete' },
      },
      trigger: immediateNotificationTrigger(),
    });
  } catch (e) {
    console.warn('[Notifications] showSyncCompleteNotification failed:', e?.message);
  }
}

export async function showSyncErrorNotification(message) {
  if (!N) return;
  try {
    await N.dismissNotificationAsync(SYNC_NOTIFICATION_ID).catch(() => {});

    await N.scheduleNotificationAsync({
      content: {
        title: '❌ Backup failed',
        body: message || 'An error occurred. Tap to retry.',
        data: { type: 'sync_error' },
      },
      trigger: immediateNotificationTrigger(),
    });
  } catch (e) {
    console.warn('[Notifications] showSyncErrorNotification failed:', e?.message);
  }
}

function memoriesNotificationTrigger() {
  return Platform.OS === 'android' ? { channelId: MEMORIES_CHANNEL_ID } : null;
}

function flashbackNotificationTrigger() {
  return Platform.OS === 'android' ? { channelId: FLASHBACK_CHANNEL_ID } : null;
}

function streakNotificationTrigger() {
  return Platform.OS === 'android' ? { channelId: STREAK_CHANNEL_ID } : null;
}

function recapNotificationTrigger() {
  return Platform.OS === 'android' ? { channelId: RECAP_CHANNEL_ID } : null;
}

export async function showMemoriesNotification(count, firstItem = null) {
  if (!N) return;
  try {
    const data = { type: 'memories' };
    if (firstItem && firstItem.relative_path) {
      data.relative_path = firstItem.relative_path;
      data.source_type = firstItem.source_type || 'phone';
      data.source_id = firstItem.source_id || '';
      data.source_label = firstItem.source_label || '';
      data.years_ago = firstItem.years_ago ?? 0;
      data.year = firstItem.year ?? null;
      data.is_video = !!firstItem.is_video;
      data.size = firstItem.size || 0;
      data.capture_time = firstItem.capture_time ?? null;
    }
    await N.scheduleNotificationAsync({
      identifier: MEMORIES_NOTIFICATION_ID,
      content: {
        title: '✨ On This Day',
        body: count > 1
          ? `You have ${count} memories from past years. Tap to check them out!`
          : 'You have a memory from a past year. Tap to check it out!',
        data,
      },
      trigger: memoriesNotificationTrigger(),
    });
  } catch (e) {
    console.warn('[Notifications] showMemoriesNotification failed:', e?.message);
  }
}

export async function showFlashbackNotification(item) {
  if (!N) return;
  try {
    const yearsAgo = item?.years_ago;
    await N.scheduleNotificationAsync({
      identifier: FLASHBACK_NOTIFICATION_ID,
      content: {
        title: '👀 Remember this?',
        body: yearsAgo === 1
          ? 'A memory from a year ago this week. Tap to see it!'
          : `A memory from ${yearsAgo} years ago this week. Tap to see it!`,
        data: {
          type: 'flashback',
          relative_path: item?.relative_path || '',
          source_type: item?.source_type || 'phone',
          source_id: item?.source_id || '',
          source_label: item?.source_label || '',
          years_ago: yearsAgo ?? 0,
          year: item?.year ?? null,
          is_video: !!item?.is_video,
          size: item?.size || 0,
          capture_time: item?.capture_time ?? null,
        },
      },
      trigger: flashbackNotificationTrigger(),
    });
  } catch (e) {
    console.warn('[Notifications] showFlashbackNotification failed:', e?.message);
  }
}

export async function showStreakRiskNotification(streak) {
  if (!N) return;
  try {
    await N.scheduleNotificationAsync({
      identifier: STREAK_NOTIFICATION_ID,
      content: {
        title: '🔥 Your streak is at risk',
        body: `You've backed up ${streak} day${streak !== 1 ? 's' : ''} in a row. Sync today to keep it going!`,
        data: { type: 'streak_risk' },
      },
      trigger: streakNotificationTrigger(),
    });
  } catch (e) {
    console.warn('[Notifications] showStreakRiskNotification failed:', e?.message);
  }
}

export async function showRecapReadyNotification(year, month) {
  if (!N) return;
  try {
    const hasMonth = month != null && month !== '' && Number.isFinite(Number(month)) && Number(month) >= 1 && Number(month) <= 12;
    const label = hasMonth
      ? `${MONTH_NAMES[Number(month) - 1]} ${year} Recap`
      : `${year} Recap`;
    await N.scheduleNotificationAsync({
      identifier: RECAP_NOTIFICATION_ID,
      content: {
        title: '🎬 Your recap is ready',
        body: `Your ${label} has been stitched together. Tap to watch and share.`,
        data: { type: 'recap', year, month: hasMonth ? Number(month) : null },
      },
      trigger: recapNotificationTrigger(),
    });
  } catch (e) {
    console.warn('[Notifications] showRecapReadyNotification failed:', e?.message);
  }
}

function sharedPostNotificationTrigger() {
  return Platform.OS === 'android' ? { channelId: SHARED_POST_CHANNEL_ID } : null;
}

export async function showDevicePairedNotification(deviceName) {
  if (!N) return;
  try {
    const name = (deviceName || '').trim() || 'Nearby Device';
    await N.scheduleNotificationAsync({
      content: {
        title: `🔗 Device Paired: ${name}`,
        body: `"${name}" is now paired for direct Wi-Fi transfers.`,
        data: { type: 'p2p_paired', device_name: name },
      },
      trigger: sharedPostNotificationTrigger(),
    });
  } catch (e) {
    console.warn('[Notifications] showDevicePairedNotification failed:', e?.message);
  }
}

function socialNotificationTrigger() {
  return Platform.OS === 'android' ? { channelId: SOCIAL_CHANNEL_ID } : null;
}

/**
 * @param {{
 *   mediaId?: number | string | null;
 *   groupId?: string | null;
 *   scope?: string;
 *   commentId?: number | string | null;
 *   parentCommentId?: number | string | null;
 *   authorName?: string;
 *   text?: string;
 *   isReplyToMe?: boolean;
 * }} [opts]
 */
export async function showCommentNotification({
  mediaId = null,
  groupId = null,
  scope = 'post',
  commentId = null,
  parentCommentId = null,
  authorName = '',
  text = '',
  isReplyToMe = false,
} = {}) {
  if (!N) return;
  try {
    const cleanName = String(authorName || '').trim() || 'Someone';
    const cleanText = String(text || '').trim();
    const safeScope = scope === 'reel' ? 'reel' : 'post';
    const identifier = commentId != null && String(commentId).trim()
      ? `comment:${safeScope}:${String(commentId).trim()}`
      : undefined;
    await N.scheduleNotificationAsync({
      ...(identifier ? { identifier } : {}),
      content: {
        title: isReplyToMe
          ? `↩️ ${cleanName} replied to you`
          : `💬 ${cleanName} commented on your ${safeScope}`,
        body: cleanText || (isReplyToMe ? 'Tap to view the reply.' : 'Tap to open comments.'),
        data: {
          type: 'comment',
          media_id: mediaId != null ? String(mediaId) : '',
          group_id: groupId != null ? String(groupId) : '',
          scope: safeScope,
          comment_id: commentId != null ? String(commentId) : '',
          parent_comment_id: parentCommentId != null ? String(parentCommentId) : '',
        },
      },
      trigger: socialNotificationTrigger(),
    });
  } catch (e) {
    console.warn('[Notifications] showCommentNotification failed:', e?.message);
  }
}

/**
 * @param {{
 *   mediaId?: number | string | null;
 *   groupId?: string | null;
 *   scope?: string;
 *   actorId?: string | null;
 *   actorName?: string;
 *   emoji?: string;
 * }} [opts]
 */
export async function showReactionNotification({
  mediaId = null,
  groupId = null,
  scope = 'post',
  actorId = null,
  actorName = '',
  emoji = '❤️',
} = {}) {
  if (!N) return;
  try {
    const safeScope = scope === 'reel' ? 'reel' : 'post';
    const safeEmoji = String(emoji || '❤️').trim() || '❤️';
    const cleanName = String(actorName || '').trim() || 'Someone';
    const identifier = mediaId != null && String(mediaId).trim()
      ? `reaction:${safeScope}:${String(mediaId).trim()}:${String(actorId || cleanName).trim()}:${safeEmoji}`
      : undefined;
    await N.scheduleNotificationAsync({
      ...(identifier ? { identifier } : {}),
      content: {
        title: `${safeEmoji} New reaction`,
        body: `${cleanName} reacted to your ${safeScope}`,
        data: {
          type: 'reaction',
          media_id: mediaId != null ? String(mediaId) : '',
          group_id: groupId != null ? String(groupId) : '',
          scope: safeScope,
          emoji: safeEmoji,
        },
      },
      trigger: socialNotificationTrigger(),
    });
  } catch (e) {
    console.warn('[Notifications] showReactionNotification failed:', e?.message);
  }
}

export async function showNewSharePostNotification(post) {
  if (!N || !post) return;
  try {
    const sharer = (
      post.shared_by ||
      post.shared_by_name ||
      post.shared_by_device_name ||
      post.shared_by_username ||
      post.device_name ||
      'Nearby Device'
    ).trim() || 'Nearby Device';
    const count = post.files_count || post.item_count || 1;
    let body = post.caption || null;
    if (!body && post.post_kind === 'quiz' && post.post_title) {
      body = `Guess the Year · ${post.post_title}`;
    }
    if (!body) {
      body = post.post_title || `Shared ${count} ${count === 1 ? 'file' : 'files'} with you`;
    }
    const groupId = post.group_id || post.id;
    const identifier = groupId != null && String(groupId).trim()
      ? `share:${String(groupId).trim()}`
      : undefined;
    await N.scheduleNotificationAsync({
      ...(identifier ? { identifier } : {}),
      content: {
        title: `📸 New post from ${sharer}`,
        body,
        data: { type: 'shared_post', group_id: groupId },
      },
      trigger: sharedPostNotificationTrigger(),
    });
  } catch (e) {
    console.warn('[Notifications] showNewSharePostNotification failed:', e?.message);
  }
}

function sharedPostTargetFromNotificationData(data) {
  if (!data || data.type !== 'shared_post' || !data.group_id) return null;
  return { group_id: data.group_id };
}

export async function getInitialSharedPostTap() {
  if (!N) return null;
  try {
    const response = await Promise.resolve(readLastNotificationResponse());
    const target = sharedPostTargetFromNotificationData(response?.notification?.request?.content?.data);
    if (!target) return null;
    clearHandledNotificationResponse();
    return target;
  } catch (e) {
    console.warn('[Notifications] getInitialSharedPostTap failed:', e?.message);
    return null;
  }
}

export function addSharedPostTapListener(onTap) {
  if (!N) return () => {};
  try {
    const sub = N.addNotificationResponseReceivedListener(response => {
      const target = sharedPostTargetFromNotificationData(response.notification.request.content.data);
      if (target) {
        clearHandledNotificationResponse();
        onTap(target);
      }
    });
    return () => sub.remove();
  } catch (e) {
    console.warn('[Notifications] addSharedPostTapListener failed:', e?.message);
    return () => {};
  }
}

let _pendingFlashbackItem = null;

export function setPendingFlashbackItem(item) {
  _pendingFlashbackItem = item || null;
}

export function consumePendingFlashbackItem() {
  const item = _pendingFlashbackItem;
  _pendingFlashbackItem = null;
  return item;
}

function coerceNotificationBool(value) {
  return value === true || value === 1 || value === 'true' || value === '1';
}

function flashbackItemFromNotificationData(data) {
  if (!data || data.type !== 'flashback' || !data.relative_path) return null;
  return {
    relative_path: data.relative_path,
    source_type: data.source_type || 'phone',
    source_id: data.source_id || '',
    source_label: data.source_label || '',
    years_ago: Number(data.years_ago) || 0,
    year: data.year != null ? Number(data.year) : null,
    is_video: coerceNotificationBool(data.is_video),
    size: Number(data.size) || 0,
    capture_time: data.capture_time != null ? Number(data.capture_time) : null,
  };
}

function readLastNotificationResponse() {
  if (!N) return null;
  try {
    // Prefer sync API (Expo 57+); fall back to deprecated async wrapper.
    if (typeof N.getLastNotificationResponse === 'function') {
      return N.getLastNotificationResponse();
    }
    if (typeof N.getLastNotificationResponseAsync === 'function') {
      return N.getLastNotificationResponseAsync();
    }
  } catch (e) {
    console.warn('[Notifications] readLastNotificationResponse failed:', e?.message);
  }
  return null;
}

function clearHandledNotificationResponse() {
  if (!N) return;
  try {
    if (typeof N.clearLastNotificationResponse === 'function') {
      N.clearLastNotificationResponse();
      return;
    }
    if (typeof N.clearLastNotificationResponseAsync === 'function') {
      N.clearLastNotificationResponseAsync().catch(() => {});
    }
  } catch (e) {
    console.warn('[Notifications] clearHandledNotificationResponse failed:', e?.message);
  }
}

export async function getInitialFlashbackTap() {
  if (!N) return false;
  try {
    const response = await Promise.resolve(readLastNotificationResponse());
    const data = response?.notification?.request?.content?.data;
    if (data?.type !== 'flashback') return false;
    const item = flashbackItemFromNotificationData(data);
    if (!item) return false;
    setPendingFlashbackItem(item);
    clearHandledNotificationResponse();
    return true;
  } catch (e) {
    console.warn('[Notifications] getInitialFlashbackTap failed:', e?.message);
    return false;
  }
}

export function addFlashbackTapListener(onTap) {
  if (!N) return () => {};
  try {
    const sub = N.addNotificationResponseReceivedListener(response => {
      const data = response.notification.request.content.data;
      if (data?.type === 'flashback') {
        const item = flashbackItemFromNotificationData(data);
        if (item) setPendingFlashbackItem(item);
        clearHandledNotificationResponse();
        onTap();
      }
    });
    return () => sub.remove();
  } catch (e) {
    console.warn('[Notifications] addFlashbackTapListener failed:', e?.message);
    return () => {};
  }
}

export async function dismissSyncNotification() {
  if (!N) return;
  try {
    await N.dismissNotificationAsync(SYNC_NOTIFICATION_ID).catch(() => {});
  } catch (e) {
    console.warn('[Notifications] dismissSyncNotification failed:', e?.message);
  }
}

let _downloadNotifChain = Promise.resolve();
let _downloadNotifSeq = 0;

export function showDownloadProgressNotification(current, total, fileName, percent) {
  if (!N) return Promise.resolve();
  const seq = ++_downloadNotifSeq;
  _downloadNotifChain = _downloadNotifChain.then(async () => {
    // Drop stale progress updates superseded by a newer update, completion, or dismiss.
    if (seq !== _downloadNotifSeq) return;
    try {
      const safeTotal = Math.max(1, total || 1);
      const safeCurrent = Math.min(Math.max(1, current || 1), safeTotal);
      const pct = Math.max(0, Math.min(100, Math.round(percent || 0)));
      const title = safeTotal > 1
        ? `Downloading ${safeCurrent}/${safeTotal} (${pct}%)`
        : `Downloading (${pct}%)`;
      const body = fileName || 'Saving to device…';
      const trigger = Platform.OS === 'android' ? { channelId: DOWNLOAD_CHANNEL_ID } : null;

      await N.scheduleNotificationAsync({
        identifier: DOWNLOAD_NOTIFICATION_ID,
        content: {
          title,
          body,
          data: { type: 'download_progress' },
          sticky: false,
          autoDismiss: false,
        },
        trigger,
      });
    } catch (e) {
      console.warn('[Notifications] showDownloadProgressNotification failed:', e?.message);
    }
  });
  return _downloadNotifChain;
}

export function showDownloadCompleteNotification(message, status = 'success') {
  if (!N) return Promise.resolve();
  const seq = ++_downloadNotifSeq;
  _downloadNotifChain = _downloadNotifChain.then(async () => {
    if (seq !== _downloadNotifSeq) return;
    try {
      const trigger = Platform.OS === 'android' ? { channelId: DOWNLOAD_CHANNEL_ID } : null;
      const title = status === 'error'
        ? 'Download failed'
        : status === 'warning'
          ? 'Download finished with issues'
          : 'Download complete';
      await N.scheduleNotificationAsync({
        identifier: DOWNLOAD_NOTIFICATION_ID,
        content: {
          title,
          body: message || 'Saved to your device',
          data: { type: 'download_complete' },
          sticky: false,
          autoDismiss: true,
        },
        trigger,
      });
    } catch (e) {
      console.warn('[Notifications] showDownloadCompleteNotification failed:', e?.message);
    }
  });
  return _downloadNotifChain;
}

export function dismissDownloadNotification() {
  if (!N) return Promise.resolve();
  ++_downloadNotifSeq;
  _downloadNotifChain = _downloadNotifChain.then(async () => {
    try {
      await N.dismissNotificationAsync(DOWNLOAD_NOTIFICATION_ID).catch(() => {});
    } catch (e) {
      console.warn('[Notifications] dismissDownloadNotification failed:', e?.message);
    }
  });
  return _downloadNotifChain;
}

export async function getInitialMemoriesTap() {
  if (!N) return false;
  try {
    const response = await Promise.resolve(readLastNotificationResponse());
    if (response?.notification?.request?.content?.data?.type !== 'memories') return false;
    clearHandledNotificationResponse();
    return true;
  } catch (e) {
    console.warn('[Notifications] getInitialMemoriesTap failed:', e?.message);
    return false;
  }
}

export function addMemoriesTapListener(onTap) {
  if (!N) return () => {};
  try {
    const sub = N.addNotificationResponseReceivedListener(response => {
      if (response.notification.request.content.data?.type === 'memories') {
        clearHandledNotificationResponse();
        onTap();
      }
    });
    return () => sub.remove();
  } catch (e) {
    console.warn('[Notifications] addMemoriesTapListener failed:', e?.message);
    return () => {};
  }
}

function recapTargetFromNotificationData(data) {
  if (!data || data.type !== 'recap' || data.year == null) return null;
  return { year: Number(data.year), month: data.month != null ? Number(data.month) : null };
}

export async function getInitialRecapTap() {
  if (!N) return null;
  try {
    const response = await Promise.resolve(readLastNotificationResponse());
    const data = response?.notification?.request?.content?.data;
    const target = recapTargetFromNotificationData(data);
    if (!target) return null;
    clearHandledNotificationResponse();
    return target;
  } catch (e) {
    console.warn('[Notifications] getInitialRecapTap failed:', e?.message);
    return null;
  }
}

export function addRecapTapListener(onTap) {
  if (!N) return () => {};
  try {
    const sub = N.addNotificationResponseReceivedListener(response => {
      const data = response.notification.request.content.data;
      const target = recapTargetFromNotificationData(data);
      if (target) {
        clearHandledNotificationResponse();
        onTap(target);
      }
    });
    return () => sub.remove();
  } catch (e) {
    console.warn('[Notifications] addRecapTapListener failed:', e?.message);
    return () => {};
  }
}

function normalizeNotificationTap(data) {
  if (!data || typeof data !== 'object' || !data.type) return null;
  if (data.type === 'shared_post' && data.group_id) {
    return { type: 'shared_post', group_id: String(data.group_id) };
  }
  if (data.type === 'comment') {
    return {
      type: 'comment',
      media_id: data.media_id ? String(data.media_id) : '',
      group_id: data.group_id ? String(data.group_id) : '',
      scope: data.scope === 'reel' ? 'reel' : 'post',
      comment_id: data.comment_id ? String(data.comment_id) : '',
      parent_comment_id: data.parent_comment_id ? String(data.parent_comment_id) : '',
    };
  }
  if (data.type === 'reaction') {
    return {
      type: 'reaction',
      media_id: data.media_id ? String(data.media_id) : '',
      group_id: data.group_id ? String(data.group_id) : '',
      scope: data.scope === 'reel' ? 'reel' : 'post',
      emoji: data.emoji ? String(data.emoji) : '❤️',
    };
  }
  if (data.type === 'flashback') {
    const item = flashbackItemFromNotificationData(data);
    if (item) setPendingFlashbackItem(item);
    return { type: 'flashback', item };
  }
  if (data.type === 'memories') {
    const item = data.relative_path
      ? {
          relative_path: String(data.relative_path),
          source_type: data.source_type || 'phone',
          source_id: data.source_id || '',
          source_label: data.source_label || '',
          years_ago: Number(data.years_ago) || 0,
          year: data.year != null ? Number(data.year) : null,
          is_video: coerceNotificationBool(data.is_video),
          size: Number(data.size) || 0,
          capture_time: data.capture_time != null ? Number(data.capture_time) : null,
        }
      : null;
    return { type: 'memories', item };
  }
  if (data.type === 'recap' && data.year != null) {
    return {
      type: 'recap',
      year: Number(data.year),
      month: data.month != null ? Number(data.month) : null,
    };
  }
  if (data.type === 'streak_risk') return { type: 'streak_risk' };
  if (data.type === 'sync_complete') return { type: 'sync_complete' };
  if (data.type === 'sync_error') return { type: 'sync_error' };
  if (data.type === 'p2p_paired') return { type: 'p2p_paired' };
  return null;
}

export async function getInitialNotificationTap() {
  if (!N) return null;
  try {
    const response = await Promise.resolve(readLastNotificationResponse());
    const data = response?.notification?.request?.content?.data;
    const target = normalizeNotificationTap(data);
    if (!target) return null;
    clearHandledNotificationResponse();
    return target;
  } catch (e) {
    console.warn('[Notifications] getInitialNotificationTap failed:', e?.message);
    return null;
  }
}

export function addNotificationTapListener(onTap) {
  if (!N) return () => {};
  try {
    const sub = N.addNotificationResponseReceivedListener(response => {
      const data = response?.notification?.request?.content?.data;
      const target = normalizeNotificationTap(data);
      if (target) {
        clearHandledNotificationResponse();
        onTap(target);
      }
    });
    return () => sub.remove();
  } catch (e) {
    console.warn('[Notifications] addNotificationTapListener failed:', e?.message);
    return () => {};
  }
}