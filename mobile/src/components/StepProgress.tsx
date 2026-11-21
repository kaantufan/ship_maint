import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { useMotion } from './motion';

// Beyond this many steps a row of segments is too thin to read, so the bar falls back to one continuous track.
const MAX_SEGMENTS = 14;
const CURRENT_OPACITY = 0.45;

// One segment slides to its new state (width is a layout prop, so this runs on the JS driver; a 5pt bar costs nothing).
function Segment({ state }: { state: 'done' | 'current' | 'pending' }) {
  const { palette } = useAppTheme();
  const { duration } = useMotion();
  const target = state === 'pending' ? 0 : 1;
  const alpha = state === 'current' ? CURRENT_OPACITY : 1;
  const [fill] = useState(() => new Animated.Value(target));
  const [opacity] = useState(() => new Animated.Value(alpha));
  const stepDuration = duration('step');
  useEffect(() => {
    if (stepDuration === 0) {
      fill.setValue(target);
      opacity.setValue(alpha);
      return undefined;
    }
    const animation = Animated.parallel([
      Animated.timing(fill, { toValue: target, duration: stepDuration, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: false }),
      Animated.timing(opacity, { toValue: alpha, duration: stepDuration, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: false }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [alpha, fill, opacity, stepDuration, target]);
  return (
    <View style={[styles.segment, { backgroundColor: palette.fill }]}>
      <Animated.View style={[styles.fill, { backgroundColor: palette.action, opacity, width: fill.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]} />
    </View>
  );
}

// Segmented step progress: one rounded segment per step (done = tint, current = tint at reduced opacity, pending = neutral).
// `current` is the 1-based step on screen (total + 1 marks every step done, as on the review screen).
// The bar is a progressbar whose spoken summary is the runner's "Step x of y".
export function StepProgress({ current, total }: { current: number; total: number }) {
  const { t } = useTranslation();
  const { palette } = useAppTheme();
  const position = Math.min(Math.max(Math.round(current), 1), Math.max(total, 1) + 1);
  const accessibility = {
    accessibilityLabel: t('workExecution.guided.progress', { current: Math.min(position, total), total }),
    accessibilityRole: 'progressbar' as const,
    accessibilityValue: { min: 0, max: total, now: position - 1 },
    accessible: true,
  };
  if (total > MAX_SEGMENTS) {
    return (
      <View {...accessibility} style={[styles.track, { backgroundColor: palette.fill }]} testID="step-progress">
        <ContinuousFill ratio={total > 0 ? (position - 1) / total : 0} />
      </View>
    );
  }
  return (
    <View {...accessibility} style={styles.segments} testID="step-progress">
      {Array.from({ length: total }, (_unused, index) => (
        <Segment key={index} state={index < position - 1 ? 'done' : index === position - 1 ? 'current' : 'pending'} />
      ))}
    </View>
  );
}

function ContinuousFill({ ratio }: { ratio: number }) {
  const { palette } = useAppTheme();
  const { duration } = useMotion();
  const clamped = Math.min(Math.max(ratio, 0), 1);
  const [progress] = useState(() => new Animated.Value(clamped));
  const stepDuration = duration('step');
  useEffect(() => {
    if (stepDuration === 0) {
      progress.setValue(clamped);
      return undefined;
    }
    Animated.timing(progress, { toValue: clamped, duration: stepDuration, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: false }).start();
    return () => progress.stopAnimation();
  }, [clamped, progress, stepDuration]);
  return <Animated.View style={[styles.fill, { backgroundColor: palette.action, width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]} />;
}

// Thin linear bar for a list row ("3 / 6" answered). Decorative: the row's own text carries the numbers.
export function ProgressBar({ done, total, testID = 'progress-bar' }: { done: number; total: number; testID?: string }) {
  const { palette } = useAppTheme();
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[styles.track, styles.grow, { backgroundColor: palette.border }]}
      testID={testID}
    >
      <ContinuousFill ratio={total > 0 ? done / total : 0} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { borderRadius: 3, height: 5 },
  grow: { flex: 1 },
  segment: { borderRadius: 3, flex: 1, height: 5, overflow: 'hidden' },
  segments: { flexDirection: 'row', gap: 5 },
  track: { borderRadius: 3, height: 5, overflow: 'hidden', width: '100%' },
});
