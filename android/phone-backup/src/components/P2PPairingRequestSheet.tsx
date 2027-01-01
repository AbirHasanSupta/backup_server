import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  DeviceEventEmitter,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet, useToast } from '@/components/ui';
import { Radius, Spacing, TextScale } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';
import { hapticError, hapticLight, hapticSuccess } from '@/utils/haptics';
import { notifyPairAccepted } from '../../p2pClient';
import { getLocalPeerIdentity, savePairedPeer } from '../../p2pSettings';
import { showDevicePairedNotification } from '../../notificationService';
import { getNotificationPrefs } from '../../settings';

const PAIR_TIMEOUT_SECONDS = 60;

type IncomingPairRequest = {
  deviceId: string;
  deviceName?: string;
  username?: string;
  ip?: string;
  port?: number;
  pin?: string;
};

/**
 * Global themed bottom sheet for incoming Wi-Fi P2P pairing requests.
 * Replaces the raw native Alert.alert inside p2pServer.js with a PIN display,
 * live countdown timer, peer avatar, and Accept/Reject actions.
 */
export function P2PPairingRequestSheet() {
  const { colors } = useAppTheme();
  const { showToast } = useToast();
  const [request, setRequest] = useState<IncomingPairRequest | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(PAIR_TIMEOUT_SECONDS);
  const [accepting, setAccepting] = useState(false);
  const activeKeyRef = useRef<string | null>(null);

  const dismiss = useCallback(() => {
    activeKeyRef.current = null;
    setRequest(null);
    setAccepting(false);
    setSecondsLeft(PAIR_TIMEOUT_SECONDS);
    DeviceEventEmitter.emit('p2p-pair-request-dismissed');
  }, []);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('p2p-pair-requested', (data: IncomingPairRequest) => {
      if (!data) return;
      const key = String(data.pin || data.deviceId || '');
      if (key && activeKeyRef.current === key) return;
      activeKeyRef.current = key;
      setAccepting(false);
      setSecondsLeft(PAIR_TIMEOUT_SECONDS);
      setRequest(data);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!request || accepting) return;
    const timer = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          dismiss();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [request, accepting, dismiss]);

  const handleReject = useCallback(() => {
    if (accepting) return;
    hapticLight();
    dismiss();
  }, [accepting, dismiss]);

  const handleAccept = useCallback(async () => {
    if (!request || accepting) return;
    setAccepting(true);
    const displayName = request.username
      ? `${request.username} (${request.deviceName || 'Nearby Device'})`
      : request.deviceName || 'Nearby Device';
    try {
      const peerToSave = {
        peerId: request.deviceId,
        deviceName: request.deviceName || 'Nearby Peer',
        username: request.username || '',
        ip: request.ip || '',
        port: request.port || 8088,
        pairedAt: Date.now(),
        lastSeen: Date.now(),
      };
      await savePairedPeer(peerToSave);

      const localIdentity = await getLocalPeerIdentity();
      if (request.ip) {
        notifyPairAccepted(request.ip, request.port || 8088, localIdentity, request.pin).catch(() => {});
      }

      const notifPrefs = await getNotificationPrefs().catch(() => ({}));
      if (notifPrefs?.syncAlerts !== false) {
        showDevicePairedNotification(displayName).catch(() => {});
      }
      DeviceEventEmitter.emit('p2p-peer-paired', peerToSave);
      DeviceEventEmitter.emit('p2p-peers-updated');
      hapticSuccess();
      showToast({ type: 'success', message: `Paired with ${displayName}` });
      dismiss();
    } catch {
      hapticError();
      showToast({ type: 'error', message: 'Could not pair with this device.' });
      setAccepting(false);
    }
  }, [request, accepting, dismiss, showToast]);

  const displayName = request
    ? request.username
      ? `${request.username} (${request.deviceName || 'Nearby Device'})`
      : request.deviceName || 'Nearby Device'
    : '';
  const initial = displayName.trim().charAt(0).toUpperCase() || 'P';
  const progressPct = Math.max(0, Math.min(100, (secondsLeft / PAIR_TIMEOUT_SECONDS) * 100));

  return (
    <AppBottomSheet
      visible={request !== null}
      onClose={handleReject}
      disableDismiss={accepting}
      title="Pairing Request"
      subtitle="Direct Wi-Fi transfer"
      maxHeightRatio={0.62}
      showCloseButton={!accepting}
    >
      {request && (
        <View style={styles.body}>
          <View style={[styles.peerCard, { backgroundColor: colors.surfaceSoft, borderColor: colors.surfaceBorder }]}>
            <View style={[styles.avatar, { backgroundColor: colors.primarySoft }]}>
              <Text style={[styles.avatarText, { color: colors.primary }]}>{initial}</Text>
            </View>
            <View style={styles.peerMeta}>
              <Text style={[styles.peerName, { color: colors.text }]} numberOfLines={1}>
                {displayName}
              </Text>
              {request.ip ? (
                <Text style={[styles.peerAddr, { color: colors.textMuted }]} numberOfLines={1}>
                  {request.ip}:{request.port || 8088}
                </Text>
              ) : null}
            </View>
            <View style={[styles.wifiBadge, { backgroundColor: colors.successSoft }]}>
              <AppIcon androidName="wifi" iosName="wifi" color={colors.accentEmerald} size={14} />
            </View>
          </View>

          <Text style={[styles.message, { color: colors.textSecondary }]}>
            Confirm this verification PIN matches the code shown on {request.deviceName || 'the other phone'}.
          </Text>

          {request.pin ? (
            <View
              style={[styles.pinBox, { backgroundColor: colors.primarySoft, borderColor: colors.primary }]}
              accessible
              accessibilityLabel={`Verification PIN ${request.pin}`}
            >
              <Text style={[styles.pinLabel, { color: colors.primary }]}>VERIFICATION PIN</Text>
              <Text style={[styles.pinValue, { color: colors.text }]}>{request.pin}</Text>
            </View>
          ) : null}

          <View style={styles.countdownWrap}>
            <View style={[styles.countdownTrack, { backgroundColor: colors.surfaceSoft }]}>
              <View
                style={[
                  styles.countdownFill,
                  {
                    width: `${progressPct}%`,
                    backgroundColor: secondsLeft <= 15 ? colors.warning : colors.primary,
                  },
                ]}
              />
            </View>
            <Text style={[styles.countdownText, { color: secondsLeft <= 15 ? colors.warning : colors.textMuted }]}>
              Expires in {secondsLeft}s
            </Text>
          </View>

          <View style={styles.actions}>
            <TouchableOpacity
              onPress={handleReject}
              disabled={accepting}
              style={[styles.btn, styles.rejectBtn, { borderColor: colors.surfaceBorder, backgroundColor: colors.surfaceSoft }]}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Reject pairing request"
            >
              <Text style={[styles.rejectText, { color: colors.textSecondary }]}>Reject</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { void handleAccept(); }}
              disabled={accepting}
              style={[styles.btn, styles.acceptBtn, { backgroundColor: colors.primary }]}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={`Accept and pair with ${displayName}`}
            >
              {accepting ? (
                <ActivityIndicator color={colors.white} size="small" />
              ) : (
                <>
                  <AppIcon androidName="check" iosName="checkmark" color={colors.white} size={17} />
                  <Text style={[styles.acceptText, { color: colors.white }]}>Accept &amp; Pair</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      )}
    </AppBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: Spacing.three + 2,
    paddingBottom: Spacing.three,
  },
  peerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: TextScale.md,
    fontWeight: '800',
  },
  peerMeta: {
    flex: 1,
    minWidth: 0,
  },
  peerName: {
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
  peerAddr: {
    fontSize: TextScale.xs,
    marginTop: 2,
    fontWeight: '500',
  },
  wifiBadge: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  message: {
    fontSize: TextScale.xs,
    lineHeight: 18,
    textAlign: 'center',
  },
  pinBox: {
    alignItems: 'center',
    paddingVertical: Spacing.three + 2,
    paddingHorizontal: Spacing.four,
    borderRadius: Radius.lg,
    borderWidth: 1.5,
    gap: 2,
  },
  pinLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  pinValue: {
    fontSize: 28,
    fontWeight: '900',
    letterSpacing: 6,
  },
  countdownWrap: {
    gap: 6,
    alignItems: 'center',
  },
  countdownTrack: {
    width: '100%',
    height: 4,
    borderRadius: Radius.full,
    overflow: 'hidden',
  },
  countdownFill: {
    height: '100%',
    borderRadius: Radius.full,
  },
  countdownText: {
    fontSize: 11,
    fontWeight: '700',
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.two + 2,
    marginTop: Spacing.one,
  },
  btn: {
    flex: 1,
    minHeight: 48,
    borderRadius: Radius.full,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  rejectBtn: {
    borderWidth: 1,
  },
  acceptBtn: {},
  rejectText: {
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  acceptText: {
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
});
