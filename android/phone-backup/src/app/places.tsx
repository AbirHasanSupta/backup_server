import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  StatusBar,
  FlatList,
  Modal,
  Alert,
  useWindowDimensions,
  BackHandler,
  Linking,
  RefreshControl,
} from 'react-native';
import { Image } from 'expo-image';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library/legacy';
import * as Sharing from 'expo-sharing';

import { AppColors, Spacing, Radius, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { useToast } from '@/components/ui';
import { MediaLightbox, LightboxMediaItem } from '@/components/MediaLightbox';
import { AnimatedListItem } from '@/components/AnimatedListItem';
import { useAppTheme } from '@/hooks/use-app-theme';
import { sanitizeErrorMessage } from '@/utils/errorUtils';
import { hapticMedium, hapticLight, hapticSuccess, hapticError } from '@/utils/haptics';
import { formatCaptureDateTime } from '@/utils/dateFormat';
import { getPlaceName } from '@/utils/geocode';
import { ShareModal } from '@/components/ShareModal';
import { setUIPriorityMode } from '../../backgroundTask';

import {
  getPlaceClusters,
  getPlaceItems,
  getTrips,
  getTripMedia,
  reclusterTrips,
  getConfig,
  buildPreviewUrl,
  buildVideoPreviewUrl,
  buildThumbnailUrl,
  downloadFile,
  downloadSharedFile,
  createDeviceShare,
  getCachedPlaceClusters,
  getCachedPlaceItems,
  getCachedTrips,
  getCachedTripMedia,
  hydratePlacesTripsCache,
  invalidatePlacesTripsDetailCache,
} from '../../downloader';

type ExpoVideoModule = typeof import('expo-video');
type VideoSource = import('expo-video').VideoSource;
let expoVideoModule: ExpoVideoModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional native module
  expoVideoModule = require('expo-video') as ExpoVideoModule;
} catch {
  console.warn('[Places] expo-video unavailable — videos will show as a static card.');
}

type PlaceCluster = {
  cluster_key: string;
  lat: number;
  lon: number;
  count: number;
  photo_count?: number;
  video_count?: number;
  cover: { source_type: string; source_id: string; relative_path: string; is_video: boolean };
};

type Trip = {
  id: number;
  source_id: string;
  title: string;
  start_time: number;
  end_time: number;
  center_lat: number;
  center_lon: number;
  media_count: number;
  photo_count?: number;
  video_count?: number;
  cover_media_id: number | null;
  cover?: { source_type: string; source_id: string; relative_path: string; is_video: boolean } | null;
};

type PlaceItem = {
  id?: number;
  source_type: string;
  source_id: string;
  source_label: string;
  relative_path: string;
  size: number;
  capture_time: number | null;
  is_video: boolean;
  year?: number | null;
  cap_lat?: number | null;
  cap_lon?: number | null;
};

function safeCall(fn: () => void): void {
  try { fn(); } catch (e) { console.warn('[Places] player error:', e); }
}

/** Module-level (non-component) so Date.now() isn't flagged as an impure render call. */
function buildTempMediaUri(prefix: string, relativePath: string): string {
  const displayName = relativePath.split(/[/\\]/).pop() ?? `media_${Date.now()}`;
  const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory || '';
  return `${cacheDir}${prefix}_${Date.now()}_${displayName}`;
}

