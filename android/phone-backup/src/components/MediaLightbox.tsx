import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import Animated, {
  SharedValue,
  cancelAnimation,
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDecay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from '@/components/AppIcon';
import { GradientScrim } from '@/components/ui/GradientScrim';
import { DownloadProgressPill } from '@/components/ui/DownloadProgressPill';
import { MediaDetailsDrawer, LightboxMediaDetails } from '@/components/MediaDetailsDrawer';
import { useDownloadProgress } from '@/utils/downloadProgressStore';
import { Colors, Radius, Spacing, TextScale } from '@/constants/theme';
import { hapticLight } from '@/utils/haptics';

export type LightboxMediaItem = {
  key: string;
  uri: string;
  thumbUri?: string;
  title?: string;
  subtitle?: string;
  metaText?: string;
  isVideo?: boolean;
  isAudio?: boolean;
  isUnsupported?: boolean;
  unsupportedNote?: string;
  raw?: any;
};

export type MediaLightboxProps = {
  visible: boolean;
  items: LightboxMediaItem[];
  initialIndex: number;
  onClose: () => void;
  onIndexChange?: (index: number) => void;
  onShare?: (item: LightboxMediaItem, index: number) => void;
  onDownload?: (item: LightboxMediaItem, index: number) => void;
  renderCustomMedia?: (item: LightboxMediaItem, isActive: boolean, index: number) => React.ReactNode;
  renderHeaderExtra?: (item: LightboxMediaItem, index: number) => React.ReactNode;
  renderFooterExtra?: (item: LightboxMediaItem, index: number) => React.ReactNode;
  loadingCurrent?: boolean;
  /** Optional async metadata loader (defaults to showing fields from `item.raw`). */
  loadDetails?: (item: LightboxMediaItem, index: number) => Promise<LightboxMediaDetails | null>;
  /** Label shown when backup SHA-256 verification hash is unavailable. */
  detailsSourceLabel?: string;
};

const SPRING_CONFIG = { damping: 24, stiffness: 300, mass: 0.75 };
const SNAP_TIMING = { duration: 190 };
const MIN_SCALE = 1;
const MAX_SCALE = 4.5;
const DOUBLE_TAP_SCALE = 2.6;
// Pan mode enum stored in a SharedValue (0 = undecided, 1 = zoom pan, 2 = horizontal page, 3 = vertical dismiss)
const MODE_NONE = 0;
const MODE_ZOOM_PAN = 1;
const MODE_HORIZONTAL = 2;
const MODE_DISMISS = 3;
const MODE_DETAILS = 4;

function clampWorklet(val: number, min: number, max: number) {
  'worklet';
  return Math.max(min, Math.min(max, val));
}

type ImageSlideProps = {
  item: LightboxMediaItem;
  index: number;
  slideWidth: number;
  slideHeight: number;
  isActive: boolean;
  itemCountSV: SharedValue<number>;
  baseIndexSV: SharedValue<number>;
  dragX: SharedValue<number>;
  dismissTy: SharedValue<number>;
  isDismissing: SharedValue<boolean>;
  backdropOpacity: SharedValue<number>;
  chromeOpacity: SharedValue<number>;
  chromeVisibleSV: SharedValue<boolean>;
  onCommitIndex: (idx: number) => void;
  onToggleChrome: () => void;
  onDismiss: () => void;
  onOpenDetails?: () => void;
  detailsOpenSV: SharedValue<boolean>;
  loadingCurrent?: boolean;
};

const SlidePositioner = React.memo(function SlidePositioner({
  index,
  slideWidth,
  baseIndexSV,
  dragX,
  children,
}: {
  index: number;
  slideWidth: number;
  baseIndexSV: SharedValue<number>;
  dragX: SharedValue<number>;
  children: React.ReactNode;
}) {
  const posStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (index - baseIndexSV.value) * slideWidth + dragX.value }],
  }));
  return (
    <Animated.View style={[styles.slideSlot, { width: slideWidth }, posStyle]} pointerEvents="box-none">
      {children}
    </Animated.View>
  );
});

