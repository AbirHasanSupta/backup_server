import { useEffect, useRef } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAppTheme } from '@/hooks/use-app-theme';
import { useToast } from '@/components/ui';
import { getCurrentSyncState, runSync } from '../../backgroundTask';
import { getServerIp } from '../../settings';
import { Spacing, TextScale } from '@/constants/theme';

/**
 * Deep-link target for the Android "Sync Now" home screen widget
 * (`phonebackup://sync-now`). Launching via MainActivity complies with Android
 * 12+ foreground-service restrictions.
 */
export default function SyncNowDeepLinkScreen() {
  const router = useRouter();
  const { colors } = useAppTheme();
  const { showToast } = useToast();
  const triggeredRef = useRef(false);

  useEffect(() => {
    if (triggeredRef.current) return;
    triggeredRef.current = true;
    (async () => {
      let target = '/';
      try {
        const ip = await getServerIp().catch(() => '');
        if (!ip) {
          showToast({ type: 'info', message: 'Connect to a server before syncing.' });
          target = '/settings';
          return;
        }
        const snapshot = await getCurrentSyncState().catch(() => null);
        if (snapshot?.active) {
          showToast({ type: 'info', message: 'Backup is already running.' });
        } else {
          showToast({ type: 'info', message: 'Starting backup…' });
          void runSync(undefined, { trigger: 'manual' }).catch((err: any) => {
            showToast({
              type: 'error',
              message: err?.message ? String(err.message) : 'Backup failed to start.',
            });
          });
        }
      } finally {
        router.replace(target as '/');
      }
    })();
  }, [router, showToast]);

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ActivityIndicator size="large" color={colors.primary} />
      <Text style={[styles.label, { color: colors.textSecondary }]}>Starting backup…</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.three,
  },
  label: {
    fontSize: TextScale.sm,
    fontWeight: '600',
  },
});
