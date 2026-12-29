import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import Animated, {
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
import { FlatList, Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from '@/components/AppIcon';
import { GradientScrim } from '@/components/ui/GradientScrim';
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
};

const SPRING_CONFIG = { damping: 22, stiffness: 280, mass: 0.7 };
const MIN_SCALE = 1;
const MAX_SCALE = 4.5;
const DOUBLE_TAP_SCALE = 2.6;

type SlideProps = {
  item: LightboxMediaItem;
  index: number;
  slideWidth: number;
  slideHeight: number;
  isActive: boolean;
  isNearActive: boolean;
  onZoomChange: (zoomed: boolean) => void;
  onToggleChrome: () => void;
  onDismiss: () => void;
  onSwipeProgress: (ty: number) => void;
  renderCustomMedia?: (item: LightboxMediaItem, isActive: boolean, index: number) => React.ReactNode;
  loadingCurrent?: boolean;
};

function clampWorklet(val: number, min: number, max: number) {
  'worklet';
  return Math.max(min, Math.min(max, val));
}

const ZoomableSlide = React.memo(function ZoomableSlide({
  item,
  index,
  slideWidth,
  slideHeight,
  isActive,
  isNearActive,
  onZoomChange,
  onToggleChrome,
  onDismiss,
  onSwipeProgress,
  renderCustomMedia,
  loadingCurrent,
}: SlideProps) {
  const [imgLoading, setImgLoading] = useState(false);
  const [imgError, setImgError] = useState(false);

  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);
  const dismissTy = useSharedValue(0);
  const reportedZoom = useSharedValue(false);

  // Reset zoom cleanly when slide moves off-screen
  useEffect(() => {
    if (!isActive) {
      scale.value = withTiming(1, { duration: 150 });
      savedScale.value = 1;
      translateX.value = withTiming(0, { duration: 150 });
      translateY.value = withTiming(0, { duration: 150 });
      savedTx.value = 0;
      savedTy.value = 0;
      dismissTy.value = 0;
      if (reportedZoom.value) {
        reportedZoom.value = false;
        onZoomChange(false);
      }
    }
  }, [isActive, scale, savedScale, translateX, translateY, savedTx, savedTy, dismissTy, reportedZoom, onZoomChange]);

  const [zoomActiveForPan, setZoomActiveForPan] = useState(false);

  const setZoomReported = useCallback((zoomed: boolean) => {
    setZoomActiveForPan(zoomed);
    onZoomChange(zoomed);
  }, [onZoomChange]);

  const pinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .enabled(!item.isVideo && !item.isAudio && !item.isUnsupported)
        .onUpdate((e) => {
          const next = clampWorklet(savedScale.value * e.scale, 0.72, 5.2);
          // Focal-point zoom relative to screen center
          const focalX = e.focalX - slideWidth / 2;
          const focalY = e.focalY - slideHeight / 2;
          const ratio = next / savedScale.value;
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
          const isZoomed = next > 1.03;
          if (isZoomed !== reportedZoom.value) {
            reportedZoom.value = isZoomed;
            runOnJS(setZoomReported)(isZoomed);
          }
        })
        .onEnd(() => {
          const finalScale = clampWorklet(scale.value, MIN_SCALE, MAX_SCALE);
          if (finalScale <= 1.05) {
            scale.value = withSpring(1, SPRING_CONFIG);
            translateX.value = withSpring(0, SPRING_CONFIG);
            translateY.value = withSpring(0, SPRING_CONFIG);
            savedScale.value = 1;
            savedTx.value = 0;
            savedTy.value = 0;
            if (reportedZoom.value) {
              reportedZoom.value = false;
              runOnJS(setZoomReported)(false);
            }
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
          // Ensure scrollEnabled never stays permanently locked if Android cancels a pinch
          if (scale.value <= 1.05 && reportedZoom.value) {
            scale.value = withSpring(1, SPRING_CONFIG);
            translateX.value = withSpring(0, SPRING_CONFIG);
            translateY.value = withSpring(0, SPRING_CONFIG);
            savedScale.value = 1;
            savedTx.value = 0;
            savedTy.value = 0;
            reportedZoom.value = false;
            runOnJS(setZoomReported)(false);
          }
        }),
    [item.isVideo, item.isAudio, item.isUnsupported, slideWidth, slideHeight, scale, savedScale, translateX, translateY, savedTx, savedTy, reportedZoom, setZoomReported],
  );

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .minPointers(1)
        .maxPointers(2)
        .onStart(() => {
          cancelAnimation(translateX);
          cancelAnimation(translateY);
          savedTx.value = translateX.value;
          savedTy.value = translateY.value;
        })
        .onUpdate((e) => {
          if (scale.value > 1.03) {
            const maxX = (slideWidth * (scale.value - 1)) / 2;
            const maxY = (slideHeight * (scale.value - 1)) / 2;
            const rawX = savedTx.value + e.translationX;
            const rawY = savedTy.value + e.translationY;
            // Subtle rubber-band resistance beyond bounds
            const rubberX = rawX > maxX ? maxX + (rawX - maxX) * 0.25 : rawX < -maxX ? -maxX + (rawX + maxX) * 0.25 : rawX;
            const rubberY = rawY > maxY ? maxY + (rawY - maxY) * 0.25 : rawY < -maxY ? -maxY + (rawY + maxY) * 0.25 : rawY;
            translateX.value = rubberX;
            translateY.value = rubberY;
          } else if (e.translationY > 0 && Math.abs(e.translationY) > Math.abs(e.translationX) * 1.1) {
            dismissTy.value = e.translationY;
            runOnJS(onSwipeProgress)(e.translationY);
          }
        })
        .onEnd((e) => {
          if (scale.value > 1.03) {
            const maxX = (slideWidth * (scale.value - 1)) / 2;
            const maxY = (slideHeight * (scale.value - 1)) / 2;
            translateX.value = withDecay({
              velocity: e.velocityX,
              clamp: [-maxX, maxX],
              deceleration: 0.996,
            }, (finished) => {
              if (finished) savedTx.value = translateX.value;
            });
            translateY.value = withDecay({
              velocity: e.velocityY,
              clamp: [-maxY, maxY],
              deceleration: 0.996,
            }, (finished) => {
              if (finished) savedTy.value = translateY.value;
            });
            savedTx.value = clampWorklet(translateX.value, -maxX, maxX);
            savedTy.value = clampWorklet(translateY.value, -maxY, maxY);
          } else if (dismissTy.value > 110 || (dismissTy.value > 50 && e.velocityY > 650)) {
            dismissTy.value = withTiming(slideHeight, { duration: 190 }, (finished) => {
              if (finished) runOnJS(onDismiss)();
            });
          } else if (dismissTy.value > 0) {
            dismissTy.value = withSpring(0, SPRING_CONFIG);
            runOnJS(onSwipeProgress)(0);
          }
        }),
    [slideWidth, slideHeight, scale, translateX, translateY, savedTx, savedTy, dismissTy, onDismiss, onSwipeProgress],
  );

  // Only capture clear vertical swipe-down at 1× so horizontal paging wins immediately
  const verticalDismissPan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY([16, 9999])
        .failOffsetX([-8, 8])
        .onUpdate((e) => {
          if (scale.value <= 1.03 && e.translationY > 0) {
            dismissTy.value = e.translationY;
            runOnJS(onSwipeProgress)(e.translationY);
          }
        })
        .onEnd((e) => {
          if (scale.value > 1.03) return;
          if (dismissTy.value > 110 || (dismissTy.value > 45 && e.velocityY > 650)) {
            dismissTy.value = withTiming(slideHeight, { duration: 190 }, (finished) => {
              if (finished) runOnJS(onDismiss)();
            });
          } else {
            dismissTy.value = withSpring(0, SPRING_CONFIG);
            runOnJS(onSwipeProgress)(0);
          }
        })
        .onFinalize(() => {
          if (dismissTy.value > 0 && dismissTy.value <= 110) {
            dismissTy.value = withSpring(0, SPRING_CONFIG);
            runOnJS(onSwipeProgress)(0);
          }
        }),
    [slideHeight, scale, dismissTy, onDismiss, onSwipeProgress],
  );

  const doubleTap = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(2)
        .maxDuration(260)
        .maxDistance(12)
        .enabled(!item.isVideo && !item.isAudio && !item.isUnsupported)
        .onEnd((e) => {
          if (scale.value > 1.05) {
            scale.value = withSpring(1, SPRING_CONFIG);
            translateX.value = withSpring(0, SPRING_CONFIG);
            translateY.value = withSpring(0, SPRING_CONFIG);
            savedScale.value = 1;
            savedTx.value = 0;
            savedTy.value = 0;
            reportedZoom.value = false;
            runOnJS(setZoomReported)(false);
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
            reportedZoom.value = true;
            runOnJS(setZoomReported)(true);
          }
          runOnJS(hapticLight)();
        }),
    [item.isVideo, item.isAudio, item.isUnsupported, slideWidth, slideHeight, scale, savedScale, translateX, translateY, savedTx, savedTy, reportedZoom, setZoomReported],
  );

  const singleTap = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(1)
        .maxDistance(12)
        .onEnd(() => {
          runOnJS(onToggleChrome)();
        }),
    [onToggleChrome],
  );

  const isStaticImage = !item.isVideo && !item.isAudio && !item.isUnsupported;
  const finalGesture = useMemo(() => {
    if (!isStaticImage) return verticalDismissPan;
    const taps = Gesture.Exclusive(doubleTap, singleTap);
    if (zoomActiveForPan) {
      return Gesture.Simultaneous(pinchGesture, panGesture, taps);
    }
    return Gesture.Race(
      taps,
      Gesture.Simultaneous(pinchGesture, verticalDismissPan),
    );
  }, [isStaticImage, zoomActiveForPan, doubleTap, singleTap, pinchGesture, panGesture, verticalDismissPan]);

  const animatedMediaStyle = useAnimatedStyle(() => {
    const dismissScale = interpolate(dismissTy.value, [0, slideHeight * 0.6], [1, 0.78], Extrapolation.CLAMP);
    return {
      transform: [
        { translateX: translateX.value },
        { translateY: translateY.value + dismissTy.value },
        { scale: scale.value * dismissScale },
      ],
    };
  });

  // Avoid overflow:'hidden' on Android TextureVideoView slides so GPU clip layers
  // don't fight SurfaceTexture buffer swaps (prevents blinking/pulsing frames).
  const customAnimatedStyle = useAnimatedStyle(() => {
    if (dismissTy.value <= 0) {
      return {};
    }
    const dismissScale = interpolate(dismissTy.value, [0, slideHeight * 0.6], [1, 0.78], Extrapolation.CLAMP);
    return {
      transform: [
        { translateY: dismissTy.value },
        { scale: dismissScale },
      ],
    };
  });

  const slideBoxStyle = useMemo(
    () => ({ width: slideWidth, height: slideHeight }),
    [slideWidth, slideHeight],
  );

  if (renderCustomMedia && (item.isVideo || item.isAudio || item.isUnsupported)) {
    const shouldMountCustom = item.isVideo ? isActive : isNearActive;
    return (
      <GestureDetector gesture={verticalDismissPan}>
        <Animated.View style={[styles.slideCustom, slideBoxStyle, customAnimatedStyle]}>
          {shouldMountCustom ? renderCustomMedia(item, isActive, index) : (
            item.thumbUri ? (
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
            )
          )}
        </Animated.View>
      </GestureDetector>
    );
  }

  if (loadingCurrent && isActive && !item.uri && !item.thumbUri) {
    return (
      <View style={[styles.slide, slideBoxStyle]}>
        <ActivityIndicator size="large" color={Colors.onMedia} />
      </View>
    );
  }

  return (
    <GestureDetector gesture={finalGesture}>
      <Animated.View style={[styles.slide, slideBoxStyle, animatedMediaStyle]}>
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
      </Animated.View>
    </GestureDetector>
  );
});