const ZoomableImageSlide = React.memo(function ZoomableImageSlide({
  item,
  index,
  slideWidth,
  slideHeight,
  isActive,
  itemCountSV,
  baseIndexSV,
  dragX,
  dismissTy,
  isDismissing,
  backdropOpacity,
  chromeOpacity,
  chromeVisibleSV,
  onCommitIndex,
  onToggleChrome,
  onDismiss,
  onOpenDetails,
  detailsOpenSV,
  loadingCurrent,
}: ImageSlideProps) {
  const [imgLoading, setImgLoading] = useState(false);
  const [imgError, setImgError] = useState(false);

  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);
  const panMode = useSharedValue(MODE_NONE);
  const isAnimatingPage = useSharedValue(false);
  const isPinching = useSharedValue(false);

  // Reset zoom cleanly when slide moves off-screen
  useEffect(() => {
    if (!isActive) {
      cancelAnimation(scale);
      cancelAnimation(translateX);
      cancelAnimation(translateY);
      scale.value = 1;
      savedScale.value = 1;
      translateX.value = 0;
      translateY.value = 0;
      savedTx.value = 0;
      savedTy.value = 0;
      panMode.value = MODE_NONE;
      isPinching.value = false;
    }
  }, [isActive, scale, savedScale, translateX, translateY, savedTx, savedTy, panMode, isPinching]);

  const pinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .onStart(() => {
          'worklet';
          isPinching.value = true;
          cancelAnimation(scale);
          cancelAnimation(translateX);
          cancelAnimation(translateY);
          savedScale.value = scale.value;
          savedTx.value = translateX.value;
          savedTy.value = translateY.value;
          if (dragX.value !== 0) {
            dragX.value = withSpring(0, SPRING_CONFIG);
          }
        })
        .onUpdate((e) => {
          'worklet';
          const baseScale = savedScale.value > 0 ? savedScale.value : 1;
          const next = clampWorklet(baseScale * e.scale, 0.72, 5.2);
          const focalX = e.focalX - slideWidth / 2;
          const focalY = e.focalY - slideHeight / 2;
          const ratio = next / baseScale;
          const maxX = Math.max(0, (slideWidth * (next - 1)) / 2);
          const maxY = Math.max(0, (slideHeight * (next - 1)) / 2);

          scale.value = next;
          if (next > 1) {
            translateX.value = clampWorklet(focalX - (focalX - savedTx.value) * ratio, -maxX * 1.15, maxX * 1.15);
            translateY.value = clampWorklet(focalY - (focalY - savedTy.value) * ratio, -maxY * 1.15, maxY * 1.15);
          } else {
            translateX.value = 0;
            translateY.value = 0;
          }
        })
        .onEnd(() => {
          'worklet';
          isPinching.value = false;
          const finalScale = clampWorklet(scale.value, MIN_SCALE, MAX_SCALE);
          if (finalScale <= 1.05) {
            scale.value = withSpring(1, SPRING_CONFIG);
            translateX.value = withSpring(0, SPRING_CONFIG);
            translateY.value = withSpring(0, SPRING_CONFIG);
            savedScale.value = 1;
            savedTx.value = 0;
            savedTy.value = 0;
          } else {
            const maxX = (slideWidth * (finalScale - 1)) / 2;
            const maxY = (slideHeight * (finalScale - 1)) / 2;
            const clampedX = clampWorklet(translateX.value, -maxX, maxX);
            const clampedY = clampWorklet(translateY.value, -maxY, maxY);
            scale.value = withSpring(finalScale, SPRING_CONFIG);
            translateX.value = withSpring(clampedX, SPRING_CONFIG);
            translateY.value = withSpring(clampedY, SPRING_CONFIG);
            savedScale.value = finalScale;
            savedTx.value = clampedX;
            savedTy.value = clampedY;
          }
        })
        .onFinalize(() => {
          'worklet';
          isPinching.value = false;
          if (scale.value <= 1.05 && scale.value !== 1) {
            scale.value = withSpring(1, SPRING_CONFIG);
            translateX.value = withSpring(0, SPRING_CONFIG);
            translateY.value = withSpring(0, SPRING_CONFIG);
            savedScale.value = 1;
            savedTx.value = 0;
            savedTy.value = 0;
          }
        }),
    [slideWidth, slideHeight, scale, savedScale, translateX, translateY, savedTx, savedTy, isPinching, dragX],
  );

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .minPointers(1)
        .maxPointers(1)
        .minDistance(6)
        .onStart(() => {
          'worklet';
          if (isPinching.value || detailsOpenSV.value) return;
          cancelAnimation(translateX);
          cancelAnimation(translateY);
          cancelAnimation(dragX);
          cancelAnimation(dismissTy);
          savedTx.value = translateX.value;
          savedTy.value = translateY.value;
          isAnimatingPage.value = false;
          if (scale.value > 1.05) {
            panMode.value = MODE_ZOOM_PAN;
          } else {
            panMode.value = MODE_NONE;
          }
        })
        .onUpdate((e) => {
          'worklet';
          if (isPinching.value || e.numberOfPointers >= 2) return;
          if (scale.value > 1.05) {
            panMode.value = MODE_ZOOM_PAN;
            if (dragX.value !== 0) dragX.value = withSpring(0, SPRING_CONFIG);
          }
          if (panMode.value === MODE_ZOOM_PAN) {
            const maxX = Math.max(0, (slideWidth * (scale.value - 1)) / 2);
            const maxY = Math.max(0, (slideHeight * (scale.value - 1)) / 2);
            const rawX = savedTx.value + e.translationX;
            const rawY = savedTy.value + e.translationY;
            const rubberX =
              rawX > maxX ? maxX + (rawX - maxX) * 0.25 : rawX < -maxX ? -maxX + (rawX + maxX) * 0.25 : rawX;
            const rubberY =
              rawY > maxY ? maxY + (rawY - maxY) * 0.25 : rawY < -maxY ? -maxY + (rawY + maxY) * 0.25 : rawY;
            translateX.value = rubberX;
            translateY.value = rubberY;
            return;
          }

          if (panMode.value === MODE_NONE) {
            const absX = Math.abs(e.translationX);
            const absY = Math.abs(e.translationY);
            if (absX > 8 && absX >= absY * 0.9) {
              panMode.value = MODE_HORIZONTAL;
            } else if (e.translationY > 10 && absY > absX * 1.05) {
              panMode.value = MODE_DISMISS;
            } else if (onOpenDetails && e.translationY < -12 && absY > absX * 1.25) {
              panMode.value = MODE_DETAILS;
            } else {
              return;
            }
          }

          if (panMode.value === MODE_HORIZONTAL) {
            const cur = baseIndexSV.value;
            const maxIdx = Math.max(0, itemCountSV.value - 1);
            const atStart = cur <= 0 && e.translationX > 0;
            const atEnd = cur >= maxIdx && e.translationX < 0;
            dragX.value = atStart || atEnd ? e.translationX * 0.28 : e.translationX;
          } else if (panMode.value === MODE_DISMISS) {
            const ty = Math.max(0, e.translationY);
            dismissTy.value = ty;
            backdropOpacity.value = clampWorklet(1 - ty / (slideHeight * 0.45), 0, 1);
            if (ty > 10) {
              chromeOpacity.value = clampWorklet(1 - ty / 80, 0, 1);
            } else if (chromeVisibleSV.value) {
              chromeOpacity.value = 1;
            }
          }
        })
        .onEnd((e) => {
          'worklet';
          const mode = panMode.value;
          panMode.value = MODE_NONE;
          if (isPinching.value || detailsOpenSV.value) return;

          if (mode === MODE_ZOOM_PAN) {
            const maxX = Math.max(0, (slideWidth * (scale.value - 1)) / 2);
            const maxY = Math.max(0, (slideHeight * (scale.value - 1)) / 2);
            const clampedX = clampWorklet(translateX.value, -maxX, maxX);
            const clampedY = clampWorklet(translateY.value, -maxY, maxY);
            savedTx.value = clampedX;
            savedTy.value = clampedY;
            translateX.value = withDecay(
              { velocity: e.velocityX, clamp: [-maxX, maxX], deceleration: 0.996 },
              (finished) => {
                if (finished) savedTx.value = translateX.value;
              },
            );
            translateY.value = withDecay(
              { velocity: e.velocityY, clamp: [-maxY, maxY], deceleration: 0.996 },
              (finished) => {
                if (finished) savedTy.value = translateY.value;
              },
            );
            return;
          }

          if (mode === MODE_HORIZONTAL) {
            const cur = baseIndexSV.value;
            const maxIdx = Math.max(0, itemCountSV.value - 1);
            const threshold = slideWidth * 0.2;
            const goNext = cur < maxIdx && (e.translationX < -threshold || e.velocityX < -420);
            const goPrev = cur > 0 && (e.translationX > threshold || e.velocityX > 420);

            if (goNext) {
              const target = cur + 1;
              isAnimatingPage.value = true;
              dragX.value = withTiming(-slideWidth, SNAP_TIMING, (finished) => {
                if (finished) {
                  baseIndexSV.value = target;
                  dragX.value = 0;
                  runOnJS(onCommitIndex)(target);
                }
                isAnimatingPage.value = false;
              });
            } else if (goPrev) {
              const target = cur - 1;
              isAnimatingPage.value = true;
              dragX.value = withTiming(slideWidth, SNAP_TIMING, (finished) => {
                if (finished) {
                  baseIndexSV.value = target;
                  dragX.value = 0;
                  runOnJS(onCommitIndex)(target);
                }
                isAnimatingPage.value = false;
              });
            } else {
              dragX.value = withSpring(0, SPRING_CONFIG);
            }
            return;
          }

          if (mode === MODE_DETAILS) {
            if (onOpenDetails && (e.translationY < -70 || e.velocityY < -450)) {
              runOnJS(hapticLight)();
              runOnJS(onOpenDetails)();
            }
            return;
          }

          if (mode === MODE_DISMISS) {
            if (dismissTy.value > 100 || (dismissTy.value > 40 && e.velocityY > 550)) {
              isDismissing.value = true;
              backdropOpacity.value = withTiming(0, { duration: 190 });
              dismissTy.value = withTiming(slideHeight, { duration: 190 }, (finished) => {
                if (finished) {
                  runOnJS(onDismiss)();
                } else {
                  isDismissing.value = false;
                }
              });
            } else {
              dismissTy.value = withSpring(0, SPRING_CONFIG);
              backdropOpacity.value = withTiming(1, { duration: 180 });
              if (chromeVisibleSV.value) {
                chromeOpacity.value = withTiming(1, { duration: 180 });
              }
            }
          }
        })
        .onFinalize(() => {
          'worklet';
          panMode.value = MODE_NONE;
          if (!isAnimatingPage.value && dragX.value !== 0) {
            dragX.value = withSpring(0, SPRING_CONFIG);
          }
          if (!isDismissing.value && dismissTy.value !== 0) {
            dismissTy.value = withSpring(0, SPRING_CONFIG);
            backdropOpacity.value = withTiming(1, { duration: 180 });
            if (chromeVisibleSV.value) {
              chromeOpacity.value = withTiming(1, { duration: 180 });
            }
          }
        }),
    [
      slideWidth,
      slideHeight,
      scale,
      translateX,
      translateY,
      savedTx,
      savedTy,
      panMode,
      isAnimatingPage,
      itemCountSV,
      baseIndexSV,
      dragX,
      dismissTy,
      isDismissing,
      backdropOpacity,
      chromeOpacity,
      chromeVisibleSV,
      onCommitIndex,
      onDismiss,
      onOpenDetails,
      detailsOpenSV,
      isPinching,
    ],
  );

  const doubleTap = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(2)
        .maxDuration(260)
        .maxDistance(20)
        .onEnd((e, success) => {
          'worklet';
          if (!success) return;
          cancelAnimation(scale);
          cancelAnimation(translateX);
          cancelAnimation(translateY);
          if (scale.value > 1.05) {
            scale.value = withSpring(1, SPRING_CONFIG);
            translateX.value = withSpring(0, SPRING_CONFIG);
            translateY.value = withSpring(0, SPRING_CONFIG);
            savedScale.value = 1;
            savedTx.value = 0;
            savedTy.value = 0;
          } else {
            const target = DOUBLE_TAP_SCALE;
            const focalX = e.x - slideWidth / 2;
            const focalY = e.y - slideHeight / 2;
            const maxX = (slideWidth * (target - 1)) / 2;
            const maxY = (slideHeight * (target - 1)) / 2;
            const nextX = clampWorklet(-focalX * (target - 1), -maxX, maxX);
            const nextY = clampWorklet(-focalY * (target - 1), -maxY, maxY);

            scale.value = withSpring(target, SPRING_CONFIG);
            translateX.value = withSpring(nextX, SPRING_CONFIG);
            translateY.value = withSpring(nextY, SPRING_CONFIG);
            savedScale.value = target;
            savedTx.value = nextX;
            savedTy.value = nextY;
          }
          runOnJS(hapticLight)();
        }),
    [slideWidth, slideHeight, scale, savedScale, translateX, translateY, savedTx, savedTy],
  );

  const singleTap = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(1)
        .maxDistance(12)
        .onEnd((_e, success) => {
          'worklet';
          if (!success) return;
          runOnJS(onToggleChrome)();
        }),
    [onToggleChrome],
  );

  // SINGLE stable composed gesture tree — never changes structure on zoom state,
  // so RNGH never drops/reattaches handlers mid-gesture!
  const composedGesture = useMemo(
    () =>
      Gesture.Simultaneous(
        pinchGesture,
        panGesture,
        Gesture.Exclusive(doubleTap, singleTap),
      ),
    [pinchGesture, panGesture, doubleTap, singleTap],
  );

  const animatedMediaStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  const slideBoxStyle = useMemo(
    () => ({ width: slideWidth, height: slideHeight }),
    [slideWidth, slideHeight],
  );

  if (loadingCurrent && isActive && !item.uri && !item.thumbUri) {
    return (
      <View style={[styles.slide, slideBoxStyle]}>
        <ActivityIndicator size="large" color={Colors.onMedia} />
      </View>
    );
  }

  return (
    <GestureDetector gesture={composedGesture}>
      <View style={[styles.slide, slideBoxStyle]} collapsable={false}>
        <Animated.View style={[styles.slideInner, slideBoxStyle, animatedMediaStyle]}>
          {item.uri ? (
            <Image
              recyclingKey={item.key}
              source={{ uri: item.uri }}
              placeholder={item.thumbUri ? { uri: item.thumbUri } : undefined}
              placeholderContentFit="contain"
              style={slideBoxStyle}
              contentFit="contain"
              cachePolicy="memory-disk"
              transition={0}
              onLoadStart={() => {
                setImgError(false);
                if (!item.thumbUri) setImgLoading(true);
              }}
              onLoad={() => setImgLoading(false)}
              onError={() => {
                setImgLoading(false);
                setImgError(true);
              }}
            />
          ) : item.thumbUri ? (
            <Image
              recyclingKey={`${item.key}-thumb`}
              source={{ uri: item.thumbUri }}
              style={slideBoxStyle}
              contentFit="contain"
              cachePolicy="memory-disk"
              transition={0}
            />
          ) : (
            <View style={styles.center}>
              <AppIcon androidName="broken_image" iosName="photo" color="rgba(255,255,255,0.5)" size={44} />
            </View>
          )}
        </Animated.View>

        {imgLoading && !imgError && isActive ? (
          <View style={styles.cornerSpinner} pointerEvents="none">
            <ActivityIndicator size="small" color="rgba(255,255,255,0.85)" />
          </View>
        ) : null}

        {imgError && isActive ? (
          <View style={styles.errorOverlay} pointerEvents="none">
            <AppIcon androidName="broken_image" iosName="exclamationmark.triangle" color="rgba(255,255,255,0.75)" size={36} />
            <Text style={styles.errorText}>Could not load image</Text>
          </View>
        ) : null}
      </View>
    </GestureDetector>
  );
});

