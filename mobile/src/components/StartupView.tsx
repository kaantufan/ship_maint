import { useEffect, useState } from 'react';
import { Animated, Easing, Image, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { AppText as Text } from './AppText';
import { useMotion, MotionPressable } from './motion';

const DOTS = [0, 1, 2] as const;
const STATIC_DOT_OPACITY = 0.65;

// Three dots that brighten in turn. Nothing moves when Reduce Motion, a screen reader or a backgrounded app says so.
function PulseDots() {
  const { palette } = useAppTheme();
  const { reduceMotion, active } = useMotion();
  const [progress] = useState(() => new Animated.Value(0));
  const animated = !reduceMotion && active;
  useEffect(() => {
    if (!animated) return undefined;
    const loop = Animated.loop(Animated.timing(progress, { toValue: 4, duration: 1400, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => { loop.stop(); progress.setValue(0); };
  }, [animated, progress]);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.dots}>
      {DOTS.map((index) => (
        <Animated.View
          key={index}
          style={[styles.dot, {
            backgroundColor: palette.action,
            opacity: animated
              ? progress.interpolate({ inputRange: [index, index + 1, index + 2], outputRange: [0.3, 1, 0.3], extrapolate: 'clamp' })
              : STATIC_DOT_OPACITY,
          }]}
        />
      ))}
    </View>
  );
}

// Shown while the runtime attaches (and when attaching failed): the brand instead of a bare spinner.
export function StartupView({ failed, onRetry }: Readonly<{ failed: boolean; onRetry(): void }>) {
  const { t } = useTranslation();
  const { palette, tokens, elevation } = useAppTheme();
  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]} testID="runtime-attachment-pending">
      <View style={[styles.mark, elevation.brand, { backgroundColor: palette.brandMark }]}>
        <Image accessible={false} source={require('../../assets/brand-mark.png')} style={styles.markImage} />
      </View>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.name, tokens.typography.largeTitle, { color: palette.text }]}>{t('app.name')}</Text>
      <Text
        accessibilityLiveRegion="polite"
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.message, { color: palette.mutedText }]}
      >
        {t(failed ? 'states.unavailable.description' : 'states.loading.description')}
      </Text>
      {failed ? (
        <MotionPressable
          accessibilityRole="button"
          onPress={onRetry}
          style={[styles.retry, { backgroundColor: palette.action, borderRadius: tokens.radius.control, minHeight: tokens.size.button }]}
          testID="runtime-attachment-retry"
        >
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.retryLabel, { color: palette.onAction }]}>{t('actions.retry')}</Text>
        </MotionPressable>
      ) : <PulseDots />}
    </View>
  );
}

const styles = StyleSheet.create({
  dot: { borderRadius: 5, height: 10, width: 10 },
  dots: { flexDirection: 'row', gap: 8, paddingTop: 8 },
  mark: { borderRadius: 22, height: 92, width: 92 },
  markImage: { borderRadius: 22, height: 92, width: 92 },
  message: { fontSize: 17, lineHeight: 22, textAlign: 'center' },
  name: { fontWeight: '700', textAlign: 'center' },
  retry: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  retryLabel: { fontSize: 17, fontWeight: '600' },
  screen: { alignItems: 'center', flex: 1, gap: 12, justifyContent: 'center', padding: 24 },
});
