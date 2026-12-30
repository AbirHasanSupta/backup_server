import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator, StatusBar, BackHandler } from 'react-native';
import Animated, { FadeIn, FadeInDown, runOnJS } from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { Image } from 'expo-image';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as FileSystem from 'expo-file-system';

import { Colors, AppColors, Spacing, Radius, TextScale } from '@/constants/theme';
import { AppIcon } from '@/components/AppIcon';
import { useToast } from '@/components/ui';
import { ShareModal } from '@/components/ShareModal';
import {
  QuizShareCaptureView,
  QuizCaptureSpec,
  useQuizCardCapture,
  isQuizCaptureCancelled,
} from '@/components/QuizShareCards';
import { useAppTheme } from '@/hooks/use-app-theme';
import { sanitizeErrorMessage } from '@/utils/errorUtils';
import { hapticError, hapticLight, hapticSuccess } from '@/utils/haptics';
import { getQuizRound, getConfig, buildPreviewUrl, createQuizShare } from '../../downloader';
import { setUIPriorityMode } from '../../backgroundTask';
import { formatCaptureDateTime } from '@/utils/dateFormat';


interface QuizItem {
  source_type: string;
  source_id: string;
  relative_path: string;
  correct_year: number;
  capture_time?: number | null;
  options: number[];
}

interface ServerConfig {
  ip: string;
  port: string;
  key: string;
  deviceId: string;
}

type AnswerState = 'unanswered' | 'correct' | 'wrong';

function formatCaptureDate(captureTime: number | null | undefined): string {
  return formatCaptureDateTime(captureTime);
}

function getScoreMessage(score: number, total: number): string {
  if (score === total) return 'Perfect memory!';
  if (score >= total / 2) return 'Nice work!';
  return 'Keep playing to sharpen those memories!';
}

