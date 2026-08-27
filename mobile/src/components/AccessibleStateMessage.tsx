import { StyleSheet, Text, View } from 'react-native';

import { useAppTheme } from '@/design/theme';

export type AccessibleStateTone = 'informational' | 'warning' | 'critical';

export type AccessibleStateMessageProps = Readonly<{
  title: string;
  message: string;
  tone: AccessibleStateTone;
  announcement: 'polite' | 'assertive';
  testID: string;
}>;

const TONE_SYMBOL: Readonly<Record<AccessibleStateTone, string>> = {
  informational: 'i',
  warning: '!',
  critical: '×',
};

export function AccessibleStateMessage({
  announcement,
  message,
  testID,
  title,
  tone,
}: AccessibleStateMessageProps) {
  const { palette, tokens } = useAppTheme();
  const accent = tone === 'critical'
    ? palette.critical
    : tone === 'warning' ? palette.warning : palette.action;
  return (
    <View
      accessibilityLabel={`${title}. ${message}`}
      accessibilityLiveRegion={announcement}
      accessibilityRole={announcement === 'assertive' ? 'alert' : 'summary'}
      accessible
      style={[styles.container, { backgroundColor: palette.surface, borderColor: accent }]}
      testID={testID}
    >
      <Text
        accessibilityElementsHidden
        importantForAccessibility="no"
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.icon, { borderColor: accent, color: accent }]}
        testID={`${testID}-icon`}
      >
        {TONE_SYMBOL[tone]}
      </Text>
      <View style={styles.copy}>
        <Text
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.title, { color: palette.text }]}
        >
          {title}
        </Text>
        <Text
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.message, { color: palette.mutedText }]}
        >
          {message}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'flex-start',
    borderRadius: 12,
    borderWidth: 2,
    flexDirection: 'row',
    gap: 12,
    padding: 16,
  },
  copy: { flex: 1, gap: 4 },
  icon: {
    borderRadius: 999,
    borderWidth: 2,
    fontSize: 16,
    fontWeight: '900',
    height: 28,
    lineHeight: 24,
    textAlign: 'center',
    width: 28,
  },
  message: {
    fontSize: 16,
    lineHeight: 24,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
    lineHeight: 24,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
});
