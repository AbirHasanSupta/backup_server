import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AppColors, Radius, Shadows, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { ConfirmDialog } from '@/components/ui';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { SwipeableRow } from '@/components/SwipeableRow';
import { useAppTheme } from '@/hooks/use-app-theme';
import { formatLocalDateTime } from '@/utils/dateFormat';
import { hapticLight, hapticWarning } from '@/utils/haptics';

export interface Folder {
  uri: string;
  name: string;
  addedAt?: number;
}

interface Props {
  folder: Folder;
  onRemove: (uri: string) => void;
  onRefresh: (folder: Folder) => void;
  refreshDisabled?: boolean;
  permissionLost?: boolean;
}

export function FolderCard({ folder, onRemove, onRefresh, refreshDisabled, permissionLost }: Props) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [confirmKind, setConfirmKind] = useState<'remove' | 'refresh' | null>(null);

  const handleRemove = () => {
    hapticWarning();
    setConfirmKind('remove');
  };

  const handleRefresh = () => {
    hapticLight();
    setConfirmKind('refresh');
  };

  return (
    <SwipeableRow
      onSwipeLeft={handleRemove}
      onSwipeRight={refreshDisabled ? undefined : handleRefresh}
      rightIcon="delete"
      rightIosIcon="trash"
      rightColor={colors.error}
      rightLabel="Remove"
      leftIcon="sync"
      leftIosIcon="arrow.triangle.2.circlepath"
      leftColor={colors.primary}
      leftLabel="Refresh"
    >
      <View style={styles.card}>
        <View style={styles.iconContainer}>
          <AppIcon androidName="folder" iosName="folder" color={colors.primary} size={24} fallback="F" />
        </View>

        <View style={styles.info}>
          <Text style={styles.name} numberOfLines={1}>
            {folder.name}
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            {folder.addedAt
              ? `Added ${formatLocalDateTime(folder.addedAt, false)}`
              : 'Ready for automatic backup'}
          </Text>
          {permissionLost && (
            <View style={styles.warnBadge} accessible accessibilityLabel="Folder permission revoked. Remove and re-add this folder.">
              <AppIcon androidName="warning" iosName="exclamationmark.triangle.fill" color={colors.warning} size={12} />
              <Text style={styles.warnBadgeText}>Access lost — re-add folder</Text>
            </View>
          )}
        </View>

        <View style={styles.actions}>
          <AnimatedPressable
            style={[styles.actionBtn, styles.refreshBtn, refreshDisabled && { opacity: 0.35 }]}
            onPress={handleRefresh}
            disabled={refreshDisabled}
            scaleDown={0.85}
            accessibilityRole="button"
            accessibilityLabel={`Refresh backup for ${folder.name}`}
          >
            <AppIcon androidName="sync" iosName="arrow.triangle.2.circlepath" color={refreshDisabled ? colors.textMuted : colors.primary} size={18} fallback="R" />
          </AnimatedPressable>
          <AnimatedPressable
            style={[styles.actionBtn, styles.removeBtn]}
            onPress={handleRemove}
            scaleDown={0.85}
            accessibilityRole="button"
            accessibilityLabel={`Remove ${folder.name}`}
          >
            <AppIcon androidName="close" iosName="xmark" color={colors.error} size={18} fallback="X" />
          </AnimatedPressable>
        </View>
      </View>

      <ConfirmDialog
        visible={confirmKind === 'remove'}
        title="Remove folder"
        message={`Stop backing up "${folder.name}"? Files already backed up will stay on the server.`}
        confirmLabel="Remove"
        tone="danger"
        icon="folder_delete"
        iosIcon="folder.badge.minus"
        onCancel={() => setConfirmKind(null)}
        onConfirm={() => {
          setConfirmKind(null);
          onRemove(folder.uri);
        }}
      />

      <ConfirmDialog
        visible={confirmKind === 'refresh'}
        title="Refresh backup"
        message={`Re-upload all files in "${folder.name}"? This is useful when something looks missing on the server.`}
        confirmLabel="Refresh"
        tone="primary"
        icon="sync"
        iosIcon="arrow.triangle.2.circlepath"
        onCancel={() => setConfirmKind(null)}
        onConfirm={() => {
          setConfirmKind(null);
          onRefresh(folder);
        }}
      />
    </SwipeableRow>
  );
}

const createStyles = (colors: AppColors) => StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    padding: Spacing.four,
    gap: Spacing.three,
    ...Shadows.card,
  },
  iconContainer: {
    width: 48,
    height: 48,
    borderRadius: Radius.md,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  info: {
    flex: 1,
    gap: 4,
  },
  name: {
    fontSize: TextScale.base,
    fontWeight: '800',
    color: colors.text,
  },
  meta: {
    fontSize: TextScale.xs,
    color: colors.textSecondary,
    fontWeight: '500',
  },
  warnBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    marginTop: 2,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: Radius.full,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: colors.warningBorder,
  },
  warnBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.warning,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  actionBtn: {
    width: 38,
    height: 38,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  refreshBtn: {
    backgroundColor: colors.primarySoft,
  },
  removeBtn: {
    backgroundColor: colors.errorSoft,
  },
});