type CustomSlideProps = {
  item: LightboxMediaItem;
  index: number;
  slideWidth: number;
  slideHeight: number;
  isActive: boolean;
  isNearActive: boolean;
  bottomExclude: number;
  itemCountSV: SharedValue<number>;
  baseIndexSV: SharedValue<number>;
  dragX: SharedValue<number>;
  dismissTy: SharedValue<number>;
  isDismissing: SharedValue<boolean>;
  backdropOpacity: SharedValue<number>;
  chromeOpacity: SharedValue<number>;
  chromeVisibleSV: SharedValue<boolean>;
  onCommitIndex: (idx: number) => void;
  onToggleChrome: () => void;
  onDismiss: () => void;
  onOpenDetails?: () => void;
  detailsOpenSV: SharedValue<boolean>;
  renderCustomMedia: (item: LightboxMediaItem, isActive: boolean, index: number) => React.ReactNode;
};

/**
 * Custom media slide (video / audio / unsupported).
 * CRITICAL: renderCustomMedia is NEVER wrapped inside a GestureDetector,
 * so ALL video control buttons (Mute, -10s, Play/Pause, +10s, Fullscreen),
 * the seekbar, and AudioPlayer's Play/Pause button receive 100% direct native
 * touches. A transparent sibling GestureDetector covers only the non-control
 * media zone so horizontal paging, vertical dismiss, and tap-to-toggle-chrome
 * all work smoothly alongside every control.
 */