function formatCoordinates(lat?: number, lon?: number): string {
  if (lat == null || lon == null || isNaN(lat) || isNaN(lon)) return '';
  const latDir = lat >= 0 ? 'N' : 'S';
  const lonDir = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}° ${latDir}, ${Math.abs(lon).toFixed(2)}° ${lonDir}`;
}

function formatTripDateRange(startTime: number, endTime: number): string {
  const d1 = new Date(startTime * 1000);
  const d2 = new Date(endTime * 1000);
  const m1 = d1.toLocaleDateString('en-US', { month: 'short' });
  const m2 = d2.toLocaleDateString('en-US', { month: 'short' });
  const day1 = d1.getDate();
  const day2 = d2.getDate();
  const yr1 = d1.getFullYear();
  const yr2 = d2.getFullYear();

  if (yr1 === yr2) {
    if (m1 === m2) {
      if (day1 === day2) {
        return `${m1} ${day1}, ${yr1}`;
      }
      return `${m1} ${day1} – ${day2}, ${yr1}`;
    }
    return `${m1} ${day1} – ${m2} ${day2}, ${yr1}`;
  }
  return `${m1} ${day1}, ${yr1} – ${m2} ${day2}, ${yr2}`;
}

export default function PlacesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const { showToast } = useToast();
  const { width } = useWindowDimensions();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [activeTab, setActiveTab] = useState<'places' | 'trips'>('places');
  const [serverConfig, setServerConfig] = useState<any>(null);

  // Places state – seed from SWR cache for instant render
  const _cachedPlaces = getCachedPlaceClusters() as any;
  const _cachedTrips = getCachedTrips() as any;
  const [places, setPlaces] = useState<PlaceCluster[]>(
    Array.isArray(_cachedPlaces?.places) ? (_cachedPlaces.places as PlaceCluster[]) : []
  );
  const [loading, setLoading] = useState(!_cachedPlaces && !_cachedTrips);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeCluster, setActiveCluster] = useState<PlaceCluster | null>(null);
  const [clusterItems, setClusterItems] = useState<PlaceItem[]>([]);
  const [clusterLoading, setClusterLoading] = useState(false);
  const [placeNames, setPlaceNames] = useState<Record<string, string | null>>({});
  const resolvedPlaceKeysRef = useRef<Set<string>>(new Set());
  const [placeMediaFilter, setPlaceMediaFilter] = useState<'all' | 'photos' | 'videos'>('all');
  const hydratedRef = useRef(!!(_cachedPlaces || _cachedTrips));

  // Trips state – seed from SWR cache for instant render
  const [trips, setTrips] = useState<Trip[]>(
    Array.isArray(_cachedTrips?.trips) ? (_cachedTrips.trips as Trip[]) : []
  );
  const [tripsLoading, setTripsLoading] = useState(false);
  const [activeTrip, setActiveTrip] = useState<Trip | null>(null);
  const [tripItems, setTripItems] = useState<PlaceItem[]>([]);
  const [tripLoading, setTripLoading] = useState(false);
  const [tripMediaFilter, setTripMediaFilter] = useState<'all' | 'photos' | 'videos'>('all');
  const [tripMapFailed, setTripMapFailed] = useState(false);

  // Full-Screen Viewer state (shared)
  const [viewerItems, setViewerItems] = useState<PlaceItem[]>([]);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [feedShareVisible, setFeedShareVisible] = useState(false);
  const [albumShareVisible, setAlbumShareVisible] = useState(false);

  const clusterPhotoCount = useMemo(() => clusterItems.filter(it => !it.is_video).length, [clusterItems]);
  const clusterVideoCount = useMemo(() => clusterItems.filter(it => it.is_video).length, [clusterItems]);
  const filteredClusterItems = useMemo(() => {
    if (placeMediaFilter === 'photos') return clusterItems.filter(it => !it.is_video);
    if (placeMediaFilter === 'videos') return clusterItems.filter(it => it.is_video);
    return clusterItems;
  }, [clusterItems, placeMediaFilter]);

  const tripPhotoCount = useMemo(() => tripItems.filter(it => !it.is_video).length, [tripItems]);
  const tripVideoCount = useMemo(() => tripItems.filter(it => it.is_video).length, [tripItems]);
  const filteredTripItems = useMemo(() => {
    if (tripMediaFilter === 'photos') return tripItems.filter(it => !it.is_video);
    if (tripMediaFilter === 'videos') return tripItems.filter(it => it.is_video);
    return tripItems;
  }, [tripItems, tripMediaFilter]);

  const applyCachedLists = useCallback(() => {
    const placesCache = getCachedPlaceClusters() as any;
    const tripsCache = getCachedTrips() as any;
    if (Array.isArray(placesCache?.places)) {
      setPlaces(placesCache.places as PlaceCluster[]);
    }
    if (Array.isArray(tripsCache?.trips)) {
      setTrips(tripsCache.trips as Trip[]);
    }
    return !!(placesCache || tripsCache);
  }, []);

  /**
   * Cache-first load: serve disk/memory cache immediately.
   * Network only when force=true (refresh) or when a list has never been cached.
   * Never wipe cache before a successful fetch (preserves data offline / on failure).
   */
  const load = useCallback(async (opts?: { force?: boolean }) => {
    const force = !!opts?.force;

    if (!hydratedRef.current) {
      await hydratePlacesTripsCache();
      hydratedRef.current = true;
      applyCachedLists();
    }

    const placesCache = getCachedPlaceClusters() as any;
    const tripsCache = getCachedTrips() as any;
    const needPlaces = force || !placesCache;
    const needTrips = force || !tripsCache;

    // Both lists cached and not forcing — serve instantly, no network.
    if (!needPlaces && !needTrips) {
      applyCachedLists();
      setLoading(false);
      setError(null);
      getConfig().then(setServerConfig).catch(() => {});
      return;
    }

    // Show spinner only when we have nothing to display yet.
    const hasAnyList =
      (Array.isArray(placesCache?.places) && placesCache.places.length > 0) ||
      (Array.isArray(tripsCache?.trips) && tripsCache.trips.length > 0);
    if (!hasAnyList && !force) {
      setLoading(true);
    }
    if (!force) setError(null);

    try {
      const [cfg, placesOutcome, tripsOutcome] = await Promise.all([
        getConfig(),
        needPlaces
          ? getPlaceClusters({ force: true })
              .then((r) => ({ ok: true as const, value: r }))
              .catch((e) => ({ ok: false as const, error: e }))
          : Promise.resolve({ ok: true as const, value: placesCache }),
        needTrips
          ? getTrips(undefined, { force: true })
              .then((r) => ({ ok: true as const, value: r }))
              .catch((e) => ({ ok: false as const, error: e }))
          : Promise.resolve({ ok: true as const, value: tripsCache }),
      ]);

      setServerConfig(cfg);

      if (placesOutcome.ok && placesOutcome.value && Array.isArray(placesOutcome.value.places)) {
        setPlaces(placesOutcome.value.places);
      }
      if (tripsOutcome.ok && tripsOutcome.value && Array.isArray(tripsOutcome.value.trips)) {
        setTrips(tripsOutcome.value.trips);
      }

      const placesFailed = needPlaces && !placesOutcome.ok;
      const tripsFailed = needTrips && !tripsOutcome.ok;

      if (placesFailed && tripsFailed) {
        applyCachedLists();
        const err = ('error' in placesOutcome ? placesOutcome.error : null) || new Error('Load failed');
        if (!hasAnyList) {
          setError(sanitizeErrorMessage(err, 'Could not load places and trips.'));
        } else if (force) {
          hapticError();
          showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not refresh places and trips.') });
        }
      } else if (placesFailed || tripsFailed) {
        // Partial success — keep what we got; warn only on explicit refresh.
        if (force) {
          await invalidatePlacesTripsDetailCache();
          const err = (placesFailed && 'error' in placesOutcome ? placesOutcome.error : null)
            || (tripsFailed && 'error' in tripsOutcome ? tripsOutcome.error : null)
            || new Error('Partial refresh failed');
          showToast({ type: 'warning', message: sanitizeErrorMessage(err, 'Some data could not be refreshed.') });
        }
        setError(null);
      } else {
        setError(null);
        if (force) {
          await invalidatePlacesTripsDetailCache();
        }
      }
    } catch (err: any) {
      // getConfig failure or unexpected error
      applyCachedLists();
      if (!hasAnyList) {
        setError(sanitizeErrorMessage(err, 'Could not load places and trips.'));
      } else if (force) {
        hapticError();
        showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not refresh places and trips.') });
      }
    } finally {
      setLoading(false);
    }
  }, [applyCachedLists, showToast]);

  useFocusEffect(
    useCallback(() => {
      setUIPriorityMode(true);
      load({ force: false });
      return () => {
        setUIPriorityMode(false);
      };
    }, [load])
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load({ force: true });
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  const refreshTrips = useCallback(async () => {
    setTripsLoading(true);
    try {
      await reclusterTrips().catch(() => null);
      const tripsRes = await getTrips(undefined, { force: true });
      setTrips(Array.isArray(tripsRes?.trips) ? tripsRes.trips : []);
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not refresh trips.') });
    } finally {
      setTripsLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const place of places) {
        if (cancelled) return;
        if (resolvedPlaceKeysRef.current.has(place.cluster_key)) continue;
        const name = await getPlaceName(place.lat, place.lon);
        if (cancelled) return;
        resolvedPlaceKeysRef.current.add(place.cluster_key);
        setPlaceNames(prev => ({ ...prev, [place.cluster_key]: name }));
      }
    })();
    return () => { cancelled = true; };
  }, [places]);

  const openCluster = useCallback(async (cluster: PlaceCluster) => {
    hapticMedium();
    setActiveCluster(cluster);
    setPlaceMediaFilter('all');
    const cached = getCachedPlaceItems(cluster.cluster_key) as any;
    // Serve cache when present; refetch if cache is empty but the cluster claims items.
    const cacheUsable = cached && Array.isArray(cached.items)
      && !(cached.items.length === 0 && (cluster.count || 0) > 0);
    if (cacheUsable) {
      setClusterItems(cached.items as PlaceItem[]);
      setClusterLoading(false);
      return;
    }
    setClusterItems([]);
    setClusterLoading(true);
    try {
      const res = await getPlaceItems(cluster.cluster_key, { force: true });
      setClusterItems(Array.isArray(res?.items) ? res.items : []);
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not load this place.') });
    } finally {
      setClusterLoading(false);
    }
  }, [showToast]);

  const closeCluster = useCallback(() => {
    setActiveCluster(null);
    setClusterItems([]);
    setPlaceMediaFilter('all');
  }, []);

  const openTrip = useCallback(async (trip: Trip) => {
    hapticMedium();
    setActiveTrip(trip);
    setTripMediaFilter('all');
    setTripMapFailed(false);
    const cached = getCachedTripMedia(trip.id) as any;
    const cacheUsable = cached && Array.isArray(cached.media)
      && !(cached.media.length === 0 && (trip.media_count || 0) > 0);
    if (cacheUsable) {
      setTripItems(cached.media as PlaceItem[]);
      setTripLoading(false);
      return;
    }
    setTripItems([]);
    setTripLoading(true);
    try {
      const res = await getTripMedia(trip.id, { force: true });
      setTripItems(Array.isArray(res?.media) ? res.media : []);
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not load trip media.') });
    } finally {
      setTripLoading(false);
    }
  }, [showToast]);

  const closeTrip = useCallback(() => {
    setActiveTrip(null);
    setTripItems([]);
    setTripMediaFilter('all');
  }, []);

  const openViewerForCluster = useCallback((index: number) => {
    hapticLight();
    setViewerItems(filteredClusterItems);
    setViewerIndex(index);
  }, [filteredClusterItems]);

  const openViewerForTrip = useCallback((index: number) => {
    hapticLight();
    setViewerItems(filteredTripItems);
    setViewerIndex(index);
  }, [filteredTripItems]);

  const closeViewer = useCallback(() => {
    setViewerIndex(null);
  }, []);

  const viewerIndexRef = useRef(viewerIndex);
  const activeClusterRef = useRef(activeCluster);
  const activeTripRef = useRef(activeTrip);
  const closeViewerRef = useRef(closeViewer);
  const closeClusterRef = useRef(closeCluster);
  const closeTripRef = useRef(closeTrip);

  useEffect(() => {
    viewerIndexRef.current = viewerIndex;
    activeClusterRef.current = activeCluster;
    activeTripRef.current = activeTrip;
    closeViewerRef.current = closeViewer;
    closeClusterRef.current = closeCluster;
    closeTripRef.current = closeTrip;
  }, [viewerIndex, activeCluster, activeTrip, closeViewer, closeCluster, closeTrip]);

  useFocusEffect(
    useCallback(() => {
      const onBackPress = () => {
        if (viewerIndexRef.current !== null) {
          closeViewerRef.current();
          return true;
        }
        if (activeTripRef.current !== null) {
          closeTripRef.current();
          return true;
        }
        if (activeClusterRef.current !== null) {
          closeClusterRef.current();
          return true;
        }
        if (router.canGoBack()) router.back();
        else router.replace('/memories');
        return true;
      };

      const sub = BackHandler.addEventListener('hardwareBackPress', onBackPress);
      return () => sub.remove();
    }, [router])
  );

  const activeViewerItem = viewerIndex != null && viewerItems[viewerIndex] ? viewerItems[viewerIndex] : null;

  const handleSaveViewerItem = async () => {
    if (!activeViewerItem || saving) return;
    setSaving(true);
    try {
      const { status } = await MediaLibrary.requestPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Permission Needed', 'Media library permission is required to save photos and videos.');
        return;
      }
      const tmpUri = buildTempMediaUri('media_save', activeViewerItem.relative_path);
      if (activeViewerItem.source_type === 'shared') {
        await downloadSharedFile(activeViewerItem.source_id, activeViewerItem.relative_path, tmpUri);
      } else {
        await downloadFile(activeViewerItem.relative_path, tmpUri);
      }
      await MediaLibrary.saveToLibraryAsync(tmpUri);
      await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
      hapticSuccess();
      showToast({ type: 'success', message: 'Saved to your gallery' });
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not save file to device.') });
    } finally {
      setSaving(false);
    }
  };

  const handleShareViewerItem = async () => {
    if (!activeViewerItem || sharing) return;
    setSharing(true);
    try {
      const tmpUri = buildTempMediaUri('media_share', activeViewerItem.relative_path);
      if (activeViewerItem.source_type === 'shared') {
        await downloadSharedFile(activeViewerItem.source_id, activeViewerItem.relative_path, tmpUri);
      } else {
        await downloadFile(activeViewerItem.relative_path, tmpUri);
      }
      const canShare = await Sharing.isAvailableAsync();
      if (!canShare) {
        showToast({ type: 'warning', message: 'Sharing is not available on this device.' });
        return;
      }
      await Sharing.shareAsync(tmpUri);
      await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not share this file.') });
    } finally {
      setSharing(false);
    }
  };

  const handleFeedShareSubmit = useCallback(async (targetIds: string[], caption: string) => {
    if (!activeViewerItem || targetIds.length === 0) return;
    const items = [{
      source_type: activeViewerItem.source_type,
      source_key: activeViewerItem.source_id,
      relative_path: activeViewerItem.relative_path,
      size: activeViewerItem.size || 0,
      modified_time: activeViewerItem.capture_time || 0,
    }];
    const postKind = activeTrip ? 'trip' : activeCluster ? 'place' : null;
    const postTitle = activeTrip
      ? activeTrip.title
      : activeCluster
      ? (placeNames[activeCluster.cluster_key] || formatCoordinates(activeCluster.lat, activeCluster.lon))
      : null;
    try {
      await createDeviceShare(targetIds, caption, items, { postKind, postTitle });
      setFeedShareVisible(false);
      hapticSuccess();
      showToast({ type: 'success', message: 'Shared to feed' });
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not share to feed.') });
    }
  }, [activeViewerItem, activeTrip, activeCluster, placeNames, showToast]);

  const handleAlbumShareSubmit = useCallback(async (targetIds: string[], caption: string) => {
    if (targetIds.length === 0) return;
    const sourceItems = activeTrip ? tripItems : activeCluster ? clusterItems : [];
    if (sourceItems.length === 0) return;
    const items = sourceItems.map((it) => ({
      source_type: it.source_type,
      source_key: it.source_id,
      relative_path: it.relative_path,
      size: it.size || 0,
      modified_time: it.capture_time || 0,
    }));
    const postKind = activeTrip ? 'trip' : 'place';
    const postTitle = activeTrip
      ? activeTrip.title
      : (placeNames[activeCluster!.cluster_key] || formatCoordinates(activeCluster!.lat, activeCluster!.lon));
    try {
      await createDeviceShare(targetIds, caption, items, { postKind, postTitle });
      setAlbumShareVisible(false);
      hapticSuccess();
      showToast({
        type: 'success',
        message: `Sent ${items.length} ${items.length === 1 ? 'file' : 'files'} to ${targetIds.length} ${targetIds.length === 1 ? 'device' : 'devices'}.`,
      });
    } catch (err: any) {
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not share to feed.') });
    }
  }, [activeTrip, activeCluster, tripItems, clusterItems, placeNames, showToast]);

  const openInExternalMaps = (lat: number, lon: number) => {
    const url = `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
    Linking.openURL(url).catch(() => {
      showToast({ type: 'error', message: `Could not open maps · ${formatCoordinates(lat, lon)}` });
    });
  };

  const gridGap = Spacing.two;
  const cols = 3;
  const cellSize = (width - Spacing.four * 2 - gridGap * (cols - 1)) / cols;

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />

      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + Spacing.three }]}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/memories'))}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} />
        </TouchableOpacity>
        <View style={styles.headerCenter}>
          <Text style={styles.headerTitle}>{activeTab === 'places' ? 'Places' : 'Trips'}</Text>
          <Text style={styles.headerSubtitle}>
            {loading
              ? 'Loading…'
              : activeTab === 'places'
              ? (places.length > 0 ? `${places.length} places discovered` : 'No geotagged photos or videos yet')
              : (trips.length > 0 ? `${trips.length} auto-generated trip${trips.length !== 1 ? 's' : ''}` : 'No trips generated yet')}
          </Text>
        </View>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => { hapticLight(); onRefresh(); }}
          disabled={loading || refreshing || tripsLoading}
          accessibilityLabel="Refresh places and trips"
        >
          {(refreshing || tripsLoading) ? (
            <ActivityIndicator size="small" color={colors.primary} />
          ) : (
            <AppIcon androidName="refresh" iosName="arrow.clockwise" color={colors.primary} size={20} />
          )}
        </TouchableOpacity>
      </View>

      {/* Tab Switcher */}
      <View style={[styles.tabBarWrap, { backgroundColor: colors.bg }]}>
        <View style={[styles.tabBar, { backgroundColor: colors.surfaceSoft }]}>
          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'places' && [styles.tabBtnActive, { backgroundColor: colors.primary }]]}
            onPress={() => { hapticLight(); setActiveTab('places'); }}
            activeOpacity={0.8}
          >
            <AppIcon
              androidName="place"
              iosName="mappin.and.ellipse"
              color={activeTab === 'places' ? '#fff' : colors.textSecondary}
              size={16}
            />
            <Text style={[styles.tabBtnText, { color: activeTab === 'places' ? '#fff' : colors.textSecondary }]}>
              Places ({places.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'trips' && [styles.tabBtnActive, { backgroundColor: colors.primary }]]}
            onPress={() => { hapticLight(); setActiveTab('trips'); }}
            activeOpacity={0.8}
          >
            <AppIcon
              androidName="flight_takeoff"
              iosName="airplane"
              color={activeTab === 'trips' ? '#fff' : colors.textSecondary}
              size={16}
            />
            <Text style={[styles.tabBtnText, { color: activeTab === 'trips' ? '#fff' : colors.textSecondary }]}>
              Trips ({trips.length})
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : error ? (
        <View style={styles.centered}>
          <AppIcon androidName="cloud_off" iosName="wifi.slash" color={colors.textMuted} size={40} />
          <Text style={styles.emptySubtitle}>{error}</Text>
          <TouchableOpacity
            style={[styles.openMapBtn, { backgroundColor: colors.primary, marginTop: Spacing.four, paddingVertical: Spacing.two + 2, paddingHorizontal: Spacing.five }]}
            onPress={() => { hapticLight(); void load({ force: true }); }}
            accessibilityRole="button"
            accessibilityLabel="Retry loading places and trips"
          >
            <Text style={[styles.openMapBtnText, { color: '#FFFFFF' }]}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : activeTab === 'places' ? (
        // ─── PLACES TAB ───────────────────────────────────────────────────────
        places.length === 0 ? (
          <FlatList
            key="places-empty"
            data={[]}
            renderItem={null}
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />
            }
            contentContainerStyle={styles.centered}
            ListEmptyComponent={
              <>
                <View style={[styles.emptyIconWrap, { backgroundColor: colors.primarySoft }]}>
                  <AppIcon androidName="place" iosName="mappin.and.ellipse" color={colors.primary} size={36} />
                </View>
                <Text style={styles.emptyTitle}>No places yet</Text>
                <Text style={styles.emptySubtitle}>
                  Photos and videos with GPS location data will appear here once they&apos;re backed up and indexed.
                </Text>
              </>
            }
          />
        ) : (
          <FlatList
            key="places-grid-3"
            data={places}
            keyExtractor={(item) => item.cluster_key}
            numColumns={3}
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />
            }
            contentContainerStyle={{ padding: Spacing.four, paddingBottom: insets.bottom + Spacing.six, gap: gridGap }}
            columnWrapperStyle={{ gap: gridGap }}
            renderItem={({ item, index }) => {
              const thumbUrl = serverConfig && item.cover?.relative_path
                ? buildThumbnailUrl(serverConfig, item.cover.relative_path, item.cover.source_type, item.cover.source_id)
                : undefined;

              const resolvedName = placeNames[item.cluster_key];
              const nameLabel = resolvedName === undefined ? 'Locating…' : (resolvedName || 'Unknown location');

              return (
                <AnimatedListItem index={index}>
                  <TouchableOpacity
                    style={[styles.placeTile, { width: cellSize }]}
                    onPress={() => openCluster(item)}
                    activeOpacity={0.85}
                  >
                    <View style={[styles.placeCell, { width: cellSize, height: cellSize }]}>
                      <Image
                        source={{ uri: thumbUrl }}
                        style={styles.placeCellImage}
                        contentFit="cover"
                        transition={0}
                        cachePolicy="memory-disk"
                      />
                      {item.cover?.is_video && (
                        <View style={styles.videoBadge}>
                          <AppIcon androidName="play_arrow" iosName="play.fill" color="#fff" size={14} />
                        </View>
                      )}
                      <View style={styles.placeCellOverlay}>
                        <Text style={styles.placeCellCount}>{item.count}</Text>
                      </View>
                    </View>
                    <View style={styles.placeTileLabel}>
                      <Text style={styles.placeTileName} numberOfLines={1}>{nameLabel}</Text>
                    </View>
                  </TouchableOpacity>
                </AnimatedListItem>
              );
            }}
            showsVerticalScrollIndicator={false}
          />
        )
      ) : (
        // ─── TRIPS TAB ────────────────────────────────────────────────────────
        trips.length === 0 ? (
          <FlatList
            key="trips-list-1"
            data={trips}
            keyExtractor={(item) => `trip_${item.id}`}
            renderItem={null}
            refreshControl={
              <RefreshControl refreshing={tripsLoading} onRefresh={refreshTrips} tintColor={colors.primary} colors={[colors.primary]} />
            }
            contentContainerStyle={styles.centered}
            ListEmptyComponent={
              <>
                <View style={[styles.emptyIconWrap, { backgroundColor: colors.primarySoft }]}>
                  <AppIcon androidName="flight_takeoff" iosName="airplane" color={colors.primary} size={36} />
                </View>
                <Text style={styles.emptyTitle}>No trip albums yet</Text>
                <Text style={styles.emptySubtitle}>
                  Trips are automatically curated when 5+ photos and videos are taken in the same region over a day, weekend, or vacation.
                </Text>
                <TouchableOpacity
                  style={[styles.openMapBtn, { backgroundColor: colors.primarySoft, marginTop: Spacing.four, paddingVertical: Spacing.two + 2, paddingHorizontal: Spacing.five }]}
                  onPress={() => { hapticMedium(); void refreshTrips(); }}
                  disabled={tripsLoading}
                  accessibilityRole="button"
                  accessibilityLabel="Scan and build trip albums"
                >
                  {tripsLoading ? (
                    <ActivityIndicator size="small" color={colors.primary} />
                  ) : (
                    <>
                      <AppIcon androidName="auto_awesome" iosName="sparkles" color={colors.primary} size={15} />
                      <Text style={[styles.openMapBtnText, { color: colors.primary }]}>Build Trip Albums</Text>
                    </>
                  )}
                </TouchableOpacity>
              </>
            }
          />
        ) : (
          <FlatList
            key="trips-list-1"
            data={trips}
            keyExtractor={(item) => `trip_${item.id}`}
            refreshControl={
              <RefreshControl refreshing={tripsLoading} onRefresh={refreshTrips} tintColor={colors.primary} colors={[colors.primary]} />
            }
            contentContainerStyle={{ padding: Spacing.four, paddingBottom: insets.bottom + Spacing.six, gap: Spacing.three }}
            renderItem={({ item, index }) => {
              const coverUrl = serverConfig && item.cover
                ? buildThumbnailUrl(serverConfig, item.cover.relative_path, item.cover.source_type, item.cover.source_id)
                : undefined;

              return (
                <AnimatedListItem index={index}>
                  <TouchableOpacity
                    style={[styles.tripCard, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}
                    onPress={() => openTrip(item)}
                    activeOpacity={0.85}
                  >
                    <View style={styles.tripCardCover}>
                      {coverUrl ? (
                        <Image source={{ uri: coverUrl }} style={styles.tripCoverImage} contentFit="cover" transition={0} cachePolicy="memory-disk" />
                      ) : (
                        <View style={[styles.tripCoverFallback, { backgroundColor: colors.surfaceSoft }]}>
                          <AppIcon androidName="photo" iosName="photo" color={colors.textMuted} size={32} />
                        </View>
                      )}
                      {item.cover?.is_video && (
                        <View style={styles.videoBadge}>
                          <AppIcon androidName="play_arrow" iosName="play.fill" color="#fff" size={12} />
                        </View>
                      )}
                      <View style={styles.tripCountBadge}>
                        <AppIcon androidName="perm_media" iosName="photo.on.rectangle" color="#fff" size={12} />
                        <Text style={styles.tripCountText}>{item.media_count}</Text>
                      </View>
                    </View>
                    <View style={styles.tripCardBody}>
                      <Text style={[styles.tripCardTitle, { color: colors.text }]} numberOfLines={1}>{item.title}</Text>
                      <View style={styles.tripCardMetaRow}>
                        <AppIcon androidName="calendar_today" iosName="calendar" color={colors.primary} size={13} />
                        <Text style={[styles.tripCardDate, { color: colors.textSecondary }]}>
                          {formatTripDateRange(item.start_time, item.end_time)}
                        </Text>
                      </View>
                      <View style={styles.tripCardMetaRow}>
                        <AppIcon androidName="place" iosName="mappin" color={colors.textMuted} size={13} />
                        <Text style={[styles.tripCardCoords, { color: colors.textMuted }]}>
                          {formatCoordinates(item.center_lat, item.center_lon)}
                        </Text>
                      </View>
                      {item.photo_count != null && item.video_count != null && item.photo_count > 0 && item.video_count > 0 ? (
                        <View style={styles.tripCardMetaRow}>
                          <AppIcon androidName="perm_media" iosName="photo.stack" color={colors.primary} size={13} />
                          <Text style={[styles.tripCardCoords, { color: colors.textSecondary }]}>
                            {item.photo_count} photo{item.photo_count !== 1 ? 's' : ''}, {item.video_count} video{item.video_count !== 1 ? 's' : ''}
                          </Text>
                        </View>
                      ) : item.video_count != null && item.video_count > 0 ? (
                        <View style={styles.tripCardMetaRow}>
                          <AppIcon androidName="videocam" iosName="video" color={colors.primary} size={13} />
                          <Text style={[styles.tripCardCoords, { color: colors.textSecondary }]}>
                            {item.video_count} video{item.video_count !== 1 ? 's' : ''}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <View style={styles.tripChevron}>
                      <AppIcon androidName="chevron_right" iosName="chevron.right" color={colors.textMuted} size={20} />
                    </View>
                  </TouchableOpacity>
                </AnimatedListItem>
              );
            }}
            showsVerticalScrollIndicator={false}
          />
        )
      )}

      {/* Place Cluster Detail Modal */}
      <Modal visible={!!activeCluster} animationType="slide" onRequestClose={closeCluster}>
        <View style={[styles.root, { backgroundColor: colors.bg }]}>
          <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />
          <View style={[styles.header, { paddingTop: insets.top + Spacing.three }]}>
            <TouchableOpacity style={styles.backBtn} onPress={closeCluster} accessibilityLabel="Close">
              <AppIcon androidName="close" iosName="xmark" color={colors.text} size={22} />
            </TouchableOpacity>
            <View style={styles.headerCenter}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {activeCluster
                  ? (placeNames[activeCluster.cluster_key] || formatCoordinates(activeCluster.lat, activeCluster.lon) || 'This Place')
                  : 'This Place'}
              </Text>
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                {activeCluster ? `${formatCoordinates(activeCluster.lat, activeCluster.lon)} · ` : ''}
                {clusterLoading
                  ? 'Loading…'
                  : clusterItems.length === 0
                  ? '0 items'
                  : clusterVideoCount > 0 && clusterPhotoCount > 0
                  ? `${clusterPhotoCount} photo${clusterPhotoCount !== 1 ? 's' : ''}, ${clusterVideoCount} video${clusterVideoCount !== 1 ? 's' : ''}`
                  : clusterVideoCount > 0
                  ? `${clusterVideoCount} video${clusterVideoCount !== 1 ? 's' : ''}`
                  : `${clusterPhotoCount} photo${clusterPhotoCount !== 1 ? 's' : ''}`}
              </Text>
            </View>
            <TouchableOpacity
              style={styles.backBtn}
              onPress={() => setAlbumShareVisible(true)}
              disabled={clusterItems.length === 0}
              accessibilityLabel="Share place to feed"
            >
              <AppIcon androidName="post_add" iosName="square.and.arrow.up.on.square" color={colors.text} size={20} />
            </TouchableOpacity>
          </View>

          {/* Place Media Filter Tabs */}
          {clusterItems.length > 0 && !clusterLoading && (
            <View style={[styles.filterBarWrap, { backgroundColor: colors.bg }]}>
              <View style={[styles.filterBar, { backgroundColor: colors.surfaceSoft }]}>
                <TouchableOpacity
                  style={[styles.filterBtn, placeMediaFilter === 'all' && [styles.filterBtnActive, { backgroundColor: colors.primary }]]}
                  onPress={() => { hapticLight(); setPlaceMediaFilter('all'); }}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.filterBtnText, { color: placeMediaFilter === 'all' ? '#fff' : colors.textSecondary }]}>
                    All ({clusterItems.length})
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.filterBtn, placeMediaFilter === 'photos' && [styles.filterBtnActive, { backgroundColor: colors.primary }]]}
                  onPress={() => { hapticLight(); setPlaceMediaFilter('photos'); }}
                  activeOpacity={0.8}
                >
                  <AppIcon androidName="photo" iosName="photo" color={placeMediaFilter === 'photos' ? '#fff' : colors.textSecondary} size={13} />
                  <Text style={[styles.filterBtnText, { color: placeMediaFilter === 'photos' ? '#fff' : colors.textSecondary }]}>
                    Photos ({clusterPhotoCount})
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.filterBtn, placeMediaFilter === 'videos' && [styles.filterBtnActive, { backgroundColor: colors.primary }]]}
                  onPress={() => { hapticLight(); setPlaceMediaFilter('videos'); }}
                  activeOpacity={0.8}
                >
                  <AppIcon androidName="videocam" iosName="video" color={placeMediaFilter === 'videos' ? '#fff' : colors.textSecondary} size={13} />
                  <Text style={[styles.filterBtnText, { color: placeMediaFilter === 'videos' ? '#fff' : colors.textSecondary }]}>
                    Videos ({clusterVideoCount})
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {clusterLoading ? (
            <View style={styles.centered}>
              <ActivityIndicator size="large" color={colors.primary} />
            </View>
          ) : (
            <FlatList
              data={filteredClusterItems}
              keyExtractor={(item, idx) => `cluster_${item.source_type}:${item.source_id}:${item.relative_path}:${idx}`}
              numColumns={3}
              contentContainerStyle={{ padding: Spacing.four, paddingBottom: insets.bottom + Spacing.six, gap: gridGap }}
              columnWrapperStyle={{ gap: gridGap }}
              ListEmptyComponent={
                <View style={styles.centeredEmptyModal}>
                  <AppIcon androidName="perm_media" iosName="photo.on.rectangle" color={colors.textMuted} size={32} />
                  <Text style={[styles.emptySubtitle, { marginTop: Spacing.two }]}>
                    {placeMediaFilter === 'videos' ? 'No videos found in this place.' : 'No photos found in this place.'}
                  </Text>
                </View>
              }
              renderItem={({ item, index }) => {
                const itemThumbUrl = serverConfig
                  ? buildThumbnailUrl(serverConfig, item.relative_path, item.source_type, item.source_id)
                  : undefined;

                return (
                  <AnimatedListItem index={index}>
                    <TouchableOpacity
                      style={[styles.placeCell, { width: cellSize, height: cellSize }]}
                      onPress={() => openViewerForCluster(index)}
                      activeOpacity={0.85}
                    >
                      <Image
                        source={{ uri: itemThumbUrl }}
                        style={styles.placeCellImage}
                        contentFit="cover"
                        transition={0}
                        cachePolicy="memory-disk"
                      />
                      {item.is_video && (
                        <View style={styles.videoBadge}>
                          <AppIcon androidName="play_arrow" iosName="play.fill" color="#fff" size={14} />
                        </View>
                      )}
                    </TouchableOpacity>
                  </AnimatedListItem>
                );
              }}
              showsVerticalScrollIndicator={false}
            />
          )}
        </View>
      </Modal>

      {/* Trip Detail Modal with Map Card & Media Grid */}
      <Modal visible={!!activeTrip} animationType="slide" onRequestClose={closeTrip}>
        <View style={[styles.root, { backgroundColor: colors.bg }]}>
          <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />
          <View style={[styles.header, { paddingTop: insets.top + Spacing.three }]}>
            <TouchableOpacity style={styles.backBtn} onPress={closeTrip} accessibilityLabel="Close">
              <AppIcon androidName="close" iosName="xmark" color={colors.text} size={22} />
            </TouchableOpacity>
            <View style={styles.headerCenter}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {activeTrip?.title || 'Trip Details'}
              </Text>
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                {activeTrip ? `${formatTripDateRange(activeTrip.start_time, activeTrip.end_time)} · ` : ''}
                {tripLoading
                  ? 'Loading…'
                  : tripItems.length === 0
                  ? '0 items'
                  : tripVideoCount > 0 && tripPhotoCount > 0
                  ? `${tripPhotoCount} photo${tripPhotoCount !== 1 ? 's' : ''}, ${tripVideoCount} video${tripVideoCount !== 1 ? 's' : ''}`
                  : tripVideoCount > 0
                  ? `${tripVideoCount} video${tripVideoCount !== 1 ? 's' : ''}`
                  : `${tripPhotoCount} photo${tripPhotoCount !== 1 ? 's' : ''}`}
              </Text>
            </View>
            <TouchableOpacity
              style={styles.backBtn}
              onPress={() => setAlbumShareVisible(true)}
              disabled={tripItems.length === 0}
              accessibilityLabel="Share trip to feed"
            >
              <AppIcon androidName="post_add" iosName="square.and.arrow.up.on.square" color={colors.text} size={20} />
            </TouchableOpacity>
          </View>

          {/* Trip Media Filter Tabs */}
          {tripItems.length > 0 && !tripLoading && (
            <View style={[styles.filterBarWrap, { backgroundColor: colors.bg }]}>
              <View style={[styles.filterBar, { backgroundColor: colors.surfaceSoft }]}>
                <TouchableOpacity
                  style={[styles.filterBtn, tripMediaFilter === 'all' && [styles.filterBtnActive, { backgroundColor: colors.primary }]]}
                  onPress={() => { hapticLight(); setTripMediaFilter('all'); }}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.filterBtnText, { color: tripMediaFilter === 'all' ? '#fff' : colors.textSecondary }]}>
                    All ({tripItems.length})
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.filterBtn, tripMediaFilter === 'photos' && [styles.filterBtnActive, { backgroundColor: colors.primary }]]}
                  onPress={() => { hapticLight(); setTripMediaFilter('photos'); }}
                  activeOpacity={0.8}
                >
                  <AppIcon androidName="photo" iosName="photo" color={tripMediaFilter === 'photos' ? '#fff' : colors.textSecondary} size={13} />
                  <Text style={[styles.filterBtnText, { color: tripMediaFilter === 'photos' ? '#fff' : colors.textSecondary }]}>
                    Photos ({tripPhotoCount})
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.filterBtn, tripMediaFilter === 'videos' && [styles.filterBtnActive, { backgroundColor: colors.primary }]]}
                  onPress={() => { hapticLight(); setTripMediaFilter('videos'); }}
                  activeOpacity={0.8}
                >
                  <AppIcon androidName="videocam" iosName="video" color={tripMediaFilter === 'videos' ? '#fff' : colors.textSecondary} size={13} />
                  <Text style={[styles.filterBtnText, { color: tripMediaFilter === 'videos' ? '#fff' : colors.textSecondary }]}>
                    Videos ({tripVideoCount})
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {tripLoading ? (
            <View style={styles.centered}>
              <ActivityIndicator size="large" color={colors.primary} />
            </View>
          ) : (
            <FlatList
              data={filteredTripItems}
              keyExtractor={(item, idx) => `trip_media_${item.id || idx}_${item.relative_path}`}
              numColumns={3}
              contentContainerStyle={{ padding: Spacing.four, paddingBottom: insets.bottom + Spacing.six, gap: gridGap }}
              columnWrapperStyle={{ gap: gridGap }}
              ListEmptyComponent={
                <View style={styles.centeredEmptyModal}>
                  <AppIcon androidName="perm_media" iosName="photo.on.rectangle" color={colors.textMuted} size={32} />
                  <Text style={[styles.emptySubtitle, { marginTop: Spacing.two }]}>
                    {tripMediaFilter === 'videos' ? 'No videos found in this trip.' : 'No photos found in this trip.'}
                  </Text>
                </View>
              }
              ListHeaderComponent={
                activeTrip ? (
                  <View style={[styles.tripMapCard, { backgroundColor: colors.surface, borderColor: colors.surfaceBorder }]}>
                    <View style={styles.tripMapHeader}>
                      <View style={styles.tripMapHeaderInfo}>
                        <Text style={[styles.tripMapTitle, { color: colors.text }]}>{activeTrip.title}</Text>
                        <Text style={[styles.tripMapCoords, { color: colors.textSecondary }]}>
                          {formatCoordinates(activeTrip.center_lat, activeTrip.center_lon)}
                        </Text>
                      </View>
                      <TouchableOpacity
                        style={[styles.openMapBtn, { backgroundColor: colors.primarySoft }]}
                        onPress={() => openInExternalMaps(activeTrip.center_lat, activeTrip.center_lon)}
                        activeOpacity={0.8}
                      >
                        <AppIcon androidName="map" iosName="map" color={colors.primary} size={15} />
                        <Text style={[styles.openMapBtnText, { color: colors.primary }]}>Open Map</Text>
                      </TouchableOpacity>
                    </View>
                    <TouchableOpacity
                      style={[styles.tripMapVisualWrap, { backgroundColor: colors.surfaceSoft }]}
                      onPress={() => openInExternalMaps(activeTrip.center_lat, activeTrip.center_lon)}
                      activeOpacity={0.9}
                      accessibilityRole="button"
                      accessibilityLabel={`Open ${activeTrip.title} in Maps`}
                    >
                      {!tripMapFailed ? (
                        <Image
                          source={{
                            uri: `https://staticmap.openstreetmap.de/staticmap.php?center=${activeTrip.center_lat},${activeTrip.center_lon}&zoom=11&size=600x260&markers=${activeTrip.center_lat},${activeTrip.center_lon},ol-marker`,
                          }}
                          style={styles.tripMapImage}
                          contentFit="cover"
                          transition={200}
                          onError={() => setTripMapFailed(true)}
                        />
                      ) : (
                        <View style={styles.tripMapFallback}>
                          <View style={[styles.tripMapFallbackIcon, { backgroundColor: colors.primarySoft }]}>
                            <AppIcon androidName="map" iosName="map.fill" color={colors.primary} size={26} />
                          </View>
                          <Text style={[styles.tripMapFallbackTitle, { color: colors.text }]}>
                            Tap to view in Maps
                          </Text>
                          <Text style={[styles.tripMapFallbackSub, { color: colors.textMuted }]}>
                            Map preview unavailable offline
                          </Text>
                        </View>
                      )}
                      {!tripMapFailed && (
                        <View style={styles.mapPinOverlay}>
                          <AppIcon androidName="place" iosName="mappin.circle.fill" color={colors.error} size={28} />
                        </View>
                      )}
                    </TouchableOpacity>
                  </View>
                ) : null
              }
              renderItem={({ item, index }) => {
                const itemThumbUrl = serverConfig
                  ? buildThumbnailUrl(serverConfig, item.relative_path, item.source_type, item.source_id)
                  : undefined;

                return (
                  <AnimatedListItem index={index}>
                    <TouchableOpacity
                      style={[styles.placeCell, { width: cellSize, height: cellSize }]}
                      onPress={() => openViewerForTrip(index)}
                      activeOpacity={0.85}
                    >
                      <Image
                        source={{ uri: itemThumbUrl }}
                        style={styles.placeCellImage}
                        contentFit="cover"
                        transition={0}
                        cachePolicy="memory-disk"
                      />
                      {item.is_video && (
                        <View style={styles.videoBadge}>
                          <AppIcon androidName="play_arrow" iosName="play.fill" color="#fff" size={14} />
                        </View>
                      )}
                    </TouchableOpacity>
                  </AnimatedListItem>
                );
              }}
              showsVerticalScrollIndicator={false}
            />
          )}
        </View>
      </Modal>

      {/* Full-Screen Zero-Blink Gesture Lightbox (no nav arrows, dynamic pinch/double-tap zoom) */}
      {viewerIndex !== null && (() => {
        const lbItems: LightboxMediaItem[] = viewerItems.map((item, idx) => {
          const mediaUrl = serverConfig
            ? (item.is_video
              ? buildVideoPreviewUrl(serverConfig, item.relative_path, item.source_type, item.source_id)
              : buildPreviewUrl(serverConfig, item.relative_path, item.source_type, item.source_id))
            : '';
          const thumbUri = serverConfig
            ? buildThumbnailUrl(serverConfig, item.relative_path, item.source_type, item.source_id)
            : '';
          return {
            key: `${item.source_type}:${item.source_id}:${item.relative_path}:${idx}`,
            uri: mediaUrl,
            thumbUri,
            title: item.source_label || (item.is_video ? 'Video' : 'Photo'),
            subtitle: item.capture_time ? formatCaptureDateTime(item.capture_time) : (item.is_video ? 'VIDEO' : 'PHOTO'),
            isVideo: item.is_video,
            raw: item,
          };
        });
        return (
          <MediaLightbox
            visible
            items={lbItems}
            initialIndex={viewerIndex}
            onClose={closeViewer}
            onIndexChange={(idx) => setViewerIndex(idx)}
            onShare={() => setFeedShareVisible(true)}
            onDownload={() => { void handleSaveViewerItem(); }}
            renderHeaderExtra={() => (
              <TouchableOpacity
                onPress={() => { void handleShareViewerItem(); }}
                disabled={sharing}
                style={styles.viewerActionBtn}
                accessibilityRole="button"
                accessibilityLabel="Share externally"
              >
                {sharing ? <ActivityIndicator size="small" color="#fff" /> : <AppIcon androidName="ios_share" iosName="square.and.arrow.up" color="#fff" size={18} />}
              </TouchableOpacity>
            )}
            renderCustomMedia={(item, isActive) => (
              item.isVideo && isActive ? (
                <PlacesVideoPlayer uri={item.uri} />
              ) : (
                <View style={fallbackStyles.wrap}>
                  <AppIcon androidName="videocam" iosName="video" color="#fff" size={40} />
                </View>
              )
            )}
          />
        );
      })()}

      <ShareModal
        visible={feedShareVisible}
        count={1}
        colors={colors}
        excludeDeviceIds={serverConfig?.deviceId ? [serverConfig.deviceId] : []}
        onClose={() => setFeedShareVisible(false)}
        onSubmit={handleFeedShareSubmit}
      />

      <ShareModal
        visible={albumShareVisible}
        count={activeTrip ? tripItems.length : clusterItems.length}
        colors={colors}
        excludeDeviceIds={serverConfig?.deviceId ? [serverConfig.deviceId] : []}
        onClose={() => setAlbumShareVisible(false)}
        onSubmit={handleAlbumShareSubmit}
      />
    </View>
  );
}

