import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ViewShot, { captureRef } from 'react-native-view-shot';
import Svg, { Circle } from 'react-native-svg';
import * as Sharing from 'expo-sharing';

import { AppColors, Spacing, Radius, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { useToast } from '@/components/ui';
import { StatCard } from '@/components/StatCard';
import { useAppTheme } from '@/hooks/use-app-theme';
import { sanitizeErrorMessage } from '@/utils/errorUtils';
import { hapticLight, hapticSuccess } from '@/utils/haptics';
import { getYearWrapped } from '../../downloader';
import { setUIPriorityMode } from '../../backgroundTask';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

interface WrappedStats {
  year: number;
  total: number;
  photos: number;
  videos: number;
  total_size: number;
  busiest_month: number | null;
  busiest_month_count: number;
  month_counts: Record<string, number>;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export default function WrappedScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const { showToast } = useToast();
  const { width: windowWidth } = useWindowDimensions();
  const styles = useMemo(() => createStyles(colors, insets), [colors, insets]);

  const currentYear = new Date().getFullYear();
  const MIN_WRAPPED_YEAR = 2000;
  const [year, setYear] = useState(currentYear);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<WrappedStats | null>(null);
  const [sharing, setSharing] = useState(false);
  const [activeSlide, setActiveSlide] = useState(0);
  const [selectedMonthIdx, setSelectedMonthIdx] = useState<number | null>(null);

  const shotRef = useRef<React.ElementRef<typeof ViewShot>>(null);
  const pagerRef = useRef<FlatList<{ key: string }>>(null);
  const fetchGenRef = useRef(0);

  useEffect(() => {
    setUIPriorityMode(true);
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (router.canGoBack()) router.back();
      else router.replace('/memories');
      return true;
    });
    return () => {
      sub.remove();
      setUIPriorityMode(false);
    };
  }, [router]);


  const fetchWrapped = useCallback(async (targetYear: number) => {
    const gen = ++fetchGenRef.current;
    setLoading(true);
    setError(null);
    setActiveSlide(0);
    setSelectedMonthIdx(null);
    pagerRef.current?.scrollToOffset({ offset: 0, animated: false });
    try {
      const res = await getYearWrapped(targetYear);
      if (gen !== fetchGenRef.current) return;
      setStats(res);
    } catch (err: any) {
      if (gen !== fetchGenRef.current) return;
      setError(sanitizeErrorMessage(err, 'Could not load your year in review.'));
    } finally {
      if (gen === fetchGenRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    // Year picker / first load.
     
    fetchWrapped(year);
  }, [year, fetchWrapped]);

  const photoPct = stats && stats.total > 0 ? Math.round((stats.photos / stats.total) * 100) : 0;
  const videoPct = stats && stats.total > 0 ? 100 - photoPct : 0;

  const handleShare = async () => {
    if (!stats || sharing) return;
    if (!shotRef.current) {
      showToast({ type: 'warning', message: 'Poster is still preparing. Please try again in a moment.' });
      return;
    }
    setSharing(true);
    try {
      const uri = await captureRef(shotRef, { format: 'png', quality: 1 });
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: `My ${year} Wrapped` });
      } else {
        showToast({ type: 'warning', message: 'Sharing is not available on this device.' });
      }
    } catch (err: any) {
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not export the wrapped card.') });
    } finally {
      setSharing(false);
    }
  };

  const renderPosterCard = () => {
    if (!stats) return null;
    return (
      <LinearGradient
        collapsable={false}
        colors={[colors.primary, colors.accentPurple, colors.accentPink]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.posterCard}
      >
        <Text style={styles.posterKicker}>PHONE BACKUP WRAPPED</Text>
        <Text style={styles.posterYear}>{year}</Text>
        <Text style={styles.heroTotal}>{(stats.total ?? 0).toLocaleString()}</Text>
        <Text style={styles.heroTotalLabel}>memories captured</Text>

        <View style={styles.posterStatsRow}>
          <View style={styles.posterStatBox}>
            <Text style={styles.posterStatVal}>{(stats.photos ?? 0).toLocaleString()}</Text>
            <Text style={styles.posterStatLbl}>Photos</Text>
          </View>
          <View style={styles.posterStatBox}>
            <Text style={styles.posterStatVal}>{(stats.videos ?? 0).toLocaleString()}</Text>
            <Text style={styles.posterStatLbl}>Videos</Text>
          </View>
          <View style={styles.posterStatBox}>
            <Text style={styles.posterStatVal}>{formatBytes(stats.total_size ?? 0)}</Text>
            <Text style={styles.posterStatLbl}>Saved</Text>
          </View>
        </View>

        {stats.busiest_month ? (
          <View style={styles.heroGlassPill}>
            <Text style={styles.heroGlassPillText}>
              Busiest month: {MONTH_NAMES[stats.busiest_month - 1]} ({(stats.busiest_month_count ?? 0).toLocaleString()})
            </Text>
          </View>
        ) : null}
      </LinearGradient>
    );
  };

  return (
    <View style={styles.root}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />

      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/memories'))}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <AppIcon androidName="arrow_back" iosName="chevron.left" color={colors.text} size={22} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Year Wrapped</Text>
        <TouchableOpacity
          style={styles.shareBtn}
          onPress={handleShare}
          disabled={sharing || loading || !stats || stats.total === 0}
          accessibilityRole="button"
          accessibilityLabel={`Share ${year} wrapped card`}
        >
          {sharing ? (
            <ActivityIndicator size="small" color={colors.primary} />
          ) : (
            <AppIcon androidName="share" iosName="square.and.arrow.up" color={colors.primary} size={20} />
          )}
        </TouchableOpacity>
      </View>

      <View style={styles.yearPickerRow}>
        <TouchableOpacity
          style={styles.yearArrowBtn}
          onPress={() => setYear(y => Math.max(MIN_WRAPPED_YEAR, y - 1))}
          disabled={loading || year <= MIN_WRAPPED_YEAR}
          accessibilityRole="button"
          accessibilityLabel="Previous year"
        >
          <AppIcon
            androidName="chevron_left"
            iosName="chevron.left"
            color={year <= MIN_WRAPPED_YEAR ? colors.textMuted : colors.text}
            size={18}
          />
        </TouchableOpacity>
        <Text style={styles.yearLabel}>{year}</Text>
        <TouchableOpacity
          style={styles.yearArrowBtn}
          onPress={() => setYear(y => Math.min(currentYear, y + 1))}
          disabled={loading || year >= currentYear}
          accessibilityRole="button"
          accessibilityLabel="Next year"
        >
          <AppIcon
            androidName="chevron_right"
            iosName="chevron.right"
            color={year >= currentYear ? colors.textMuted : colors.text}
            size={18}
          />
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={styles.loadingText}>Crunching your {year}…</Text>
        </View>
      ) : error ? (
        <View style={styles.centered}>
          <AppIcon androidName="cloud_off" iosName="wifi.slash" color={colors.error} size={48} />
          <Text style={styles.errorText}>Server Unreachable</Text>
          <Text style={styles.errorSubtext}>{error}</Text>
          <TouchableOpacity
            style={styles.retryBtn}
            onPress={() => fetchWrapped(year)}
            accessibilityRole="button"
            accessibilityLabel={`Retry loading ${year} wrapped`}
          >
            <Text style={styles.retryBtnText}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : !stats || stats.total === 0 ? (
        <View style={styles.centered}>
          <View style={styles.emptyIconBg}>
            <AppIcon androidName="insights" iosName="chart.bar.fill" color={colors.primary} size={40} />
          </View>
          <Text style={styles.emptyTitle}>Nothing Backed Up in {year}</Text>
          <Text style={styles.emptySubtitle}>Once you back up photos or videos from {year}, your wrapped card will show up here.</Text>
        </View>
      ) : (
        <View style={{ flex: 1 }}>
          {/* Slide Progress Indicators */}
          <View style={styles.slideDotsRow}>
            {['Overview', 'Mix', 'Months', 'Poster'].map((label, idx) => {
              const active = activeSlide === idx;
              return (
                <TouchableOpacity
                  key={label}
                  style={styles.slideDotTap}
                  onPress={() => {
                    hapticLight();
                    setActiveSlide(idx);
                    pagerRef.current?.scrollToIndex({ index: idx, animated: true });
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`${label} slide`}
                >
                  <View
                    style={[
                      styles.slideDotTrack,
                      { backgroundColor: active ? colors.primary : colors.surfaceBorder },
                    ]}
                  />
                </TouchableOpacity>
              );
            })}
          </View>

          <FlatList
            ref={pagerRef}
            data={[{ key: 'hero' }, { key: 'mix' }, { key: 'months' }, { key: 'poster' }]}
            keyExtractor={(s) => s.key}
            horizontal
            pagingEnabled
            directionalLockEnabled
            showsHorizontalScrollIndicator={false}
            getItemLayout={(_, index) => ({ length: windowWidth, offset: windowWidth * index, index })}
            onMomentumScrollEnd={(e) => {
              const idx = Math.round(e.nativeEvent.contentOffset.x / Math.max(1, windowWidth));
              if (idx !== activeSlide) {
                hapticLight();
                setActiveSlide(idx);
              }
            }}
            renderItem={({ item: slide }) => {
              const donutSize = 168;
              const strokeW = 20;
              const r = (donutSize - strokeW) / 2;
              const c = 2 * Math.PI * r;
              const photoArc = (photoPct / 100) * c;
              const videoArc = (videoPct / 100) * c;

              return (
                <View style={{ width: windowWidth, flex: 1 }}>
                  <ScrollView
                    showsVerticalScrollIndicator={false}
                    contentContainerStyle={[
                      styles.scrollContent,
                      { paddingBottom: Math.max(insets.bottom, Spacing.five) + Spacing.six },
                    ]}
                  >
                    {slide.key === 'hero' && (
                      <LinearGradient
                        colors={[colors.primary, colors.accentPurple]}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 1 }}
                        style={styles.heroSlideCard}
                      >
                        <Text style={styles.posterKicker}>YEAR IN MEMORIES</Text>
                        <Text style={styles.posterYear}>{year}</Text>
                        <Text style={styles.heroTotal}>{stats.total.toLocaleString()}</Text>
                        <Text style={styles.heroTotalLabel}>photos &amp; videos saved</Text>
                        <View style={styles.heroPillRow}>
                          <View style={styles.heroGlassPill}>
                            <AppIcon androidName="sd_storage" iosName="externaldrive.fill" color={colors.white} size={14} />
                            <Text style={styles.heroGlassPillText}>{formatBytes(stats.total_size)}</Text>
                          </View>
                          {stats.busiest_month ? (
                            <View style={styles.heroGlassPill}>
                              <AppIcon androidName="calendar_month" iosName="calendar" color={colors.white} size={14} />
                              <Text style={styles.heroGlassPillText}>Peak: {MONTH_NAMES[stats.busiest_month - 1]}</Text>
                            </View>
                          ) : null}
                        </View>
                        <Text style={styles.swipeHint}>Swipe to explore your year →</Text>
                      </LinearGradient>
                    )}

                    {slide.key === 'mix' && (
                      <View style={styles.card}>
                        <Text style={styles.slideHeading}>Photos vs Videos</Text>
                        <Text style={styles.cardTagline}>How you captured {year}</Text>
                        <View style={styles.donutWrap} accessible accessibilityLabel={`${photoPct}% photos, ${videoPct}% videos`}>
                          <Svg width={donutSize} height={donutSize}>
                            <Circle cx={donutSize / 2} cy={donutSize / 2} r={r} stroke={colors.surfaceSoft} strokeWidth={strokeW} fill="none" />
                            {videoPct > 0 && (
                              <Circle
                                cx={donutSize / 2}
                                cy={donutSize / 2}
                                r={r}
                                stroke={colors.success}
                                strokeWidth={strokeW}
                                fill="none"
                                strokeDasharray={`${videoArc} ${c}`}
                                strokeDashoffset={-photoArc}
                                rotation={-90}
                                origin={`${donutSize / 2}, ${donutSize / 2}`}
                              />
                            )}
                            {photoPct > 0 && (
                              <Circle
                                cx={donutSize / 2}
                                cy={donutSize / 2}
                                r={r}
                                stroke={colors.primary}
                                strokeWidth={strokeW}
                                fill="none"
                                strokeDasharray={`${photoArc} ${c}`}
                                rotation={-90}
                                origin={`${donutSize / 2}, ${donutSize / 2}`}
                              />
                            )}
                          </Svg>
                          <View style={styles.donutCenter}>
                            <Text style={styles.donutValue}>{stats.total.toLocaleString()}</Text>
                            <Text style={styles.donutLabel}>total</Text>
                          </View>
                        </View>
                        <View style={styles.ratioLegendRow}>
                          <View style={styles.legendItem}>
                            <View style={[styles.legendDot, { backgroundColor: colors.primary }]} />
                            <Text style={styles.legendText}>{photoPct}% Photos</Text>
                          </View>
                          <View style={styles.legendItem}>
                            <View style={[styles.legendDot, { backgroundColor: colors.success }]} />
                            <Text style={styles.legendText}>{videoPct}% Videos</Text>
                          </View>
                        </View>
                        <View style={styles.statsGrid}>
                          <StatCard icon="photo_camera" iosIcon="camera.fill" label="Photos" value={(stats.photos ?? 0).toLocaleString()} />
                          <StatCard icon="videocam" iosIcon="video.fill" label="Videos" value={(stats.videos ?? 0).toLocaleString()} />
                        </View>
                      </View>
                    )}

                    {slide.key === 'months' && (
                      <View style={styles.card}>
                        <Text style={styles.slideHeading}>
                          {stats.busiest_month ? MONTH_NAMES[stats.busiest_month - 1] : 'All Months'}
                        </Text>
                        <Text style={styles.cardTagline}>
                          {(stats.busiest_month_count ?? 0) > 0
                            ? `Your busiest month with ${(stats.busiest_month_count ?? 0).toLocaleString()} memories`
                            : 'Memories captured across the year'}
                        </Text>
                        <View style={[styles.monthChart, { marginTop: Spacing.five }]}>
                          {selectedMonthIdx !== null ? (
                            <Text style={[styles.monthBarCount, { color: colors.primary, textAlign: 'center', marginBottom: Spacing.two }]}>
                              {MONTH_NAMES[selectedMonthIdx]}: {(Number(stats.month_counts?.[String(selectedMonthIdx + 1)] ?? stats.month_counts?.[selectedMonthIdx + 1] ?? 0) || 0).toLocaleString()} memories
                            </Text>
                          ) : null}
                          <View style={[styles.monthBarsRow, { height: 150 }]}>
                            {MONTH_NAMES.map((name, idx) => {
                              const raw = stats.month_counts?.[String(idx + 1)] ?? stats.month_counts?.[idx + 1] ?? 0;
                              const count = Number(raw) || 0;
                              const maxCount = Math.max(1, ...Object.values(stats.month_counts || {}).map(v => Number(v) || 0));
                              const barHeight = Math.max(count > 0 ? 8 : 3, Math.round((count / maxCount) * 124));
                              const isBusiest = stats.busiest_month === idx + 1;
                              const isSelected = selectedMonthIdx === idx;
                              return (
                                <TouchableOpacity
                                  key={name}
                                  activeOpacity={0.7}
                                  onPress={() => {
                                    hapticLight();
                                    setSelectedMonthIdx(isSelected ? null : idx);
                                  }}
                                  style={styles.monthBarCol}
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: isSelected }}
                                  accessibilityLabel={`${name}: ${count} memories`}
                                >
                                  {count > 0 && (isBusiest || isSelected) ? (
                                    <Text style={[styles.monthBarCount, { color: colors.primary }]}>{count}</Text>
                                  ) : null}
                                  <View
                                    style={[
                                      styles.monthBar,
                                      {
                                        height: barHeight,
                                        backgroundColor: isSelected || isBusiest ? colors.primary : colors.primarySoft,
                                      },
                                    ]}
                                  />
                                  <Text style={[styles.monthBarLabel, (isBusiest || isSelected) && { color: colors.primary, fontWeight: '800' }]}>
                                    {name.slice(0, 1)}
                                  </Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        </View>
                        <View style={[styles.statsGrid, { marginTop: Spacing.six }]}>
                          <StatCard
                            icon="calendar_month"
                            iosIcon="calendar"
                            label="Busiest Month"
                            value={stats.busiest_month ? MONTH_NAMES[stats.busiest_month - 1] : '—'}
                          />
                          <StatCard icon="sd_storage" iosIcon="externaldrive.fill" label="Total Size" value={formatBytes(stats.total_size)} />
                        </View>
                      </View>
                    )}

                    {slide.key === 'poster' && (
                      <>
                        <View style={{ borderRadius: Radius.xxl, overflow: 'hidden' }}>
                          {renderPosterCard()}
                        </View>

                        <TouchableOpacity
                          style={[styles.sharePosterBtn, { backgroundColor: colors.primary }]}
                          onPress={() => {
                            hapticSuccess();
                            void handleShare();
                          }}
                          disabled={sharing}
                          accessibilityRole="button"
                          accessibilityLabel={`Share ${year} wrapped poster`}
                        >
                          {sharing ? (
                            <ActivityIndicator color={colors.white} size="small" />
                          ) : (
                            <>
                              <AppIcon androidName="share" iosName="square.and.arrow.up" color={colors.white} size={18} />
                              <Text style={styles.sharePosterBtnText}>Share Poster</Text>
                            </>
                          )}
                        </TouchableOpacity>
                      </>
                    )}
                  </ScrollView>
                </View>
              );
            }}
          />

          {/* Always-mounted offscreen poster capture so Share works from any slide */}
          <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants" style={styles.offscreenCapture}>
            <ViewShot ref={shotRef} options={{ format: 'png', quality: 1 }} style={{ width: Math.max(300, windowWidth - Spacing.five * 2), borderRadius: Radius.xxl, overflow: 'hidden' }}>
              {renderPosterCard()}
            </ViewShot>
          </View>
        </View>
      )}
    </View>
  );
}