/**
 * Zero-blink, gesture-first full-screen MediaLightbox.
 * - No prev/next arrow buttons (horizontal paging swipe).
 * - No zoom buttons (dynamic focal-point pinch + tap-point double-tap + momentum pan).
 * - Swipe down to dismiss with live shrink & backdrop fade.
 * - Stable React keys + thumbnail placeholder = zero blinking splash between photos.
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
}: MediaLightboxProps) {
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const [layoutSize, setLayoutSize] = useState({ width: winW, height: winH });
  const slideWidth = layoutSize.width > 0 ? layoutSize.width : winW;
  const slideHeight = layoutSize.height > 0 ? layoutSize.height : winH;

  const listRef = useRef<FlatList<LightboxMediaItem>>(null);
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const activeIndexRef = useRef(activeIndex);
  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);
  const [isZoomed, setIsZoomed] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);

  const backdropOpacity = useSharedValue(1);
  const chromeOpacity = useSharedValue(1);

  const wasVisibleRef = useRef(false);
  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      const safe = Math.max(0, Math.min(initialIndex, Math.max(0, items.length - 1)));
      activeIndexRef.current = safe;
      setActiveIndex(safe);
      setIsZoomed(false);
      setChromeVisible(true);
      backdropOpacity.value = 1;
      chromeOpacity.value = 1;
    }
    wasVisibleRef.current = visible;
  }, [visible, initialIndex, items.length, backdropOpacity, chromeOpacity]);

  // Keep activeIndex in bounds if items are deleted while the lightbox is open
  useEffect(() => {
    if (!visible || items.length === 0) return;
    setActiveIndex((prev) => (prev >= items.length ? items.length - 1 : prev));
  }, [visible, items.length]);

  // Prefetch adjacent images (i-2 .. i+2) for instant zero-blink swiping
  useEffect(() => {
    if (!visible || items.length === 0) return;
    for (let offset = -2; offset <= 2; offset++) {
      const target = items[activeIndex + offset];
      if (target && !target.isVideo && !target.isAudio && !target.isUnsupported && target.uri) {
        Image.prefetch(target.uri).catch(() => {});
      }
    }
  }, [visible, activeIndex, items]);

  const toggleChrome = useCallback(() => {
    setChromeVisible((prev) => {
      const next = !prev;
      chromeOpacity.value = withTiming(next ? 1 : 0, { duration: 190 });
      return next;
    });
  }, [chromeOpacity]);

  const handleSwipeProgress = useCallback((ty: number) => {
    const next = Math.max(0, Math.min(1, 1 - ty / (slideHeight * 0.45)));
    backdropOpacity.value = next;
    if (ty > 10) chromeOpacity.value = Math.max(0, 1 - ty / 80);
    else if (chromeVisible) chromeOpacity.value = 1;
  }, [slideHeight, backdropOpacity, chromeOpacity, chromeVisible]);

  const itemsLengthRef = useRef(items.length);
  const onIndexChangeRef = useRef(onIndexChange);
  useEffect(() => {
    itemsLengthRef.current = items.length;
  }, [items.length]);
  useEffect(() => {
    onIndexChangeRef.current = onIndexChange;
  }, [onIndexChange]);

  const commitIndex = useCallback((idx: number) => {
    if (typeof idx === 'number' && idx >= 0 && idx < itemsLengthRef.current && idx !== activeIndexRef.current) {
      activeIndexRef.current = idx;
      setActiveIndex(idx);
      onIndexChangeRef.current?.(idx);
    }
  }, []);

  const commitIndexRef = useRef(commitIndex);
  useEffect(() => {
    commitIndexRef.current = commitIndex;
  }, [commitIndex]);

  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: { index: number | null }[] }) => {
      const idx = viewableItems[0]?.index;
      if (typeof idx === 'number') {
        commitIndexRef.current(idx);
      }
    },
  ).current;

  const handleMomentumScrollEnd = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (slideWidth <= 0) return;
    const rawIdx = Math.round(e.nativeEvent.contentOffset.x / slideWidth);
    const clamped = Math.max(0, Math.min(rawIdx, Math.max(0, itemsLengthRef.current - 1)));
    commitIndex(clamped);
  }, [slideWidth, commitIndex]);

  const viewabilityConfig = useMemo(() => ({ itemVisiblePercentThreshold: 55 }), []);

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.value,
  }));

  const chromeStyle = useAnimatedStyle(() => ({
    opacity: chromeOpacity.value,
  }));

  const activeItem = items[activeIndex] ?? null;

  if (!visible || items.length === 0) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <GestureHandlerRootView
        style={styles.root}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          if (width > 0 && height > 0 && (Math.abs(width - layoutSize.width) > 1 || Math.abs(height - layoutSize.height) > 1)) {
            setLayoutSize({ width, height });
          }
        }}
      >
        <StatusBar barStyle="light-content" backgroundColor="transparent" translucent hidden={!chromeVisible} />

        <Animated.View style={[styles.backdrop, backdropStyle]} />

        <FlatList
          ref={listRef}
          data={items}
          keyExtractor={(item) => item.key}
          horizontal
          pagingEnabled
          directionalLockEnabled
          scrollEnabled={!isZoomed}
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={Math.max(0, Math.min(initialIndex, items.length - 1))}
          getItemLayout={(_, index) => ({
            length: slideWidth,
            offset: slideWidth * index,
            index,
          })}
          onScrollToIndexFailed={(info) => {
            setTimeout(() => {
              listRef.current?.scrollToOffset({ offset: info.index * slideWidth, animated: false });
            }, 60);
          }}
          windowSize={5}
          initialNumToRender={2}
          maxToRenderPerBatch={2}
          removeClippedSubviews={Platform.OS === 'android' ? false : true}
          onViewableItemsChanged={onViewableItemsChanged}
          onMomentumScrollEnd={handleMomentumScrollEnd}
          viewabilityConfig={viewabilityConfig}
          extraData={`${activeIndex}:${slideWidth}:${slideHeight}`}
          renderItem={({ item, index }) => (
            <ZoomableSlide
              item={item}
              index={index}
              slideWidth={slideWidth}
              slideHeight={slideHeight}
              isActive={index === activeIndex}
              isNearActive={Math.abs(index - activeIndex) <= 1}
              onZoomChange={setIsZoomed}
              onToggleChrome={toggleChrome}
              onDismiss={onClose}
              onSwipeProgress={handleSwipeProgress}
              renderCustomMedia={renderCustomMedia}
              loadingCurrent={loadingCurrent}
            />
          )}
        />

        {/* Minimal gesture-first top bar (no zoom buttons, no arrows) */}
        <Animated.View
          pointerEvents={chromeVisible ? 'box-none' : 'none'}
          style={[styles.topOverlay, chromeStyle]}
        >
          <GradientScrim direction="top" height={insets.top + 88} maxOpacity={0.78} />
          <View style={[styles.topBar, { paddingTop: insets.top + Spacing.two }]}>
            <TouchableOpacity
              onPress={onClose}
              style={styles.iconBtn}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Close preview"
            >
              <AppIcon androidName="close" iosName="xmark" color={Colors.onMedia} size={22} />
            </TouchableOpacity>

            <View style={styles.titleBlock}>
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

            <View style={styles.topRight}>
              {activeItem && renderHeaderExtra ? renderHeaderExtra(activeItem, activeIndex) : null}
              {activeItem && onShare ? (
                <TouchableOpacity
                  onPress={() => onShare(activeItem, activeIndex)}
                  style={styles.iconBtn}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Share"
                >
                  <AppIcon androidName="share" iosName="square.and.arrow.up" color={Colors.onMedia} size={19} />
                </TouchableOpacity>
              ) : null}
              {activeItem && onDownload ? (
                <TouchableOpacity
                  onPress={() => onDownload(activeItem, activeIndex)}
                  style={styles.iconBtn}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Save to device"
                >
                  <AppIcon androidName="download" iosName="arrow.down.circle" color={Colors.onMedia} size={21} />
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        </Animated.View>

        {/* Bottom metadata / optional action bar */}
        {activeItem && (activeItem.metaText || renderFooterExtra) ? (
          <Animated.View
            pointerEvents={chromeVisible ? 'box-none' : 'none'}
            style={[styles.bottomOverlay, chromeStyle]}
          >
            <GradientScrim direction="bottom" height={insets.bottom + 96} maxOpacity={0.78} />
            <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, Spacing.three) + Spacing.two }]}>
              {renderFooterExtra ? renderFooterExtra(activeItem, activeIndex) : (
                <Text style={styles.metaText} numberOfLines={1}>
                  {activeItem.metaText}
                </Text>
              )}
            </View>
          </Animated.View>
        ) : null}
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: Colors.mediaBg,
  },
  slide: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  slideCustom: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.mediaBg,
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
    zIndex: 20,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.14)',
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
    zIndex: 20,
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
