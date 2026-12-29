import React, { useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Constants from 'expo-constants';
import { Image } from 'expo-image';
import { AppIcon } from '@/components/AppIcon';
import { Radius, Spacing, TextScale } from '@/constants/theme';
import { useAppTheme } from '@/hooks/use-app-theme';

type MapMarkerItem = {
  id: string;
  latitude: number;
  longitude: number;
  title: string;
  subtitle?: string;
};

type TripMapCardProps = {
  centerLat: number;
  centerLon: number;
  title: string;
  markers?: MapMarkerItem[];
  onPressMarker?: (id: string) => void;
  onOpenExternal: () => void;
  height?: number;
};

let NativeMapView: React.ComponentType<any> | null = null;
let NativeMarker: React.ComponentType<any> | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const maps = require('react-native-maps');
  if (maps?.default && maps?.Marker) {
    NativeMapView = maps.default;
    NativeMarker = maps.Marker;
  }
} catch {
  NativeMapView = null;
  NativeMarker = null;
}

const HAS_ANDROID_GOOGLE_MAPS_KEY = Boolean(
  (Constants.expoConfig?.android as any)?.config?.googleMaps?.apiKey ||
  (Constants.expoConfig?.extra as any)?.googleMapsApiKey,
);

const CAN_USE_NATIVE_MAP = Boolean(
  NativeMapView &&
  NativeMarker &&
  (Platform.OS !== 'android' || HAS_ANDROID_GOOGLE_MAPS_KEY),
);

/**
 * Interactive native MapView powered by react-native-maps (iOS, or Android when
 * a Google Maps API key is configured in app.json). Falls back safely to an
 * OpenStreetMap static preview + offline card when no Android Maps key is set
 * so release APKs never crash with IllegalStateException on mount.
 */
export function TripMapCard({
  centerLat,
  centerLon,
  title,
  markers,
  onPressMarker,
  onOpenExternal,
  height = 170,
}: TripMapCardProps) {
  const { colors } = useAppTheme();
  const [staticFailed, setStaticFailed] = useState(false);

  const validCoords = Number.isFinite(centerLat) && Number.isFinite(centerLon);
  const pinList: MapMarkerItem[] = validCoords
    ? (markers && markers.length > 0
        ? markers.filter((m) => Number.isFinite(m.latitude) && Number.isFinite(m.longitude))
        : [{ id: 'center', latitude: centerLat, longitude: centerLon, title }])
    : [];

  if (!validCoords || pinList.length === 0) {
    return (
      <View
        style={[
          styles.mapWrap,
          { height, backgroundColor: colors.surfaceSoft, borderColor: colors.surfaceBorder },
        ]}
      >
        <View style={styles.fallback}>
          <View style={[styles.fallbackIcon, { backgroundColor: colors.primarySoft }]}>
            <AppIcon androidName="map" iosName="map.fill" color={colors.primary} size={24} />
          </View>
          <Text style={[styles.fallbackTitle, { color: colors.text }]}>Location unavailable</Text>
          <Text style={[styles.fallbackSub, { color: colors.textMuted }]}>
            No valid GPS coordinates for this item
          </Text>
        </View>
      </View>
    );
  }

  if (CAN_USE_NATIVE_MAP && NativeMapView && NativeMarker) {
    return (
      <View
        style={[
          styles.mapWrap,
          { height, backgroundColor: colors.surfaceSoft, borderColor: colors.surfaceBorder },
        ]}
      >
        <NativeMapView
          style={StyleSheet.absoluteFill}
          initialRegion={{
            latitude: centerLat,
            longitude: centerLon,
            latitudeDelta: pinList.length > 1 ? 0.6 : 0.08,
            longitudeDelta: pinList.length > 1 ? 0.6 : 0.08,
          }}
          pitchEnabled={false}
          rotateEnabled={false}
        >
          {pinList.map((m) => (
            <NativeMarker
              key={m.id}
              coordinate={{ latitude: m.latitude, longitude: m.longitude }}
              title={m.title}
              description={m.subtitle}
              onCalloutPress={onPressMarker ? () => onPressMarker(m.id) : undefined}
            />
          ))}
        </NativeMapView>
      </View>
    );
  }

  return (
    <TouchableOpacity
      style={[
        styles.mapWrap,
        { height, backgroundColor: colors.surfaceSoft, borderColor: colors.surfaceBorder },
      ]}
      onPress={onOpenExternal}
      activeOpacity={0.9}
      accessibilityRole="button"
      accessibilityLabel={`Open ${title} map preview`}
    >
      {!staticFailed ? (
        <>
          <Image
            source={{
              uri: `https://staticmap.openstreetmap.de/staticmap.php?center=${centerLat},${centerLon}&zoom=11&size=600x260&markers=${centerLat},${centerLon},ol-marker`,
            }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            transition={200}
            onError={() => setStaticFailed(true)}
          />
          <View style={styles.pinOverlay}>
            <AppIcon androidName="place" iosName="mappin.circle.fill" color={colors.error} size={28} />
          </View>
          <View style={[styles.openHintPill, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
            <AppIcon androidName="open_in_new" iosName="arrow.up.right.square" color={colors.primary} size={12} />
            <Text style={[styles.openHintText, { color: colors.text }]}>Open in Maps</Text>
          </View>
        </>
      ) : (
        <View style={styles.fallback}>
          <View style={[styles.fallbackIcon, { backgroundColor: colors.primarySoft }]}>
            <AppIcon androidName="map" iosName="map.fill" color={colors.primary} size={24} />
          </View>
          <Text style={[styles.fallbackTitle, { color: colors.text }]}>Tap to view in Maps</Text>
          <Text style={[styles.fallbackSub, { color: colors.textMuted }]}>
            Map preview unavailable offline
          </Text>
        </View>
      )}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  mapWrap: {
    width: '100%',
    borderRadius: Radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinOverlay: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  openHintPill: {
    position: 'absolute',
    right: Spacing.two,
    bottom: Spacing.two,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 4,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  openHintText: {
    fontSize: 10,
    fontWeight: '700',
  },
  fallback: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.one,
    padding: Spacing.three,
  },
  fallbackIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  fallbackTitle: {
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  fallbackSub: {
    fontSize: TextScale.xs,
  },
});
