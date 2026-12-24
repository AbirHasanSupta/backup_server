import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  DeviceEventEmitter,
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { AppBottomSheet, useToast } from '@/components/ui';
import { AppColors, Radius, Spacing, TextScale } from '@/constants/theme';
import { requestPairing } from '../../p2pClient';
import { discoverPeers } from '../../p2pDiscovery';
import { getPairedPeers } from '../../p2pSettings';

export type DiscoveredPeerItem = {
  peerId: string;
  deviceName: string;
  username: string;
  ip: string;
  port: number;
  isPaired: boolean;
};

export function P2PDiscoverySheet({
  visible,
  colors,
  onClose,
}: {
  visible: boolean;
  colors: AppColors;
  onClose: () => void;
}) {
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { showToast } = useToast();
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [peers, setPeers] = useState<DiscoveredPeerItem[]>([]);
  const [pairingPeerId, setPairingPeerId] = useState<string | null>(null);
  const [pendingPinInfo, setPendingPinInfo] = useState<{ pin: string; peerName: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const startScan = useCallback(async () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    setScanning(true);
    setProgress(0);
    setPeers([]);

    try {
      const results = await discoverPeers(
        (pct, found) => {
          setProgress(pct);
          setPeers(found as DiscoveredPeerItem[]);
        },
        { signal: controller.signal },
      );
      setPeers(results as DiscoveredPeerItem[]);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        showToast({ type: 'error', message: err?.message || 'Could not scan local network.' });
      }
    } finally {
      setScanning(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (visible) {
      void startScan();
    } else if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    return () => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, [visible, startScan]);

  useEffect(() => {
    const sub1 = DeviceEventEmitter.addListener('p2p-peers-updated', async (updatedList?: any[]) => {
      let list = updatedList;
      if (!Array.isArray(list)) {
        list = await getPairedPeers().catch(() => []);
      }
      const pairedIds = new Set((list || []).map((p: any) => p.peerId));
      setPeers((prev) =>
        prev.map((p) => (pairedIds.has(p.peerId) ? { ...p, isPaired: true } : p)),
      );
    });
    const sub2 = DeviceEventEmitter.addListener('p2p-peer-paired', (data: any) => {
      setPairingPeerId(null);
      setPendingPinInfo(null);
      const targetId = data?.peerId || data?.deviceId;
      if (targetId) {
        setPeers((prev) =>
          prev.map((p) => (p.peerId === targetId ? { ...p, isPaired: true } : p)),
        );
      }
    });
    return () => {
      sub1.remove();
      sub2.remove();
    };
  }, []);

  const handlePair = async (peer: DiscoveredPeerItem) => {
    setPairingPeerId(peer.peerId);
    try {
      const req = await requestPairing(peer.ip, peer.port);
      const peerName = peer.deviceName || peer.username || peer.ip;
      setPendingPinInfo({ pin: String(req.pin), peerName });
    } catch (err: any) {
      showToast({ type: 'error', message: err?.message || 'Could not reach peer device.' });
      setPairingPeerId(null);
    }
  };

  return (
    <AppBottomSheet
      visible={visible}
      onClose={onClose}
      title="Nearby Wi-Fi Phones"
      subtitle={scanning ? `Scanning local network (${progress}%)…` : `${peers.length} phone${peers.length === 1 ? '' : 's'} discovered`}
      maxHeightRatio={0.8}
    >
      <View style={styles.body}>
        {scanning && (
          <View style={styles.progressWrap}>
            <View style={[styles.progressBar, { width: `${progress}%` }]} />
          </View>
        )}

        {pendingPinInfo && (
          <View
            style={styles.pinBanner}
            accessible
            accessibilityLabel={`Verification PIN ${pendingPinInfo.pin}. Tap Accept and Pair on ${pendingPinInfo.peerName}.`}
          >
            <View style={styles.pinBannerTop}>
              <View style={{ flex: 1 }}>
                <Text style={styles.pinLabel}>VERIFICATION PIN</Text>
                <Text style={styles.pinCode}>{pendingPinInfo.pin}</Text>
              </View>
              <TouchableOpacity
                onPress={() => {
                  setPendingPinInfo(null);
                  setPairingPeerId(null);
                }}
                style={styles.pinDismissBtn}
                accessibilityRole="button"
                accessibilityLabel="Dismiss pairing PIN"
              >
                <AppIcon androidName="close" iosName="xmark" color={colors.textSecondary} size={18} />
              </TouchableOpacity>
            </View>
            <Text style={styles.pinHint}>
              Tap &ldquo;Accept &amp; Pair&rdquo; on {pendingPinInfo.peerName} to connect.
            </Text>
          </View>
        )}

        <FlatList
          data={peers}
          keyExtractor={(item) => item.peerId}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            !scanning ? (
              <View style={styles.emptyWrap}>
                <AppIcon androidName="wifi_off" iosName="wifi.slash" color={colors.textMuted} size={36} />
                <Text style={styles.emptyText}>
                  No other phones detected on this Wi-Fi network.{'\n'}Make sure both devices have Phone Backup open.
                </Text>
              </View>
            ) : null
          }
          renderItem={({ item }) => {
            const isPairing = pairingPeerId === item.peerId;
            const displayName = item.username ? `${item.username} (${item.deviceName})` : item.deviceName;
            return (
              <View style={styles.peerItem}>
                <View style={styles.peerAvatar}>
                  <AppIcon androidName="phone_android" iosName="iphone" color={colors.primary} size={18} />
                </View>
                <View style={styles.peerInfo}>
                  <Text style={styles.peerName} numberOfLines={1}>{displayName}</Text>
                  <Text style={styles.peerSub} numberOfLines={1}>
                    {item.ip}:{item.port}
                  </Text>
                </View>

                {item.isPaired ? (
                  <View style={styles.pairedBadge}>
                    <AppIcon androidName="check" iosName="checkmark" color={colors.success} size={14} />
                    <Text style={styles.pairedText}>Paired</Text>
                  </View>
                ) : (
                  <TouchableOpacity
                    style={styles.pairBtn}
                    disabled={isPairing}
                    onPress={() => { void handlePair(item); }}
                    accessibilityRole="button"
                    accessibilityLabel={`Pair with ${displayName}`}
                  >
                    {isPairing ? (
                      <ActivityIndicator size="small" color={colors.white} />
                    ) : (
                      <Text style={styles.pairBtnText}>Pair</Text>
                    )}
                  </TouchableOpacity>
                )}
              </View>
            );
          }}
        />

        <View style={styles.footerActions}>
          <TouchableOpacity
            style={styles.rescanBtn}
            disabled={scanning}
            onPress={() => { void startScan(); }}
            accessibilityRole="button"
            accessibilityLabel={scanning ? 'Scanning nearby phones' : 'Scan again for nearby phones'}
          >
            <AppIcon androidName="refresh" iosName="arrow.clockwise" color={colors.primary} size={16} />
            <Text style={styles.rescanBtnText}>{scanning ? 'Scanning…' : 'Scan Again'}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </AppBottomSheet>
  );
}

const createStyles = (colors: AppColors) => StyleSheet.create({
  body: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
  },
  progressWrap: {
    height: 4,
    backgroundColor: colors.surfaceBorder,
    borderRadius: 2,
    overflow: 'hidden',
    marginBottom: Spacing.three,
  },
  progressBar: {
    height: 4,
    backgroundColor: colors.primary,
  },
  pinBanner: {
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: Radius.lg,
    padding: Spacing.three + 2,
    marginBottom: Spacing.three,
    gap: 4,
  },
  pinBannerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  pinLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
    color: colors.primary,
  },
  pinCode: {
    fontSize: TextScale.xl,
    fontWeight: '900',
    letterSpacing: 4,
    color: colors.text,
    marginTop: 2,
  },
  pinDismissBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  pinHint: {
    fontSize: TextScale.xs,
    fontWeight: '600',
    color: colors.textSecondary,
    lineHeight: 17,
  },
  listContent: {
    gap: Spacing.two,
    paddingBottom: Spacing.two,
  },
  peerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.lg,
    backgroundColor: colors.surfaceSoft,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  peerAvatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  peerInfo: {
    flex: 1,
    minWidth: 0,
  },
  peerName: {
    fontSize: TextScale.sm,
    fontWeight: '700',
    color: colors.text,
  },
  peerSub: {
    fontSize: TextScale.xs,
    color: colors.textMuted,
    marginTop: 2,
  },
  pairBtn: {
    minHeight: 36,
    minWidth: 64,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.full,
    backgroundColor: colors.primary,
  },
  pairBtnText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
    color: colors.white,
  },
  pairedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 5,
    borderRadius: Radius.full,
    backgroundColor: colors.successSoft,
  },
  pairedText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    color: colors.success,
  },
  emptyWrap: {
    paddingVertical: Spacing.six,
    alignItems: 'center',
    gap: Spacing.two,
  },
  emptyText: {
    fontSize: TextScale.sm,
    color: colors.textMuted,
    textAlign: 'center',
    lineHeight: 20,
  },
  footerActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: Spacing.two,
    marginBottom: Spacing.one,
  },
  rescanBtn: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + 2,
    paddingHorizontal: Spacing.four,
    borderRadius: Radius.full,
    backgroundColor: colors.primarySoft,
  },
  rescanBtnText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
    color: colors.primary,
  },
});