function PlacesVideoPlayer({ uri }: { uri: string }) {
  if (!expoVideoModule || !uri) {
    return (
      <View style={fallbackStyles.wrap}>
        <AppIcon androidName="videocam" iosName="video" color="#fff" size={40} />
      </View>
    );
  }
  return <NativePlacesVideoPlayer uri={uri} videoModule={expoVideoModule} />;
}

function NativePlacesVideoPlayer({ uri, videoModule }: { uri: string; videoModule: ExpoVideoModule }) {
  const source = useMemo<VideoSource>(() => ({ uri, useCaching: true, contentType: 'progressive' }), [uri]);
  const player = videoModule.useVideoPlayer(source, p => {
    p.loop = true;
    safeCall(() => p.play());
  });
  useEffect(() => () => safeCall(() => player.pause()), [player]);
  return <videoModule.VideoView style={fallbackStyles.videoFull} player={player} nativeControls contentFit="contain" surfaceType="textureView" />;
}

const fallbackStyles = StyleSheet.create({
  wrap: { flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center', backgroundColor: '#111' },
  videoFull: { width: '100%', height: '100%' },
});

const createStyles = (colors: AppColors) => StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: Spacing.four, paddingBottom: Spacing.two,
    backgroundColor: colors.bg,
    gap: Spacing.two,
  },
  backBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  headerCenter: { flex: 1, alignItems: 'center' },
  headerTitle: { fontSize: TextScale.lg, fontWeight: '800', color: colors.text },
  headerSubtitle: { fontSize: TextScale.xs, color: colors.textSecondary, fontWeight: '600', marginTop: 2, textAlign: 'center' },
  tabBarWrap: {
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.surfaceBorder,
  },
  tabBar: {
    flexDirection: 'row',
    borderRadius: Radius.full,
    padding: 3,
  },
  tabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 7,
    borderRadius: Radius.full,
    gap: 6,
  },
  tabBtnActive: {
    elevation: 2,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
  tabBtnText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.six },
  emptyIconWrap: { width: 72, height: 72, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.four },
  emptyTitle: { fontSize: TextScale.lg, fontWeight: '800', color: colors.text, marginBottom: Spacing.two },
  emptySubtitle: { fontSize: TextScale.sm, color: colors.textSecondary, fontWeight: '500', textAlign: 'center', lineHeight: 22, maxWidth: 280 },
  placeTile: {},
  placeCell: { borderRadius: Radius.md, overflow: 'hidden', backgroundColor: colors.surfaceSoft },
  placeCellImage: { width: '100%', height: '100%' },
  placeCellOverlay: { position: 'absolute', bottom: 4, right: 4, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: Radius.full },
  placeCellCount: { color: '#fff', fontSize: TextScale.xs, fontWeight: '800' },
  placeTileLabel: { paddingTop: 4, paddingHorizontal: 2 },
  placeTileName: { fontSize: TextScale.xs, fontWeight: '700', color: colors.text },
  videoBadge: { position: 'absolute', top: 4, right: 4, backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: Radius.full, width: 22, height: 22, alignItems: 'center', justifyContent: 'center' },
  
  // Trips Card Styles
  tripCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: Radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
    padding: Spacing.two + 2,
    gap: Spacing.three,
  },
  tripCardCover: {
    width: 80,
    height: 80,
    borderRadius: Radius.md,
    overflow: 'hidden',
    position: 'relative',
  },
  tripCoverImage: {
    width: '100%',
    height: '100%',
  },
  tripCoverFallback: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tripCountBadge: {
    position: 'absolute',
    bottom: 4,
    right: 4,
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderRadius: Radius.full,
    paddingHorizontal: 6,
    paddingVertical: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  tripCountText: {
    color: '#fff',
    fontSize: TextScale.xs - 2,
    fontWeight: '800',
  },
  tripCardBody: {
    flex: 1,
    gap: 3,
  },
  tripCardTitle: {
    fontSize: TextScale.base,
    fontWeight: '800',
  },
  tripCardMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  tripCardDate: {
    fontSize: TextScale.xs,
    fontWeight: '600',
  },
  tripCardCoords: {
    fontSize: TextScale.xs - 1,
  },
  tripChevron: {
    paddingRight: Spacing.one,
  },

  // Trip Map Card in Detail Modal
  tripMapCard: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
    marginBottom: Spacing.three,
  },
  tripMapHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: Spacing.three,
  },
  tripMapHeaderInfo: {
    flex: 1,
    gap: 2,
  },
  tripMapTitle: {
    fontSize: TextScale.sm,
    fontWeight: '800',
  },
  tripMapCoords: {
    fontSize: TextScale.xs,
    fontWeight: '500',
  },
  openMapBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.full,
  },
  openMapBtnText: {
    fontSize: TextScale.xs,
    fontWeight: '700',
  },
  tripMapVisualWrap: {
    width: '100%',
    height: 140,
    backgroundColor: '#E2E8F0',
    position: 'relative',
  },
  tripMapImage: {
    width: '100%',
    height: '100%',
  },
  tripMapFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  tripMapFallbackIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  tripMapFallbackTitle: {
    fontSize: TextScale.sm,
    fontWeight: '700',
  },
  tripMapFallbackSub: {
    fontSize: TextScale.xs,
    fontWeight: '500',
  },
  mapPinOverlay: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    marginTop: -14,
    marginLeft: -14,
  },

  // Filter bar in Modals
  filterBarWrap: {
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
    backgroundColor: colors.bg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.surfaceBorder,
  },
  filterBar: {
    flexDirection: 'row',
    borderRadius: Radius.full,
    padding: 3,
  },
  filterBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    borderRadius: Radius.full,
    gap: 5,
  },
  filterBtnActive: {
    elevation: 2,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
  filterBtnText: {
    fontSize: TextScale.xs - 1,
    fontWeight: '700',
  },
  centeredEmptyModal: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: Spacing.eight,
    paddingHorizontal: Spacing.six,
  },

  // Viewer Styles
  viewerOverlay: { flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' },
  viewerTopBar: {
    position: 'absolute', left: Spacing.four, right: Spacing.four, zIndex: 20,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
  },
  viewerHeaderInfo: { flexDirection: 'column' },
  viewerBadgeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  viewerIndexText: { color: '#fff', fontSize: TextScale.sm, fontWeight: '700' },
  viewerTypeTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  viewerTypeTagText: {
    color: '#fff',
    fontSize: TextScale.xs - 3,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  viewerSubText: { color: 'rgba(255,255,255,0.7)', fontSize: TextScale.xs, fontWeight: '500', marginTop: 2 },
  viewerCloseBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.4)', borderRadius: 20 },
  viewerImage: { width: '100%', height: '100%' },
  navChevronBtn: {
    position: 'absolute', top: '50%', marginTop: -24, width: 48, height: 48, borderRadius: 24,
    backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', zIndex: 15,
  },
  navChevronLeft: { left: Spacing.three },
  navChevronRight: { right: Spacing.three },
  viewerActions: { position: 'absolute', flexDirection: 'row', gap: Spacing.four, alignSelf: 'center', zIndex: 20 },
  viewerActionBtn: {
    width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.2)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)',
  },
});