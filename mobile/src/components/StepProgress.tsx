import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/design/theme';
import { useMotion } from './motion';

// Visual bar only: the runner's own progress text carries the spoken "Step x of y".
export function StepProgress({ current, total }: { current: number; total: number }) {
  const { palette } = useAppTheme();
  const ratio = total > 0 ? Math.min(Math.max(current / total, 0), 1) : 0;
  // The bar slides to its new step; width is a layout prop so it runs on the JS driver (a 6pt bar, no jank).
  const { duration } = useMotion();
  const [progress] = useState(() => new Animated.Value(ratio));
  const stepDuration = duration('step');
  useEffect(() => {
    if (stepDuration === 0) {
      progress.setValue(ratio);
      return undefined;
    }
    Animated.timing(progress, { toValue: ratio, duration: stepDuration, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: false }).start();
    return () => progress.stopAnimation();
  }, [progress, ratio, stepDuration]);
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[styles.track, { backgroundColor: palette.border }]}
      testID="step-progress"
    >
      <Animated.View style={[styles.fill, { backgroundColor: palette.action, width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { borderRadius: 3, height: 6 },
  track: { borderRadius: 3, height: 6, overflow: 'hidden', width: '100%' },
});
