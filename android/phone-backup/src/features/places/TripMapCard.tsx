import React, { useMemo, useState } from 'react';
import { LayoutChangeEvent, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Constants from 'expo-constants';
import { Image } from 'expo-image';
import { AppIcon } from '@/components/AppIcon';
import { Colors, MapPlaceholderPalette, Radius, Spacing, TextScale } from '@/constants/theme';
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

const TILE_SIZE = 256;
const MIN_MERCATOR_LAT = -85.05112878;
const MAX_MERCATOR_LAT = 85.05112878;

type TileProvider = {
  name: string;
  buildUrl: (z: number, x: number, y: number) => string;
  headers?: Record<string, string>;
};

const LIGHT_TILE_PROVIDERS: TileProvider[] = [
  {
    name: 'carto-voyager',
    buildUrl: (z, x, y) => `https://basemaps.cartocdn.com/rastertiles/voyager/${z}/${x}/${y}.png`,
  },
  {
    name: 'esri-streets',
    buildUrl: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`,
  },
  {
    name: 'osm',
    buildUrl: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
    headers: { 'User-Agent': 'PhoneBackupApp/1.0 (https://github.com/AbirHasanSupta/backup_server)' },
  },
];

const DARK_TILE_PROVIDERS: TileProvider[] = [
  {
    name: 'carto-dark',
    buildUrl: (z, x, y) => `https://basemaps.cartocdn.com/rastertiles/dark_all/${z}/${x}/${y}.png`,
  },
  {
    name: 'esri-streets',
    buildUrl: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`,
  },
  {
    name: 'osm',
    buildUrl: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
    headers: { 'User-Agent': 'PhoneBackupApp/1.0 (https://github.com/AbirHasanSupta/backup_server)' },
  },
];

function clampLat(lat: number): number {
  return Math.max(MIN_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
}

function latLonToWorldPx(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const x = ((lon + 180) / 360) * scale;
  const sinLat = Math.sin((clampLat(lat) * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

function computeMapViewport(
  pins: MapMarkerItem[],
  fallbackLat: number,
  fallbackLon: number,
  width: number,
  height: number,
): { centerLat: number; centerLon: number; zoom: number } {
  if (pins.length <= 1) {
    return {
      centerLat: pins[0]?.latitude ?? fallbackLat,
      centerLon: pins[0]?.longitude ?? fallbackLon,
      zoom: 12,
    };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const p of pins) {
    if (p.latitude < minLat) minLat = p.latitude;
    if (p.latitude > maxLat) maxLat = p.latitude;
    if (p.longitude < minLon) minLon = p.longitude;
    if (p.longitude > maxLon) maxLon = p.longitude;
  }

  const cLat = (minLat + maxLat) / 2;
  const cLon = (minLon + maxLon) / 2;
  if (Math.abs(maxLat - minLat) < 0.002 && Math.abs(maxLon - minLon) < 0.002) {
    return { centerLat: cLat, centerLon: cLon, zoom: 12 };
  }

  const padX = Math.max(40, width * 0.22);
  const padY = Math.max(36, height * 0.26);
  const usableW = Math.max(48, width - padX);
  const usableH = Math.max(48, height - padY);

  for (let z = 12; z >= 1; z--) {
    const nw = latLonToWorldPx(maxLat, minLon, z);
    const se = latLonToWorldPx(minLat, maxLon, z);
    if (Math.abs(se.x - nw.x) <= usableW && Math.abs(se.y - nw.y) <= usableH) {
      return { centerLat: cLat, centerLon: cLon, zoom: z };
    }
  }
  return { centerLat: cLat, centerLon: cLon, zoom: 1 };
}

function PlaceholderMapBackdrop({ isDark }: { isDark: boolean }) {
  const { land, water, park, roadMain, roadMinor, blockTint } = isDark
    ? MapPlaceholderPalette.dark
    : MapPlaceholderPalette.light;

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: land }]} pointerEvents="none">
      {/* Water & park regions */}
      <View
        style={{
          position: 'absolute',
          top: -28,
          right: -24,
          width: 150,
          height: 110,
          borderRadius: 56,
          backgroundColor: water,
          transform: [{ rotate: '-18deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          bottom: -34,
          left: -18,
          width: 140,
          height: 92,
          borderRadius: 46,
          backgroundColor: park,
          transform: [{ rotate: '12deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          top: '36%',
          left: '42%',
          width: 54,
          height: 36,
          borderRadius: 10,
          backgroundColor: blockTint,
        }}
      />
      <View
        style={{
          position: 'absolute',
          top: '18%',
          left: '14%',
          width: 48,
          height: 30,
          borderRadius: 8,
          backgroundColor: blockTint,
        }}
      />
      {/* Minor street grid */}
      <View style={[styles.gridLineH, { top: '26%', backgroundColor: roadMinor }]} />
      <View style={[styles.gridLineH, { top: '62%', backgroundColor: roadMinor }]} />
      <View style={[styles.gridLineH, { top: '82%', backgroundColor: roadMinor }]} />
      <View style={[styles.gridLineV, { left: '22%', backgroundColor: roadMinor }]} />
      <View style={[styles.gridLineV, { left: '54%', backgroundColor: roadMinor }]} />
      <View style={[styles.gridLineV, { left: '78%', backgroundColor: roadMinor }]} />
      {/* Primary avenues */}
      <View
        style={{
          position: 'absolute',
          top: '46%',
          left: -30,
          right: -30,
          height: 7,
          backgroundColor: roadMain,
          transform: [{ rotate: '-9deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          top: -30,
          bottom: -30,
          left: '36%',
          width: 6,
          backgroundColor: roadMain,
          transform: [{ rotate: '14deg' }],
        }}
      />
    </View>
  );
}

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
 * a Google Maps API key is configured in app.json). Falls back to a cached
 * slippy-tile mosaic (CartoDB -> Esri -> OpenStreetMap) with a stylized
 * placeholder map backdrop when no Android Maps key is configured, so release
 * APKs always show a real map preview and never crash or display an "offline"
 * error card.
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
  const { colors, isDark } = useAppTheme();
  const [cardWidth, setCardWidth] = useState(340);

  const validCoords = Number.isFinite(centerLat) && Number.isFinite(centerLon);
  const pinList = useMemo<MapMarkerItem[]>(() => {
    if (!validCoords) return [];
    if (markers && markers.length > 0) {
      return markers.filter((m) => Number.isFinite(m.latitude) && Number.isFinite(m.longitude));
    }
    return [{ id: 'center', latitude: centerLat, longitude: centerLon, title }];
  }, [validCoords, markers, centerLat, centerLon, title]);

  const providers = isDark ? DARK_TILE_PROVIDERS : LIGHT_TILE_PROVIDERS;
  const regionKey = `${centerLat.toFixed(4)},${centerLon.toFixed(4)}:${pinList.length}:${isDark ? 'd' : 'l'}`;
  const [providerState, setProviderState] = useState<{
    key: string;
    idx: number;
    failedTiles: string[];
  }>({
    key: regionKey,
    idx: 0,
    failedTiles: [],
  });
  const providerIdx = providerState.key === regionKey ? providerState.idx : 0;
  const activeProvider = providerIdx < providers.length ? providers[providerIdx] : null;

  const viewport = useMemo(
    () => computeMapViewport(pinList, centerLat, centerLon, cardWidth, height),
    [pinList, centerLat, centerLon, cardWidth, height],
  );

  const { tiles, projectedPins } = useMemo(() => {
    if (!validCoords || pinList.length === 0) {
      return { tiles: [], projectedPins: [] };
    }
    const z = viewport.zoom;
    const maxTile = Math.pow(2, z);
    const centerPx = latLonToWorldPx(viewport.centerLat, viewport.centerLon, z);
    const topLeftX = centerPx.x - cardWidth / 2;
    const topLeftY = centerPx.y - height / 2;

    const minTileX = Math.floor(topLeftX / TILE_SIZE);
    const maxTileX = Math.floor((topLeftX + cardWidth) / TILE_SIZE);
    const minTileY = Math.max(0, Math.floor(topLeftY / TILE_SIZE));
    const maxTileY = Math.min(maxTile - 1, Math.floor((topLeftY + height) / TILE_SIZE));

    const nextTiles: { key: string; x: number; y: number; left: number; top: number }[] = [];
    for (let ty = minTileY; ty <= maxTileY; ty++) {
      for (let tx = minTileX; tx <= maxTileX; tx++) {
        const wrappedX = ((tx % maxTile) + maxTile) % maxTile;
        nextTiles.push({
          key: `${z}_${wrappedX}_${ty}_${tx}`,
          x: wrappedX,
          y: ty,
          left: Math.round(tx * TILE_SIZE - topLeftX),
          top: Math.round(ty * TILE_SIZE - topLeftY),
        });
      }
    }

    const nextPins = pinList.slice(0, 24).map((m) => {
      const p = latLonToWorldPx(m.latitude, m.longitude, z);
      return {
        ...m,
        left: p.x - topLeftX,
        top: p.y - topLeftY,
      };
    });

    return { tiles: nextTiles, projectedPins: nextPins };
  }, [validCoords, pinList, viewport, cardWidth, height]);

  const handleLayout = (e: LayoutChangeEvent) => {
    const w = Math.round(e.nativeEvent.layout.width);
    if (w > 0 && Math.abs(w - cardWidth) > 2) {
      setCardWidth(w);
    }
  };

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
            latitude: viewport.centerLat,
            longitude: viewport.centerLon,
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
      onLayout={handleLayout}
      onPress={onOpenExternal}
      activeOpacity={0.92}
      accessibilityRole="button"
      accessibilityLabel={`Open ${title} in Maps`}
    >
      <PlaceholderMapBackdrop isDark={isDark} />

      {activeProvider &&
        tiles.map((tile) => (
          <Image
            key={`${activeProvider.name}:${tile.key}`}
            source={{
              uri: activeProvider.buildUrl(viewport.zoom, tile.x, tile.y),
              ...(activeProvider.headers ? { headers: activeProvider.headers } : {}),
            }}
            style={[styles.tile, { left: tile.left, top: tile.top }]}
            contentFit="cover"
            transition={150}
            cachePolicy="memory-disk"
            onError={() => {
              const failThreshold = Math.max(1, Math.ceil(tiles.length / 2));
              setProviderState((prev) => {
                const sameRegion = prev.key === regionKey;
                const curIdx = sameRegion ? prev.idx : 0;
                if (curIdx !== providerIdx) return prev;
                const curFailed = sameRegion ? prev.failedTiles : [];
                if (curFailed.includes(tile.key)) return prev;
                const nextFailed = [...curFailed, tile.key];
                if (nextFailed.length >= failThreshold) {
                  return { key: regionKey, idx: curIdx + 1, failedTiles: [] };
                }
                return { key: regionKey, idx: curIdx, failedTiles: nextFailed };
              });
            }}
          />
        ))}

      {pinList.length > 1 ? (
        projectedPins.map((pin) => {
          if (pin.left < -16 || pin.left > cardWidth + 16 || pin.top < -16 || pin.top > height + 16) {
            return null;
          }
          if (onPressMarker) {
            return (
              <TouchableOpacity
                key={pin.id}
                onPress={() => onPressMarker(pin.id)}
                hitSlop={8}
                activeOpacity={0.8}
                style={[styles.multiPinTouch, { left: pin.left - 12, top: pin.top - 12 }]}
                accessibilityRole="button"
                accessibilityLabel={pin.title}
              >
                <View style={[styles.multiPinDot, { backgroundColor: colors.error, borderColor: Colors.white }]} />
              </TouchableOpacity>
            );
          }
          return (
            <View
              key={pin.id}
              pointerEvents="none"
              style={[
                styles.multiPinDot,
                {
                  position: 'absolute',
                  left: pin.left - 7,
                  top: pin.top - 7,
                  backgroundColor: colors.error,
                  borderColor: Colors.white,
                },
              ]}
            />
          );
        })
      ) : (
        <View style={styles.pinOverlay} pointerEvents="none">
          <AppIcon androidName="place" iosName="mappin.circle.fill" color={colors.error} size={32} />
        </View>
      )}

      <View
        style={[
          styles.openHintPill,
          { backgroundColor: colors.surface, borderColor: colors.surfaceBorder },
        ]}
      >
        <AppIcon androidName="open_in_new" iosName="arrow.up.right.square" color={colors.primary} size={12} />
        <Text style={[styles.openHintText, { color: colors.text }]}>Open in Maps</Text>
      </View>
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
  tile: {
    position: 'absolute',
    width: TILE_SIZE,
    height: TILE_SIZE,
  },
  gridLineH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 3,
  },
  gridLineV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 3,
  },
  pinOverlay: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 20,
  },
  multiPinTouch: {
    position: 'absolute',
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  multiPinDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 2,
    elevation: 3,
    shadowColor: Colors.black,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.25,
    shadowRadius: 2,
  },
  openHintPill: {
    position: 'absolute',
    right: Spacing.two,
    bottom: Spacing.two,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 5,
    borderRadius: Radius.full,
    borderWidth: 1,
    elevation: 2,
    shadowColor: Colors.black,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 2,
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
