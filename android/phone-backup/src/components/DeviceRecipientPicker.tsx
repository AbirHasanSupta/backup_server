import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { Avatar } from '@/components/ui/Avatar';
import { Radius, Spacing, TextScale } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';

export type RecipientDevice = {
  device_id: string;
  device_name: string;
  device_model?: string;
  username?: string;
  display_name?: string;
  is_p2p?: boolean;
};

export type DeviceRecipientPickerProps = {
  devices: RecipientDevice[];
  selectedIds: Set<string>;
  loading?: boolean;
  emptyText?: string;
  onToggle: (deviceId: string) => void;
  onToggleAll?: () => void;
  labelPrefix?: string;
  disabled?: boolean;
  searchThreshold?: number;
};

/**
 * Shared device recipient picker with avatars, P2P badges, Select All,
 * optional search filter (auto-shown when >6 devices), and full a11y.
 */
export function DeviceRecipientPicker({
  devices,
  selectedIds,
  loading = false,
  emptyText = 'No other devices are connected to share with.',
  onToggle,
  onToggleAll,
  labelPrefix = 'Send to devices',
  disabled = false,
  searchThreshold = 6,
}: DeviceRecipientPickerProps) {
  const { colors } = useAppTheme();
  const [query, setQuery] = useState('');

  const showSearch = devices.length > searchThreshold;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return devices;
    return devices.filter((d) => {
      const name = (d.display_name || d.device_name || '').toLowerCase();
      const model = (d.device_model || '').toLowerCase();
      const user = (d.username || '').toLowerCase();
      return name.includes(q) || model.includes(q) || user.includes(q);
    });
  }, [devices, query]);

  const allSelected = devices.length > 0 && selectedIds.size === devices.length;

  return (
    <View style={styles.root}>
      <View style={styles.headerRow}>
        <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
          {labelPrefix} ({selectedIds.size}/{devices.length})
        </Text>
        {devices.length > 1 && onToggleAll ? (
          <TouchableOpacity
            onPress={onToggleAll}
            disabled={disabled}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={allSelected ? 'Deselect all devices' : 'Select all devices'}
          >
            <Text style={[styles.toggleText, { color: colors.primary }]}>
              {allSelected ? 'Deselect all' : 'Select all'}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {showSearch && (
        <View
          style={[
            styles.searchBox,
            { backgroundColor: colors.surfaceSoft, borderColor: colors.surfaceBorder },
          ]}
        >
          <AppIcon androidName="search" iosName="magnifyingglass" color={colors.textMuted} size={16} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Filter devices…"
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, { color: colors.text }]}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Filter recipient devices"
          />
          {query.length > 0 && (
            <TouchableOpacity
              onPress={() => setQuery('')}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Clear device search"
            >
              <AppIcon androidName="close" iosName="xmark.circle.fill" color={colors.textMuted} size={16} />
            </TouchableOpacity>
          )}
        </View>
      )}

      {loading ? (
        <View style={styles.centerPad}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : devices.length === 0 ? (
        <View style={styles.centerPad}>
          <Text style={[styles.emptyText, { color: colors.textMuted }]}>{emptyText}</Text>
        </View>
      ) : filtered.length === 0 ? (
        <View style={styles.centerPad}>
          <Text style={[styles.emptyText, { color: colors.textMuted }]}>
            No devices match &ldquo;{query.trim()}&rdquo;.
          </Text>
        </View>
      ) : (
        <View style={styles.list}>
          {filtered.map((d) => {
            const active = selectedIds.has(d.device_id);
            const name = d.display_name || d.device_name || d.device_id;
            return (
              <TouchableOpacity
                key={d.device_id}
                onPress={() => onToggle(d.device_id)}
                disabled={disabled}
                style={[
                  styles.row,
                  {
                    borderColor: active ? colors.primary : colors.surfaceBorder,
                    backgroundColor: active ? colors.primarySoft : colors.surfaceSoft,
                  },
                ]}
                activeOpacity={0.8}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: active, disabled }}
                accessibilityLabel={`Share with ${name}${d.is_p2p ? ', P2P Wi-Fi' : ''}`}
              >
                <Avatar name={name} size={34} active={active} />
                <View style={styles.meta}>
                  <View style={styles.nameRow}>
                    <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
                      {name}
                    </Text>
                    {Boolean(d.is_p2p) && (
                      <View style={[styles.p2pBadge, { backgroundColor: colors.successSoft }]}>
                        <Text style={[styles.p2pBadgeText, { color: colors.accentEmerald }]}>
                          P2P Wi-Fi
                        </Text>
                      </View>
                    )}
                  </View>
                  {d.device_model ? (
                    <Text style={[styles.model, { color: colors.textMuted }]} numberOfLines={1}>
                      {d.device_model}
                    </Text>
                  ) : null}
                </View>
                <AppIcon
                  androidName={active ? 'check_circle' : 'radio_button_unchecked'}
                  iosName={active ? 'checkmark.circle.fill' : 'circle'}
                  color={active ? colors.primary : colors.textMuted}
                  size={22}
                />
              </TouchableOpacity>
            );
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: Spacing.two,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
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
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.three,
    height: 38,
  },
  searchInput: {
    flex: 1,
    fontSize: TextScale.xs,
    fontWeight: '600',
    paddingVertical: 6,
  },
  centerPad: {
    paddingVertical: Spacing.four,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: TextScale.sm,
    textAlign: 'center',
  },
  list: {
    gap: Spacing.two,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  meta: {
    flex: 1,
    minWidth: 0,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  name: {
    fontSize: TextScale.sm,
    fontWeight: '700',
    flexShrink: 1,
  },
  model: {
    fontSize: TextScale.xs,
    marginTop: 1,
  },
  p2pBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: Radius.full,
  },
  p2pBadgeText: {
    fontSize: 9,
    fontWeight: '800',
  },
});
