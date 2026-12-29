import React, { useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRouter } from 'expo-router';
import { getConfig } from '../../downloader';
import { formatHostForUrl, getDeviceToken } from '../../settings';
import { useAppTheme } from '@/hooks/use-app-theme';
import { AppIcon } from '@/components/AppIcon';
import { ConfirmDialog, useToast } from '@/components/ui';
import { Radius, Spacing, TextScale } from '@/constants/theme';

export default function LinkBrowserScreen() {
  const router = useRouter();
  const { colors, isDark } = useAppTheme();
  const { showToast } = useToast();
  const [permission, requestPermission] = useCameraPermissions();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanned, setScanned] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [pendingCode, setPendingCode] = useState<string | null>(null);
  const scannedRef = useRef(false);
  const approvingRef = useRef(false);

  const approve = async (rawCode: string) => {
    if (approvingRef.current) return;
    approvingRef.current = true;
    const normalized = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (normalized.length !== 8) {
      showToast({ type: 'warning', message: 'Enter the 8-character code shown in the browser.' });
      setScanned(false);
      scannedRef.current = false;
      approvingRef.current = false;
      return;
    }
    setBusy(true);
    try {
      const config = await getConfig();
      const deviceToken = await getDeviceToken();
      if (!config.ip || !config.port || !config.deviceId || !deviceToken) {
        throw new Error('Connect this phone to your server first, then try again.');
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      let response: Response;
      try {
        const hostTarget = formatHostForUrl(config.ip);
        response = await fetch(
          `http://${hostTarget}:${config.port}/api/web-login/approve?device_id=${encodeURIComponent(config.deviceId)}`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${deviceToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: normalized }),
            signal: controller.signal,
          },
        );
      } finally {
        clearTimeout(timeout);
      }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.detail || 'Could not link this browser.');
      showToast({
        type: 'success',
        message: `Browser linked to ${result.device_name || 'your account'}.`,
      });
      if (router.canGoBack()) router.back();
      else router.replace('/settings');
    } catch (error) {
      showToast({
        type: 'error',
        message: error instanceof Error ? error.message : 'Could not link browser. Try again.',
      });
      setScanned(false);
      scannedRef.current = false;
    } finally {
      setBusy(false);
      approvingRef.current = false;
    }
  };

  const confirmAndApprove = (targetCode: string) => {
    setPendingCode(targetCode);
  };

  const handleScan = (data: string) => {
    if (scannedRef.current || busy) return;
    let parsed: { type?: string; code?: string };
    try { parsed = JSON.parse(data); } catch { return; }
    if (parsed.type !== 'phone_backup_web_login' || typeof parsed.code !== 'string') return;
    scannedRef.current = true;
    setScanned(true);
    confirmAndApprove(parsed.code);
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />
      <View style={[styles.header, { borderBottomColor: colors.surfaceBorder }]}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings'))}
          style={[styles.back, { backgroundColor: colors.surfaceSoft }]}
          accessibilityRole="button"
          accessibilityLabel="Back to settings"
        >
          <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} />
        </Pressable>
        <View style={styles.headerText}>
          <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">Link a browser</Text>
          <Text style={[styles.subtitle, { color: colors.textSecondary }]}>Approve a secure web session</Text>
        </View>
      </View>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>Scan the browser QR code</Text>
            {!permission ? (
              <View style={styles.cameraPlaceholder}>
                <Text style={{ color: colors.textMuted, fontSize: TextScale.sm }}>Checking camera permission…</Text>
              </View>
            ) : !permission.granted ? (
              <View style={styles.permissionWrap}>
                <Text style={[styles.helper, { color: colors.textSecondary, textAlign: 'center' }]}>
                  Camera access is required to scan the login QR code shown in your browser.
                </Text>
                <Pressable
                  onPress={() => {
                    if (permission.canAskAgain) void requestPermission();
                    else void Linking.openSettings();
                  }}
                  style={[styles.permissionButton, { backgroundColor: colors.primary }]}
                  accessibilityRole="button"
                  accessibilityLabel={permission.canAskAgain ? 'Allow camera access' : 'Open app settings'}
                >
                  <Text style={[styles.permissionText, { color: colors.white }]}>
                    {permission.canAskAgain ? 'Allow camera access' : 'Open app settings'}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <View style={[styles.cameraFrame, { backgroundColor: colors.mediaBg }]}>
                <CameraView
                  style={StyleSheet.absoluteFill}
                  facing="back"
                  enableTorch={torchOn}
                  barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                  onBarcodeScanned={scanned ? undefined : ({ data }) => handleScan(data)}
                />
                <View pointerEvents="none" style={[styles.scanGuide, { borderColor: colors.primaryLight }]} />
                <Pressable
                  onPress={() => setTorchOn((v) => !v)}
                  style={[
                    styles.torchBtn,
                    { backgroundColor: torchOn ? colors.primary : 'rgba(0,0,0,0.55)' },
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: torchOn }}
                  accessibilityLabel={torchOn ? 'Turn off flashlight' : 'Turn on flashlight'}
                >
                  <AppIcon
                    androidName={torchOn ? 'flash_on' : 'flash_off'}
                    iosName={torchOn ? 'flashlight.on.fill' : 'flashlight.off.fill'}
                    color={colors.white}
                    size={18}
                  />
                </Pressable>
              </View>
            )}
            <Text style={[styles.helper, { color: colors.textMuted }]}>
              Keep both devices connected to the same Phone Backup server.
            </Text>
          </View>

          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>Or enter the code</Text>
            <TextInput
              value={code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code}
              onChangeText={(value) => setCode(value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
              placeholder="XXXX-XXXX"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={9}
              returnKeyType="done"
              accessibilityLabel="8-character browser code"
              style={[
                styles.input,
                { color: colors.text, borderColor: colors.surfaceBorder, backgroundColor: colors.surfaceSoft },
              ]}
            />
            <Pressable
              disabled={busy || code.length !== 8}
              onPress={() => {
                if (busy || approvingRef.current) return;
                scannedRef.current = true;
                confirmAndApprove(code);
              }}
              style={[
                styles.linkButton,
                { backgroundColor: colors.primary, opacity: busy || code.length !== 8 ? 0.5 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityState={{ disabled: busy || code.length !== 8, busy }}
              accessibilityLabel="Link browser using entered code"
            >
              <Text style={[styles.linkButtonText, { color: colors.white }]}>{busy ? 'Linking…' : 'Link browser'}</Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      <ConfirmDialog
        visible={pendingCode !== null}
        title="Link this browser?"
        message="The browser will be able to use this phone's Phone Backup account until you sign out there."
        confirmLabel="Link browser"
        tone="primary"
        icon="devices"
        iosIcon="laptopcomputer.and.iphone"
        busy={busy}
        onCancel={() => {
          setPendingCode(null);
          setScanned(false);
          scannedRef.current = false;
        }}
        onConfirm={() => {
          const target = pendingCode;
          setPendingCode(null);
          if (target) void approve(target);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: Spacing.three,
  },
  back: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerText: { flex: 1 },
  title: { fontSize: TextScale.lg, fontWeight: '800' },
  subtitle: { fontSize: TextScale.xs, marginTop: 2, fontWeight: '500' },
  content: { padding: Spacing.four, gap: Spacing.four, paddingBottom: Spacing.seven },
  card: { borderWidth: 1, borderRadius: Radius.xl, padding: Spacing.four, gap: Spacing.three },
  sectionTitle: { fontSize: TextScale.base, fontWeight: '800' },
  cameraFrame: {
    width: '100%',
    height: 290,
    overflow: 'hidden',
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cameraPlaceholder: { height: 180, alignItems: 'center', justifyContent: 'center' },
  permissionWrap: { gap: Spacing.three, paddingVertical: Spacing.two },
  scanGuide: { width: 204, height: 204, borderWidth: 3, borderRadius: Radius.xl },
  torchBtn: {
    position: 'absolute',
    right: Spacing.three,
    bottom: Spacing.three,
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  helper: { fontSize: TextScale.xs, lineHeight: 18 },
  permissionButton: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.lg },
  permissionText: { fontWeight: '800', fontSize: TextScale.sm },
  input: {
    minHeight: 50,
    borderWidth: 1,
    borderRadius: Radius.lg,
    paddingHorizontal: Spacing.four,
    fontSize: TextScale.md,
    fontWeight: '700',
    letterSpacing: 2.5,
  },
  linkButton: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.lg },
  linkButtonText: { fontWeight: '800', fontSize: TextScale.sm },
});
