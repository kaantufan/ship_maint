import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';

import { useAppTheme } from '@/design/theme';
import { MotionPressable } from './motion';

export interface Segment<T extends string> {
  value: T;
  label: string;
  count?: number;
}

// Switches between sibling views of one screen. Segment testIDs are `${testID}-${value}`.
export function SegmentedControl<T extends string>({ segments, value, onChange, testID }: {
  segments: readonly Segment<T>[];
  value: T;
  onChange(value: T): void;
  testID: string;
}) {
  const { palette, tokens } = useAppTheme();
  const [focused, setFocused] = useState<T | null>(null);
  return (
    <View
      accessibilityRole="tablist"
      style={[styles.track, { backgroundColor: palette.surfaceAlt, borderRadius: tokens.radius.card }]}
      testID={testID}
    >
      {segments.map((segment) => {
        const selected = segment.value === value;
        const label = segment.count === undefined ? segment.label : `${segment.label} ${segment.count}`;
        return (
          <MotionPressable
            accessibilityLabel={label}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            key={segment.value}
            onBlur={() => setFocused(null)}
            onFocus={() => setFocused(segment.value)}
            onPress={() => onChange(segment.value)}
            style={[styles.segment, {
              backgroundColor: selected ? palette.surface : 'transparent',
              borderColor: focused === segment.value ? palette.focus : selected ? palette.border : 'transparent',
              borderRadius: tokens.radius.card - 3,
              borderWidth: focused === segment.value ? tokens.accessibility.focusIndicatorWidth : 1,
              minHeight: tokens.size.minimumTouchTarget,
            }]}
            testID={`${testID}-${segment.value}`}
          >
            <Text
              maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.label, { color: selected ? palette.text : palette.mutedText, fontWeight: selected ? '700' : '600' }]}
            >
              {label}
            </Text>
          </MotionPressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 15, lineHeight: 20, textAlign: 'center', writingDirection: 'auto' },
  segment: { alignItems: 'center', flexBasis: 0, flexGrow: 1, justifyContent: 'center', minWidth: 96, paddingHorizontal: 8, paddingVertical: 6 },
  track: { flexDirection: 'row', flexWrap: 'wrap', gap: 2, padding: 3 },
});
