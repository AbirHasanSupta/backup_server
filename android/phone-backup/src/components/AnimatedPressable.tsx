import React, { useCallback } from 'react';
import { Pressable, ViewStyle, StyleProp } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useReducedMotion,
  withSpring,
  interpolate,
} from 'react-native-reanimated';
import { hapticLight, hapticLongPress } from '@/utils/haptics';

interface AnimatedPressableProps {
  children?: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  style?: StyleProp<ViewStyle>;
  scaleDown?: number;
  disabled?: boolean;
  hitSlop?: number;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityRole?: 'button' | 'link' | 'checkbox' | 'radio';
  accessibilitySelected?: boolean;
  delayLongPress?: number;
  id?: string;
  haptic?: boolean;
}

const SPRING_CONFIG = { damping: 15, stiffness: 400, mass: 0.5 };
const AnimatedRNPressable = Animated.createAnimatedComponent(Pressable);

export function AnimatedPressable({
  children,
  onPress,
  onLongPress,
  style,
  scaleDown = 0.97,
  disabled = false,
  hitSlop = 0,
  accessibilityLabel,
  accessibilityHint,
  accessibilityRole = 'button',
  accessibilitySelected,
  delayLongPress = 350,
  id,
  haptic = false,
}: AnimatedPressableProps) {
  const reducedMotion = useReducedMotion();
  const pressed = useSharedValue(0);

  const handlePressIn = useCallback(() => {
    pressed.value = withSpring(1, SPRING_CONFIG);
  }, [pressed]);

  const handlePressOut = useCallback(() => {
    pressed.value = withSpring(0, SPRING_CONFIG);
  }, [pressed]);

  const handlePress = useCallback(() => {
    if (haptic) hapticLight();
    onPress?.();
  }, [haptic, onPress]);

  const handleLongPress = useCallback(() => {
    if (!onLongPress) return;
    hapticLongPress();
    onLongPress();
  }, [onLongPress]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { scale: reducedMotion ? 1 : interpolate(pressed.value, [0, 1], [1, scaleDown]) },
    ],
    opacity: disabled ? 0.45 : interpolate(pressed.value, [0, 1], [1, 0.85]),
  }));

  return (
    <AnimatedRNPressable
      nativeID={id}
      testID={id}
      onPress={handlePress}
      onLongPress={onLongPress ? handleLongPress : undefined}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      delayLongPress={delayLongPress}
      disabled={disabled}
      hitSlop={hitSlop > 0 ? hitSlop : undefined}
      accessible
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityRole={accessibilityRole}
      accessibilityState={
        accessibilitySelected !== undefined
          ? { disabled, selected: accessibilitySelected }
          : { disabled }
      }
      style={[style, animatedStyle]}
    >
      {children}
    </AnimatedRNPressable>
  );
}
