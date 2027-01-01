import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Colors, Radius, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { useToast } from '@/components/ui';
import { formatCaptureDateTime } from '@/utils/dateFormat';
import { getPlaceName } from '@/utils/geocode';
import { hapticLight } from '@/utils/haptics';

let MapsModule: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  MapsModule = require('react-native-maps');
} catch {
  MapsModule = null;
}

export type LightboxMediaDetails = {
  filename?: string;
  extension?: string;
  relativePath?: string;
  size?: number;
  width?: number;
  height?: number;
  megapixels?: number;
  format?: string;
  codec?: string;
  duration?: number;
  make?: string | null;
  model?: string | null;
  lens_model?: string | null;
  f_number?: number | null;
  exposure_time?: string | null;
  iso?: number | string | null;
  focal_length?: number | null;
  datetime_original?: string | null;
  creation_time?: string | null;
  modified_time?: number | null;
  uploaded_time?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  sha256?: string | null;
  backup_verified?: boolean;
};

export type MediaDetailsDrawerProps = {
  visible: boolean;
  loading: boolean;
  title?: string;
  sourceLabel?: string;
  details: LightboxMediaDetails | null;
  onClose: () => void;
  /** Called before navigating to `/places` so parent modals can dismiss cleanly. */
  onNavigatePlaces?: () => void;
};

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDuration(sec?: number | null): string {
  const s = Number(sec);
  if (!Number.isFinite(s) || s <= 0) return '';
  const total = Math.round(s);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function parseExifDate(raw?: string | null): string {
  if (!raw) return '';
  // EXIF uses "YYYY:MM:DD HH:MM:SS"
  const m = raw.match(/^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}:\d{2}:\d{2})/);
  if (m) {
    const parsed = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}`);
    if (!Number.isNaN(parsed.getTime())) {
      return formatCaptureDateTime(parsed.getTime(), false) || raw;
    }
  }
  const iso = new Date(raw);
  if (!Number.isNaN(iso.getTime())) {
    return formatCaptureDateTime(iso.getTime(), false) || raw;
  }
  return raw;
}

function formatTimestamp(ts?: number | null): string {
  if (!ts || ts <= 0) return '';
  return formatCaptureDateTime(ts, ts < 1e12) || '';
}

function truncateHash(hash: string): string {
  if (hash.length <= 18) return hash;
  return `${hash.slice(0, 8)}…${hash.slice(-8)}`;
}

export function MediaDetailsDrawer({
  visible,
  loading,
  title,
  sourceLabel,
  details,
  onClose,
  onNavigatePlaces,
}: MediaDetailsDrawerProps) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { showToast } = useToast();
  const { height: windowH } = useWindowDimensions();
  const closedOffset = Math.max(600, Math.round(windowH * 0.85));
  const [placeName, setPlaceName] = useState<string | null>(null);
  const translateY = useSharedValue(closedOffset);
  const backdropSV = useSharedValue(0);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (navTimerRef.current) clearTimeout(navTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (visible) {
      backdropSV.value = withTiming(1, { duration: 180 });
      translateY.value = withSpring(0, { damping: 24, stiffness: 280, mass: 0.75 });
    } else {
      backdropSV.value = withTiming(0, { duration: 160 });
      translateY.value = withTiming(closedOffset, { duration: 180 });
    }
  }, [visible, backdropSV, translateY, closedOffset]);

  const lat = typeof details?.latitude === 'number' ? details.latitude : null;
  const lon = typeof details?.longitude === 'number' ? details.longitude : null;

  useEffect(() => {
    if (!visible || lat == null || lon == null) {
      setPlaceName(null);
      return;
    }
    let active = true;
    getPlaceName(lat, lon)
      .then((name) => {
        if (active) setPlaceName(name);
      })
      .catch(() => {
        if (active) setPlaceName(null);
      });
    return () => {
      active = false;
    };
  }, [visible, lat, lon]);

  const handleDragGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY(8)
        .failOffsetY(-10)
        .onUpdate((e) => {
          'worklet';
          translateY.value = Math.max(0, e.translationY);
        })
        .onEnd((e) => {
          'worklet';
          if (e.translationY > 90 || e.velocityY > 500) {
            backdropSV.value = withTiming(0, { duration: 150 });
            translateY.value = withTiming(closedOffset, { duration: 170 }, (finished) => {
              if (finished) runOnJS(onClose)();
            });
          } else {
            translateY.value = withSpring(0, { damping: 24, stiffness: 280, mass: 0.75 });
          }
        })
        .onFinalize((_e, success) => {
          'worklet';
          if (!success && translateY.value > 0 && translateY.value < closedOffset) {
            translateY.value = withSpring(0, { damping: 24, stiffness: 280, mass: 0.75 });
          }
        }),
    [translateY, backdropSV, closedOffset, onClose],
  );

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: backdropSV.value,
  }));

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  const handleOpenMaps = useCallback(() => {
    if (lat == null || lon == null) return;
    hapticLight();
    const url = `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
    void Linking.openURL(url).catch(() => {
      showToast({ type: 'error', message: 'Could not open Maps app.' });
    });
  }, [lat, lon, showToast]);

  const handleOpenPlaces = useCallback(() => {
    if (onNavigatePlaces) {
      onNavigatePlaces();
    } else {
      onClose();
    }
    if (navTimerRef.current) clearTimeout(navTimerRef.current);
    navTimerRef.current = setTimeout(() => router.push('/places'), 120);
  }, [onNavigatePlaces, onClose, router]);

  const handleShareHash = useCallback(() => {
    const hash = details?.sha256;
    if (!hash) return;
    hapticLight();
    void Share.share({ message: hash });
  }, [details]);

  if (!visible) return null;

  const fileName = details?.filename || title || 'Media details';
  const resolution = details?.width && details?.height ? `${details.width} × ${details.height}` : '';
  const sizeStr = formatBytes(details?.size);
  const durStr = formatDuration(details?.duration);
  const capturedStr = parseExifDate(details?.datetime_original || details?.creation_time);
  const modifiedStr = formatTimestamp(details?.modified_time);
  const uploadedStr = formatTimestamp(details?.uploaded_time);
  const cameraLabel = [details?.make, details?.model]
    .filter(Boolean)
    .join(' ')
    .trim();
  const exposureChips = [
    details?.focal_length ? `${details.focal_length}mm` : null,
    details?.f_number ? `f/${details.f_number}` : null,
    details?.exposure_time ? `${details.exposure_time}` : null,
    details?.iso ? `ISO ${details.iso}` : null,
  ].filter((x): x is string => Boolean(x));
  const hasCameraInfo = Boolean(cameraLabel || details?.lens_model || exposureChips.length > 0);
  const MapViewComp = MapsModule?.default;
  const MarkerComp = MapsModule?.Marker;

  return (
    <View style={styles.overlay} pointerEvents="box-none">
      <Animated.View style={[styles.backdrop, backdropStyle]}>
        <TouchableOpacity
          style={StyleSheet.absoluteFill}
          activeOpacity={1}
          onPress={onClose}
          accessibilityLabel="Close details drawer"
        />
      </Animated.View>

      <Animated.View
        style={[
          styles.drawer,
          { paddingBottom: Math.max(insets.bottom, Spacing.four) },
          sheetStyle,
        ]}
      >
        <GestureDetector gesture={handleDragGesture}>
          <View style={styles.handleArea}>
            <View style={styles.handle} />
            <View style={styles.headerRow}>
              <Text style={styles.title} numberOfLines={1}>
                Details
              </Text>
              <TouchableOpacity
                onPress={onClose}
                hitSlop={10}
                style={styles.closeBtn}
                accessibilityRole="button"
                accessibilityLabel="Close details"
              >
                <AppIcon androidName="close" iosName="xmark" color="rgba(255,255,255,0.8)" size={19} />
              </TouchableOpacity>
            </View>
          </View>
        </GestureDetector>

        {loading && !details ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator color={Colors.white} />
            <Text style={styles.loadingText}>Reading metadata…</Text>
          </View>
        ) : (
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollContent}
          >
            {loading ? (
              <View style={styles.inlineLoading}>
                <ActivityIndicator size="small" color="rgba(255,255,255,0.75)" />
                <Text style={styles.inlineLoadingText}>Loading EXIF &amp; verification…</Text>
              </View>
            ) : null}
            {/* File basics */}
            <View style={styles.sectionCard}>
              <Text style={styles.fileName} numberOfLines={2}>
                {fileName}
              </Text>
              {details?.relativePath ? (
                <Text style={styles.subPath} numberOfLines={2}>
                  {details.relativePath}
                </Text>
              ) : null}
              <View style={styles.chipWrap}>
                {resolution ? <InfoChip text={resolution} /> : null}
                {details?.megapixels ? <InfoChip text={`${details.megapixels} MP`} /> : null}
                {details?.format ? <InfoChip text={details.format} /> : null}
                {details?.codec ? <InfoChip text={details.codec.toUpperCase()} /> : null}
                {sizeStr ? <InfoChip text={sizeStr} /> : null}
                {durStr ? <InfoChip text={durStr} /> : null}
              </View>
            </View>

            {/* Backup verification */}
            <View style={styles.sectionCard}>
              <Text style={styles.sectionLabel}>Backup verification</Text>
              {details?.backup_verified && details?.sha256 ? (
                <TouchableOpacity onPress={handleShareHash} activeOpacity={0.75} style={styles.verifiedRow}>
                  <View style={styles.verifiedBadge}>
                    <AppIcon androidName="verified" iosName="checkmark.seal.fill" color="#34D399" size={16} />
                    <Text style={styles.verifiedText}>Verified (SHA-256)</Text>
                  </View>
                  <Text style={styles.hashText}>{truncateHash(details.sha256)}</Text>
                </TouchableOpacity>
              ) : (
                <View style={styles.verifiedRow}>
                  <View style={[styles.verifiedBadge, { backgroundColor: 'rgba(255,255,255,0.08)' }]}>
                    <AppIcon androidName="info_outline" iosName="info.circle" color="rgba(255,255,255,0.65)" size={15} />
                    <Text style={[styles.verifiedText, { color: 'rgba(255,255,255,0.72)' }]}>
                      {sourceLabel || 'Hash unavailable'}
                    </Text>
                  </View>
                </View>
              )}
            </View>

            {/* Camera / EXIF */}
            {hasCameraInfo ? (
              <View style={styles.sectionCard}>
                <Text style={styles.sectionLabel}>Camera</Text>
                {cameraLabel ? (
                  <Text style={styles.primaryVal} numberOfLines={1}>
                    {cameraLabel}
                  </Text>
                ) : null}
                {details?.lens_model ? (
                  <Text style={styles.secondaryVal} numberOfLines={1}>
                    {details.lens_model}
                  </Text>
                ) : null}
                {exposureChips.length > 0 ? (
                  <View style={styles.chipWrap}>
                    {exposureChips.map((chip) => (
                      <InfoChip key={chip} text={chip} />
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* Dates */}
            {(capturedStr || modifiedStr || uploadedStr) ? (
              <View style={styles.sectionCard}>
                <Text style={styles.sectionLabel}>Dates</Text>
                {capturedStr ? <DateRow label="Captured" value={capturedStr} /> : null}
                {modifiedStr ? <DateRow label="Modified" value={modifiedStr} /> : null}
                {uploadedStr ? <DateRow label="Backed up" value={uploadedStr} /> : null}
              </View>
            ) : null}

            {/* Mini-map location */}
            {lat != null && lon != null ? (
              <View style={styles.sectionCard}>
                <Text style={styles.sectionLabel}>Location</Text>
                <Text style={styles.primaryVal} numberOfLines={1}>
                  {placeName || `${lat.toFixed(4)}, ${lon.toFixed(4)}`}
                </Text>
                <TouchableOpacity onPress={handleOpenMaps} activeOpacity={0.85} style={styles.mapWrap}>
                  {MapViewComp && MarkerComp ? (
                    <MapViewComp
                      key={`${lat},${lon}`}
                      style={styles.map}
                      liteMode={Platform.OS === 'android'}
                      pointerEvents="none"
                      initialRegion={{
                        latitude: lat,
                        longitude: lon,
                        latitudeDelta: 0.02,
                        longitudeDelta: 0.02,
                      }}
                    >
                      <MarkerComp coordinate={{ latitude: lat, longitude: lon }} />
                    </MapViewComp>
                  ) : (
                    <View style={styles.mapFallback}>
                      <AppIcon androidName="location_on" iosName="mappin.and.ellipse" color="#60A5FA" size={24} />
                      <Text style={styles.secondaryVal}>
                        {lat.toFixed(5)}, {lon.toFixed(5)}
                      </Text>
                    </View>
                  )}
                </TouchableOpacity>
                <View style={styles.locationActions}>
                  <TouchableOpacity onPress={handleOpenMaps} style={styles.locBtn} activeOpacity={0.8}>
                    <AppIcon androidName="map" iosName="map" color={Colors.white} size={14} />
                    <Text style={styles.locBtnText}>Open Maps</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={handleOpenPlaces} style={styles.locBtn} activeOpacity={0.8}>
                    <AppIcon androidName="explore" iosName="location.fill" color={Colors.white} size={14} />
                    <Text style={styles.locBtnText}>Places</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
          </ScrollView>
        )}
      </Animated.View>
    </View>
  );
}

function InfoChip({ text }: { text: string }) {
  return (
    <View style={styles.infoChip}>
      <Text style={styles.infoChipText}>{text}</Text>
    </View>
  );
}

function DateRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.dateRow}>
      <Text style={styles.dateLabel}>{label}</Text>
      <Text style={styles.dateValue} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'flex-end',
    zIndex: 50,
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  drawer: {
    maxHeight: '76%',
    backgroundColor: 'rgba(18, 22, 30, 0.96)',
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.18)',
  },
  handleArea: {
    alignItems: 'center',
    paddingTop: Spacing.two,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.two,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.28)',
    marginBottom: Spacing.two,
  },
  headerRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    color: Colors.white,
    fontSize: TextScale.base,
    fontWeight: '800',
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingWrap: {
    paddingVertical: 40,
    alignItems: 'center',
    gap: Spacing.two,
  },
  loadingText: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: TextScale.sm,
    fontWeight: '600',
  },
  inlineLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.two,
    paddingVertical: 2,
  },
  inlineLoadingText: {
    color: 'rgba(255,255,255,0.68)',
    fontSize: TextScale.xs,
    fontWeight: '600',
  },
  scrollContent: {
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.four,
    gap: Spacing.two + 2,
  },
  sectionCard: {
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
    padding: Spacing.three,
    gap: Spacing.one + 2,
  },
  sectionLabel: {
    color: 'rgba(255,255,255,0.52)',
    fontSize: 11,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  fileName: {
    color: Colors.white,
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
  subPath: {
    color: 'rgba(255,255,255,0.58)',
    fontSize: TextScale.xs,
  },
  primaryVal: {
    color: Colors.white,
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  secondaryVal: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: TextScale.xs,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.one + 2,
    marginTop: 2,
  },
  infoChip: {
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 4,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  infoChipText: {
    color: Colors.white,
    fontSize: 11,
    fontWeight: '700',
  },
  verifiedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    flexWrap: 'wrap',
  },
  verifiedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 4,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(16, 185, 129, 0.18)',
  },
  verifiedText: {
    color: '#34D399',
    fontSize: 11,
    fontWeight: '800',
  },
  hashText: {
    color: 'rgba(255,255,255,0.68)',
    fontSize: 11,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  dateLabel: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: TextScale.xs,
    fontWeight: '600',
  },
  dateValue: {
    color: Colors.white,
    fontSize: TextScale.xs,
    fontWeight: '700',
    flexShrink: 1,
    textAlign: 'right',
  },
  mapWrap: {
    height: 132,
    borderRadius: Radius.md,
    overflow: 'hidden',
    marginTop: 4,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  map: {
    width: '100%',
    height: '100%',
  },
  mapFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.one,
  },
  locationActions: {
    flexDirection: 'row',
    gap: Spacing.two,
    marginTop: 4,
  },
  locBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: Radius.md,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  locBtnText: {
    color: Colors.white,
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
});
