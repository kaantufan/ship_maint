import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';

import { useAppTheme } from '@/design/theme';
import { ScaleIn, SelectionPop, useMotion } from './motion';

// One of the two big answer tiles. Selected: tint fill, light text, a check disc that scales in and the raised tile shadow.
// Unselected: the white surface with an empty ring. The colour fill eases over the state duration (instant under Reduce Motion)
// and the tile gives a spring pop when it becomes selected. Keeps the radio semantics the checklist always had.
export function AnswerTile({ label, accessibilityLabel, selected, disabled = false, onPress, testID }: {
  label: string;
  accessibilityLabel: string;
  selected: boolean;
  disabled?: boolean;
  onPress(): void;
  testID: string;
}) {
  const { palette, tokens, elevation } = useAppTheme();
  const { duration } = useMotion();
  const { fontScale } = useWindowDimensions();
  const [focused, setFocused] = useState(false);
  const [fill] = useState(() => new Animated.Value(selected ? 1 : 0));
  const fillDuration = duration('state');
  useEffect(() => {
    if (fillDuration === 0) {
      fill.setValue(selected ? 1 : 0);
      return undefined;
    }
    // Colours are not native-driver properties; a single 180ms fill on one tile is cheap on the JS driver.
    Animated.timing(fill, { toValue: selected ? 1 : 0, duration: fillDuration, easing: Easing.out(Easing.quad), useNativeDriver: false }).start();
    return () => fill.stopAnimation();
  }, [fill, fillDuration, selected]);
  const background = fill.interpolate({ inputRange: [0, 1], outputRange: [palette.surface, palette.action] });
  const color = fill.interpolate({ inputRange: [0, 1], outputRange: [palette.text, palette.onAction] });
  return (
    <SelectionPop active={selected} style={styles.cell}>
      <Pressable
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="radio"
        accessibilityState={{ checked: selected, disabled }}
        disabled={disabled}
        onBlur={() => setFocused(false)}
        onFocus={() => setFocused(true)}
        onPress={onPress}
        style={[styles.pressable, selected ? elevation.tile : null, {
          borderRadius: tokens.radius.answerTile,
          minHeight: tokens.size.answerTile,
        }]}
        testID={testID}
      >
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: background, borderRadius: tokens.radius.answerTile }]} />
        {focused ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderColor: palette.focus, borderRadius: tokens.radius.answerTile, borderWidth: tokens.accessibility.focusIndicatorWidth }]} /> : null}
        <View style={[styles.disc, { borderColor: palette.tertiary, borderWidth: selected ? 0 : 2 }]}>
          {selected ? (
            <ScaleIn style={[styles.disc, { backgroundColor: palette.onAction }]}>
              <Ionicons accessible={false} color={palette.action} name="checkmark" size={20} />
            </ScaleIn>
          ) : null}
        </View>
        <Animated.Text
          key={fontScale}
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.label, tokens.typography.title2, { color }]}
        >
          {label}
        </Animated.Text>
      </Pressable>
    </SelectionPop>
  );
}

const styles = StyleSheet.create({
  cell: { flex: 1 },
  disc: { alignItems: 'center', borderRadius: 17, height: 34, justifyContent: 'center', width: 34 },
  label: { fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
  pressable: { alignItems: 'flex-start', justifyContent: 'space-between', padding: 16 },
});
