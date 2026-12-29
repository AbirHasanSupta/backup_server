import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { Colors, Radius, Shadows, Spacing, TextScale } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';

export type ConfirmDialogProps = {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger' | 'warning';
  icon?: string;
  iosIcon?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * Themed replacement for destructive/important Alert.alert dialogs.
 * Supports backdrop dismiss, hardware back, loading spinner, and accessible roles.
 */
export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  icon,
  iosIcon,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { colors } = useAppTheme();

  const accent = tone === 'danger' ? colors.error : tone === 'warning' ? colors.warning : colors.primary;
  const accentSoft = tone === 'danger' ? colors.errorSoft : tone === 'warning' ? colors.warningSoft : colors.primarySoft;
  const defaultIcon = tone === 'danger' ? 'delete_forever' : tone === 'warning' ? 'warning' : 'help_outline';
  const defaultIosIcon = tone === 'danger' ? 'trash.fill' : tone === 'warning' ? 'exclamationmark.triangle.fill' : 'questionmark.circle.fill';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => { if (!busy) onCancel(); }}
      statusBarTranslucent
    >
      <Pressable style={styles.backdrop} onPress={() => { if (!busy) onCancel(); }}>
        <Pressable
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}
          onPress={() => {}}
          accessible
          accessibilityRole="alert"
        >
          <View style={[styles.iconWrap, { backgroundColor: accentSoft }]}>
            <AppIcon
              androidName={icon || defaultIcon}
              iosName={iosIcon || defaultIosIcon}
              color={accent}
              size={26}
            />
          </View>
          <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
          <Text style={[styles.message, { color: colors.textSecondary }]}>{message}</Text>
          <View style={styles.actions}>
            <TouchableOpacity
              onPress={onCancel}
              disabled={busy}
              style={[styles.btn, { borderWidth: 1, borderColor: colors.surfaceBorder, backgroundColor: colors.surfaceSoft }]}
              accessibilityRole="button"
              accessibilityLabel={cancelLabel}
            >
              <Text style={[styles.btnText, { color: colors.textSecondary }]}>{cancelLabel}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={onConfirm}
              disabled={busy}
              style={[styles.btn, { backgroundColor: accent }]}
              accessibilityRole="button"
              accessibilityLabel={confirmLabel}
            >
              {busy ? (
                <ActivityIndicator color={Colors.white} size="small" />
              ) : (
                <Text style={[styles.btnText, { color: Colors.white }]}>{confirmLabel}</Text>
              )}
            </TouchableOpacity>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(11, 18, 32, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.five,
  },
  card: {
    width: '100%',
    maxWidth: 348,
    borderRadius: Radius.xl,
    borderWidth: 1,
    padding: Spacing.five,
    alignItems: 'center',
    ...Shadows.card,
  },
  iconWrap: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.three,
  },
  title: {
    fontSize: TextScale.md,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: Spacing.two,
  },
  message: {
    fontSize: TextScale.sm,
    fontWeight: '500',
    lineHeight: 20,
    textAlign: 'center',
    marginBottom: Spacing.five,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.two + 2,
    width: '100%',
  },
  btn: {
    flex: 1,
    minHeight: 46,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.three,
  },
  btnText: {
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
});
