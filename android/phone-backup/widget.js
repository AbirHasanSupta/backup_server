import { NativeModules, Platform } from 'react-native';
import {
  getServerIp,
  getServerPort,
  getDeviceToken,
  getApiKey,
  getDeviceId,
  getLastSyncTime,
  getTotalSynced,
  getTotalSyncedBytes,
  getServerName,
} from './settings';
import { getStreakData } from './streak';

const { PhoneBackupWidget } = NativeModules;

export async function syncWidgetServerConfig() {
  if (Platform.OS !== 'android' || !PhoneBackupWidget) return false;
  try {
    const [ip, port, token, apiKey, deviceId] = await Promise.all([
      getServerIp(),
      getServerPort(),
      getDeviceToken(),
      getApiKey(),
      getDeviceId(),
    ]);

    const activeToken = token || apiKey || '';
    if (ip && deviceId) {
      await PhoneBackupWidget.updateServerConfig(ip, port || 8000, activeToken, deviceId);
      return true;
    }
    return false;
  } catch (e) {
    console.warn('[Widget] syncWidgetServerConfig failed:', e?.message);
    return false;
  }
}

/**
 * Pushes cached backup, streak, pending, and failed counts into Android
 * SharedPreferences so Sync Now and Streak/Status widgets stay current offline.
 *
 * @param {{ syncing?: boolean, lastSyncMs?: number, pendingCount?: number, failedCount?: number }} [overrides]
 */
export async function syncWidgetBackupSnapshot(overrides = {}) {
  if (Platform.OS !== 'android' || !PhoneBackupWidget?.updateBackupSnapshot) return false;
  try {
    const [lastSync, totalSynced, totalBytes, serverName, streak] = await Promise.all([
      getLastSyncTime().catch(() => 0),
      getTotalSynced().catch(() => 0),
      getTotalSyncedBytes().catch(() => 0),
      getServerName().catch(() => ''),
      getStreakData().catch(() => ({ currentStreak: 0, longestStreak: 0, atRisk: false })),
    ]);

    let pendingCount = typeof overrides.pendingCount === 'number' ? overrides.pendingCount : null;
    if (pendingCount === null) {
      try {
        const { getPendingBackupSummary } = require('./pendingBackup');
        const pendingSummary = await getPendingBackupSummary();
        pendingCount = typeof pendingSummary?.count === 'number' ? pendingSummary.count : null;
      } catch {}
    }

    let failedCount = typeof overrides.failedCount === 'number' ? overrides.failedCount : null;
    if (failedCount === null) {
      try {
        const { getFailedUploadsSummary } = require('./src/utils/failedUploadsStore');
        const failedSummary = await getFailedUploadsSummary();
        failedCount = typeof failedSummary?.count === 'number' ? failedSummary.count : null;
      } catch {}
    }

    const payload = {
      lastSyncMs: typeof overrides.lastSyncMs === 'number' ? overrides.lastSyncMs : (Number(lastSync) || 0),
      totalSynced: Number(totalSynced) || 0,
      totalBytes: Number(totalBytes) || 0,
      streakCurrent: Number(streak?.currentStreak) || 0,
      streakLongest: Number(streak?.longestStreak) || 0,
      streakAtRisk: Boolean(streak?.atRisk),
      serverLabel: String(serverName || ''),
    };
    if (typeof pendingCount === 'number') {
      payload.pendingCount = Math.max(0, pendingCount);
    }
    if (typeof failedCount === 'number') {
      payload.failedCount = Math.max(0, failedCount);
    }
    if (typeof overrides.syncing === 'boolean') {
      payload.syncing = overrides.syncing;
    }

    await PhoneBackupWidget.updateBackupSnapshot(payload);
    return true;
  } catch (e) {
    console.warn('[Widget] syncWidgetBackupSnapshot failed:', e?.message);
    return false;
  }
}

export async function triggerWidgetRefresh() {
  if (Platform.OS !== 'android' || !PhoneBackupWidget) return false;
  try {
    await PhoneBackupWidget.refreshWidget();
    return true;
  } catch (e) {
    console.warn('[Widget] triggerWidgetRefresh failed:', e?.message);
    return false;
  }
}

export async function triggerQuizWidgetRefresh() {
  if (Platform.OS !== 'android' || !PhoneBackupWidget?.refreshQuizWidget) return false;
  try {
    await PhoneBackupWidget.refreshQuizWidget();
    return true;
  } catch (e) {
    console.warn('[Widget] triggerQuizWidgetRefresh failed:', e?.message);
    return false;
  }
}

export async function triggerAllWidgetsRefresh() {
  if (Platform.OS !== 'android' || !PhoneBackupWidget) return false;
  try {
    await syncWidgetBackupSnapshot();
    if (PhoneBackupWidget.refreshAllWidgets) {
      await PhoneBackupWidget.refreshAllWidgets();
    } else {
      await PhoneBackupWidget.refreshWidget();
    }
    return true;
  } catch (e) {
    console.warn('[Widget] triggerAllWidgetsRefresh failed:', e?.message);
    return false;
  }
}
