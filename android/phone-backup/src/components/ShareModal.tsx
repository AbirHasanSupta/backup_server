import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Dimensions,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { AppBottomSheet, useToast } from '@/components/ui';
import { DeviceRecipientPicker } from '@/components/DeviceRecipientPicker';
import { Colors, AppColors, Radius, Spacing, TextScale } from '@/constants/theme';
import { useModalKeyboardHeight } from '@/hooks/useKeyboardHeight';
import {
  DESKTOP_SHARE_DEVICE_ID,
  filterShareRecipientDevices,
  listShareTargetDevices,
  MAX_SHARE_POST_FILES,
  resolveExcludedShareRecipientIds,
} from '../../downloader';

const { height: SCREEN_H } = Dimensions.get('window');

export type ShareTargetDevice = {
  device_id: string;
  device_name: string;
  device_model?: string;
  username?: string;
  display_name?: string;
  is_p2p?: boolean;
  ip?: string;
  port?: number;
};

export function ShareModal({
  visible,
  count,
  colors,
  excludeDeviceIds,
  onClose,
  onSubmit,
}: {
  visible: boolean;
  count: number;
  colors: AppColors;
  excludeDeviceIds?: string[];
  onClose: () => void;
  onSubmit: (targetIds: string[], caption: string) => Promise<void>;
}) {
  const { keyboardHeight } = useModalKeyboardHeight();
  const { showToast } = useToast();
  const [devices, setDevices] = useState<ShareTargetDevice[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [caption, setCaption] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    setLoading(true);
    setSelected(new Set());
    setCaption('');
    Promise.all([
      listShareTargetDevices(),
      resolveExcludedShareRecipientIds(excludeDeviceIds),
    ])
      .then(([res, excluded]) => {
        if (!active) return;
        const list = Array.isArray(res?.devices) ? res.devices : [];
        excluded.add(DESKTOP_SHARE_DEVICE_ID);
        const filtered = filterShareRecipientDevices(list, excluded);
        setDevices(filtered);
        // Only auto-select when there is a single peer; prevent accidental broadcasts.
        setSelected(filtered.length === 1 ? new Set([filtered[0].device_id]) : new Set());
      })
      .catch(() => {
        if (active) setDevices([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [visible, excludeDeviceIds]);

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const allSelected = devices.length > 0 && selected.size === devices.length;
  const toggleSelectAll = useCallback(() => {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(devices.map((d) => d.device_id)));
    }
  }, [allSelected, devices]);

  const handleSend = useCallback(async () => {
    if (selected.size === 0 || sending) return;
    if (count > MAX_SHARE_POST_FILES) {
      showToast({
        type: 'warning',
        message: `You can share up to ${MAX_SHARE_POST_FILES} items in a single post.`,
      });
      return;
    }
    const targetIds = Array.from(selected).filter(
      (id) => id !== DESKTOP_SHARE_DEVICE_ID && devices.some((d) => d.device_id === id),
    );
    if (targetIds.length === 0) return;
    setSending(true);
    try {
      await onSubmit(targetIds, caption.trim());
    } finally {
      setSending(false);
    }
  }, [count, selected, sending, caption, onSubmit, devices, showToast]);

  const isOverLimit = count > MAX_SHARE_POST_FILES;

  return (
    <AppBottomSheet
      visible={visible}
      onClose={onClose}
      disableDismiss={sending}
      title={
        isOverLimit
          ? `Share ${count} items (max ${MAX_SHARE_POST_FILES})`
          : `Share ${count} ${count === 1 ? 'item' : 'items'}`
      }
      maxHeightRatio={0.86}
    >
      <View style={styles.body}>
        <TextInput
          value={caption}
          onChangeText={setCaption}
          placeholder="Add a caption (optional)…"
          placeholderTextColor={colors.textMuted}
          style={[
            styles.captionInput,
            {
              backgroundColor: colors.surfaceSoft,
              color: colors.text,
              borderColor: colors.surfaceBorder,
            },
          ]}
          multiline
          maxLength={2000}
          accessibilityLabel="Post caption"
        />

        <ScrollView
          style={{ maxHeight: keyboardHeight > 0 ? SCREEN_H * 0.28 : SCREEN_H * 0.48 }}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <DeviceRecipientPicker
            devices={devices}
            selectedIds={selected}
            loading={loading}
            onToggle={toggle}
            onToggleAll={toggleSelectAll}
            disabled={sending}
          />
        </ScrollView>

        <TouchableOpacity
          onPress={handleSend}
          disabled={selected.size === 0 || sending || isOverLimit}
          style={[
            styles.primaryBtn,
            { backgroundColor: selected.size > 0 && !sending && !isOverLimit ? colors.primary : colors.surfaceSoft },
          ]}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={
            selected.size > 0
              ? `Share with ${selected.size} ${selected.size === 1 ? 'device' : 'devices'}`
              : 'Select at least one device'
          }
        >
          {sending ? (
            <ActivityIndicator color={Colors.white} />
          ) : (
            <Text style={[styles.primaryBtnText, { color: selected.size > 0 && !isOverLimit ? Colors.white : colors.textMuted }]}>
              {isOverLimit
                ? `Limit exceeded (${count}/${MAX_SHARE_POST_FILES})`
                : selected.size > 0
                  ? `Share with ${selected.size} ${selected.size === 1 ? 'device' : 'devices'}`
                  : 'Select devices'}
            </Text>
          )}
        </TouchableOpacity>
      </View>
    </AppBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: Spacing.two,
  },
  selectAllText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  centerPad: {
    paddingVertical: Spacing.six,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: TextScale.sm,
    textAlign: 'center',
  },
  listContent: {
    paddingBottom: Spacing.two,
    gap: Spacing.two,
  },
  captionInput: {
    borderWidth: 1,
    borderRadius: Radius.lg,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    fontSize: TextScale.sm,
    minHeight: 44,
    maxHeight: 112,
    marginBottom: Spacing.three,
  },
  sectionLabel: {
    fontSize: TextScale.xs,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
    borderRadius: Radius.lg,
    borderWidth: 1.5,
  },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  deviceInfo: {
    flex: 1,
    minWidth: 0,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  deviceName: {
    fontSize: TextScale.base,
    fontWeight: '700',
    flexShrink: 1,
  },
  deviceModel: {
    fontSize: TextScale.xs,
    marginTop: 1,
  },
  p2pBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: Radius.full,
  },
  p2pBadgeText: {
    fontSize: 10,
    fontWeight: '800',
  },
  primaryBtn: {
    marginTop: Spacing.three,
    minHeight: 48,
    borderRadius: Radius.full,
    paddingVertical: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontSize: TextScale.base,
    fontWeight: '800',
  },
});
