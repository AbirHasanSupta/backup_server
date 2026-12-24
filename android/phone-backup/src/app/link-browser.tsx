import React, { useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRouter } from 'expo-router';
import { getConfig } from '../../downloader';
import { getDeviceToken } from '../../settings';
import { useAppTheme } from '@/hooks/use-app-theme';
import { AppIcon } from '@/components/AppIcon';

export default function LinkBrowserScreen() {
  const router = useRouter();
  const { colors } = useAppTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanned, setScanned] = useState(false);
  const scannedRef = useRef(false);
  const approvingRef = useRef(false);

  const approve = async (rawCode: string) => {
    if (approvingRef.current) return;
    approvingRef.current = true;
    const normalized = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (normalized.length !== 8) {
      Alert.alert('Check the code', 'Enter the 8-character code shown in the browser.');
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
        response = await fetch(
          `http://${config.ip}:${config.port}/api/web-login/approve?device_id=${encodeURIComponent(config.deviceId)}`,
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
      Alert.alert(
        'Browser linked',
        `This browser can now access ${result.device_name || 'your Phone Backup account'}.`,
        [{ text: 'Done', onPress: () => router.back() }],
      );
    } catch (error) {
      Alert.alert('Could not link browser', error instanceof Error ? error.message : 'Try again.');
      setScanned(false);
      scannedRef.current = false;
    } finally {
      setBusy(false);
      approvingRef.current = false;
    }
  };

  const handleScan = (data: string) => {
    if (scannedRef.current || busy) return;
    let parsed: { type?: string; code?: string };
    try { parsed = JSON.parse(data); } catch { return; }
    if (parsed.type !== 'phone_backup_web_login' || typeof parsed.code !== 'string') return;
    scannedRef.current = true;
    setScanned(true);
    Alert.alert(
      'Link this browser?',
      'The browser will be able to use this phone’s Phone Backup account until you sign out there.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => { setScanned(false); scannedRef.current = false; } },
        { text: 'Link browser', onPress: () => { void approve(parsed.code!); } },
      ],
    );
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]}>
      <View style={[styles.header, { borderBottomColor: colors.surfaceBorder }]}>
        <Pressable onPress={() => router.back()} style={styles.back} accessibilityLabel="Back">
          <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} />
        </Pressable>
        <View style={styles.headerText}>
          <Text style={[styles.title, { color: colors.text }]}>Link a browser</Text>
          <Text style={[styles.subtitle, { color: colors.textMuted }]}>Approve a secure web session</Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>Scan the browser QR code</Text>
          {!permission ? (
            <View style={styles.cameraPlaceholder}><Text style={{ color: colors.textMuted }}>Checking camera permission…</Text></View>
          ) : !permission.granted ? (
            <Pressable onPress={() => void requestPermission()} style={[styles.permissionButton, { backgroundColor: colors.primary }]}>
              <Text style={styles.permissionText}>Allow camera access</Text>
            </Pressable>
          ) : (
            <View style={styles.cameraFrame}>
              <CameraView
                style={StyleSheet.absoluteFill}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={scanned ? undefined : ({ data }) => handleScan(data)}
              />
              <View pointerEvents="none" style={styles.scanGuide} />
            </View>
          )}
          <Text style={[styles.helper, { color: colors.textMuted }]}>Keep both devices connected to the same Phone Backup server.</Text>
        </View>

        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>Or enter the code</Text>
          <TextInput
            value={code}
            onChangeText={value => setCode(value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
            placeholder="8-character browser code"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={8}
            style={[styles.input, { color: colors.text, borderColor: colors.surfaceBorder, backgroundColor: colors.bg }]}
          />
          <Pressable
            disabled={busy || code.length !== 8}
            onPress={() => {
              if (busy || approvingRef.current) return;
              scannedRef.current = true;
              Alert.alert('Link this browser?', 'The browser will be able to use this phone’s Phone Backup account until you sign out there.', [
                { text: 'Cancel', style: 'cancel', onPress: () => { setScanned(false); scannedRef.current = false; } },
                { text: 'Link browser', onPress: () => { void approve(code); } },
              ]);
            }}
            style={[styles.linkButton, { backgroundColor: colors.primary, opacity: busy || code.length !== 8 ? 0.5 : 1 }]}
          >
            <Text style={styles.linkButtonText}>{busy ? 'Linking…' : 'Link browser'}</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, gap: 12 },
  back: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  headerText: { flex: 1 },
  title: { fontSize: 20, fontWeight: '700' },
  subtitle: { fontSize: 12, marginTop: 3 },
  content: { padding: 18, gap: 16, paddingBottom: 36 },
  card: { borderWidth: 1, borderRadius: 18, padding: 16, gap: 13 },
  sectionTitle: { fontSize: 15, fontWeight: '700' },
  cameraFrame: { width: '100%', height: 300, overflow: 'hidden', borderRadius: 14, backgroundColor: '#080908', alignItems: 'center', justifyContent: 'center' },
  cameraPlaceholder: { height: 180, alignItems: 'center', justifyContent: 'center' },
  scanGuide: { width: 210, height: 210, borderWidth: 3, borderColor: '#D6FA78', borderRadius: 24 },
  helper: { fontSize: 12, lineHeight: 18 },
  permissionButton: { minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  permissionText: { color: '#fff', fontWeight: '700' },
  input: { minHeight: 50, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, fontSize: 17, letterSpacing: 2 },
  linkButton: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  linkButtonText: { color: '#fff', fontWeight: '700' },
});