const CustomMediaSlide = React.memo(function CustomMediaSlide({
  item,
  index,
  slideWidth,
  slideHeight,
  isActive,
  isNearActive,
  bottomExclude,
  itemCountSV,
  baseIndexSV,
  dragX,
  dismissTy,
  isDismissing,
  backdropOpacity,
  chromeOpacity,
  chromeVisibleSV,
  onCommitIndex,
  onToggleChrome,
  onDismiss,
  onOpenDetails,
  detailsOpenSV,
  renderCustomMedia,
}: CustomSlideProps) {
  const panMode = useSharedValue(MODE_NONE);
  const isAnimatingPage = useSharedValue(false);

  const makeSwipeGesture = useCallback(
    (allowTap: boolean) => {
      const pan = Gesture.Pan()
        .minDistance(10)
        .onStart(() => {
          'worklet';
          cancelAnimation(dragX);
          cancelAnimation(dismissTy);
          panMode.value = MODE_NONE;
          isAnimatingPage.value = false;
        })
        .onUpdate((e) => {
          'worklet';
          if (detailsOpenSV.value) return;
          if (panMode.value === MODE_NONE) {
            const absX = Math.abs(e.translationX);
            const absY = Math.abs(e.translationY);
            if (absX > 10 && absX >= absY * 0.9) {
              panMode.value = MODE_HORIZONTAL;
            } else if (e.translationY > 12 && absY > absX * 1.05) {
              panMode.value = MODE_DISMISS;
            } else if (onOpenDetails && e.translationY < -14 && absY > absX * 1.25) {
              panMode.value = MODE_DETAILS;
            } else {
              return;
            }
          }
          if (panMode.value === MODE_HORIZONTAL) {
            const cur = baseIndexSV.value;
            const maxIdx = Math.max(0, itemCountSV.value - 1);
            const atStart = cur <= 0 && e.translationX > 0;
            const atEnd = cur >= maxIdx && e.translationX < 0;
            dragX.value = atStart || atEnd ? e.translationX * 0.28 : e.translationX;
          } else if (panMode.value === MODE_DISMISS) {
            const ty = Math.max(0, e.translationY);
            dismissTy.value = ty;
            backdropOpacity.value = clampWorklet(1 - ty / (slideHeight * 0.45), 0, 1);
            if (ty > 10) {
              chromeOpacity.value = clampWorklet(1 - ty / 80, 0, 1);
            } else if (chromeVisibleSV.value) {
              chromeOpacity.value = 1;
            }
          }
        })
        .onEnd((e) => {
          'worklet';
          const mode = panMode.value;
          panMode.value = MODE_NONE;
          if (mode === MODE_HORIZONTAL) {
            const cur = baseIndexSV.value;
            const maxIdx = Math.max(0, itemCountSV.value - 1);
            const threshold = slideWidth * 0.2;
            const goNext = cur < maxIdx && (e.translationX < -threshold || e.velocityX < -420);
            const goPrev = cur > 0 && (e.translationX > threshold || e.velocityX > 420);
            if (goNext) {
              const target = cur + 1;
              isAnimatingPage.value = true;
              dragX.value = withTiming(-slideWidth, SNAP_TIMING, (finished) => {
                if (finished) {
                  baseIndexSV.value = target;
                  dragX.value = 0;
                  runOnJS(onCommitIndex)(target);
                }
                isAnimatingPage.value = false;
              });
            } else if (goPrev) {
              const target = cur - 1;
              isAnimatingPage.value = true;
              dragX.value = withTiming(slideWidth, SNAP_TIMING, (finished) => {
                if (finished) {
                  baseIndexSV.value = target;
                  dragX.value = 0;
                  runOnJS(onCommitIndex)(target);
                }
                isAnimatingPage.value = false;
              });
            } else {
              dragX.value = withSpring(0, SPRING_CONFIG);
            }
          } else if (mode === MODE_DETAILS) {
            if (onOpenDetails && (e.translationY < -70 || e.velocityY < -450)) {
              runOnJS(hapticLight)();
              runOnJS(onOpenDetails)();
            }
          } else if (mode === MODE_DISMISS) {
            if (dismissTy.value > 100 || (dismissTy.value > 40 && e.velocityY > 550)) {
              isDismissing.value = true;
              backdropOpacity.value = withTiming(0, { duration: 190 });
              dismissTy.value = withTiming(slideHeight, { duration: 190 }, (finished) => {
                if (finished) runOnJS(onDismiss)();
                else isDismissing.value = false;
              });
            } else {
              dismissTy.value = withSpring(0, SPRING_CONFIG);
              backdropOpacity.value = withTiming(1, { duration: 180 });
              if (chromeVisibleSV.value) {
                chromeOpacity.value = withTiming(1, { duration: 180 });
              }
            }
          }
        })
        .onFinalize(() => {
          'worklet';
          panMode.value = MODE_NONE;
          if (!isAnimatingPage.value && dragX.value !== 0) {
            dragX.value = withSpring(0, SPRING_CONFIG);
          }
          if (!isDismissing.value && dismissTy.value !== 0) {
            dismissTy.value = withSpring(0, SPRING_CONFIG);
            backdropOpacity.value = withTiming(1, { duration: 180 });
            if (chromeVisibleSV.value) {
              chromeOpacity.value = withTiming(1, { duration: 180 });
            }
          }
        });

      if (!allowTap) return pan;
      const tap = Gesture.Tap()
        .maxDistance(12)
        .onEnd((_e, success) => {
          'worklet';
          if (!success) return;
          runOnJS(onToggleChrome)();
        });
      return Gesture.Race(pan, tap);
    },
    [
      slideWidth,
      slideHeight,
      panMode,
      isAnimatingPage,
      itemCountSV,
      baseIndexSV,
      dragX,
      dismissTy,
      isDismissing,
      backdropOpacity,
      chromeOpacity,
      chromeVisibleSV,
      onCommitIndex,
      onToggleChrome,
      onDismiss,
      onOpenDetails,
      detailsOpenSV,
    ],
  );

  const mainSwipeGesture = useMemo(() => makeSwipeGesture(true), [makeSwipeGesture]);
  const secondarySwipeGesture = useMemo(() => makeSwipeGesture(false), [makeSwipeGesture]);

  const slideBoxStyle = useMemo(
    () => ({ width: slideWidth, height: slideHeight }),
    [slideWidth, slideHeight],
  );

  const shouldMountCustom = item.isVideo ? isActive : isNearActive;

  return (
    <View style={[styles.slideCustom, slideBoxStyle]} collapsable={false}>
      {shouldMountCustom ? (
        renderCustomMedia(item, isActive, index)
      ) : item.thumbUri ? (
        <Image
          source={{ uri: item.thumbUri }}
          style={slideBoxStyle}
          contentFit="contain"
          transition={0}
          cachePolicy="memory-disk"
        />
      ) : (
        <View style={styles.center}>
          <AppIcon androidName="videocam" iosName="video" color="rgba(255,255,255,0.45)" size={42} />
        </View>
      )}

      {/* Non-overlapping transparent swipe overlays: NEVER cover video controls or audio play button */}
      {isActive && item.isVideo ? (
        <GestureDetector gesture={mainSwipeGesture}>
          <View
            style={[styles.swipeOverlay, { top: 0, bottom: bottomExclude }]}
            collapsable={false}
          />
        </GestureDetector>
      ) : isActive && item.isAudio ? (
        <>
          <GestureDetector gesture={mainSwipeGesture}>
            <View
              style={[styles.swipeOverlay, { top: 0, height: slideHeight * 0.2 }]}
              collapsable={false}
            />
          </GestureDetector>
          <GestureDetector gesture={secondarySwipeGesture}>
            <View
              style={[styles.swipeOverlay, { bottom: 0, height: slideHeight * 0.16 }]}
              collapsable={false}
            />
          </GestureDetector>
        </>
      ) : isActive ? (
        <GestureDetector gesture={mainSwipeGesture}>
          <View style={styles.swipeOverlayFull} collapsable={false} />
        </GestureDetector>
      ) : null}
    </View>
  );
});