const createStyles = (colors: AppColors, insets: any) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: Math.max(insets.top, 12),
      paddingBottom: Spacing.three,
      paddingHorizontal: Spacing.four,
      backgroundColor: colors.bg,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.surfaceBorder,
    },
    backBtn: {
      width: 36, height: 36, borderRadius: 18,
      alignItems: 'center', justifyContent: 'center',
      backgroundColor: colors.surface,
    },
    headerTitle: { fontSize: TextScale.lg, fontWeight: '800', color: colors.text },
    shareBtn: {
      width: 36, height: 36, borderRadius: 18,
      alignItems: 'center', justifyContent: 'center',
      backgroundColor: colors.primarySoft,
    },

    yearPickerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.five,
      paddingVertical: Spacing.three,
    },
    yearArrowBtn: {
      width: 32, height: 32, borderRadius: 16,
      alignItems: 'center', justifyContent: 'center',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.surfaceBorder,
    },
    yearLabel: { fontSize: TextScale.xl, fontWeight: '900', color: colors.text, minWidth: 80, textAlign: 'center' },

    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.five },
    loadingText: { marginTop: Spacing.three, fontSize: TextScale.sm, color: colors.textSecondary, fontWeight: '600' },
    errorText: { fontSize: TextScale.lg, fontWeight: '800', color: colors.error, marginTop: Spacing.two },
    errorSubtext: { fontSize: TextScale.xs, color: colors.textSecondary, textAlign: 'center', marginTop: 4 },
    retryBtn: {
      marginTop: Spacing.four,
      paddingHorizontal: Spacing.five,
      paddingVertical: Spacing.two,
      backgroundColor: colors.primary,
      borderRadius: Radius.md,
    },
    retryBtnText: { color: colors.white, fontWeight: '700', fontSize: TextScale.sm },

    emptyIconBg: {
      width: 80, height: 80, borderRadius: 40,
      backgroundColor: colors.primarySoft,
      alignItems: 'center', justifyContent: 'center',
      marginBottom: Spacing.three,
    },
    emptyTitle: { fontSize: TextScale.xl, fontWeight: '800', color: colors.text },
    emptySubtitle: {
      fontSize: TextScale.sm, color: colors.textSecondary, textAlign: 'center',
      marginTop: Spacing.two, maxWidth: 280, lineHeight: 20,
    },

    scrollContent: { padding: Spacing.five },
    slideDotsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: Spacing.five,
      paddingBottom: Spacing.two,
    },
    slideDotTap: { flex: 1, paddingVertical: 6 },
    slideDotTrack: { height: 4, borderRadius: Radius.full },
    heroSlideCard: {
      borderRadius: Radius.xxl,
      paddingVertical: Spacing.eight,
      paddingHorizontal: Spacing.six,
      alignItems: 'center',
      minHeight: 420,
      justifyContent: 'center',
    },
    posterCard: {
      borderRadius: Radius.xxl,
      paddingVertical: Spacing.eight,
      paddingHorizontal: Spacing.five,
      alignItems: 'center',
      minHeight: 430,
      justifyContent: 'center',
    },
    posterKicker: {
      color: 'rgba(255,255,255,0.8)',
      fontSize: TextScale.xs,
      fontWeight: '800',
      letterSpacing: 1.8,
      marginBottom: Spacing.two,
    },
    posterYear: {
      color: colors.white,
      fontSize: 44,
      fontWeight: '900',
      letterSpacing: -1,
    },
    heroTotal: {
      color: colors.white,
      fontSize: 64,
      fontWeight: '900',
      letterSpacing: -1.5,
      marginTop: Spacing.three,
    },
    heroTotalLabel: {
      color: 'rgba(255,255,255,0.88)',
      fontSize: TextScale.base,
      fontWeight: '700',
      marginTop: -4,
      marginBottom: Spacing.five,
    },
    heroPillRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      gap: Spacing.two,
    },
    heroGlassPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: 'rgba(255,255,255,0.2)',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.3)',
      paddingHorizontal: Spacing.three + 2,
      paddingVertical: 7,
      borderRadius: Radius.full,
    },
    heroGlassPillText: {
      color: colors.white,
      fontSize: TextScale.xs,
      fontWeight: '800',
    },
    swipeHint: {
      color: 'rgba(255,255,255,0.72)',
      fontSize: TextScale.xs,
      fontWeight: '600',
      marginTop: Spacing.eight,
    },
    posterStatsRow: {
      flexDirection: 'row',
      gap: Spacing.two,
      width: '100%',
      marginBottom: Spacing.five,
    },
    posterStatBox: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.22)',
      borderRadius: Radius.lg,
      paddingVertical: Spacing.three,
      alignItems: 'center',
    },
    posterStatVal: { color: colors.white, fontSize: TextScale.base, fontWeight: '900' },
    posterStatLbl: { color: 'rgba(255,255,255,0.78)', fontSize: 11, fontWeight: '600', marginTop: 2 },
    sharePosterBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.two,
      marginTop: Spacing.four,
      paddingVertical: Spacing.three + 2,
      borderRadius: Radius.full,
    },
    sharePosterBtnText: { color: colors.white, fontSize: TextScale.base, fontWeight: '800' },
    offscreenCapture: {
      position: 'absolute',
      left: -10000,
      top: 0,
    },
    slideHeading: { fontSize: TextScale.xxl, fontWeight: '900', color: colors.text, marginBottom: 4 },

    card: {
      borderRadius: Radius.xxl,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.surfaceBorder,
      padding: Spacing.six,
      alignItems: 'center',
    },
    cardYear: { fontSize: TextScale.hero, fontWeight: '900', color: colors.primary, letterSpacing: -1 },
    cardTagline: { fontSize: TextScale.sm, color: colors.textSecondary, fontWeight: '700', marginTop: -4, marginBottom: Spacing.five },
    cardTotal: { fontSize: 56, fontWeight: '900', color: colors.text, letterSpacing: -1, marginTop: Spacing.four },
    cardTotalLabel: { fontSize: TextScale.sm, color: colors.textSecondary, fontWeight: '600', marginTop: -6, marginBottom: Spacing.four },

    donutWrap: {
      width: 168,
      height: 168,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: Spacing.four,
    },
    donutCenter: {
      position: 'absolute',
      alignItems: 'center',
      justifyContent: 'center',
    },
    donutValue: {
      fontSize: TextScale.lg,
      fontWeight: '900',
      color: colors.text,
    },
    donutLabel: {
      fontSize: TextScale.xs,
      fontWeight: '600',
      color: colors.textMuted,
    },
    monthBarCount: { fontSize: 9, fontWeight: '800', marginBottom: 3 },

    ratioLegendRow: { flexDirection: 'row', gap: Spacing.five, marginBottom: Spacing.six },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    legendDot: { width: 8, height: 8, borderRadius: 4 },
    legendText: { fontSize: TextScale.xs, color: colors.textSecondary, fontWeight: '700' },

    statsGrid: { flexDirection: 'row', gap: Spacing.three, width: '100%', marginBottom: Spacing.three },

    monthChart: { width: '100%', marginTop: Spacing.three },
    monthChartTitle: {
      fontSize: TextScale.xs, fontWeight: '700', color: colors.textSecondary,
      marginBottom: Spacing.three, textAlign: 'center',
    },
    monthBarsRow: {
      flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between',
      height: 88, width: '100%', gap: 4,
    },
    monthBarCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
    monthBar: { width: '100%', borderRadius: 4, minHeight: 2 },
    monthBarLabel: { fontSize: 10, color: colors.textMuted, marginTop: 4, fontWeight: '600' },
  });