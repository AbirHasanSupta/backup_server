import React, { useState, useMemo } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { AppColors, Radius, Shadows, Spacing, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { useAppTheme } from '@/hooks/use-app-theme';
import { formatLocalDateTimeLong } from '@/utils/dateFormat';

export type SyncOutcome = 'completed' | 'stopped' | 'force_stopped' | 'failed';

export interface SyncSession {
  id: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  outcome: SyncOutcome;
  trigger: 'manual' | 'auto';
  scanned: number;
  checked: number;
  uploaded: number;
  skipped: number;
  errors: number;
  totalFiles: number;
  totalSize: number;
  uploadedFiles: string[];
  errorDetails: string[];
  folders: string[];
}

interface Props {
  session: SyncSession;
}

function formatDuration(ms: number): string {
  const totalSecs = Math.floor(ms / 1000);
  if (totalSecs < 60) return `${totalSecs}s`;
  const totalMins = Math.floor(totalSecs / 60);
  if (totalMins < 60) {
    const s = totalSecs % 60;
    return s > 0 ? `${totalMins}m ${s}s` : `${totalMins}m`;
  }
  const totalHrs = Math.floor(totalMins / 60);
  if (totalHrs < 24) {
    const m = totalMins % 60;
    return m > 0 ? `${totalHrs}h ${m}m` : `${totalHrs}h`;
  }
  const totalDays = Math.floor(totalHrs / 24);
  if (totalDays < 30) {
    const h = totalHrs % 24;
    return h > 0 ? `${totalDays}d ${h}h` : `${totalDays}d`;
  }
  const totalMonths = Math.floor(totalDays / 30);
  if (totalMonths < 12) {
    const d = totalDays % 30;
    return d > 0 ? `${totalMonths}mo ${d}d` : `${totalMonths}mo`;
  }
  const years = Math.floor(totalMonths / 12);
  const mo = totalMonths % 12;
  return mo > 0 ? `${years}y ${mo}mo` : `${years}y`;
}

function formatTime(ts: number): string {
  // Session timestamps are milliseconds; include year for cross-year history.
  return formatLocalDateTimeLong(ts, false);
}

function formatBytes(bytes: number): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatUserFriendlyError(msg: string): string {
  if (!msg) return 'Upload error occurred';

  const colonIdx = msg.indexOf(':');
  let prefix = '';
  let detail = msg;
  if (colonIdx > 0 && colonIdx < 60) {
    prefix = msg.slice(0, colonIdx + 1) + ' ';
    detail = msg.slice(colonIdx + 1).trim();
  }

  if (
    detail.includes('guessContentTypeFromName') ||
    detail.includes('guessContentType') ||
    detail.includes('must not be null')
  ) {
    detail = 'File format error — unable to determine file type';
  } else if (
    detail.includes('NullPointerException') ||
    detail.includes('null reference') ||
    detail.includes('cannot read property')
  ) {
    detail = 'File error — unable to process file details';
  } else if (
    detail.includes('ExponentFileSystem') ||
    detail.includes('uploadAsync') ||
    detail.includes('NativeModule') ||
    detail.includes('Invariant Violation') ||
    /java\.|android\.|com\.|Exception|TypeError|ReferenceError/i.test(detail)
  ) {
    detail = 'File could not be uploaded — system error';
  }

  return prefix + detail;
}

const OUTCOME_CONFIG: Record<SyncOutcome, { label: string; androidIcon: string; iosIcon: string }> = {
  completed:     { label: 'Completed',     androidIcon: 'check_circle', iosIcon: 'checkmark.circle.fill' },
  stopped:       { label: 'Stopped',       androidIcon: 'stop_circle',  iosIcon: 'stop.circle.fill'      },
  force_stopped: { label: 'Force stopped', androidIcon: 'flash_off',    iosIcon: 'bolt.slash.fill'       },
  failed:        { label: 'Failed',        androidIcon: 'error',        iosIcon: 'xmark.circle.fill'     },
};

export function HistorySessionCard({ session }: Props) {
  const router = useRouter();
  const { colors } = useAppTheme();
  const [expanded, setExpanded] = useState(false);
  const styles = useMemo(() => createStyles(colors), [colors]);

  const outcomeKey = (session.outcome ?? 'completed') as SyncOutcome;
  const cfg = OUTCOME_CONFIG[outcomeKey] ?? OUTCOME_CONFIG.completed;

  const outcomeColor: Record<SyncOutcome, string> = {
    completed:    colors.success,
    stopped:      colors.warning,
    force_stopped:colors.error,
    failed:       colors.error,
  };
  const outcomeBg: Record<SyncOutcome, string> = {
    completed:    colors.successSoft,
    stopped:      colors.warningSoft,
    force_stopped:colors.errorSoft,
    failed:       colors.errorSoft,
  };

  const color = outcomeColor[outcomeKey];
  const bg    = outcomeBg[outcomeKey];

  const toggle = () => {
    setExpanded((v) => !v);
  };

  const hasDetail =
    session.uploadedFiles?.length > 0 ||
    session.errorDetails?.length > 0 ||
    (session.errors ?? 0) > 0;

  return (
    <AnimatedPressable
      onPress={toggle}
      scaleDown={0.98}
      accessibilityLabel={`Sync session ${cfg.label} at ${formatTime(session.startedAt)}`}
    >
      <Animated.View
        layout={LinearTransition.duration(220)}
        style={[styles.card, { borderLeftColor: color }]}
      >

        {/* ── Header row ── */}
        <View style={styles.headerRow}>
          <View style={[styles.badge, { backgroundColor: bg }]}>
            <AppIcon
              androidName={cfg.androidIcon}
              iosName={cfg.iosIcon}
              color={color}
              size={13}
            />
            <Text style={[styles.badgeText, { color }]}>{cfg.label}</Text>
          </View>

          <View style={styles.headerRight}>
            {session.trigger === 'auto' && (
              <View style={styles.autoChip}>
                <Text style={[styles.autoChipText, { color: colors.textMuted }]}>Auto</Text>
              </View>
            )}
            <Text style={styles.timeText}>{formatTime(session.startedAt)}</Text>
            <AppIcon
              androidName={expanded ? 'expand_less' : 'expand_more'}
              iosName={expanded ? 'chevron.up' : 'chevron.down'}
              color={colors.textMuted}
              size={16}
              fallback={expanded ? '▲' : '▼'}
            />
          </View>
        </View>

        {/* ── Stat chips row ── */}
        <View style={styles.statsRow}>
          <StatChip icon="cloud_upload" iosIcon="arrow.up.to.line" value={String(session.uploaded ?? 0)} label="uploaded" color={colors.primary} colors={colors} />
          <StatChip icon="check" iosIcon="checkmark" value={String(session.skipped ?? 0)} label="already saved" color={colors.success} colors={colors} />
          {(session.errors ?? 0) > 0 && (
            <StatChip icon="error_outline" iosIcon="exclamationmark.circle" value={String(session.errors)} label="errors" color={colors.error} colors={colors} />
          )}
          <StatChip icon="timer" iosIcon="timer" value={formatDuration(session.durationMs ?? 0)} label="duration" color={colors.textSecondary} colors={colors} />
        </View>

        {/* ── Scanned / size summary ── */}
        <View style={styles.summaryRow}>
          <Text style={styles.summaryText}>
            {(session.scanned ?? 0).toLocaleString()} files scanned
            {session.totalSize > 0 ? `  ·  ${formatBytes(session.totalSize)} total` : ''}
          </Text>
          {session.folders?.length > 0 && (
            <Text style={styles.summaryText} numberOfLines={1}>
              {session.folders.join(', ')}
            </Text>
          )}
        </View>

        {/* ── Expandable detail ── */}
        {expanded && hasDetail && (
          <Animated.View
            entering={FadeIn.duration(180)}
            exiting={FadeOut.duration(120)}
            style={styles.expandSection}
          >
            <View style={styles.expandDivider} />

            {session.uploadedFiles?.length > 0 && (
              <>
                <Text style={styles.expandTitle}>
                  Files uploaded ({session.uploadedFiles.length}{session.uploaded > session.uploadedFiles.length ? '+' : ''})
                </Text>
                {session.uploadedFiles.map((name, i) => (
                  <View key={i} style={styles.fileRow}>
                    <AppIcon androidName="insert_drive_file" iosName="doc" color={colors.primary} size={12} fallback="•" />
                    <Text style={styles.fileName} numberOfLines={1}>{name}</Text>
                  </View>
                ))}
              </>
            )}

            {(session.errorDetails?.length > 0 || (session.errors ?? 0) > 0) && (
              <>
                <Text style={[styles.expandTitle, { color: colors.error, marginTop: session.uploadedFiles?.length > 0 ? Spacing.three : 0 }]}>
                  Errors ({Math.max(session.errors ?? 0, session.errorDetails?.length ?? 0)})
                </Text>
                {(session.errorDetails || []).map((msg, i) => (
                  <View key={i} style={styles.errorRow}>
                    <AppIcon androidName="error_outline" iosName="exclamationmark.circle" color={colors.error} size={12} fallback="!" />
                    <Text style={styles.errorText} numberOfLines={2}>{formatUserFriendlyError(msg)}</Text>
                  </View>
                ))}
                {(session.errors ?? 0) > (session.errorDetails?.length ?? 0) && (session.errorDetails?.length ?? 0) > 0 && (
                  <Text style={styles.moreFiles}>
                    +{(session.errors ?? 0) - (session.errorDetails?.length ?? 0)} more error{(session.errors ?? 0) - (session.errorDetails?.length ?? 0) === 1 ? '' : 's'}
                  </Text>
                )}
                <TouchableOpacity
                  onPress={() => router.push('/pending?tab=failed')}
                  activeOpacity={0.8}
                  style={[styles.inspectBtn, { backgroundColor: colors.errorSoft, borderColor: colors.error }]}
                  accessibilityRole="button"
                  accessibilityLabel="Inspect failed uploads and retry"
                >
                  <AppIcon androidName="refresh" iosName="arrow.clockwise" color={colors.error} size={13} />
                  <Text style={[styles.inspectBtnText, { color: colors.error }]}>Inspect &amp; Retry Failed</Text>
                </TouchableOpacity>
              </>
            )}
          </Animated.View>
        )}

        {!expanded && hasDetail && (
          <Text style={styles.tapHint}>Tap to see details</Text>
        )}
      </Animated.View>
    </AnimatedPressable>
  );
}

// ── Small inline chip ──────────────────────────────────────────────────────────
function StatChip({
  icon, iosIcon, value, label, color, colors,
}: {
  icon: string; iosIcon: string; value: string;
  label: string; color: string; colors: AppColors;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, marginRight: 10 }}>
      <AppIcon androidName={icon} iosName={iosIcon} color={color} size={12} fallback="·" />
      <Text style={{ fontSize: TextScale.xs, fontWeight: '800', color }}>
        {value}
      </Text>
      <Text style={{ fontSize: TextScale.xs, fontWeight: '500', color: colors.textMuted }}>
        {label}
      </Text>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────
const createStyles = (colors: AppColors) => StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    borderLeftWidth: 3,
    padding: Spacing.four,
    marginBottom: Spacing.three,
    gap: Spacing.two,
    ...Shadows.card,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingHorizontal: Spacing.two,
    paddingVertical: 3,
    borderRadius: Radius.full,
  },
  badgeText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  autoChip: {
    paddingHorizontal: Spacing.two,
    paddingVertical: 2,
    borderRadius: Radius.full,
    backgroundColor: colors.surfaceSoft,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  autoChipText: {
    fontSize: 9,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  timeText: {
    fontSize: TextScale.xs,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  statsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    marginTop: Spacing.one,
  },
  summaryRow: {
    gap: 2,
  },
  summaryText: {
    fontSize: TextScale.xs,
    color: colors.textMuted,
    fontWeight: '500',
  },
  expandSection: {
    gap: Spacing.two,
  },
  expandDivider: {
    height: 1,
    backgroundColor: colors.surfaceBorder,
    marginVertical: Spacing.one,
  },
  expandTitle: {
    fontSize: TextScale.xs,
    fontWeight: '800',
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: Spacing.one,
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: 2,
  },
  fileName: {
    flex: 1,
    fontSize: TextScale.xs,
    color: colors.text,
    fontWeight: '500',
    fontFamily: 'monospace',
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
    paddingVertical: 2,
  },
  errorText: {
    flex: 1,
    fontSize: TextScale.xs,
    color: colors.error,
    fontWeight: '500',
  },
  moreFiles: {
    fontSize: TextScale.xs,
    color: colors.textMuted,
    fontWeight: '600',
    marginTop: 2,
  },
  inspectBtn: {
    marginTop: Spacing.two,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  inspectBtnText: {
    fontSize: TextScale.xs,
    fontWeight: '800',
  },
  tapHint: {
    fontSize: 10,
    color: colors.textMuted,
    fontWeight: '500',
    textAlign: 'center',
    paddingTop: 2,
  },
});
