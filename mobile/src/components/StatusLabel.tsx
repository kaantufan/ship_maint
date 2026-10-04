import { StyleSheet, Text, View } from 'react-native';

import { useAppTheme } from '@/design/theme';

interface StatusLabelProps {
  label: string;
  tone: 'neutral' | 'active' | 'warning' | 'critical' | 'success';
  testID?: string;
}

export function StatusLabel({ label, tone, testID }: StatusLabelProps) {
  const { palette, tokens } = useAppTheme();
  const toneColor = {
    neutral: palette.mutedText,
    active: palette.action,
    warning: palette.warning,
    critical: palette.critical,
    success: palette.success,
  }[tone];

  return (
    <View
      accessibilityLabel={label}
      accessibilityRole="text"
      style={[
        styles.container,
        {
          borderColor: toneColor,
          borderRadius: tokens.radius.pill,
          minHeight: tokens.size.minimumTouchTarget,
        },
      ]}
      testID={testID}
    >
      <View style={[styles.marker, { backgroundColor: toneColor }]} />
      <Text
        allowFontScaling
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.label, { color: palette.text }]}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderWidth: 1,
    flexDirection: 'row',
    flexShrink: 1,
    maxWidth: '100%',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  label: {
    flexShrink: 1,
    textAlign: 'auto',
    writingDirection: 'auto',
    fontSize: 14,
    fontWeight: '700',
  },
  marker: {
    borderRadius: 2,
    height: 12,
    width: 4,
  },
});