/**
 * Zero-blink, gesture-first full-screen MediaLightbox powered by a windowed
 * 3-slide UI-thread Reanimated pager.
 * - No FlatList fighting gesture handlers on Android.
 * - Untransformed GestureDetector with a single stable composed gesture tree.
 * - Video/audio controls and top/bottom chrome sit OUTSIDE every GestureDetector.
 */
export function MediaLightbox({
  visible,
  items,
  initialIndex,
  onClose,
  onIndexChange,
  onShare,
  onDownload,
  renderCustomMedia,
  renderHeaderExtra,
  renderFooterExtra,
  loadingCurrent,
  loadDetails,
  detailsSourceLabel,
}: MediaLightboxProps) {
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const [layoutSize, setLayoutSize] = useState({ width: winW, height: winH });
  const slideWidth = layoutSize.width > 0 ? layoutSize.width : winW;
  const slideHeight = layoutSize.height > 0 ? layoutSize.height : winH;

  const safeInitial = Math.max(0, Math.min(initialIndex, Math.max(0, items.length - 1)));
  const [activeIndex, setActiveIndex] = useState(safeInitial);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [detailsVisible, setDetailsVisible] = useState(false);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsData, setDetailsData] = useState<LightboxMediaDetails | null>(null);
  const detailsGenRef = useRef(0);
  const detailsOpenSV = useSharedValue(false);

  useEffect(() => {
    detailsOpenSV.value = detailsVisible;
  }, [detailsVisible, detailsOpenSV]);

  const itemCountSV = useSharedValue(items.length);
  const baseIndexSV = useSharedValue(safeInitial);
  const dragX = useSharedValue(0);
  const dismissTy = useSharedValue(0);
  const isDismissing = useSharedValue(false);
  const backdropOpacity = useSharedValue(1);
  const chromeOpacity = useSharedValue(1);
  const chromeVisibleSV = useSharedValue(true);

  useEffect(() => {
    itemCountSV.value = items.length;
  }, [items.length, itemCountSV]);

  const wasVisibleRef = useRef(false);
  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      const safe = Math.max(0, Math.min(initialIndex, Math.max(0, items.length - 1)));
      cancelAnimation(dragX);
      cancelAnimation(dismissTy);
      cancelAnimation(backdropOpacity);
      cancelAnimation(chromeOpacity);
      setActiveIndex(safe);
      baseIndexSV.value = safe;
      dragX.value = 0;
      dismissTy.value = 0;
      isDismissing.value = false;
      setChromeVisible(true);
      chromeVisibleSV.value = true;
      setDetailsVisible(false);
      setDetailsData(null);
      detailsOpenSV.value = false;
      backdropOpacity.value = 1;
      chromeOpacity.value = 1;
    }
    wasVisibleRef.current = visible;
  }, [
    visible,
    initialIndex,
    items.length,
    baseIndexSV,
    dragX,
    dismissTy,
    isDismissing,
    backdropOpacity,
    chromeOpacity,
    chromeVisibleSV,
    detailsOpenSV,
  ]);

  // Keep activeIndex in bounds if items are deleted while the lightbox is open
  useEffect(() => {
    if (!visible || items.length === 0) return;
    if (activeIndex >= items.length) {
      const next = items.length - 1;
      setActiveIndex(next);
      baseIndexSV.value = next;
      dragX.value = 0;
    }
  }, [visible, items.length, activeIndex, baseIndexSV, dragX]);

  // Prefetch adjacent images prioritizing immediate neighbors after the active
  // slide starts loading, so tapping a thumbnail never contends with 4 extra
  // downloads at the exact same instant.
  useEffect(() => {
    if (!visible || items.length === 0) return;
    let cancelled = false;
    const nearTimer = setTimeout(() => {
      if (cancelled) return;
      for (const offset of [1, -1]) {
        const target = items[activeIndex + offset];
        if (target && !target.isVideo && !target.isAudio && !target.isUnsupported && target.uri) {
          Image.prefetch(target.uri, 'memory-disk').catch(() => {});
        }
      }
    }, 60);
    const farTimer = setTimeout(() => {
      if (cancelled) return;
      for (const offset of [2, -2]) {
        const target = items[activeIndex + offset];
        if (target && !target.isVideo && !target.isAudio && !target.isUnsupported && target.uri) {
          Image.prefetch(target.uri, 'memory-disk').catch(() => {});
        }
      }
    }, 280);
    return () => {
      cancelled = true;
      clearTimeout(nearTimer);
      clearTimeout(farTimer);
    };
  }, [visible, activeIndex, items]);

  const onIndexChangeRef = useRef(onIndexChange);
  useEffect(() => {
    onIndexChangeRef.current = onIndexChange;
  }, [onIndexChange]);

  const itemsLengthRef = useRef(items.length);
  useEffect(() => {
    itemsLengthRef.current = items.length;
  }, [items.length]);

  const commitIndex = useCallback((idx: number) => {
    if (typeof idx === 'number' && idx >= 0 && idx < itemsLengthRef.current) {
      setActiveIndex(idx);
      onIndexChangeRef.current?.(idx);
    }
  }, []);

  const toggleChrome = useCallback(() => {
    setChromeVisible((prev) => {
      const next = !prev;
      chromeVisibleSV.value = next;
      chromeOpacity.value = withTiming(next ? 1 : 0, { duration: 190 });
      return next;
    });
  }, [chromeOpacity, chromeVisibleSV]);

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.value,
  }));

  const chromeStyle = useAnimatedStyle(() => ({
    opacity: chromeOpacity.value,
  }));

  const pagerDismissStyle = useAnimatedStyle(() => {
    if (dismissTy.value <= 0) {
      return { transform: [{ translateY: 0 }, { scale: 1 }] };
    }
    const dismissScale = interpolate(dismissTy.value, [0, slideHeight * 0.6], [1, 0.78], Extrapolation.CLAMP);
    return {
      transform: [
        { translateY: dismissTy.value },
        { scale: dismissScale },
      ],
    };
  });

  const activeItem = items[activeIndex] ?? null;
  const videoBottomExclude = insets.bottom + 150;
  const dlProgress = useDownloadProgress();
  const isDownloadingActive = dlProgress?.status === 'preparing' || dlProgress?.status === 'downloading';

  const buildFallbackDetails = useCallback((item: LightboxMediaItem | null): LightboxMediaDetails | null => {
    if (!item) return null;
    const raw = (item.raw && typeof item.raw === 'object') ? item.raw : {};
    return {
      filename: raw.name || item.title || (typeof raw.path === 'string' ? raw.path.split('/').pop() : undefined),
      relativePath: raw.relativePath || raw.path,
      size: typeof raw.size === 'number' ? raw.size : undefined,
      modified_time: raw.modified_time ?? raw.modifiedTime ?? null,
      uploaded_time: raw.uploaded_time ?? null,
      duration: raw.duration_sec ?? raw.duration ?? undefined,
      sha256: typeof raw.sha256 === 'string' ? raw.sha256 : null,
      backup_verified: typeof raw.sha256 === 'string' && raw.sha256.length > 0,
    };
  }, []);

  const openDetails = useCallback(() => {
    if (!activeItem) return;
    setDetailsVisible(true);
    const fallback = buildFallbackDetails(activeItem);
    setDetailsData(fallback);
    if (!loadDetails) {
      setDetailsLoading(false);
      return;
    }
    const gen = ++detailsGenRef.current;
    setDetailsLoading(true);
    loadDetails(activeItem, activeIndex)
      .then((res) => {
        if (gen !== detailsGenRef.current) return;
        if (res) {
          setDetailsData({ ...fallback, ...res });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (gen === detailsGenRef.current) setDetailsLoading(false);
      });
  }, [activeItem, activeIndex, buildFallbackDetails, loadDetails]);

  const closeDetails = useCallback(() => {
    detailsGenRef.current += 1;
    setDetailsVisible(false);
    setDetailsLoading(false);
  }, []);

  // Close drawer safely when active slide changes
  useEffect(() => {
    if (detailsVisible) {
      closeDetails();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex]);

  if (!visible || items.length === 0) return null;

  // Render strictly activeIndex - 1 .. activeIndex + 1 for instant swiping + low memory
  const visibleIndices: number[] = [];
  for (let i = Math.max(0, activeIndex - 1); i <= Math.min(items.length - 1, activeIndex + 1); i++) {
    visibleIndices.push(i);
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (detailsVisible) closeDetails();
        else onClose();
      }}
      statusBarTranslucent
    >
      <GestureHandlerRootView
        unstable_forceActive
        style={styles.root}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          if (
            width > 0 &&
            height > 0 &&
            (Math.abs(width - layoutSize.width) > 1 || Math.abs(height - layoutSize.height) > 1)
          ) {
            cancelAnimation(dragX);
            dragX.value = 0;
            setLayoutSize({ width, height });
          }
        }}
      >
        <StatusBar barStyle="light-content" backgroundColor="transparent" translucent hidden={!chromeVisible} />

        <Animated.View style={[styles.backdrop, backdropStyle]} />

        {/* Windowed 3-slide UI-thread horizontal pager */}
        <Animated.View style={[styles.pagerLayer, pagerDismissStyle]} pointerEvents="box-none">
          {visibleIndices.map((idx) => {
            const item = items[idx];
            if (!item) return null;
            const isActive = idx === activeIndex;
            const isNearActive = Math.abs(idx - activeIndex) <= 1;
            const isCustom = Boolean(renderCustomMedia && (item.isVideo || item.isAudio || item.isUnsupported));

            return (
              <SlidePositioner
                key={item.key}
                index={idx}
                slideWidth={slideWidth}
                baseIndexSV={baseIndexSV}
                dragX={dragX}
              >
                {isCustom ? (
                  <CustomMediaSlide
                    item={item}
                    index={idx}
                    slideWidth={slideWidth}
                    slideHeight={slideHeight}
                    isActive={isActive}
                    isNearActive={isNearActive}
                    bottomExclude={videoBottomExclude}
                    itemCountSV={itemCountSV}
                    baseIndexSV={baseIndexSV}
                    dragX={dragX}
                    dismissTy={dismissTy}
                    isDismissing={isDismissing}
                    backdropOpacity={backdropOpacity}
                    chromeOpacity={chromeOpacity}
                    chromeVisibleSV={chromeVisibleSV}
                    onCommitIndex={commitIndex}
                    onToggleChrome={toggleChrome}
                    onDismiss={onClose}
                    onOpenDetails={openDetails}
                    detailsOpenSV={detailsOpenSV}
                    renderCustomMedia={renderCustomMedia!}
                  />
                ) : (
                  <ZoomableImageSlide
                    item={item}
                    index={idx}
                    slideWidth={slideWidth}
                    slideHeight={slideHeight}
                    isActive={isActive}
                    itemCountSV={itemCountSV}
                    baseIndexSV={baseIndexSV}
                    dragX={dragX}
                    dismissTy={dismissTy}
                    isDismissing={isDismissing}
                    backdropOpacity={backdropOpacity}
                    chromeOpacity={chromeOpacity}
                    chromeVisibleSV={chromeVisibleSV}
                    onCommitIndex={commitIndex}
                    onToggleChrome={toggleChrome}
                    onDismiss={onClose}
                    onOpenDetails={openDetails}
                    detailsOpenSV={detailsOpenSV}
                    loadingCurrent={loadingCurrent}
                  />
                )}
              </SlidePositioner>
            );
          })}
        </Animated.View>

        {/* Minimal gesture-first top bar (OUTSIDE every GestureDetector) */}
        <Animated.View
          pointerEvents={chromeVisible ? 'box-none' : 'none'}
          style={[styles.topOverlay, chromeStyle]}
        >
          <GradientScrim direction="top" height={insets.top + 88} maxOpacity={0.78} />
          <View style={[styles.topBar, { paddingTop: insets.top + Spacing.two }]} pointerEvents="box-none">
            <TouchableOpacity
              onPress={onClose}
              style={styles.iconBtn}
              hitSlop={10}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel="Close preview"
            >
              <AppIcon androidName="close" iosName="xmark" color={Colors.onMedia} size={22} />
            </TouchableOpacity>

            <View style={styles.titleBlock} pointerEvents="none">
              {activeItem?.title ? (
                <Text style={styles.titleText} numberOfLines={1}>
                  {activeItem.title}
                </Text>
              ) : null}
              <Text style={styles.counterText} numberOfLines={1}>
                {items.length > 1 ? `${activeIndex + 1} / ${items.length}` : ''}
                {items.length > 1 && activeItem?.subtitle ? ' · ' : ''}
                {activeItem?.subtitle || ''}
              </Text>
            </View>

            <View style={styles.topRight} pointerEvents="box-none">
              {activeItem && renderHeaderExtra ? renderHeaderExtra(activeItem, activeIndex) : null}
              {activeItem ? (
                <TouchableOpacity
                  onPress={openDetails}
                  style={styles.iconBtn}
                  hitSlop={8}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel="Media details"
                >
                  <AppIcon androidName="info_outline" iosName="info.circle" color={Colors.onMedia} size={20} />
                </TouchableOpacity>
              ) : null}
              {activeItem && onShare ? (
                <TouchableOpacity
                  onPress={() => onShare(activeItem, activeIndex)}
                  style={styles.iconBtn}
                  hitSlop={8}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel="Share"
                >
                  <AppIcon androidName="share" iosName="square.and.arrow.up" color={Colors.onMedia} size={19} />
                </TouchableOpacity>
              ) : null}
              {activeItem && onDownload ? (
                <TouchableOpacity
                  onPress={() => onDownload(activeItem, activeIndex)}
                  disabled={isDownloadingActive}
                  style={styles.iconBtn}
                  hitSlop={8}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel={isDownloadingActive ? 'Saving to device' : 'Save to device'}
                >
                  {isDownloadingActive ? (
                    <ActivityIndicator size="small" color={Colors.onMedia} />
                  ) : (
                    <AppIcon androidName="download" iosName="arrow.down.circle" color={Colors.onMedia} size={21} />
                  )}
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        </Animated.View>

        {/* Bottom metadata / optional action bar (OUTSIDE every GestureDetector) */}
        {activeItem && (activeItem.metaText || renderFooterExtra) ? (
          <Animated.View
            pointerEvents={chromeVisible ? 'box-none' : 'none'}
            style={[styles.bottomOverlay, chromeStyle]}
          >
            <GradientScrim direction="bottom" height={insets.bottom + 96} maxOpacity={0.78} />
            <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, Spacing.three) + Spacing.two }]}>
              {renderFooterExtra ? (
                renderFooterExtra(activeItem, activeIndex)
              ) : (
                <Text style={styles.metaText} numberOfLines={1}>
                  {activeItem.metaText}
                </Text>
              )}
            </View>
          </Animated.View>
        ) : null}
        {/* Floating download progress pill visible directly inside the preview modal */}
        <DownloadProgressPill topOffset={insets.top + 66} onMedia />

        <MediaDetailsDrawer
          visible={detailsVisible}
          loading={detailsLoading}
          title={activeItem?.title}
          sourceLabel={detailsSourceLabel}
          details={detailsData}
          onClose={closeDetails}
          onNavigatePlaces={() => {
            closeDetails();
            onClose();
          }}
        />
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    overflow: 'hidden',
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: Colors.mediaBg,
  },
  pagerLayer: {
    ...StyleSheet.absoluteFill,
  },
  slideSlot: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
  },
  slide: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  slideInner: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  slideCustom: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.mediaBg,
  },
  swipeOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 10,
  },
  swipeOverlayFull: {
    ...StyleSheet.absoluteFill,
    zIndex: 10,
  },
  fullMedia: {
    width: '100%',
    height: '100%',
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cornerSpinner: {
    position: 'absolute',
    bottom: 92,
    alignSelf: 'center',
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorOverlay: {
    position: 'absolute',
    alignItems: 'center',
    gap: Spacing.two,
  },
  errorText: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: TextScale.sm,
    fontWeight: '600',
  },
  topOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 50,
    elevation: 50,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
  },
  iconBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
  },
  titleText: {
    color: Colors.onMedia,
    fontSize: TextScale.sm,
    fontWeight: '700',
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  counterText: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: TextScale.xs,
    fontWeight: '600',
    marginTop: 1,
  },
  topRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  bottomOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 50,
    elevation: 50,
  },
  bottomBar: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.five,
    paddingTop: Spacing.three,
  },
  metaText: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: TextScale.xs,
    fontWeight: '600',
    textAlign: 'center',
  },
});

// Keep Radius imported cleanly in case future footer chips use it
export const _lightboxRadius = Radius;