export default function QuizScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    relative_path?: string;
    source_type?: string;
    source_id?: string;
    correct_year?: string;
    options?: string;
    selected_year?: string;
    state?: string;
    capture_time?: string;
    streak?: string;
    best_streak?: string;
  }>();
  const insets = useSafeAreaInsets();
  const { colors } = useAppTheme();
  const { showToast } = useToast();
  const styles = useMemo(() => createStyles(colors, insets), [colors, insets]);

  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<QuizItem[]>([]);
  const [roundIdx, setRoundIdx] = useState(0);
  const [score, setScore] = useState(0);
  const [streak, setStreak] = useState(0);
  const [bestStreak, setBestStreak] = useState(0);
  const [roundCount, setRoundCount] = useState<5 | 10 | 15>(10);
  const [answers, setAnswers] = useState<(number | null)[]>([]);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [answerState, setAnswerState] = useState<AnswerState>('unanswered');
  const [finished, setFinished] = useState(false);
  const [feedShareVisible, setFeedShareVisible] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [imgLoading, setImgLoading] = useState(true);
  const [imgError, setImgError] = useState(false);

  const { shotRef, spec: captureSpec, captureCards, cancelCapture, onQuestionImageLoad, onQuestionImageError } = useQuizCardCapture();
  const skipNextFocusLoadRef = useRef(false);
  const handledWidgetQuizKeyRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const roundGenRef = useRef(0);

  const widgetQuizSeed = useMemo(() => {
    const rel = typeof params.relative_path === 'string' ? params.relative_path.trim() : '';
    const correctYear = params.correct_year != null ? Number(params.correct_year) : 0;
    const rawOptions = typeof params.options === 'string'
      ? params.options.split(',').map((v) => Number(v.trim())).filter((n) => Number.isFinite(n) && n > 0)
      : [];
    if (!rel || !Number.isFinite(correctYear) || correctYear <= 0 || rawOptions.length < 2) {
      return null;
    }
    const selectedYearNum = params.selected_year != null ? Number(params.selected_year) : null;
    const answered = params.state === 'answered' && selectedYearNum != null && Number.isFinite(selectedYearNum) && selectedYearNum > 0;
    const capNum = params.capture_time != null ? Number(params.capture_time) : null;
    const streakNum = params.streak != null ? Number(params.streak) : 0;
    const bestStreakNum = params.best_streak != null ? Number(params.best_streak) : 0;
    const item: QuizItem = {
      source_type: params.source_type === 'shared' ? 'shared' : 'phone',
      source_id: typeof params.source_id === 'string' ? params.source_id : '',
      relative_path: rel,
      correct_year: correctYear,
      capture_time: capNum != null && Number.isFinite(capNum) && capNum > 0 ? capNum : null,
      options: rawOptions,
    };
    return {
      key: `${rel}|${params.state || 'question'}|${selectedYearNum ?? ''}`,
      item,
      answered,
      selectedYear: answered ? selectedYearNum! : null,
      streak: Number.isFinite(streakNum) && streakNum >= 0 ? streakNum : 0,
      bestStreak: Number.isFinite(bestStreakNum) && bestStreakNum >= 0 ? bestStreakNum : 0,
    };
  }, [
    params.relative_path,
    params.source_type,
    params.source_id,
    params.correct_year,
    params.options,
    params.selected_year,
    params.state,
    params.capture_time,
    params.streak,
    params.best_streak,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    setUIPriorityMode(true);
    return () => {
      mountedRef.current = false;
      setUIPriorityMode(false);
    };
  }, []);


  const loadRound = useCallback(async (countOverride?: 5 | 10 | 15) => {
    const gen = ++roundGenRef.current;
    cancelCapture();
    setLoading(true);
    setError(null);
    setFinished(false);
    setRoundIdx(0);
    setScore(0);
    setStreak(0);
    setBestStreak(0);
    setAnswers([]);
    setSelectedYear(null);
    setAnswerState('unanswered');
    const targetCount = countOverride ?? roundCount;
    try {
      const cfg = await getConfig();
      if (!mountedRef.current || gen !== roundGenRef.current) return;
      setServerConfig(cfg);
      const res = await getQuizRound(targetCount, { mediaType: 'photo' });
      if (!mountedRef.current || gen !== roundGenRef.current) return;
      if (!res?.items || res.items.length === 0) {
        setError('Not enough dated photos yet to play — keep backing up!');
        setItems([]);
      } else {
        setItems(res.items);
      }
    } catch (err: any) {
      if (!mountedRef.current || gen !== roundGenRef.current) return;
      setError(sanitizeErrorMessage(err, 'Could not load a quiz round.'));
    } finally {
      if (mountedRef.current && gen === roundGenRef.current) {
        setLoading(false);
      }
    }
  }, [cancelCapture, roundCount]);

  const startNewRound = useCallback(() => {
    skipNextFocusLoadRef.current = true;
    void loadRound();
  }, [loadRound]);

  useFocusEffect(
    useCallback(() => {
      // Open directly on the exact photo/state shown in the Quiz widget instead of replacing it.
      if (widgetQuizSeed && handledWidgetQuizKeyRef.current !== widgetQuizSeed.key) {
        handledWidgetQuizKeyRef.current = widgetQuizSeed.key;
        roundGenRef.current += 1;
        const isCorrect = widgetQuizSeed.answered && widgetQuizSeed.selectedYear === widgetQuizSeed.item.correct_year;
        cancelCapture();
        setError(null);
        setFinished(false);
        setItems([widgetQuizSeed.item]);
        setRoundIdx(0);
        setScore(isCorrect ? 1 : 0);
        setStreak(widgetQuizSeed.streak);
        setBestStreak(widgetQuizSeed.bestStreak);
        setSelectedYear(widgetQuizSeed.selectedYear);
        setAnswerState(widgetQuizSeed.answered ? (isCorrect ? 'correct' : 'wrong') : 'unanswered');
        setAnswers(widgetQuizSeed.answered ? [widgetQuizSeed.selectedYear] : []);
        setLoading(false);
        getConfig()
          .then((cfg) => {
            if (mountedRef.current) setServerConfig(cfg);
          })
          .catch(() => {});
        return undefined;
      }
      // Keep an active widget seed or completed round intact across focus changes.
      if (finished || sharing || (widgetQuizSeed && handledWidgetQuizKeyRef.current === widgetQuizSeed.key && items.length > 0)) {
        return undefined;
      }
      if (skipNextFocusLoadRef.current) {
        skipNextFocusLoadRef.current = false;
        return undefined;
      }
      void loadRound();
      return undefined;
    }, [loadRound, finished, sharing, widgetQuizSeed, cancelCapture, items.length]),
  );

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (sharing) return true;
      if (router.canGoBack()) router.back();
      else router.replace('/memories');
      return true;
    });
    return () => sub.remove();
  }, [router, sharing]);

  const currentItem = items[roundIdx] ?? null;
  // Full download URL — thumbnails are too soft for Guess-the-Year gameplay.
  const imageUrl = currentItem && serverConfig
    ? buildPreviewUrl(serverConfig, currentItem.relative_path, currentItem.source_type, currentItem.source_id)
    : '';
  const scoreMessage = getScoreMessage(score, items.length);

  useEffect(() => {
    setImgLoading(true);
    setImgError(false);
  }, [imageUrl]);

  const handleSelect = (year: number) => {
    if (answerState !== 'unanswered' || !currentItem) return;
    setSelectedYear(year);
    const isCorrect = year === currentItem.correct_year;
    setAnswerState(isCorrect ? 'correct' : 'wrong');
    if (isCorrect) {
      hapticSuccess();
      setScore(s => s + 1);
      const nextStreak = streak + 1;
      setStreak(nextStreak);
      setBestStreak(best => Math.max(best, nextStreak));
    } else {
      hapticError();
      setStreak(0);
    }
    setAnswers(prev => {
      const next = [...prev];
      next[roundIdx] = year;
      return next;
    });
  };

  const handleNext = useCallback(() => {
    hapticLight();
    if (widgetQuizSeed && items.length === 1) {
      // After answering the single question launched from the widget, continue into a fresh round.
      void loadRound();
      return;
    }
    if (roundIdx + 1 >= items.length) {
      setFinished(true);
      return;
    }
    setRoundIdx(i => i + 1);
    setSelectedYear(null);
    setAnswerState('unanswered');
  }, [roundIdx, items.length, widgetQuizSeed, loadRound]);

  // Keep latest values in refs so the PanResponder callbacks (created once)
  // always see up-to-date state without needing to recreate the responder.
  const answerStateRef = useRef(answerState);
  const handleNextRef = useRef(handleNext);
  useEffect(() => {
    answerStateRef.current = answerState;
    handleNextRef.current = handleNext;
  }, [answerState, handleNext]);

  const triggerSwipeNext = useCallback(() => {
    if (answerStateRef.current !== 'unanswered') {
      handleNextRef.current();
    }
  }, []);

  const swipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-20, 20])
        .failOffsetY([-18, 18])
        .onEnd((e) => {
          if (Math.abs(e.translationX) > 50 && Math.abs(e.translationX) > Math.abs(e.translationY)) {
            runOnJS(triggerSwipeNext)();
          }
        }),
    [triggerSwipeNext],
  );

  const buildCaptureSpecs = useCallback((): QuizCaptureSpec[] => {
    if (!serverConfig) return [];
    const specs: QuizCaptureSpec[] = [{ kind: 'score' }];
    items.forEach((item, index) => {
      specs.push({
        kind: 'question',
        questionIndex: index,
        item,
        chosenYear: answers[index] ?? null,
        imageUrl: buildPreviewUrl(serverConfig, item.relative_path, item.source_type, item.source_id),
      });
    });
    return specs;
  }, [answers, items, serverConfig]);

  const currentDeviceId = serverConfig?.deviceId;
  const shareExcludeDeviceIds = useMemo(
    () => (currentDeviceId ? [currentDeviceId] : []),
    [currentDeviceId],
  );

  const handleCloseShareModal = useCallback(() => {
    if (!sharing) setFeedShareVisible(false);
  }, [sharing]);

  const handleFeedShareSubmit = async (targetIds: string[], caption: string) => {
    if (!serverConfig || sharing || !items.length) return;
    setSharing(true);
    const capturedUris: string[] = [];
    try {
      const specs = buildCaptureSpecs();
      const expectedCards = items.length + 1;
      if (specs.length !== expectedCards) {
        throw new Error('Quiz result is incomplete — please play the round again.');
      }
      const unanswered = items.findIndex((_, index) => answers[index] == null);
      if (unanswered !== -1) {
        throw new Error('Please answer every question before sharing.');
      }
      const computedScore = items.reduce(
        (acc, item, index) => acc + (answers[index] === item.correct_year ? 1 : 0),
        0,
      );
      if (computedScore !== score) {
        throw new Error('Score mismatch — please play the round again.');
      }
      const uris = await captureCards(specs);
      if (uris.length !== expectedCards) {
        throw new Error('Could not render all result cards.');
      }
      capturedUris.push(...uris);
      const quizData = {
        items: items.map((item, index) => ({
          source_type: item.source_type,
          source_id: item.source_id,
          relative_path: item.relative_path,
          options: item.options,
          correct_year: item.correct_year,
          chosen_year: answers[index] ?? null,
          capture_time: item.capture_time ?? null,
        })),
      };
      await createQuizShare(targetIds, caption, score, items.length, quizData, uris);
      if (!mountedRef.current) return;
      setFeedShareVisible(false);
      hapticSuccess();
      showToast({ type: 'success', message: 'Posted your quiz result to the feed' });
    } catch (err: any) {
      if (!mountedRef.current || isQuizCaptureCancelled(err)) return;
      hapticError();
      showToast({ type: 'error', message: sanitizeErrorMessage(err, 'Could not share your quiz result.') });
    } finally {
      for (const uri of capturedUris) {
        await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
      }
      if (mountedRef.current) {
        setSharing(false);
      }
    }
  };

  useEffect(() => () => {
    cancelCapture();
  }, [cancelCapture]);

  return (
    <View style={styles.root}>
      <StatusBar barStyle="light-content" />

      <QuizShareCaptureView
        shotRef={shotRef}
        spec={captureSpec}
        score={score}
        total={items.length}
        scoreMessage={scoreMessage}
        primaryColor={colors.primary}
        onQuestionImageLoad={onQuestionImageLoad}
        onQuestionImageError={onQuestionImageError}
      />

      <View style={styles.header}>
        <TouchableOpacity
          style={styles.closeBtn}
          onPress={() => {
            if (sharing) return;
            if (router.canGoBack()) router.back();
            else router.replace('/memories');
          }}
          disabled={sharing}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          accessibilityRole="button"
          accessibilityLabel="Close quiz"
        >
          <AppIcon androidName="close" iosName="xmark" color={Colors.onMedia} size={22} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>Guess the Year</Text>
        <View style={styles.headerPillsRow}>
          {!finished && items.length > 0 ? (
            <>
              {streak >= 2 && (
                <View style={styles.streakPill} accessible accessibilityLabel={`${streak} correct in a row`}>
                  <AppIcon androidName="local_fire_department" iosName="flame.fill" color={colors.accentAmber} size={13} />
                  <Text style={[styles.streakPillText, { color: colors.accentAmber }]}>{streak}</Text>
                </View>
              )}
              <Text style={styles.scorePill}>{score} / {items.length}</Text>
            </>
          ) : (
            <View style={{ width: 36 }} />
          )}
        </View>
      </View>

      <View style={styles.roundCountRow}>
        {([5, 10, 15] as const).map((cnt) => {
          const active = roundCount === cnt;
          return (
            <TouchableOpacity
              key={cnt}
              onPress={() => {
                if (roundCount === cnt || sharing) return;
                hapticLight();
                setRoundCount(cnt);
                void loadRound(cnt);
              }}
              style={[
                styles.roundCountPill,
                active && { backgroundColor: colors.primary },
              ]}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${cnt} questions per round`}
            >
              <Text style={{ color: active ? colors.white : colors.onMediaMuted, fontSize: 12, fontWeight: '800' }}>
                {cnt}Q
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={Colors.onMedia} />
          <Text style={styles.loadingText}>Picking photos…</Text>
        </View>
      ) : error ? (
        <View style={styles.centered}>
          <AppIcon androidName="image_not_supported" iosName="exclamationmark.triangle" color={Colors.onMedia} size={44} />
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity
            style={styles.playAgainBtn}
            onPress={() => void loadRound()}
            accessibilityRole="button"
            accessibilityLabel="Try loading quiz again"
          >
            <AppIcon androidName="replay" iosName="arrow.clockwise" color={Colors.onMedia} size={18} />
            <Text style={styles.playAgainText}>Try Again</Text>
          </TouchableOpacity>
        </View>
      ) : finished ? (
        <View style={styles.centered}>
          <AppIcon androidName="emoji_events" iosName="trophy.fill" color={colors.primary} size={56} />
          <Text style={styles.finishedScore}>{score} / {items.length}</Text>
          <Text style={styles.finishedLabel}>
            {scoreMessage} · {Math.round((score / Math.max(1, items.length)) * 100)}% accuracy
          </Text>
          {bestStreak >= 2 && (
            <View style={styles.bestStreakBadge}>
              <AppIcon androidName="local_fire_department" iosName="flame.fill" color={colors.accentAmber} size={15} />
              <Text style={[styles.bestStreakText, { color: colors.accentAmber }]}>
                Best streak: {bestStreak} in a row
              </Text>
            </View>
          )}
          <TouchableOpacity
            style={styles.shareFeedBtn}
            onPress={() => setFeedShareVisible(true)}
            disabled={sharing}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Share quiz score to feed"
          >
            {sharing ? (
              <ActivityIndicator color={Colors.onMedia} size="small" />
            ) : (
              <>
                <AppIcon androidName="share" iosName="square.and.arrow.up" color={Colors.onMedia} size={18} />
                <Text style={styles.playAgainText}>Share to Feed</Text>
              </>
            )}
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.playAgainBtn}
            onPress={startNewRound}
            disabled={sharing}
            accessibilityRole="button"
            accessibilityLabel="Play another quiz round"
          >
            <AppIcon androidName="replay" iosName="arrow.clockwise" color={Colors.onMedia} size={18} />
            <Text style={styles.playAgainText}>Play Again</Text>
          </TouchableOpacity>
        </View>
      ) : currentItem ? (
        <View style={styles.gameArea}>
          <View style={styles.progressRow}>
            {items.map((_, i) => (
              <View
                key={i}
                style={[
                  styles.progressDot,
                  i < roundIdx && styles.progressDotDone,
                  i === roundIdx && styles.progressDotActive,
                ]}
              />
            ))}
          </View>

          <GestureDetector gesture={swipeGesture}>
            <View style={styles.imageWrap} collapsable={false}>
              {imageUrl ? (
                <Image
                  key={imageUrl}
                  source={{ uri: imageUrl }}
                  style={styles.quizImage}
                  contentFit="cover"
                  transition={0}
                  cachePolicy="memory-disk"
                  onLoadStart={() => { setImgLoading(true); setImgError(false); }}
                  onLoad={() => setImgLoading(false)}
                  onError={() => { setImgLoading(false); setImgError(true); }}
                />
              ) : null}
              {imgLoading && !imgError && (
                <View style={styles.imageFallback} pointerEvents="none">
                  <ActivityIndicator size="large" color={colors.white} />
                </View>
              )}
              {imgError && (
                <View style={styles.imageFallback}>
                  <AppIcon androidName="broken_image" iosName="photo" color="rgba(255,255,255,0.65)" size={40} />
                  <Text style={styles.loadingText}>Could not load photo</Text>
                </View>
              )}
            </View>
          </GestureDetector>

          <Text style={styles.prompt}>What year was this taken?</Text>

          <View style={styles.optionsGrid}>
            {currentItem.options.map((year, optionIndex) => {
              const isSelected = selectedYear === year;
              const isCorrectOption = year === currentItem.correct_year;
              let optionStyle = styles.optionBtn;
              if (answerState !== 'unanswered') {
                if (isCorrectOption) optionStyle = { ...styles.optionBtn, ...styles.optionBtnCorrect };
                else if (isSelected) optionStyle = { ...styles.optionBtn, ...styles.optionBtnWrong };
              }
              return (
                <TouchableOpacity
                  key={`${year}-${optionIndex}`}
                  style={optionStyle}
                  onPress={() => handleSelect(year)}
                  disabled={answerState !== 'unanswered'}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: answerState !== 'unanswered', selected: isSelected }}
                  accessibilityLabel={`Year ${year}`}
                >
                  <Text style={styles.optionText}>{year}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {answerState !== 'unanswered' && (() => {
            const captureDate = formatCaptureDate(currentItem.capture_time);
            return (
              <Animated.View entering={FadeInDown.duration(200)} style={styles.feedbackRow}>
                <Text style={[styles.feedbackText, answerState === 'correct' ? styles.feedbackCorrect : styles.feedbackWrong]}>
                  {answerState === 'correct' ? 'Correct!' : `It was ${currentItem.correct_year}`}
                </Text>
                {captureDate ? (
                  <Text style={styles.feedbackDate}>{captureDate}</Text>
                ) : null}
                <TouchableOpacity
                  style={styles.nextBtn}
                  onPress={handleNext}
                  accessibilityRole="button"
                  accessibilityLabel={widgetQuizSeed && items.length === 1 ? 'Start next round' : (roundIdx + 1 >= items.length ? 'See final score' : 'Next question')}
                >
                  <Text style={styles.nextBtnText}>{widgetQuizSeed && items.length === 1 ? 'Next' : (roundIdx + 1 >= items.length ? 'See Score' : 'Next')}</Text>
                  <AppIcon androidName="arrow_forward" iosName="arrow.right" color={Colors.mediaBg} size={16} />
                </TouchableOpacity>
              </Animated.View>
            );
          })()}
        </View>
      ) : null}

      {sharing && !feedShareVisible ? (
        <Animated.View entering={FadeIn.duration(160)} style={styles.sharingOverlay}>
          <ActivityIndicator size="large" color={Colors.onMedia} />
          <Text style={styles.sharingText}>Preparing {items.length + 1} result cards…</Text>
          <TouchableOpacity
            style={styles.cancelShareBtn}
            onPress={() => {
              hapticLight();
              cancelCapture();
              setSharing(false);
            }}
            accessibilityRole="button"
            accessibilityLabel="Cancel sharing quiz results"
          >
            <Text style={styles.cancelShareText}>Cancel</Text>
          </TouchableOpacity>
        </Animated.View>
      ) : null}

      <ShareModal
        visible={feedShareVisible}
        count={items.length + 1}
        colors={colors}
        excludeDeviceIds={shareExcludeDeviceIds}
        onClose={handleCloseShareModal}
        onSubmit={handleFeedShareSubmit}
      />
    </View>
  );
}

const createStyles = (colors: AppColors, insets: any) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: Colors.mediaBg },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: Math.max(insets.top, 16),
      paddingHorizontal: Spacing.five,
      paddingBottom: Spacing.three,
    },
    closeBtn: {
      width: 40, height: 40, borderRadius: 20,
      alignItems: 'center', justifyContent: 'center',
      backgroundColor: 'rgba(255,255,255,0.12)',
    },
    headerTitle: { color: Colors.onMedia, fontSize: TextScale.lg, fontWeight: '800' },
    headerPillsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.two,
    },
    roundCountRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.two,
      paddingBottom: Spacing.two,
    },
    roundCountPill: {
      paddingHorizontal: 14,
      paddingVertical: 5,
      borderRadius: Radius.full,
      backgroundColor: 'rgba(255,255,255,0.12)',
    },
    streakPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      paddingHorizontal: 8,
      paddingVertical: 5,
      borderRadius: Radius.full,
      backgroundColor: 'rgba(245,158,11,0.18)',
      borderWidth: 1,
      borderColor: 'rgba(245,158,11,0.38)',
    },
    streakPillText: {
      fontSize: TextScale.xs,
      fontWeight: '800',
    },
    scorePill: {
      color: Colors.onMedia, fontSize: TextScale.sm, fontWeight: '800',
      backgroundColor: 'rgba(255,255,255,0.12)',
      paddingHorizontal: Spacing.three, paddingVertical: 6,
      borderRadius: Radius.full,
      overflow: 'hidden',
    },

    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.six },
    loadingText: { marginTop: Spacing.three, color: 'rgba(255,255,255,0.8)', fontSize: TextScale.sm, fontWeight: '600' },
    errorText: { marginTop: Spacing.three, color: 'rgba(255,255,255,0.85)', fontSize: TextScale.sm, textAlign: 'center', maxWidth: 280, lineHeight: 20 },

    finishedScore: { fontSize: 48, fontWeight: '900', color: Colors.onMedia, marginTop: Spacing.four },
    finishedLabel: { fontSize: TextScale.base, color: 'rgba(255,255,255,0.75)', marginTop: Spacing.two, textAlign: 'center' },
    bestStreakBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      marginTop: Spacing.three,
      paddingHorizontal: Spacing.three + 2,
      paddingVertical: 6,
      borderRadius: Radius.full,
      backgroundColor: 'rgba(245,158,11,0.18)',
      borderWidth: 1,
      borderColor: 'rgba(245,158,11,0.35)',
    },
    bestStreakText: {
      fontSize: TextScale.xs,
      fontWeight: '800',
    },
    shareFeedBtn: {
      flexDirection: 'row', alignItems: 'center', gap: Spacing.two,
      backgroundColor: 'rgba(255,255,255,0.14)',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.25)',
      paddingHorizontal: Spacing.six, paddingVertical: Spacing.three,
      borderRadius: Radius.full,
      marginTop: Spacing.six,
      minWidth: 180,
      justifyContent: 'center',
    },
    playAgainBtn: {
      flexDirection: 'row', alignItems: 'center', gap: Spacing.two,
      backgroundColor: colors.primary,
      paddingHorizontal: Spacing.six, paddingVertical: Spacing.three,
      borderRadius: Radius.full,
      marginTop: Spacing.three,
    },
    playAgainText: { color: Colors.onMedia, fontWeight: '700', fontSize: TextScale.sm },

    sharingOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0,0,0,0.72)',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.three,
    },
    sharingText: {
      color: 'rgba(255,255,255,0.9)',
      fontSize: TextScale.sm,
      fontWeight: '600',
    },

    gameArea: { flex: 1, paddingHorizontal: Spacing.five, paddingBottom: Math.max(insets.bottom, 20) + Spacing.two },
    progressRow: { flexDirection: 'row', gap: 6, marginBottom: Spacing.four },
    progressDot: { flex: 1, height: 4, borderRadius: Radius.full, backgroundColor: 'rgba(255,255,255,0.15)' },
    progressDotDone: { backgroundColor: colors.primary },
    progressDotActive: { backgroundColor: 'rgba(255,255,255,0.55)' },

    imageWrap: {
      flex: 1,
      borderRadius: Radius.xl,
      overflow: 'hidden',
      backgroundColor: Colors.mediaBg,
      marginBottom: Spacing.five,
    },
    quizImage: { width: '100%', height: '100%' },
    imageFallback: {
      ...StyleSheet.absoluteFill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: Colors.mediaBg,
      gap: Spacing.two,
    },
    cancelShareBtn: {
      marginTop: Spacing.two,
      paddingHorizontal: Spacing.five,
      paddingVertical: Spacing.two,
      borderRadius: Radius.full,
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.3)',
    },
    cancelShareText: {
      color: 'rgba(255,255,255,0.9)',
      fontSize: TextScale.xs,
      fontWeight: '700',
    },

    prompt: { color: Colors.onMedia, fontSize: TextScale.base, fontWeight: '700', textAlign: 'center', marginBottom: Spacing.four },

    optionsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three, justifyContent: 'center' },
    optionBtn: {
      width: '46%',
      paddingVertical: Spacing.four,
      borderRadius: Radius.lg,
      backgroundColor: 'rgba(255,255,255,0.1)',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.2)',
      alignItems: 'center',
    },
    optionBtnCorrect: { backgroundColor: 'rgba(34,197,94,0.35)', borderColor: colors.success },
    optionBtnWrong: { backgroundColor: 'rgba(239,68,68,0.35)', borderColor: colors.error },
    optionText: { color: Colors.onMedia, fontSize: TextScale.lg, fontWeight: '800' },

    feedbackRow: {
      marginTop: Spacing.five,
      alignItems: 'center',
      gap: Spacing.three,
      paddingBottom: insets.bottom + Spacing.four,
    },
    feedbackText: { fontSize: TextScale.base, fontWeight: '700' },
    feedbackCorrect: { color: colors.success },
    feedbackWrong: { color: colors.error },
    feedbackDate: { fontSize: TextScale.xs, color: 'rgba(255,255,255,0.6)', fontWeight: '500' },
    nextBtn: {
      flexDirection: 'row', alignItems: 'center', gap: 6,
      backgroundColor: Colors.white,
      paddingHorizontal: Spacing.six, paddingVertical: Spacing.three,
      borderRadius: Radius.full,
    },
    nextBtnText: { color: Colors.mediaBg, fontWeight: '800', fontSize: TextScale.sm },
  });
