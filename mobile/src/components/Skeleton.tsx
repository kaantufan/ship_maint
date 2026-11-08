import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View, type DimensionValue } from 'react-native';

import { useAppTheme } from '@/design/theme';
import { useMotion } from './motion';

// Decorative placeholder bar. The loading state's own message is what assistive tech announces, so every
// skeleton is hidden from it. The shimmer is an opacity pulse; Reduce Motion (or a backgrounded app) keeps it still.
export function Skeleton({ width = '100%', height, opacity }: { width?: DimensionValue; height: number; opacity: Animated.Value }) {
  const { palette } = useAppTheme();
  return <Animated.View style={{ backgroundColor: palette.border, borderRadius: 6, height, opacity, width }} />;
}

// Card-shaped placeholders that match the record cards they stand in for, so loading does not reflow into content.
export function SkeletonList({ rows = 3, testID }: { rows?: number; testID?: string }) {
  const { palette, tokens } = useAppTheme();
  const { reduceMotion, active } = useMotion();
  const [pulse] = useState(() => new Animated.Value(1));
  const animate = !reduceMotion && active;
  useEffect(() => {
    if (!animate) {
      pulse.setValue(1);
      return undefined;
    }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.5, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    loop.start();
    return () => { loop.stop(); pulse.setValue(1); };
  }, [animate, pulse]);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.list}
      testID={testID}
    >
      {Array.from({ length: rows }, (_, index) => (
        <View
          key={index}
          style={[styles.card, {
            backgroundColor: palette.surface,
            borderColor: palette.border,
            borderRadius: tokens.radius.card,
            minHeight: tokens.size.minimumOperationalRow,
          }]}
        >
          <Skeleton height={tokens.typography.headline.lineHeight} opacity={pulse} width="60%" />
          <Skeleton height={tokens.typography.callout.lineHeight} opacity={pulse} width="90%" />
          <Skeleton height={tokens.typography.caption.lineHeight} opacity={pulse} width="30%" />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, gap: 10, padding: 16 },
  list: { gap: 12 },
});
